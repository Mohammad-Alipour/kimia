import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import {
  AppError,
  MCP_SECRET_MASK,
  DEFAULT_KIMI_CONNECTION_ID,
  LEGACY_PROVIDER_ID_MAP,
  normalizeConnectionState,
  type AgentEngineAssignment,
  type AgentSupportLevel,
  type ApiStyle,
  type CliKind,
  type ContextMode,
  type ExecutionMode,
  type ModelSelectionKind,
  type ProviderCapabilities,
  type ProviderCatalogEntry,
  type ProviderConnectionPublic,
  type ProviderConnectionState,
  type ProviderMethod,
  type ProviderModelInfo,
  type ProviderTransportKind,
  type EngineStatus,
  type VerificationLevel,
} from '@kimi-bot/protocol';
import { newId, nowIso, type RepositoryStore } from '@kimi-bot/storage';
import type { TerminalManager } from '@kimi-bot/tools';
import { AcpProcess, minimalChildEnv, mcpDefsToAcp } from '@kimi-bot/kimi-adapter';
import type { SecretCipher } from '../secrets.js';
import type { McpServer } from '@agentclientprotocol/sdk';
import { UNIVERSAL_PROVIDER_CATALOG, getCatalogEntry, getMethodOptionById } from './catalog.js';
import {
  checkOllamaVersion,
  listAnthropicModels,
  listGeminiModels,
  listOllamaModels,
  listOpenAiModels,
  listOpenRouterFreeModels,
  streamOpenAiChat,
  streamAnthropicChat,
  streamGeminiChat,
  validateProviderBaseUrl,
} from './api-clients.js';
import { defaultCliSearchDirs, findBundledOpenCodeCli, resolveCliOnDisk, scanLocalAiTools, type DiscoveryScanOptions } from './discovery.js';
import { parseCliAuthStatus, isTokenExpiredMessage } from './auth-status.js';
import { resolveMcpTransportSecrets } from '../mcp-secrets.js';

export const CONNECTIONS_KV_KEY = 'universalProviders.connections.v1';
export const ASSIGNMENTS_KV_KEY = 'universalProviders.assignments.v1';
export const EXTERNAL_SESSIONS_KV_KEY = 'universalProviders.externalSessions.v1';
export const BUILTIN_SESSION_GEN_KV_KEY = 'universalProviders.builtinSessionGen.v1';

export interface StoredProviderConnection {
  id: string;
  providerId: string;
  label: string;
  accountLabel: string;
  accountTypeLabel: string;
  adapterKey: string;
  engineId: string;
  engineLabel: string;
  method: ProviderMethod;
  methodOptionId: string;
  transportKind: ProviderTransportKind;
  apiStyle?: ApiStyle;
  cliKind?: CliKind;
  baseUrl: string | null;
  binaryPath: string | null;
  acpArgs: string[];
  envKeyName: string | null;
  secretRef: string | null;
  defaultModel: string | null;
  customModelsText: string;
  models: ProviderModelInfo[];
  capabilities: ProviderCapabilities;
  executionMode: ExecutionMode;
  verificationLevel: VerificationLevel;
  lastVerifiedAt: string | null;
  status: ProviderConnectionState;
  statusDetail: string;
  createdAt: string;
  updatedAt: string;
  lastCheckedAt: string | null;
}

export interface CreateProviderConnectionInput {
  providerId: string;
  method?: ProviderMethod;
  methodOptionId?: string;
  label?: string;
  accountLabel?: string;
  baseUrl?: string;
  binaryPath?: string;
  apiKey?: string;
  defaultModel?: string;
  customModelsText?: string;
  executionMode?: ExecutionMode;
}

export interface UpdateProviderConnectionPatch {
  label?: string;
  accountLabel?: string;
  baseUrl?: string;
  binaryPath?: string;
  apiKey?: string;
  defaultModel?: string | null;
  customModelsText?: string;
  executionMode?: ExecutionMode;
}

export interface ProviderManagerHooks {
  onConnectionsChanged?: () => void;
  onExternalSessionsCloseForConnection?: (connectionId: string) => void;
  getBuiltinKimiStatus: () => EngineStatus;
  getPtyHelperPath?: () => string | null;
  emitStream?: (ev: { kind: 'run_event' | 'terminal_output'; data: unknown }) => void;
}

function customModelsToList(text: string): ProviderModelInfo[] {
  return String(text || '')
    .split(/[\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((id) => ({ id, label: id, pricingNote: 'Custom configured model ID' }));
}

function mergeModels(primary: ProviderModelInfo[], extraText: string): ProviderModelInfo[] {
  const seen = new Set<string>();
  const out: ProviderModelInfo[] = [];
  for (const m of [...primary, ...customModelsToList(extraText)]) {
    if (seen.has(m.id)) continue;
    seen.add(m.id);
    out.push(m);
  }
  return out;
}

function connectionRevision(r: StoredProviderConnection): string {
  return createHash('sha256').update(JSON.stringify({
    providerId: r.providerId,
    method: r.method,
    methodOptionId: r.methodOptionId,
    transportKind: r.transportKind,
    apiStyle: r.apiStyle ?? null,
    cliKind: r.cliKind ?? null,
    baseUrl: r.baseUrl ?? null,
    binaryPath: r.binaryPath ?? null,
    acpArgs: r.acpArgs ?? [],
    envKeyName: r.envKeyName ?? null,
    secretRef: r.secretRef ?? null,
  })).digest('hex');
}

function pickDefaultModel(providerId: string, models: ProviderModelInfo[]): string | null {
  if (!models.length) return null;
  const findMatch = (re: RegExp) => models.find((m) => re.test(m.id))?.id;
  if (providerId === 'openai') return findMatch(/gpt-4o-mini|gpt-4\.1-mini|^gpt-5/i) || models[0].id;
  if (providerId === 'anthropic') return findMatch(/claude-sonnet/i) || models[0].id;
  if (providerId === 'google' || providerId === 'gemini-api') return findMatch(/gemini.*flash/i) || models[0].id;
  return models[0].id;
}

function computeCapabilitiesFor(optAdapterDefaults: { supportsToolLoop: boolean; defaultAgentLevel: AgentSupportLevel; defaultModelSelection: ModelSelectionKind }, record: Pick<StoredProviderConnection, 'transportKind' | 'executionMode' | 'models' | 'defaultModel' | 'providerId'>): ProviderCapabilities {
  if (record.transportKind === 'builtin-kimi') {
    return { chat: true, streaming: true, toolCalling: true, agentLevel: 'full-agent', modelSelection: 'list' };
  }
  if (record.transportKind === 'api' || record.transportKind === 'local') {
    const modelInfo = record.models.find((m) => m.id === record.defaultModel);
    const modelSupportsTools = modelInfo?.supportsTools !== false;
    const toolCalling = record.executionMode === 'agent' && optAdapterDefaults.supportsToolLoop && modelSupportsTools;
    const level: AgentSupportLevel = toolCalling
      ? (record.providerId === 'ollama' || record.providerId === 'lm-studio' ? 'limited-agent' : optAdapterDefaults.defaultAgentLevel)
      : 'chat-only';
    return {
      chat: true,
      streaming: true,
      toolCalling,
      agentLevel: level,
      modelSelection: record.providerId === 'custom' && optAdapterDefaults.defaultModelSelection === 'freeform' ? 'freeform' : 'list',
    };
  }
  if (record.transportKind === 'acp') {
    return { chat: true, streaming: true, toolCalling: true, agentLevel: 'full-agent', modelSelection: record.models.length ? 'list' : 'engine-managed' };
  }
  // External CLI engines manage tools themselves; Codex/Claude models are engine-managed unless explicit models discovered.
  return {
    chat: true,
    streaming: true,
    toolCalling: false,
    agentLevel: optAdapterDefaults.defaultAgentLevel === 'chat-only' ? 'limited-agent' : optAdapterDefaults.defaultAgentLevel,
    modelSelection: record.models.length && optAdapterDefaults.defaultModelSelection === 'list' ? 'list' : optAdapterDefaults.defaultModelSelection,
  };
}

function legacyMethodOptionId(oldProviderId: string, method: string, mappedProviderId?: string): string {
  const map: Record<string, string> = {
    'openai-api:api-key': 'openai-api-key',
    'openai-codex:api-key': 'openai-api-key',
    'openai-codex:oauth-cli': 'openai-codex-oauth',
    'openai-codex:cli-session': 'openai-codex-session',
    'anthropic-api:api-key': 'anthropic-api-key',
    'anthropic-claude:api-key': 'anthropic-api-key',
    'anthropic-claude:oauth-cli': 'anthropic-claude-oauth',
    'anthropic-claude:cli-session': 'anthropic-claude-session',
    'kimi-code:builtin-kimi': 'moonshot-kimi-builtin',
    'kimi-code:api-key': 'moonshot-api-key',
    'moonshot-api:api-key': 'moonshot-api-key',
    'google-gemini:api-key': 'google-gemini-api-key',
    'gemini-api:api-key': 'google-gemini-api-key',
    'google-gemini:acp': 'google-gemini-cli-acp',
    'google-antigravity:acp': 'google-antigravity-acp',
    'cursor:oauth-cli': 'cursor-oauth',
    'cursor:api-key': 'cursor-api-key',
    'cursor:cli-session': 'cursor-session',
    'opencode:acp': 'opencode-acp',
    'openrouter:api-key': 'openrouter-api-key',
    'deepseek:api-key': 'deepseek-api-key',
    'groq:api-key': 'groq-api-key',
    'mistral:api-key': 'mistral-api-key',
    'ollama:local-endpoint': 'ollama-detected',
    'lm-studio:local-endpoint': 'lm-studio-detected',
    'custom-openai:custom-openai': 'custom-openai-endpoint',
  };
  if (map[oldProviderId + ':' + method]) return map[oldProviderId + ':' + method];
  if (mappedProviderId === 'moonshot' && method === 'api-key') return 'moonshot-api-key';
  return '';
}

function runProcQuiet(file: string, args: string[], timeoutMs: number, env: NodeJS.ProcessEnv): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFileQuiet(file, args, timeoutMs, env).then(resolve);
  });
}

function execFileQuiet(file: string, args: string[], timeoutMs: number, env: NodeJS.ProcessEnv): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: timeoutMs, maxBuffer: 256 * 1024, env, shell: false }, (err, stdout, stderr) => {
      let code: number | null = 0;
      if (err) {
        const e = err as { code?: number | string | null; killed?: boolean };
        if (e.killed) code = null;
        else code = typeof e.code === 'number' ? e.code : 1;
      }
      resolve({ code, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

export interface GapCodeModelsCacheResult {
  models: ProviderModelInfo[];
  fetchedAt: string | null;
  stale: boolean;
  corrupted: boolean;
}

const GAPCODE_CACHE_STALE_MS = 7 * 24 * 60 * 60 * 1000;

export function readGapCodeModelsCache(homeDir: string, nowMs = Date.now()): GapCodeModelsCacheResult {
  const file = path.join(homeDir, 'models_cache.json');
  if (!fs.existsSync(file)) return { models: [], fetchedAt: null, stale: false, corrupted: false };
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { models?: unknown; fetched_at?: unknown };
    if (!raw || typeof raw !== 'object') return { models: [], fetchedAt: null, stale: false, corrupted: true };
    const fetchedAt = typeof raw.fetched_at === 'string' && raw.fetched_at.trim() ? raw.fetched_at.trim() : null;
    const fetchedTs = fetchedAt ? Date.parse(fetchedAt) : NaN;
    const stale = Number.isFinite(fetchedTs) ? nowMs - fetchedTs > GAPCODE_CACHE_STALE_MS : false;
    const list = Array.isArray(raw.models) ? raw.models : Array.isArray(raw) ? raw : null;
    if (!list) return { models: [], fetchedAt, stale, corrupted: true };
    const seen = new Set<string>();
    const out: ProviderModelInfo[] = [];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const m = item as Record<string, unknown>;
      if (m.visibility === 'hide' || m.supported_in_api === false) continue;
      const id = typeof m.slug === 'string' ? m.slug.trim() : typeof m.id === 'string' ? m.id.trim() : '';
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const label = typeof m.display_name === 'string' && m.display_name.trim() ? m.display_name.trim() : id;
      const contextLength = typeof m.context_window === 'number' && Number.isFinite(m.context_window) && m.context_window > 0 ? m.context_window : undefined;
      out.push({ id, label, ...(contextLength ? { contextLength } : {}) });
    }
    return { models: out, fetchedAt, stale, corrupted: false };
  } catch {
    return { models: [], fetchedAt: null, stale: false, corrupted: true };
  }
}

export class UniversalProviderManager {
  private loginTerminals = new Map<string, string>();
  private gapKeyAppliedRef = new Map<string, string>();
  private readonly requestGenerations = new Map<string, number>();
  private readonly loginPolls = new Map<string, { termId: string; timer: NodeJS.Timeout }>();
  private disposed = false;

  constructor(
    private store: RepositoryStore,
    private appDataDir: string,
    private cipher: SecretCipher | undefined,
    private terminals: TerminalManager,
    private hooks: ProviderManagerHooks,
  ) {}

  private nextGeneration(connectionId: string): number {
    const next = (this.requestGenerations.get(connectionId) ?? 0) + 1;
    this.requestGenerations.set(connectionId, next);
    return next;
  }

  private stopLoginPollAndState(connectionId: string, killTerminal: boolean): void {
    const poll = this.loginPolls.get(connectionId);
    if (poll) {
      clearInterval(poll.timer);
      this.loginPolls.delete(connectionId);
    }
    const termId = this.loginTerminals.get(connectionId);
    if (termId) {
      this.loginTerminals.delete(connectionId);
      if (killTerminal) {
        try { this.terminals.kill(termId); } catch { /* ignore */ }
      }
    }
    this.nextGeneration(connectionId);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const id of new Set([...this.loginPolls.keys(), ...this.loginTerminals.keys()])) {
      this.stopLoginPollAndState(id, true);
    }
    for (const id of [...this.requestGenerations.keys()]) this.nextGeneration(id);
  }

  catalog(): ProviderCatalogEntry[] {
    return UNIVERSAL_PROVIDER_CATALOG;
  }

  private readStored(): StoredProviderConnection[] {
    const raw = this.store.getKv<Array<Partial<StoredProviderConnection> & { providerId?: string; method?: string }>>(CONNECTIONS_KV_KEY, []);
    if (!Array.isArray(raw)) return [];
    let migrated = false;
    const out: StoredProviderConnection[] = [];
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const migratedItem = this.migrateRecord(item);
      if (migratedItem !== item) migrated = true;
      if (migratedItem) out.push(migratedItem);
    }
    if (migrated) {
      try { this.store.setKv(CONNECTIONS_KV_KEY, out); } catch { /* non-fatal */ }
    }
    return out;
  }

  private migrateRecord(item: Record<string, unknown> | Partial<StoredProviderConnection>): StoredProviderConnection | null {
    const base0 = item as Partial<StoredProviderConnection>;
    const oldProviderId = String(base0.providerId || '');
    let providerId = LEGACY_PROVIDER_ID_MAP[oldProviderId] || oldProviderId;
    let entry = getCatalogEntry(providerId);
    if (!entry) {
      if (base0.baseUrl && typeof base0.baseUrl === 'string') {
        providerId = 'custom';
        entry = getCatalogEntry('custom');
      }
      if (!entry) return null;
    }
    const method = String(base0.method || 'api-key') as ProviderMethod;
    const methodOptionId = String(base0.methodOptionId || '') || legacyMethodOptionId(oldProviderId, method, providerId);
    // Resolve exact catalog option by preferred id, else match legacy method/transport on this grouped provider, else keep entry default.
    const methods = entry.methods;
    const opt = methods.find((m) => m.id === methodOptionId)
      || methods.find((m) => m.method === method)
      || (method === 'custom-openai' ? methods.find((m) => m.method === 'api-key' || m.id === 'custom-openai-endpoint') : undefined)
      || methods[0]!;
    const nextStatus = normalizeConnectionState(base0.status);
    const changed = (
      oldProviderId !== providerId ||
      base0.methodOptionId !== opt.id ||
      base0.status !== nextStatus ||
      base0.adapterKey !== opt.adapterKey ||
      !base0.capabilities ||
      !base0.accountLabel ||
      base0.verificationLevel === undefined
    );
    const base = item as Partial<StoredProviderConnection>;
    const capabilities = base.capabilities || computeCapabilitiesFor(opt, {
      transportKind: opt.transportKind,
      executionMode: opt.supportsToolLoop ? 'agent' : 'agent',
      models: base.models || [],
      defaultModel: base.defaultModel ?? null,
      providerId,
    });
    const rec: StoredProviderConnection = {
      id: String(base.id || newId()),
      providerId,
      label: String(base.label || `${entry.name} — ${opt.engineLabel}`),
      accountLabel: String(base.accountLabel || opt.defaultAccountLabel),
      accountTypeLabel: String(base.accountTypeLabel || opt.accountTypeLabel),
      adapterKey: String(base.adapterKey && base.adapterKey === opt.adapterKey ? base.adapterKey : opt.adapterKey),
      engineId: String(base.engineId || opt.engineId),
      engineLabel: String(base.engineLabel || opt.engineLabel),
      method: opt.method,
      methodOptionId: opt.id,
      transportKind: opt.transportKind,
      ...(base.apiStyle ? { apiStyle: base.apiStyle } : opt.apiStyle ? { apiStyle: opt.apiStyle } : {}),
      ...(base.cliKind ? { cliKind: base.cliKind } : opt.cliKind ? { cliKind: opt.cliKind } : {}),
      baseUrl: base.baseUrl ?? opt.defaultBaseUrl ?? null,
      binaryPath: base.binaryPath ?? null,
      acpArgs: Array.isArray(base.acpArgs) ? base.acpArgs : [...(opt.acpArgs || [])],
      envKeyName: base.envKeyName ?? opt.envKeyName ?? null,
      secretRef: base.secretRef ?? null,
      defaultModel: base.defaultModel ?? null,
      customModelsText: base.customModelsText || '',
      models: base.models || [],
      capabilities,
      executionMode: base.executionMode || 'agent',
      verificationLevel: base.verificationLevel || 'configured',
      lastVerifiedAt: base.lastVerifiedAt ?? null,
      status: nextStatus,
      statusDetail: String(base.statusDetail || '').slice(0, 600),
      createdAt: String(base.createdAt || nowIso()),
      updatedAt: String(base.updatedAt || nowIso()),
      lastCheckedAt: base.lastCheckedAt ?? null,
    };
    return changed ? rec : (item as StoredProviderConnection);
  }

  private writeStored(list: StoredProviderConnection[]): void {
    this.store.setKv(CONNECTIONS_KV_KEY, list);
  }

  private getStored(connectionId: string): StoredProviderConnection | null {
    return this.readStored().find((c) => c.id === connectionId) ?? null;
  }

  private saveOne(record: StoredProviderConnection): void {
    const list = this.readStored();
    const idx = list.findIndex((c) => c.id === record.id);
    if (idx === -1) list.push(record);
    else list[idx] = record;
    this.writeStored(list);
  }

  private builtinPublic(): ProviderConnectionPublic {
    const st = this.hooks.getBuiltinKimiStatus();
    const models: ProviderModelInfo[] = (st.availableModels || []).map((m) => ({ id: m.value, label: m.name }));
    let status: ProviderConnectionState = 'not_connected';
    let detail = 'Kimi Code CLI not detected yet. Install official Kimi Code or choose its binary path below.';
    if (st.detected && st.authState === 'authenticated') {
      status = 'ready';
      detail = `Kimi Code ${st.version || ''} connected via official ACP.`.trim();
    } else if (st.detected && st.authState === 'auth_required') {
      status = 'auth_required';
      detail = 'Kimi Code CLI detected, but sign-in is required.';
    } else if (st.detected) {
      status = 'connected';
      detail = `Kimi Code CLI detected (${st.version || 'version unknown'}).`;
    }
    return {
      defaultModelUnsupported: false,
      id: DEFAULT_KIMI_CONNECTION_ID,
      providerId: 'moonshot',
      label: 'Kimi Code',
      accountLabel: 'Personal account',
      accountTypeLabel: 'Kimi account',
      adapterKey: 'kimi-builtin',
      engineId: 'kimi-code',
      engineLabel: 'Kimi Code',
      method: 'builtin-kimi',
      methodOptionId: 'moonshot-kimi-builtin',
      transportKind: 'builtin-kimi',
      baseUrl: null,
      binaryPath: st.path || null,
      acpArgs: ['acp'],
      envKeyName: null,
      hasSecret: false,
      defaultModel: st.availableModels?.[0]?.value ?? null,
      customModelsText: '',
      models,
      capabilities: { chat: true, streaming: true, toolCalling: true, agentLevel: 'full-agent', modelSelection: 'list' },
      executionMode: 'agent',
      verificationLevel: st.detected && st.authState === 'authenticated' ? 'verified' : 'configured',
      lastVerifiedAt: st.detected && st.authState === 'authenticated' ? nowIso() : null,
      status,
      statusDetail: detail,
      isBuiltin: true,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: nowIso(),
      lastCheckedAt: nowIso(),
    };
  }

  private toPublic(r: StoredProviderConnection): ProviderConnectionPublic {
    const capabilities = r.capabilities || { chat: true, streaming: true, toolCalling: false, agentLevel: 'limited-agent', modelSelection: 'list' };
    const customIds = new Set(customModelsToList(r.customModelsText).map((m) => m.id));
    const userModel = Boolean(r.defaultModel && (customIds.has(r.defaultModel!) || capabilities.modelSelection === 'freeform'));
    const defaultModelUnsupported = Boolean(r.defaultModel && !r.models.some((m) => m.id === r.defaultModel) && !userModel);
    const out: ProviderConnectionPublic = {
      defaultModelUnsupported,
      id: r.id,
      providerId: r.providerId,
      label: r.label,
      accountLabel: r.accountLabel || 'Personal account',
      accountTypeLabel: r.accountTypeLabel || 'Account',
      adapterKey: r.adapterKey || '',
      engineId: r.engineId || 'custom',
      engineLabel: r.engineLabel || 'Engine',
      method: r.method,
      methodOptionId: r.methodOptionId || '',
      transportKind: r.transportKind,
      baseUrl: r.baseUrl ?? null,
      binaryPath: r.binaryPath ?? null,
      acpArgs: r.acpArgs || [],
      envKeyName: r.envKeyName ?? null,
      hasSecret: Boolean(r.secretRef),
      defaultModel: r.defaultModel ?? null,
      customModelsText: r.customModelsText || '',
      models: r.models || [],
      capabilities,
      executionMode: r.executionMode || 'agent',
      verificationLevel: r.verificationLevel || 'configured',
      lastVerifiedAt: r.lastVerifiedAt ?? null,
      status: r.status,
      statusDetail: r.statusDetail || '',
      isBuiltin: false,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      lastCheckedAt: r.lastCheckedAt ?? null,
    };
    if (r.apiStyle) out.apiStyle = r.apiStyle;
    if (r.cliKind) out.cliKind = r.cliKind;
    return out;
  }

  listConnections(): ProviderConnectionPublic[] {
    return [this.builtinPublic(), ...this.readStored().map((r) => this.toPublic(r))];
  }

  private decryptKey(secretRef: string | null): string | null {
    if (!secretRef) return null;
    if (!this.cipher || !this.cipher.isAvailable()) {
      throw new AppError('SECRET_STORE_UNAVAILABLE', 'macOS Keychain secure storage is unavailable to decrypt the saved API key');
    }
    const ct = this.store.getSecretBlob(secretRef);
    if (!ct) throw new AppError('SECRET_STORE_UNAVAILABLE', 'Saved credential blob was not found; re-enter the API key');
    return this.cipher.decrypt(ct);
  }

  private encryptKey(value: string): string {
    if (!this.cipher || !this.cipher.isAvailable()) {
      throw new AppError('SECRET_STORE_UNAVAILABLE', 'macOS Keychain secure storage is unavailable; refusing to save API key unencrypted');
    }
    const ref = randomUUID();
    this.store.putSecretBlob(ref, this.cipher.encrypt(value));
    return ref;
  }

  private resolveBinaryPath(providerId: string, optId: string, explicit?: string): string | null {
    if (explicit && explicit.trim()) {
      const p = explicit.trim();
      try {
        fs.accessSync(p, fs.constants.X_OK);
        if (!fs.statSync(p).isFile()) throw new Error('not a file');
        return p;
      } catch {
        throw new AppError('INVALID_BINARY_PATH', `Executable not found or not executable at: ${p}`);
      }
    }
    const opt = getCatalogEntry(providerId)?.methods.find((m) => m.id === optId);
    const candidates = opt?.binaryCandidates?.length ? opt.binaryCandidates : (opt?.binaryName ? [opt.binaryName] : []);
    const dirs = defaultCliSearchDirs();
    for (const c of candidates) {
      const found = resolveCliOnDisk(c, dirs);
      if (found) return found;
    }
    if (providerId === 'opencode') {
      return findBundledOpenCodeCli(['/Applications', path.join(os.homedir(), 'Applications')]);
    }
    return null;
  }

  async createConnection(input: CreateProviderConnectionInput): Promise<ProviderConnectionPublic> {
    const providerId = LEGACY_PROVIDER_ID_MAP[input.providerId] || input.providerId;
    const entry = getCatalogEntry(providerId);
    if (!entry) throw new AppError('INVALID_PROVIDER', `Unknown provider '${input.providerId}'`);
    const opt = getMethodOptionById(providerId, input.methodOptionId, input.method);
    if (!opt) throw new AppError('INVALID_METHOD', `Connection method not supported for ${entry.name}`);

    if (opt.transportKind === 'builtin-kimi') return this.builtinPublic();

    const transportKind = opt.transportKind;
    const baseUrlRaw = input.baseUrl !== undefined ? input.baseUrl.trim() : (opt.defaultBaseUrl || '');
    let baseUrl: string | null = null;
    if (transportKind === 'api' || transportKind === 'local') {
      if (!baseUrlRaw) throw new AppError('INVALID_BASE_URL', 'Base URL is required for this connection method');
      baseUrl = validateProviderBaseUrl(baseUrlRaw);
    }

    let binaryPath: string | null = null;
    if (transportKind === 'cli' || transportKind === 'acp') {
      binaryPath = this.resolveBinaryPath(providerId, opt.id, input.binaryPath);
      if (!binaryPath) {
        throw new AppError('ENGINE_NOT_FOUND', `Official binary for ${opt.engineLabel} was not found in PATH. Install the official CLI or provide its binary path.`);
      }
    }

    let secretRef: string | null = null;
    const apiKey = input.apiKey?.trim() || '';
    if (opt.requiresKey && !apiKey) throw new AppError('API_KEY_REQUIRED', `API key is required for ${opt.label}`);
    if (apiKey) secretRef = this.encryptKey(apiKey);

    const now = nowIso();
    const executionMode: ExecutionMode = input.executionMode || 'agent';
    const record: StoredProviderConnection = {
      id: newId(),
      providerId,
      label: (input.label || '').trim() || `${opt.engineLabel === entry.name ? entry.name : `${entry.name} · ${opt.engineLabel}`}`.slice(0, 100),
      accountLabel: (input.accountLabel || '').trim() || opt.defaultAccountLabel,
      accountTypeLabel: opt.accountTypeLabel,
      adapterKey: opt.adapterKey,
      engineId: opt.engineId,
      engineLabel: opt.engineLabel,
      method: opt.method,
      methodOptionId: opt.id,
      transportKind,
      ...(opt.apiStyle ? { apiStyle: opt.apiStyle } : {}),
      ...(opt.cliKind ? { cliKind: opt.cliKind } : {}),
      baseUrl,
      binaryPath,
      acpArgs: [...(opt.acpArgs || [])],
      envKeyName: opt.envKeyName ?? null,
      secretRef,
      defaultModel: input.defaultModel?.trim() || null,
      customModelsText: input.customModelsText || '',
      models: mergeModels([], input.customModelsText || ''),
      capabilities: { chat: true, streaming: true, toolCalling: false, agentLevel: 'chat-only', modelSelection: opt.defaultModelSelection },
      executionMode,
      verificationLevel: 'configured',
      lastVerifiedAt: null,
      status: 'installed',
      statusDetail: 'Verifying connection…',
      createdAt: now,
      updatedAt: now,
      lastCheckedAt: null,
    };
    record.capabilities = computeCapabilitiesFor(opt, record);

    this.saveOne(record);
    try { await this.testConnection(record.id); } catch { /* status already recorded */ }
    const createdNow = this.getStored(record.id);
    if (!createdNow) throw new AppError('NOT_FOUND', 'Provider connection not found');
    return this.toPublic(createdNow);
  }

  async updateConnection(connectionId: string, patch: UpdateProviderConnectionPatch): Promise<ProviderConnectionPublic> {
    const current = this.getStored(connectionId);
    if (!current) throw new AppError('NOT_FOUND', 'Provider connection not found');
    const opt = getMethodOptionById(current.providerId, current.methodOptionId, current.method);

    let nextSecretRef = current.secretRef;
    let rotatedOldRef: string | null = null;
    if (patch.apiKey !== undefined && patch.apiKey !== MCP_SECRET_MASK) {
      const trimmed = patch.apiKey.trim();
      if (!trimmed) {
        if (nextSecretRef) rotatedOldRef = nextSecretRef;
        nextSecretRef = null;
      } else {
        const oldPlain = nextSecretRef ? this.decryptKey(nextSecretRef) : null;
        if (oldPlain !== trimmed) {
          nextSecretRef = this.encryptKey(trimmed);
          rotatedOldRef = current.secretRef;
        }
      }
    }

    const nextBaseUrl = patch.baseUrl !== undefined
      ? (current.transportKind === 'api' || current.transportKind === 'local' ? validateProviderBaseUrl(patch.baseUrl) : (patch.baseUrl.trim() || null))
      : current.baseUrl;
    let nextBinary = current.binaryPath;
    if (patch.binaryPath !== undefined && patch.binaryPath.trim()) nextBinary = this.resolveBinaryPath(current.providerId, current.methodOptionId, patch.binaryPath);

    const customText = patch.customModelsText !== undefined ? patch.customModelsText : current.customModelsText;
    const nonCustomModels = current.models.filter((m) => m.pricingNote !== 'Custom configured model ID');
    const updated: StoredProviderConnection = {
      ...current,
      label: patch.label !== undefined ? (patch.label.trim() || current.label) : current.label,
      accountLabel: patch.accountLabel !== undefined ? (patch.accountLabel.trim() || current.accountLabel) : current.accountLabel,
      baseUrl: nextBaseUrl,
      binaryPath: nextBinary,
      secretRef: nextSecretRef,
      defaultModel: patch.defaultModel !== undefined ? (patch.defaultModel?.trim() || null) : current.defaultModel,
      customModelsText: customText,
      models: mergeModels(nonCustomModels, customText),
      executionMode: patch.executionMode || current.executionMode,
      updatedAt: nowIso(),
    };
    updated.capabilities = computeCapabilitiesFor(opt || { supportsToolLoop: current.capabilities.toolCalling, defaultAgentLevel: current.capabilities.agentLevel, defaultModelSelection: current.capabilities.modelSelection }, updated);

    storeTransaction(this.store, () => {
      this.saveOne(updated);
      if (rotatedOldRef) this.store.deleteSecretBlob(rotatedOldRef);
    });
    this.nextGeneration(connectionId);
    this.hooks.onExternalSessionsCloseForConnection?.(connectionId);
    try { await this.testConnection(connectionId); } catch { /* recorded */ }
    const updatedNow = this.getStored(connectionId);
    if (!updatedNow) throw new AppError('NOT_FOUND', 'Provider connection not found');
    return this.toPublic(updatedNow);
  }

  async deleteConnection(connectionId: string, confirmed: boolean, replacementConnectionId?: string | null): Promise<{ ok: boolean }> {
    if (!confirmed) throw new AppError('CONFIRMATION_REQUIRED', 'Explicit confirmation is required to disconnect this account');
    this.stopLoginPollAndState(connectionId, true);
    const current = this.getStored(connectionId);
    if (!current) return { ok: true };
    const replacement = replacementConnectionId && replacementConnectionId !== connectionId
      ? (replacementConnectionId === DEFAULT_KIMI_CONNECTION_ID ? DEFAULT_KIMI_CONNECTION_ID : this.getStored(replacementConnectionId)?.id || DEFAULT_KIMI_CONNECTION_ID)
      : DEFAULT_KIMI_CONNECTION_ID;

    storeTransaction(this.store, () => {
      this.writeStored(this.readStored().filter((c) => c.id !== connectionId));
      if (current.secretRef) this.store.deleteSecretBlob(current.secretRef);
    });

    // Remap assigned agents to chosen replacement with fresh context (never leak old context implicitly).
    const map = this.readAssignmentsMap();
    let changed = false;
    for (const [agentId, a] of Object.entries(map)) {
      if (a.connectionId === connectionId) {
        map[agentId] = {
          agentId,
          connectionId: replacement,
          model: null,
          contextMode: 'fresh',
          contextApprovedForConnectionId: replacement,
          contextSinceIso: nowIso(),
          contextGeneration: (a.contextGeneration ?? 0) + 1,
        };
        changed = true;
      }
    }
    if (changed) this.writeAssignmentsMap(map);
    this.clearAllExternalSessionsForConnection(connectionId);
    if (current.providerId === 'gapcode') {
      this.gapKeyAppliedRef.delete(connectionId);
      try {
        const dir = this.gapCodeHomeDir(connectionId);
        if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
      } catch { /* best effort cleanup */ }
    }
    this.hooks.onExternalSessionsCloseForConnection?.(connectionId);
    this.notifyChanged();
    return { ok: true };
  }

  getConnectionUsage(connectionId: string): { agents: Array<{ id: string; name: string }> } {
    const map = this.readAssignmentsMap();
    const agents: Array<{ id: string; name: string }> = [];
    for (const [agentId, a] of Object.entries(map)) {
      if (a.connectionId === connectionId) {
        const ag = this.store.getAgent(agentId);
        if (ag) agents.push({ id: ag.id, name: ag.name });
      }
    }
    return { agents };
  }

  private notifyChanged(): void {
    try {
      this.hooks.onConnectionsChanged?.();
      this.hooks.emitStream?.({ kind: 'run_event', data: { type: 'providers_changed' } });
    } catch { /* ignore */ }
  }

  // ---------------------------------------------------------------- Test, verify & model discovery

  async testConnection(connectionId: string): Promise<ProviderConnectionPublic> {
    if (this.disposed) throw new AppError('PROVIDER_DISPOSED', 'Provider manager is closed');
    if (connectionId === DEFAULT_KIMI_CONNECTION_ID) return this.builtinPublic();
    const record = this.getStored(connectionId);
    if (!record) throw new AppError('NOT_FOUND', 'Provider connection not found');
    const opt = getMethodOptionById(record.providerId, record.methodOptionId, record.method);
    const gen = this.nextGeneration(connectionId);
    const rev = connectionRevision(record);

    const applyResult = (
      status: ProviderConnectionState,
      statusDetail: string,
      verificationLevel: VerificationLevel,
      models?: ProviderModelInfo[],
      modelSelection?: ModelSelectionKind,
    ): ProviderConnectionPublic => {
      // Never touch storage after disposal; never write stale or deleted-connection probe results.
      if (this.disposed) return this.toPublic(record);
      if (this.requestGenerations.get(connectionId) !== gen) {
        const cur = this.getStored(connectionId);
        if (!cur) throw new AppError('NOT_FOUND', 'Provider connection not found');
        return this.toPublic(cur);
      }
      const fresh = this.getStored(connectionId);
      if (!fresh) throw new AppError('NOT_FOUND', 'Provider connection not found');
      if (connectionRevision(fresh) !== rev) return this.toPublic(fresh);

      const nextModels = models !== undefined ? mergeModels(models, fresh.customModelsText) : mergeModels(fresh.models, fresh.customModelsText);
      const msKind = modelSelection ?? fresh.capabilities?.modelSelection ?? 'list';
      const customIds = new Set(customModelsToList(fresh.customModelsText).map((m) => m.id));
      const dm = fresh.defaultModel;
      const isUserEnteredModel = Boolean(dm && (customIds.has(dm) || msKind === 'freeform'));
      if (dm && msKind === 'freeform' && !nextModels.some((m) => m.id === dm)) {
        nextModels.push({ id: dm, label: dm });
      }
      const nextModel = dm || pickDefaultModel(fresh.providerId, nextModels);
      const modelRemoved = Boolean(dm && !nextModels.some((m) => m.id === dm) && !isUserEnteredModel);
      const fullDetail = modelRemoved
        ? `${statusDetail} · Selected model "${dm}" is no longer in the provider model list; choose a model or add it as a custom model ID (not switched automatically).`
        : statusDetail;
      const now = nowIso();
      const next: StoredProviderConnection = {
        ...fresh,
        status,
        statusDetail: fullDetail.slice(0, 600),
        models: nextModels,
        defaultModel: nextModel,
        verificationLevel,
        lastVerifiedAt: verificationLevel === 'verified' || verificationLevel === 'live_tested' ? now : fresh.lastVerifiedAt,
        lastCheckedAt: now,
        updatedAt: now,
      };
      next.capabilities = computeCapabilitiesFor(opt || { supportsToolLoop: fresh.capabilities.toolCalling, defaultAgentLevel: fresh.capabilities.agentLevel, defaultModelSelection: fresh.capabilities.modelSelection }, next);
      if (modelSelection) next.capabilities = { ...next.capabilities, modelSelection };
      this.saveOne(next);
      this.notifyChanged();
      return this.toPublic(next);
    };

    try {
      const key = this.decryptKey(record.secretRef);

      if (record.transportKind === 'api' || record.transportKind === 'local') {
        const baseUrl = record.baseUrl!;
        if (record.apiStyle === 'ollama') {
          const ver = await checkOllamaVersion(baseUrl);
          if (!ver) return applyResult('not_connected', `Ollama server is not responding at ${baseUrl}. Start Ollama and click Test.`, freshVerification(record), undefined);
          const models = await listOllamaModels(baseUrl);
          return applyResult('ready', `Ollama connected (${models.length} local model(s) installed).`, 'verified', models);
        }
        if (record.apiStyle === 'anthropic') {
          if (!key) return applyResult('auth_required', 'API key is missing. Enter your Anthropic API key to connect.', 'configured');
          const models = await listAnthropicModels(baseUrl, key);
          return applyResult('ready', `Anthropic API key verified (${models.length} models).`, 'verified', models);
        }
        if (record.apiStyle === 'gemini') {
          if (!key) return applyResult('auth_required', 'API key is missing. Enter your Gemini API key to connect.', 'configured');
          const models = await listGeminiModels(baseUrl, key);
          return applyResult('ready', `Gemini API key verified (${models.length} models).`, 'verified', models);
        }
        const models = await listOpenAiModels(baseUrl, key);
        const freeCount = models.filter((m) => m.free === true).length;
        const freeNote = record.providerId === 'openrouter' ? `, including ${freeCount} $0 free-tier entries` : '';
        return applyResult('ready', `Endpoint verified (${models.length} models${freeNote}).`, 'verified', models);
      }

      if (record.transportKind === 'cli') {
        const binary = record.binaryPath;
        if (!binary || !fs.existsSync(binary)) return applyResult('unavailable', 'CLI binary not found at configured path.', 'configured');
        const cliKind = record.cliKind || 'codex';
        const extraEnv: Record<string, string> = {};
        if (cliKind === 'gapcode') {
          if (record.secretRef) {
            const gp = await this.prepareGapCodeRuntime(record);
            Object.assign(extraEnv, gp.extraEnv);
          } else if (record.methodOptionId !== 'gapcode-session') {
            extraEnv.GAPCODE_HOME = this.ensureGapCodeHome(record.id);
            if (record.baseUrl) extraEnv.GAPGPT_API_BASE_URL = record.baseUrl;
          }
        } else if (key) {
          extraEnv[record.envKeyName || (cliKind === 'cursor' ? 'CURSOR_API_KEY' : 'ANTHROPIC_API_KEY')] = key;
        }
        const dirs = defaultCliSearchDirs();
        const env = minimalChildEnv({ ...extraEnv, PATH: [...new Set([path.dirname(binary), ...dirs])].join(':') });

        if (opt?.statusCommand?.length) {
          const r = await runProcQuiet(binary, opt.statusCommand, 8000, env);
          const parsed = parseCliAuthStatus(cliKind, r.code, r.stdout, r.stderr);
          if (parsed.status === 'unavailable' || parsed.status === 'not_connected') {
            return applyResult(parsed.status, parsed.detail, 'configured');
          }
          if (!parsed.authenticated) {
            // Allow explicit API key for Cursor to be proven via --list-models below.
            if (key && cliKind === 'cursor') {
              return this.verifyCursorListModels(record, binary, key, env, applyResult);
            }
            return applyResult('auth_required', parsed.detail, 'configured');
          }
          if (cliKind === 'cursor') {
            return this.verifyCursorListModels(record, binary, key, env, applyResult);
          }
          if (cliKind === 'gapcode') {
            // Strictly scope models_cache.json to this connection's own GAPCODE_HOME (never leak another account's cache).
            const ownHome = extraEnv.GAPCODE_HOME || path.join(os.homedir(), '.gapcode');
            const cache = readGapCodeModelsCache(ownHome);
            let detail: string;
            if (cache.corrupted) {
              detail = `${parsed.detail} · GapCode model cache is unreadable; enter a custom model ID or run a GapCode refresh.`;
            } else if (cache.models.length > 0) {
              detail = `${parsed.detail} · ${cache.models.length} models from this connection's GapCode cache${cache.stale ? ' (cache older than 7 days — may be stale)' : ''}.`;
            } else {
              detail = `${parsed.detail} · No models_cache.json found for this connection's GAPCODE_HOME yet; enter a custom model ID.`;
            }
            // Always pass cache.models (even when []) so removed/inaccessible models are cleared on Refresh.
            return applyResult('connected', detail, 'authenticated', cache.models, 'freeform');
          }
          return applyResult('connected', parsed.detail, 'authenticated');
        }
        return applyResult('connected', 'CLI binary is executable; model managed by engine.', 'authenticated');
      }

      if (record.transportKind === 'acp') {
        return await this.testAcpConnection(record, applyResult);
      }
    } catch (err) {
      if (err instanceof AppError && err.code === 'NOT_FOUND') throw err;
      if (this.disposed || this.requestGenerations.get(connectionId) !== gen) {
        return applyResult('unavailable', 'Probe superseded or provider manager closed.', freshVerification(record));
      }
      const code = (err as { code?: string }).code;
      const msg = err instanceof Error ? err.message : String(err);
      if (code === 'AUTH_REQUIRED') {
        const expired = isTokenExpiredMessage(msg);
        return applyResult(expired && freshVerification(record) !== 'configured' ? 'connection_expired' : 'auth_required', msg, 'configured');
      }
      if (code === 'RATE_LIMITED') return applyResult('connected', 'Key accepted, but provider rate-limited the model list check (429).', 'authenticated');
      return applyResult('unavailable', msg, freshVerification(record));
    }

    return applyResult('not_connected', 'Connection saved but not yet verified.', 'configured');
  }

  private async verifyCursorListModels(
    record: StoredProviderConnection,
    binary: string,
    key: string | null,
    env: NodeJS.ProcessEnv,
    applyResult: (s: ProviderConnectionState, detail: string, vl: VerificationLevel, models?: ProviderModelInfo[]) => ProviderConnectionPublic,
  ): Promise<ProviderConnectionPublic> {
    const r = await runProcQuiet(binary, ['--list-models'], 15_000, env);
    if (r.code !== 0) {
      const combined = `${r.stdout}\n${r.stderr}`;
      if (isTokenExpiredMessage(combined) || /login|auth/i.test(combined)) {
        return applyResult('auth_required', 'Cursor Agent reported invalid or missing login. Click Reconnect to sign in again.', 'configured');
      }
      if (key) return applyResult('auth_required', 'Cursor API key was rejected while listing models.', 'configured');
      return applyResult('connected', 'Cursor Agent session status OK; live model list check unavailable.', 'authenticated');
    }
    const lines = r.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const models: ProviderModelInfo[] = [];
    for (const line of lines) {
      // Cursor --list-models outputs lines like "model-id - Label" or plain model ids.
      const first = line.split(/\s+-\s+|\t+/)[0].trim();
      if (!first || /\s/.test(first) || /^(model|available|models)$/i.test(first)) continue;
      if (!models.some((m) => m.id === first)) models.push({ id: first, label: line.length <= 90 ? line : first });
    }
    return applyResult('ready', `Cursor Agent verified with ${models.length || 'live'} model(s) available.`, 'verified', models.length ? models : record.models);
  }

  private async testAcpConnection(
    record: StoredProviderConnection,
    applyResult: (s: ProviderConnectionState, detail: string, vl: VerificationLevel, models?: ProviderModelInfo[], ms?: ModelSelectionKind) => ProviderConnectionPublic,
  ): Promise<ProviderConnectionPublic> {
    const key = record.secretRef ? this.decryptKey(record.secretRef) : null;
    const extraEnv: Record<string, string> = {};
    if (key) extraEnv[record.envKeyName || 'GEMINI_API_KEY'] = key;
    const tmpCwd = path.join(this.appDataDir, 'provider-check');
    fs.mkdirSync(tmpCwd, { recursive: true, mode: 0o700 });
    let proc: AcpProcess | null = null;
    try {
      proc = await AcpProcess.start({
        binaryPath: record.binaryPath!,
        args: record.acpArgs?.length ? record.acpArgs : ['acp'],
        cwd: tmpCwd,
        extraEnv,
        fsCapable: false,
        terminalCapable: false,
        timeoutMs: 20_000,
        hooks: { onSessionUpdate: () => undefined, onPermissionRequest: () => undefined, onProcessExit: () => undefined },
      });
      let newRes;
      try {
        newRes = await proc.conn.newSession({ cwd: tmpCwd, mcpServers: [] });
      } catch (err) {
        const code = (err as { code?: number }).code;
        if (code === -32000) {
          const methods = (proc.initResponse?.authMethods || []) as Array<{ id?: string; name?: string }>;
          const names = methods.map((m) => m.name || m.id).filter(Boolean).join(', ');
          return applyResult('auth_required', `Agent requires sign-in (${names || 'authentication required'}). Click Reconnect to sign in.`, 'configured');
        }
        throw err;
      }
      const models: ProviderModelInfo[] = [];
      for (const o of (newRes.configOptions || []) as Array<Record<string, unknown>>) {
        if (o.id !== 'model' && o.category !== 'model') continue;
        for (const item of Array.isArray(o.options) ? o.options : []) {
          const io = item as Record<string, unknown>;
          if (typeof io.value === 'string' && io.value) models.push({ id: io.value, label: typeof io.name === 'string' ? io.name : io.value });
          else if (Array.isArray(io.options)) {
            for (const sub of io.options) {
              const so = sub as Record<string, unknown>;
              if (typeof so.value === 'string') models.push({ id: so.value, label: typeof so.name === 'string' ? so.name : so.value });
            }
          }
        }
      }
      const agentName = (proc.initResponse?.agentInfo as { name?: string } | undefined)?.name || record.engineLabel || 'ACP agent';
      return applyResult('ready', `${agentName} connected and verified.`, 'verified', models, models.length ? 'list' : 'engine-managed');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return applyResult('unavailable', `Could not start agent: ${msg.slice(0, 300)}`, 'configured');
    } finally {
      if (proc) await proc.stop().catch(() => undefined);
    }
  }

  async fetchModels(connectionId: string): Promise<{ models: ProviderModelInfo[]; note: string }> {
    const pub = await this.testConnection(connectionId);
    return { models: pub.models, note: pub.statusDetail };
  }

  async openRouterFreeModels(): Promise<{ models: ProviderModelInfo[]; note: string }> {
    try {
      const models = await listOpenRouterFreeModels();
      return {
        models,
        note: `${models.length} live $0-priced models from OpenRouter catalog. Running them still requires an OpenRouter API key and free-tier rate limits apply.`,
      };
    } catch (err) {
      throw new AppError('PROVIDER_NETWORK_ERROR', `Could not fetch OpenRouter live catalog: ${(err as Error).message}`);
    }
  }

  async liveTestConnection(connectionId: string, confirmedCost: boolean): Promise<ProviderConnectionPublic> {
    if (this.disposed) throw new AppError('PROVIDER_DISPOSED', 'Provider manager is closed');
    const record = this.getStored(connectionId);
    if (!record) throw new AppError('NOT_FOUND', 'Connection not found');
    const liveGen = this.nextGeneration(connectionId);
    const liveRev = connectionRevision(record);
    const isLoopback = (() => { try { const u = new URL(record.baseUrl || ''); return u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '::1'; } catch { return false; } })();
    const isLocalFree = record.providerId === 'ollama' || record.providerId === 'lm-studio' || isLoopback;
    if (!isLocalFree && !confirmedCost) {
      throw new AppError('COST_CONFIRMATION_REQUIRED', 'A live model prompt may use provider quota or billable API tokens. Explicit confirmation is required before sending any paid request.');
    }

    if (record.transportKind === 'api' || record.transportKind === 'local') {
      const key = this.decryptKey(record.secretRef);
      const model = record.defaultModel || record.models[0]?.id;
      if (!model) throw new AppError('MODEL_REQUIRED', 'Select a model first to run a live test');
      let out = '';
      const baseUrl = record.baseUrl!;
      const promptMessages = [{ role: 'user' as const, content: 'Reply with OK only.' }];
      if (record.apiStyle === 'ollama') {
        const { streamOllamaChat } = await import('./api-clients.js');
        await streamOllamaChat({ baseUrl, model, messages: promptMessages, onText: (t) => { out += t; }, timeoutMs: 45_000 });
      } else if (record.apiStyle === 'anthropic') {
        await streamAnthropicChat({ baseUrl, apiKey: key || '', model, system: '', messages: promptMessages, onText: (t) => { out += t; } });
      } else if (record.apiStyle === 'gemini') {
        await streamGeminiChat({ baseUrl, apiKey: key || '', model, system: '', messages: promptMessages, onText: (t) => { out += t; } });
      } else {
        await streamOpenAiChat({ baseUrl, apiKey: key, model, messages: promptMessages, onText: (t) => { out += t; }, timeoutMs: 45_000 });
      }
      if (!out.trim()) throw new AppError('PROVIDER_EMPTY_RESPONSE', 'Live test prompt returned empty output');
      if (this.disposed) throw new AppError('PROVIDER_DISPOSED', 'Provider manager is closed');
      const fresh = this.getStored(connectionId);
      if (!fresh) throw new AppError('NOT_FOUND', 'Connection not found');
      if (this.requestGenerations.get(connectionId) !== liveGen || connectionRevision(fresh) !== liveRev) return this.toPublic(fresh);
      const now = nowIso();
      this.saveOne({ ...fresh, status: 'ready', verificationLevel: 'live_tested', lastVerifiedAt: now, lastCheckedAt: now, statusDetail: `Live test passed with model ${model}.`, updatedAt: now });
      this.notifyChanged();
      return this.toPublic(this.getStored(connectionId)!);
    }
    return this.testConnection(connectionId);
  }

  // ---------------------------------------------------------------- Login, Reconnect & session expiry

  // ---------------------------------------------------------------- GapCode isolated runtime homes & API-key bootstrap

  private gapCodeHomeDir(connectionId: string): string {
    const rootDir = path.resolve(this.appDataDir, 'gapcode-homes');
    const target = path.resolve(rootDir, String(connectionId));
    if (!target.startsWith(rootDir + path.sep)) throw new AppError('INVALID_CONNECTION', 'Invalid GapCode connection id');
    return target;
  }

  private ensureGapCodeHome(connectionId: string): string {
    const dir = this.gapCodeHomeDir(connectionId);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(dir, 0o700); } catch { /* best effort */ }
    return dir;
  }

  private runWithStdin(file: string, args: string[], stdinText: string, timeoutMs: number, env: NodeJS.ProcessEnv): Promise<{ code: number | null; stdout: string; stderr: string }> {
    return new Promise((resolve) => {
      let proc;
      try {
        proc = spawn(file, args, { cwd: path.dirname(file), env, stdio: ['pipe', 'pipe', 'pipe'], shell: false, detached: true });
      } catch (e) {
        resolve({ code: 1, stdout: '', stderr: (e as Error).message });
        return;
      }
      let out = '';
      let errOut = '';
      let done = false;
      const finish = (code: number | null) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve({ code, stdout: out.slice(0, 4096), stderr: errOut.slice(0, 4096) });
      };
      const timer = setTimeout(() => {
        try { if (proc.pid) process.kill(-proc.pid, 'SIGKILL'); } catch { try { proc.kill('SIGKILL'); } catch { /* ignore */ } }
        finish(null);
      }, timeoutMs);
      proc.stdout?.on('data', (d: Buffer) => { if (out.length < 8192) out += d.toString('utf8'); });
      proc.stderr?.on('data', (d: Buffer) => { if (errOut.length < 8192) errOut += d.toString('utf8'); });
      proc.on('error', () => finish(1));
      proc.on('close', (code) => finish(code));
      proc.stdin?.on('error', () => undefined);
      proc.stdin?.end(stdinText);
    });
  }

  /**
   * Prepares official GapCode execution environment without ever touching or mutating the user's ~/.gapcode.
   * - gapcode-session: uses the user's existing default home read-only (no GAPCODE_HOME override).
   * - Other methods: uses an isolated Kimia-owned GAPCODE_HOME per connection; API keys are written by the
   *   official `gapcode login --with-api-key` command (key via stdin only, never argv or logs).
   */
  async prepareGapCodeRuntime(record: StoredProviderConnection): Promise<{ extraEnv: Record<string, string>; secrets: string[] }> {
    if (record.adapterKey === 'gapcode-session') {
      return { extraEnv: {}, secrets: [] };
    }
    const home = this.ensureGapCodeHome(record.id);
    const extraEnv: Record<string, string> = { GAPCODE_HOME: home };
    if (record.baseUrl) extraEnv.GAPGPT_API_BASE_URL = record.baseUrl;
    const secrets: string[] = [];
    const key = record.secretRef ? this.decryptKey(record.secretRef) : null;
    if (key) {
      secrets.push(key);
      const appliedRef = this.gapKeyAppliedRef.get(record.id);
      if (appliedRef !== record.secretRef || !fs.existsSync(path.join(home, 'auth.json'))) {
        const res = await this.runWithStdin(record.binaryPath!, ['login', '--with-api-key'], key + '\n', 20_000, minimalChildEnv(extraEnv));
        if (res.code !== 0) {
          throw new AppError('AUTH_REQUIRED', 'GapCode CLI rejected this API key via official login --with-api-key.');
        }
        this.gapKeyAppliedRef.set(record.id, record.secretRef!);
      }
    }
    return { extraEnv, secrets };
  }

  async startLogin(connectionId: string): Promise<{ terminalId: string; flow: { connectionId: string; label: string; instructions: string } }> {
    const record = this.getStored(connectionId);
    if (!record) throw new AppError('NOT_FOUND', 'Provider connection not found');
    const entry = getCatalogEntry(record.providerId);
    const opt = getMethodOptionById(record.providerId, record.methodOptionId, record.method);
    const loginArgs = opt?.loginCommand || [];
    if (!loginArgs.length) {
      throw new AppError('INVALID_METHOD', 'This method uses ACP sign-in or API key entry rather than terminal login.');
    }
    const binary = record.binaryPath;
    if (!binary || !fs.existsSync(binary)) throw new AppError('ENGINE_NOT_FOUND', 'CLI binary not found for login');

    const existingId = this.loginTerminals.get(connectionId);
    if (existingId) {
      const existing = this.terminals.list().find((t) => t.id === existingId && !t.exited);
      if (existing) return { terminalId: existing.id, flow: { connectionId, label: `${entry?.name || record.label} sign-in`, instructions: 'Complete the official sign-in steps shown below.' } };
    }

    const loginCwd = path.join(this.appDataDir, 'provider-logins', connectionId);
    fs.mkdirSync(loginCwd, { recursive: true, mode: 0o700 });
    const ptyPath = this.hooks.getPtyHelperPath ? this.hooks.getPtyHelperPath() : null;
    const usePty = Boolean(ptyPath && fs.existsSync(ptyPath));

    let launchExe = binary;
    let launchArgs = [...loginArgs];
    if (record.cliKind === 'gapcode' && record.methodOptionId !== 'gapcode-session') {
      const isolatedHome = this.ensureGapCodeHome(connectionId);
      launchExe = '/usr/bin/env';
      launchArgs = [`GAPCODE_HOME=${isolatedHome}`, binary, ...loginArgs];
    }

    let termId: string;
    if (usePty) {
      const term = this.terminals.create({
        kind: 'user_terminal',
        cwd: loginCwd,
        allowedRoots: [this.appDataDir],
        ptyHelperPath: ptyPath,
        timeoutMs: 10 * 60_000,
        title: `${entry?.name || record.label} official sign-in`,
      });
      termId = term.id;
      const cmdLine = `${[launchExe, ...launchArgs].map(shellQuote).join(' ')}; exit\n`;
      setTimeout(() => { try { this.terminals.write(termId, cmdLine); } catch { /* ignore */ } }, 300);
    } else {
      const term = this.terminals.create({
        kind: 'login',
        cwd: loginCwd,
        allowedRoots: [this.appDataDir],
        command: launchExe,
        args: launchArgs,
        timeoutMs: 10 * 60_000,
        title: `${entry?.name || record.label} official sign-in`,
      });
      termId = term.id;
    }

    const prevPoll = this.loginPolls.get(connectionId);
    if (prevPoll) clearInterval(prevPoll.timer);
    this.loginTerminals.set(connectionId, termId);
    this.nextGeneration(connectionId);
    this.hooks.emitStream?.({
      kind: 'terminal_output',
      data: {
        terminalId: termId,
        sessionId: termId,
        kind: usePty ? 'user_terminal' : 'login',
        title: `${entry?.name || record.label} official sign-in`,
        data: `Official sign-in started: ${opt?.engineLabel || record.engineLabel}\nCredentials are handled by the official tool and never read by Kimia.\n`,
      },
    });

    const poll = setInterval(() => {
      if (this.disposed || this.loginTerminals.get(connectionId) !== termId) {
        clearInterval(poll);
        if (this.loginPolls.get(connectionId)?.termId === termId) this.loginPolls.delete(connectionId);
        return; // cancelled or superseded terminal -> never retest
      }
      const t = this.terminals.list().find((x) => x.id === termId);
      if (!t || t.exited) {
        clearInterval(poll);
        if (this.loginPolls.get(connectionId)?.termId === termId) this.loginPolls.delete(connectionId);
        if (this.loginTerminals.get(connectionId) === termId) this.loginTerminals.delete(connectionId);
        if (!this.disposed && this.getStored(connectionId)) void this.testConnection(connectionId).catch(() => undefined);
      }
    }, 1000);
    this.loginPolls.set(connectionId, { termId, timer: poll });

    return {
      terminalId: termId,
      flow: {
        connectionId,
        label: `${entry?.name || record.label} sign-in`,
        instructions: 'Complete sign-in in your browser or follow the terminal prompt. Paste any requested code below and press Send.',
      },
    };
  }

  async cancelLogin(connectionId: string): Promise<{ ok: boolean }> {
    this.stopLoginPollAndState(connectionId, true);
    return { ok: true };
  }

  async reconnectConnection(connectionId: string): Promise<{ mode: 'login' | 'verified' | 'acp-auth'; terminalId?: string; flow?: { connectionId: string; label: string; instructions: string }; connection?: ProviderConnectionPublic; detail?: string }> {
    const record = this.getStored(connectionId);
    if (!record) throw new AppError('NOT_FOUND', 'Connection not found');
    const opt = getMethodOptionById(record.providerId, record.methodOptionId, record.method);
    const hasLoginCmd = (opt?.loginCommand?.length ?? 0) > 0;
    if (record.transportKind === 'cli' || hasLoginCmd) {
      const r = await this.startLogin(connectionId);
      return { mode: 'login', terminalId: r.terminalId, flow: r.flow };
    }
    if (record.transportKind === 'acp' && !record.secretRef) {
      return this.authenticateAcp(connectionId).then((r) => ({ mode: 'acp-auth' as const, detail: r.detail, connection: this.getStored(connectionId) ? this.toPublic(this.getStored(connectionId)!) : undefined }));
    }
    const c = await this.testConnection(connectionId);
    return { mode: 'verified', connection: c };
  }

  async authenticateAcp(connectionId: string, methodId?: string): Promise<{ ok: boolean; detail: string; methodId: string | null }> {
    const record = this.getStored(connectionId);
    if (!record || record.transportKind !== 'acp') throw new AppError('INVALID_METHOD', 'Connection is not an ACP provider');
    const tmpCwd = path.join(this.appDataDir, 'provider-check');
    fs.mkdirSync(tmpCwd, { recursive: true, mode: 0o700 });
    const extraEnv: Record<string, string> = {};
    if (record.secretRef) {
      const k = this.decryptKey(record.secretRef);
      if (k) extraEnv[record.envKeyName || 'GEMINI_API_KEY'] = k;
    }
    let proc: AcpProcess | null = null;
    try {
      proc = await AcpProcess.start({
        binaryPath: record.binaryPath!,
        args: record.acpArgs?.length ? record.acpArgs : ['acp'],
        cwd: tmpCwd,
        extraEnv,
        fsCapable: false,
        terminalCapable: false,
        timeoutMs: 25_000,
        hooks: { onSessionUpdate: () => undefined, onPermissionRequest: () => undefined, onProcessExit: () => undefined },
      });
      const methods = (proc.initResponse?.authMethods || []) as Array<{ id: string; name?: string }>;
      if (!methods.length) {
        try {
          await proc.conn.newSession({ cwd: tmpCwd, mcpServers: [] });
          await proc.stop(); proc = null;
          const tested = await this.testConnection(connectionId);
          return { ok: tested.status === 'ready' || tested.status === 'connected', detail: tested.statusDetail, methodId: null };
        } catch (e) {
          return { ok: false, detail: `Agent did not advertise ACP auth methods and session open failed: ${(e as Error).message}`, methodId: null };
        }
      }
      const chosen = methodId ? methods.find((m) => m.id === methodId) : (methods.find((m) => /oauth|personal|google|browser/i.test(m.id)) || methods[0]);
      if (!chosen) return { ok: false, detail: `Authentication method '${methodId}' is not offered by agent`, methodId: null };
      await proc.withTimeout(proc.conn.authenticate({ methodId: chosen.id }), 180_000, 'ACP authenticate');
      await proc.stop(); proc = null;
      const tested = await this.testConnection(connectionId);
      return { ok: tested.status === 'ready' || tested.status === 'connected', detail: tested.statusDetail, methodId: chosen.id };
    } catch (err) {
      return { ok: false, detail: `ACP sign-in failed or was cancelled: ${(err as Error).message}`, methodId: null };
    } finally {
      if (proc) await proc.stop().catch(() => undefined);
    }
  }

  // ---------------------------------------------------------------- Per-agent assignments & context transfer policy

  private readAssignmentsMap(): Record<string, AgentEngineAssignment> {
    return this.store.getKv<Record<string, AgentEngineAssignment>>(ASSIGNMENTS_KV_KEY, {}) || {};
  }

  private writeAssignmentsMap(map: Record<string, AgentEngineAssignment>): void {
    this.store.setKv(ASSIGNMENTS_KV_KEY, map);
  }

  private normalizeAssignment(agentId: string, raw?: Partial<AgentEngineAssignment>): AgentEngineAssignment {
    if (raw && typeof raw.connectionId === 'string' && (raw.connectionId === DEFAULT_KIMI_CONNECTION_ID || this.getStored(raw.connectionId))) {
      const connectionId = raw.connectionId;
      return {
        agentId,
        connectionId,
        model: raw.model ?? null,
        contextMode: raw.contextMode === 'with-history' ? 'with-history' : 'fresh',
        contextApprovedForConnectionId: raw.contextApprovedForConnectionId ?? (connectionId === DEFAULT_KIMI_CONNECTION_ID ? connectionId : null),
        contextSinceIso: raw.contextSinceIso ?? null,
        contextGeneration: typeof raw.contextGeneration === 'number' && Number.isFinite(raw.contextGeneration) && raw.contextGeneration >= 0 ? Math.floor(raw.contextGeneration) : 0,
      };
    }
    return { agentId, connectionId: DEFAULT_KIMI_CONNECTION_ID, model: null, contextMode: 'fresh', contextApprovedForConnectionId: DEFAULT_KIMI_CONNECTION_ID, contextSinceIso: null, contextGeneration: 0 };
  }

  getAgentAssignment(agentId: string): AgentEngineAssignment {
    const map = this.readAssignmentsMap();
    return this.normalizeAssignment(agentId, map[agentId]);
  }

  setAgentAssignment(
    agentId: string,
    connectionId: string,
    model?: string | null,
    opts?: { contextConfirmed?: boolean; contextMode?: ContextMode },
  ): AgentEngineAssignment {
    const agent = this.store.getAgent(agentId);
    if (!agent) throw new AppError('NOT_FOUND', 'Agent not found');
    const prev = this.getAgentAssignment(agentId);
    const changingConnection = prev.connectionId !== connectionId;

    if (connectionId !== DEFAULT_KIMI_CONNECTION_ID) {
      const rec = this.getStored(connectionId);
      if (!rec) throw new AppError('NOT_FOUND', 'Provider connection not found');
      if (!['ready', 'connected'].includes(rec.status)) {
        throw new AppError('AUTH_REQUIRED', `Connection '${rec.label}' is not connected yet (status: ${rec.status}). Connect and verify it in Settings → Providers first.`);
      }
    }

    if (changingConnection && !opts?.contextConfirmed) {
      throw new AppError('CONTEXT_CONFIRMATION_REQUIRED', 'Confirm switching engine/account and whether to transfer prior conversation context before changing this agent.');
    }

    const cleanModel = model?.trim() || null;
    const map = this.readAssignmentsMap();
    const next: AgentEngineAssignment = {
      agentId,
      connectionId,
      model: cleanModel,
      contextMode: changingConnection ? (opts?.contextMode === 'with-history' ? 'with-history' : 'fresh') : prev.contextMode,
      contextApprovedForConnectionId: changingConnection ? connectionId : (prev.contextApprovedForConnectionId || connectionId),
      contextSinceIso: changingConnection ? nowIso() : (prev.contextSinceIso ?? null),
      contextGeneration: changingConnection ? (prev.contextGeneration ?? 0) + 1 : (prev.contextGeneration ?? 0),
    };
    // Always preserve contextSinceIso/contextGeneration when switching back to built-in Kimi so the context-transfer boundary is never lost.
    if (connectionId === DEFAULT_KIMI_CONNECTION_ID && !cleanModel && next.contextMode === 'fresh' && !next.contextSinceIso && !next.contextGeneration) delete map[agentId];
    else map[agentId] = next;
    this.writeAssignmentsMap(map);

    if (changingConnection) this.clearExternalSessionsForAgent(agentId);
    this.notifyChanged();
    return this.getAgentAssignment(agentId);
  }

  listAgentAssignments(projectId?: string): AgentEngineAssignment[] {
    const map = this.readAssignmentsMap();
    const out: AgentEngineAssignment[] = [];
    for (const agentId of Object.keys(map)) {
      if (projectId) {
        const ag = this.store.getAgent(agentId);
        if (!ag || ag.projectId !== projectId) continue;
      }
      out.push(this.getAgentAssignment(agentId));
    }
    return out;
  }

  getContextPolicyForAgent(conversationId: string, agentId: string, connectionId: string): { includeHistory: boolean; externalSessionId: string | null; contextSinceIso: string | null; contextGeneration: number } {
    const a = this.getAgentAssignment(agentId);
    const includeHistory = a.connectionId === connectionId && a.contextApprovedForConnectionId === connectionId && a.contextMode === 'with-history';
    const map = this.store.getKv<Record<string, string>>(EXTERNAL_SESSIONS_KV_KEY, {}) || {};
    const externalSessionId = map[`${conversationId}:${agentId}:${connectionId}`] || null;
    return { includeHistory, externalSessionId, contextSinceIso: a.contextSinceIso ?? null, contextGeneration: a.contextGeneration ?? 0 };
  }

  getBuiltinSessionGeneration(conversationId: string, agentId: string): { externalSessionId: string; generation: number; connectionId: string } | null {
    const map = this.store.getKv<Record<string, { externalSessionId: string; generation: number; connectionId: string }>>(BUILTIN_SESSION_GEN_KV_KEY, {}) || {};
    return map[`${conversationId}:${agentId}`] || null;
  }

  recordBuiltinSessionGeneration(conversationId: string, agentId: string, externalSessionId: string | null | undefined, generation: number): void {
    if (!externalSessionId) return;
    const map = this.store.getKv<Record<string, { externalSessionId: string; generation: number; connectionId: string }>>(BUILTIN_SESSION_GEN_KV_KEY, {}) || {};
    map[`${conversationId}:${agentId}`] = { externalSessionId, generation, connectionId: DEFAULT_KIMI_CONNECTION_ID };
    this.store.setKv(BUILTIN_SESSION_GEN_KV_KEY, map);
  }

  saveExternalSessionId(conversationId: string, agentId: string, connectionId: string, sessionId: string | null | undefined): void {
    if (!sessionId) return;
    const map = this.store.getKv<Record<string, string>>(EXTERNAL_SESSIONS_KV_KEY, {}) || {};
    map[`${conversationId}:${agentId}:${connectionId}`] = sessionId;
    this.store.setKv(EXTERNAL_SESSIONS_KV_KEY, map);
  }

  clearExternalSessionsForAgent(agentId: string): void {
    const map = this.store.getKv<Record<string, string>>(EXTERNAL_SESSIONS_KV_KEY, {}) || {};
    for (const k of Object.keys(map)) if (k.includes(`:${agentId}:`)) delete map[k];
    this.store.setKv(EXTERNAL_SESSIONS_KV_KEY, map);
    const bmap = this.store.getKv<Record<string, { externalSessionId: string; generation: number; connectionId: string }>>(BUILTIN_SESSION_GEN_KV_KEY, {}) || {};
    let bChanged = false;
    for (const k of Object.keys(bmap)) {
      if (k.endsWith(`:${agentId}`)) {
        delete bmap[k];
        bChanged = true;
      }
    }
    if (bChanged) this.store.setKv(BUILTIN_SESSION_GEN_KV_KEY, bmap);
  }

  private clearAllExternalSessionsForConnection(connectionId: string): void {
    const map = this.store.getKv<Record<string, string>>(EXTERNAL_SESSIONS_KV_KEY, {}) || {};
    for (const k of Object.keys(map)) if (k.endsWith(`:${connectionId}`)) delete map[k];
    this.store.setKv(EXTERNAL_SESSIONS_KV_KEY, map);
  }

  markConnectionTurnResult(connectionId: string, ok: boolean, errorMessage?: string): void {
    if (connectionId === DEFAULT_KIMI_CONNECTION_ID) return;
    const record = this.getStored(connectionId);
    if (!record) return;
    const now = nowIso();
    if (ok) {
      this.saveOne({ ...record, status: 'ready', verificationLevel: 'live_tested', lastVerifiedAt: now, lastCheckedAt: now, updatedAt: now });
    } else {
      const msg = errorMessage || '';
      if (isTokenExpiredMessage(msg)) {
        this.saveOne({ ...record, status: 'connection_expired', statusDetail: 'Session or API token expired. Reconnect to authenticate again.', verificationLevel: 'configured', lastCheckedAt: now, updatedAt: now });
      } else if (/auth|api key|unauthorized|401/i.test(msg)) {
        this.saveOne({ ...record, status: 'auth_required', statusDetail: msg.slice(0, 400), lastCheckedAt: now, updatedAt: now });
      }
    }
    this.notifyChanged();
  }

  markModelToolsUnsupported(connectionId: string, modelId: string): void {
    const record = this.getStored(connectionId);
    if (!record) return;
    const models = record.models.map((m) => (m.id === modelId ? { ...m, supportsTools: false } : m));
    if (!models.some((m) => m.id === modelId)) models.push({ id: modelId, supportsTools: false });
    const next: StoredProviderConnection = { ...record, models, updatedAt: nowIso() };
    const opt = getMethodOptionById(record.providerId, record.methodOptionId, record.method);
    next.capabilities = computeCapabilitiesFor(opt || { supportsToolLoop: next.capabilities.toolCalling, defaultAgentLevel: next.capabilities.agentLevel, defaultModelSelection: next.capabilities.modelSelection }, next);
    this.saveOne(next);
    this.notifyChanged();
  }

  getAppDataDirForToolBoundary(): string {
    return this.appDataDir;
  }

  getStoredInternal(connectionId: string): StoredProviderConnection | null {
    return this.getStored(connectionId);
  }

  getDecryptedKeyForExecution(secretRef: string | null): string | null {
    return this.decryptKey(secretRef);
  }

  getMcpServersForExternalAgent(projectId: string): McpServer[] {
    const defs = this.store.listMcpServers(projectId).filter((m) => m.enabled && m.trusted);
    const resolved = defs.map((d) => ({ ...d, transport: resolveMcpTransportSecrets(d.transport, this.store, this.cipher) }));
    return mcpDefsToAcp(resolved);
  }

  async runDiscovery(opts?: DiscoveryScanOptions): Promise<import('@kimi-bot/protocol').DetectedTool[]> {
    const tools = await scanLocalAiTools(opts);
    const conns = this.listConnections();
    return tools.map((t) => {
      const linked = conns.find((c) => !c.isBuiltin && c.providerId === t.providerId && (t.kind !== 'cli' || c.binaryPath === t.path));
      return { ...t, linkedConnectionId: linked?.id ?? null };
    });
  }
}

function freshVerification(record: Pick<StoredProviderConnection, 'verificationLevel'>): VerificationLevel {
  return record.verificationLevel || 'configured';
}

function shellQuote(arg: string): string {
  if (/^[A-Za-z0-9_\/.\-=]+$/.test(arg)) return arg;
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

function storeTransaction(store: RepositoryStore, fn: () => void): void {
  store.db.tx(fn);
}
