import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import {
  AppError,
  MCP_SECRET_MASK,
  DEFAULT_KIMI_CONNECTION_ID,
  type AgentEngineAssignment,
  type ApiStyle,
  type CliKind,
  type EngineStatus,
  type ProviderCatalogEntry,
  type ProviderConnectionPublic,
  type ProviderConnectionState,
  type ProviderMethod,
  type ProviderModelInfo,
  type ProviderTransportKind,
} from '@kimi-bot/protocol';
import { newId, nowIso, type RepositoryStore } from '@kimi-bot/storage';
import type { TerminalManager } from '@kimi-bot/tools';
import { AcpProcess, minimalChildEnv } from '@kimi-bot/kimi-adapter';
import type { SecretCipher } from '../secrets.js';
import { UNIVERSAL_PROVIDER_CATALOG, getCatalogEntry, getMethodOption } from './catalog.js';
import {
  checkOllamaVersion,
  listAnthropicModels,
  listGeminiModels,
  listOllamaModels,
  listOpenAiModels,
  listOpenRouterFreeModels,
  validateProviderBaseUrl,
} from './api-clients.js';
import { defaultCliSearchDirs, findBundledOpenCodeCli, resolveCliOnDisk, scanLocalAiTools, type DiscoveryScanOptions } from './discovery.js';

const execFileAsync = promisify(execFile);

export const CONNECTIONS_KV_KEY = 'universalProviders.connections.v1';
export const ASSIGNMENTS_KV_KEY = 'universalProviders.assignments.v1';

export interface StoredProviderConnection {
  id: string;
  providerId: string;
  label: string;
  method: ProviderMethod;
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
  status: ProviderConnectionState;
  statusDetail: string;
  createdAt: string;
  updatedAt: string;
  lastCheckedAt: string | null;
}

export interface CreateProviderConnectionInput {
  providerId: string;
  method: ProviderMethod;
  label?: string;
  baseUrl?: string;
  binaryPath?: string;
  apiKey?: string;
  defaultModel?: string;
  customModelsText?: string;
}

export interface UpdateProviderConnectionPatch {
  label?: string;
  baseUrl?: string;
  binaryPath?: string;
  apiKey?: string;
  defaultModel?: string | null;
  customModelsText?: string;
}

export interface ProviderManagerHooks {
  onConnectionsChanged?: () => void;
  onExternalSessionsCloseForConnection?: (connectionId: string) => void;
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

function pickDefaultModel(providerId: string, models: ProviderModelInfo[]): string | null {
  if (!models.length) return null;
  const findMatch = (re: RegExp) => models.find((m) => re.test(m.id))?.id;
  if (providerId.includes('openai')) return findMatch(/gpt-4o-mini|gpt-4\.1-mini|^gpt-5/i) || models[0].id;
  if (providerId.includes('anthropic') || providerId.includes('claude')) return findMatch(/claude-sonnet/i) || models[0].id;
  if (providerId.includes('gemini')) return findMatch(/gemini.*flash/i) || models[0].id;
  if (providerId === 'openrouter') return findMatch(/deepseek|llama|qwen/i) || models[0].id;
  return models[0].id;
}

export class UniversalProviderManager {
  private loginTerminals = new Map<string, string>(); // connectionId -> terminalId

  constructor(
    private store: RepositoryStore,
    private appDataDir: string,
    private cipher: SecretCipher | undefined,
    private terminals: TerminalManager,
    private hooks: ProviderManagerHooks & {
      getBuiltinKimiStatus: () => EngineStatus;
      getPtyHelperPath?: () => string | null;
      emitStream?: (ev: { kind: 'run_event' | 'terminal_output'; data: unknown }) => void;
    },
  ) {}

  catalog(): ProviderCatalogEntry[] {
    return UNIVERSAL_PROVIDER_CATALOG;
  }

  private readStored(): StoredProviderConnection[] {
    const raw = this.store.getKv<StoredProviderConnection[]>(CONNECTIONS_KV_KEY, []);
    return Array.isArray(raw) ? raw : [];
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
    let status: ProviderConnectionState = 'available';
    let detail = 'Kimi Code CLI not detected yet. Install official Kimi Code or configure binary in the Kimi Code card below.';
    if (st.detected && st.authState === 'authenticated') {
      status = 'ready';
      detail = `Kimi Code CLI ${st.version || ''} connected and authenticated via official ACP.`.trim();
    } else if (st.detected && st.authState === 'auth_required') {
      status = 'auth_required';
      detail = `Kimi Code CLI detected (${st.version || ''}) but sign-in is required.`.trim();
    } else if (st.detected) {
      status = 'connected';
      detail = `Kimi Code CLI detected (${st.version || 'unknown version'}) at ${st.path || 'PATH'}.`;
    }
    return {
      id: DEFAULT_KIMI_CONNECTION_ID,
      providerId: 'kimi-code',
      label: 'Kimi Code (Built-in ACP)',
      method: 'builtin-kimi',
      transportKind: 'builtin-kimi',
      baseUrl: null,
      binaryPath: st.path || null,
      acpArgs: ['acp'],
      envKeyName: null,
      hasSecret: false,
      defaultModel: st.availableModels?.[0]?.value ?? null,
      customModelsText: '',
      models,
      status,
      statusDetail: detail,
      isBuiltin: true,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: nowIso(),
      lastCheckedAt: nowIso(),
    };
  }

  private toPublic(r: StoredProviderConnection): ProviderConnectionPublic {
    const out: ProviderConnectionPublic = {
      id: r.id,
      providerId: r.providerId,
      label: r.label,
      method: r.method,
      transportKind: r.transportKind,
      baseUrl: r.baseUrl,
      binaryPath: r.binaryPath,
      acpArgs: r.acpArgs || [],
      envKeyName: r.envKeyName ?? null,
      hasSecret: Boolean(r.secretRef),
      defaultModel: r.defaultModel ?? null,
      customModelsText: r.customModelsText || '',
      models: r.models || [],
      status: r.status,
      statusDetail: r.statusDetail,
      isBuiltin: false,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      lastCheckedAt: r.lastCheckedAt,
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

  private resolveBinaryPath(method: ProviderMethod, providerId: string, explicit?: string): string | null {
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
    const catalogMethod = UNIVERSAL_PROVIDER_CATALOG.find((e) => e.id === providerId)?.methods.find((m) => m.method === method);
    const candidates = catalogMethod?.binaryCandidates?.length ? catalogMethod.binaryCandidates : (catalogMethod?.binaryName ? [catalogMethod.binaryName] : []);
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
    const entry = getCatalogEntry(input.providerId);
    if (!entry) throw new AppError('INVALID_PROVIDER', `Unknown provider '${input.providerId}'`);
    const opt = entry.methods.find((m) => m.method === input.method);
    if (!opt) throw new AppError('INVALID_METHOD', `Connection method '${input.method}' is not supported for ${entry.name}`);

    if (opt.method === 'builtin-kimi' || opt.transportKind === 'builtin-kimi') {
      return this.builtinPublic();
    }

    const transportKind = opt.transportKind;
    const baseUrlRaw = input.baseUrl !== undefined ? input.baseUrl.trim() : (opt.defaultBaseUrl || '');
    let baseUrl: string | null = null;
    if (transportKind === 'api' || transportKind === 'local') {
      if (!baseUrlRaw) throw new AppError('INVALID_BASE_URL', 'Base URL is required for this connection method');
      baseUrl = validateProviderBaseUrl(baseUrlRaw);
    }

    let binaryPath: string | null = null;
    if (transportKind === 'cli' || transportKind === 'acp') {
      binaryPath = this.resolveBinaryPath(input.method, input.providerId, input.binaryPath);
      if (!binaryPath) {
        throw new AppError('ENGINE_NOT_FOUND', `Official binary for ${entry.name} was not found in PATH. Install the official CLI or specify its absolute path in Base/Binary path.`);
      }
    }

    let secretRef: string | null = null;
    const apiKey = input.apiKey?.trim() || '';
    if (opt.requiresKey && !apiKey) {
      throw new AppError('API_KEY_REQUIRED', `API key is required for ${opt.label}`);
    }
    if (apiKey) secretRef = this.encryptKey(apiKey);

    const now = nowIso();
    const record: StoredProviderConnection = {
      id: newId(),
      providerId: entry.id,
      label: (input.label || '').trim() || `${entry.name} — ${opt.label.replace(/\s*\(.*\)\s*$/, '').slice(0, 50)}`,
      method: opt.method,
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
      status: 'installed',
      statusDetail: 'Connection created; running initial verification…',
      createdAt: now,
      updatedAt: now,
      lastCheckedAt: null,
    };

    this.saveOne(record);
    try {
      await this.testConnection(record.id);
    } catch {
      // testConnection already records truthful error status on the record.
    }
    return this.toPublic(this.getStored(record.id)!);
  }

  async updateConnection(connectionId: string, patch: UpdateProviderConnectionPatch): Promise<ProviderConnectionPublic> {
    const current = this.getStored(connectionId);
    if (!current) throw new AppError('NOT_FOUND', 'Provider connection not found (or built-in engine cannot be edited here)');

    let nextSecretRef = current.secretRef;
    let rotatedOldRef: string | null = null;
    if (patch.apiKey !== undefined && patch.apiKey !== MCP_SECRET_MASK) {
      const trimmed = patch.apiKey.trim();
      if (!trimmed) {
        if (nextSecretRef) rotatedOldRef = nextSecretRef;
        nextSecretRef = null;
      } else if (nextSecretRef) {
        // Reuse existing ref if identical secret (avoid churn).
        const oldPlain = this.decryptKey(nextSecretRef);
        if (oldPlain !== trimmed) {
          const fresh = this.encryptKey(trimmed);
          rotatedOldRef = nextSecretRef;
          nextSecretRef = fresh;
        }
      } else {
        nextSecretRef = this.encryptKey(trimmed);
      }
    }

    const nextBaseUrl = patch.baseUrl !== undefined
      ? (current.transportKind === 'api' || current.transportKind === 'local' ? validateProviderBaseUrl(patch.baseUrl) : (patch.baseUrl.trim() || null))
      : current.baseUrl;
    let nextBinary = current.binaryPath;
    if (patch.binaryPath !== undefined && patch.binaryPath.trim()) {
      nextBinary = this.resolveBinaryPath(current.method, current.providerId, patch.binaryPath);
    }

    const updated: StoredProviderConnection = {
      ...current,
      label: patch.label !== undefined ? (patch.label.trim() || current.label) : current.label,
      baseUrl: nextBaseUrl,
      binaryPath: nextBinary,
      secretRef: nextSecretRef,
      defaultModel: patch.defaultModel !== undefined ? (patch.defaultModel?.trim() || null) : current.defaultModel,
      customModelsText: patch.customModelsText !== undefined ? patch.customModelsText : current.customModelsText,
      models: customModelsToList(patch.customModelsText !== undefined ? patch.customModelsText : current.customModelsText).length
        ? mergeModels(current.models.filter((m) => m.pricingNote !== 'Custom configured model ID'), patch.customModelsText !== undefined ? patch.customModelsText : current.customModelsText)
        : current.models,
      updatedAt: nowIso(),
    };

    storeTransaction(this.store, () => {
      this.saveOne(updated);
      if (rotatedOldRef) this.store.deleteSecretBlob(rotatedOldRef);
    });

    this.hooks.onExternalSessionsCloseForConnection?.(connectionId);
    try { await this.testConnection(connectionId); } catch { /* status recorded */ }
    return this.toPublic(this.getStored(connectionId)!);
  }

  async deleteConnection(connectionId: string, confirmed: boolean): Promise<{ ok: boolean }> {
    if (!confirmed) throw new AppError('CONFIRMATION_REQUIRED', 'Explicit confirmation is required to delete a provider connection');
    const current = this.getStored(connectionId);
    if (!current) return { ok: true };
    storeTransaction(this.store, () => {
      this.writeStored(this.readStored().filter((c) => c.id !== connectionId));
      if (current.secretRef) this.store.deleteSecretBlob(current.secretRef);
    });
    // Remap agents assigned to deleted connection back to default Kimi so work is not orphaned.
    const map = this.readAssignmentsMap();
    let changed = false;
    for (const [agentId, a] of Object.entries(map)) {
      if (a.connectionId === connectionId) {
        map[agentId] = { agentId, connectionId: DEFAULT_KIMI_CONNECTION_ID, model: null };
        changed = true;
      }
    }
    if (changed) this.writeAssignmentsMap(map);
    this.hooks.onExternalSessionsCloseForConnection?.(connectionId);
    this.notifyChanged();
    return { ok: true };
  }

  private notifyChanged(): void {
    try {
      this.hooks.onConnectionsChanged?.();
      this.hooks.emitStream?.({ kind: 'run_event', data: { type: 'providers_changed' } });
    } catch { /* ignore listener errors */ }
  }

  // ---------------------------------------------------------------- Test & model discovery

  async testConnection(connectionId: string): Promise<ProviderConnectionPublic> {
    if (connectionId === DEFAULT_KIMI_CONNECTION_ID) return this.builtinPublic();
    const record = this.getStored(connectionId);
    if (!record) throw new AppError('NOT_FOUND', 'Provider connection not found');
    const opt = getMethodOption(record.providerId, record.method);
    const secrets: string[] = [];

    const applyResult = (status: ProviderConnectionState, statusDetail: string, models?: ProviderModelInfo[]) => {
      const fresh = this.getStored(connectionId)!;
      const nextModels = models !== undefined
        ? mergeModels(models, fresh.customModelsText)
        : mergeModels(fresh.models, fresh.customModelsText);
      const next: StoredProviderConnection = {
        ...fresh,
        status,
        statusDetail: statusDetail.slice(0, 600),
        models: nextModels,
        defaultModel: fresh.defaultModel && nextModels.some((m) => m.id === fresh.defaultModel) ? fresh.defaultModel : (fresh.defaultModel || pickDefaultModel(fresh.providerId, nextModels)),
        lastCheckedAt: nowIso(),
        updatedAt: nowIso(),
      };
      this.saveOne(next);
      this.notifyChanged();
      return this.toPublic(next);
    };

    try {
      const key = this.decryptKey(record.secretRef);
      if (key) secrets.push(key);

      if (record.transportKind === 'api' || record.transportKind === 'local') {
        const baseUrl = record.baseUrl!;
        if (record.apiStyle === 'ollama') {
          const ver = await checkOllamaVersion(baseUrl);
          if (!ver) {
            return applyResult('available', `Ollama server is not responding at ${baseUrl}. Start Ollama and click Test.`);
          }
          const models = await listOllamaModels(baseUrl);
          return applyResult('ready', `Connected to Ollama v${ver} at ${baseUrl} — ${models.length} local model(s) installed. No account required.`, models);
        }
        if (record.apiStyle === 'anthropic') {
          if (!key) return applyResult('auth_required', 'Anthropic API key is missing. Add your API key in Edit.');
          const models = await listAnthropicModels(baseUrl, key);
          return applyResult('ready', `Anthropic Messages API key verified — ${models.length} models available. Billed per token.`, models);
        }
        if (record.apiStyle === 'gemini') {
          if (!key) return applyResult('auth_required', 'Gemini API key is missing. Add your API key in Edit.');
          const models = await listGeminiModels(baseUrl, key);
          return applyResult('ready', `Gemini API key verified — ${models.length} generation models available.`, models);
        }
        // OpenAI-compatible (including custom-openai and LM Studio local)
        const models = await listOpenAiModels(baseUrl, key);
        const freeCount = models.filter((m) => m.free === true).length;
        const freeNote = record.providerId === 'openrouter' ? ` (${freeCount} $0 free-tier models listed by OpenRouter pricing)` : '';
        return applyResult('ready', `Endpoint verified at ${baseUrl} — ${models.length} models listed${freeNote}.`, models);
      }

      if (record.transportKind === 'cli') {
        const binary = record.binaryPath;
        if (!binary || !fs.existsSync(binary)) return applyResult('installed', 'CLI binary is not present at configured path. Update Binary path in Edit.');
        const cliKind = record.cliKind;
        const extraEnv: Record<string, string> = {};
        if (key) extraEnv[record.envKeyName || (cliKind === 'cursor' ? 'CURSOR_API_KEY' : cliKind === 'claude' ? 'ANTHROPIC_API_KEY' : 'OPENAI_API_KEY')] = key;
        const dirs = defaultCliSearchDirs();
        const env = minimalChildEnv({ ...extraEnv, PATH: [...new Set([path.dirname(binary), ...dirs])].join(':') });

        if (opt?.statusCommand?.length) {
          const args = opt.statusCommand;
          let out = '';
          try {
            const r = await execFileAsync(binary, args, { timeout: 8000, maxBuffer: 256 * 1024, env });
            out = String(r.stdout || '') + '\n' + String(r.stderr || '');
          } catch (err) {
            const e = err as { stdout?: string; stderr?: string; code?: number };
            out = String(e.stdout || '') + '\n' + String(e.stderr || '');
            if (key && cliKind === 'cursor') {
              return applyResult('ready', 'Cursor API key configured for Cursor Agent CLI (status command skipped key). Verify with a test message.');
            }
            if (cliKind === 'codex' || cliKind === 'claude' || cliKind === 'cursor') {
              return applyResult('auth_required', `${cliKind} CLI is not authenticated (${(opt.statusCommand || []).join(' ')} failed). Click Sign in to complete official OAuth.`);
            }
          }
          if (cliKind === 'codex') {
            if (/not logged in/i.test(out)) return applyResult('auth_required', 'Codex reports not logged in. Use Sign in with ChatGPT account.');
            if (/logged in/i.test(out)) return applyResult('ready', `Codex authorized session ready (${out.toLowerCase().includes('chatgpt') ? 'ChatGPT account' : 'API credentials'}).`);
          } else if (cliKind === 'claude') {
            try {
              const j = JSON.parse(out.trim().split('\n')[0] || '{}') as { loggedIn?: boolean };
              if (typeof j.loggedIn === 'boolean') {
                if (j.loggedIn || key) return applyResult('ready', `Claude Code session ready (loggedIn=${j.loggedIn}${key ? ', API key provided' : ''}).`);
                return applyResult('auth_required', 'Claude Code reports loggedIn=false. Click Sign in to run `claude auth login`.');
              }
            } catch { /* fall through */ }
            if (key) return applyResult('ready', 'Claude CLI present with API key configured.');
            return applyResult('auth_required', 'Could not verify Claude login; click Test again or Sign in.');
          } else if (cliKind === 'cursor') {
            if (/not logged in|logged out|unauthenticated/i.test(out) && !key) return applyResult('auth_required', 'Cursor Agent is not signed in. Click Sign in or supply a Cursor API key.');
            return applyResult('ready', 'Cursor Agent session active. Headless runs use read-only Q&A mode by default.');
          }
        }
        const models = this.staticModelsForCli(record.providerId);
        return applyResult('ready', `${cliKind || 'CLI'} connection configured at ${binary}.`, models.length ? models : undefined);
      }

      if (record.transportKind === 'acp') {
        return await this.testAcpConnection(record, applyResult);
      }
    } catch (err) {
      const code = (err as { code?: string }).code;
      const msg = err instanceof Error ? err.message : String(err);
      if (code === 'AUTH_REQUIRED') return applyResult('auth_required', msg);
      if (code === 'RATE_LIMITED') return applyResult('connected', `Credentials accepted, but provider rate-limited the model list request: ${msg}`);
      return applyResult('installed', msg);
    }

    return applyResult('installed', 'Connection saved. Click Test to verify connectivity.');
  }

  private staticModelsForCli(providerId: string): ProviderModelInfo[] {
    if (providerId === 'anthropic-claude') {
      return [
        { id: 'sonnet', label: 'Claude Sonnet (default alias)', pricingNote: 'Claude Code model alias; billed per plan/API rules' },
        { id: 'opus', label: 'Claude Opus (default alias)', pricingNote: 'Claude Code model alias; billed per plan/API rules' },
        { id: 'haiku', label: 'Claude Haiku (default alias)', pricingNote: 'Claude Code model alias; billed per plan/API rules' },
      ];
    }
    return [];
  }

  private async testAcpConnection(
    record: StoredProviderConnection,
    applyResult: (s: ProviderConnectionState, detail: string, models?: ProviderModelInfo[]) => ProviderConnectionPublic,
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
        hooks: {
          onSessionUpdate: () => undefined,
          onPermissionRequest: () => undefined,
          onProcessExit: () => undefined,
        },
      });
      let newRes;
      try {
        newRes = await proc.conn.newSession({ cwd: tmpCwd, mcpServers: [] });
      } catch (err) {
        const code = (err as { code?: number }).code;
        if (code === -32000) {
          const methods = (proc.initResponse?.authMethods || []) as Array<{ id?: string; name?: string }>;
          const names = methods.map((m) => m.name || m.id).filter(Boolean).join(', ');
          return applyResult('auth_required', `Agent requires authentication (${names || 'sign-in required'}). Click Sign in to authenticate via official flow.`);
        }
        throw err;
      }
      // Extract real model options from ACP session configOptions if exposed.
      const models: ProviderModelInfo[] = [];
      const opts = (newRes.configOptions || []) as Array<Record<string, unknown>>;
      for (const o of opts) {
        if (o.id !== 'model' && o.category !== 'model') continue;
        const rawOpts = Array.isArray(o.options) ? o.options : [];
        for (const item of rawOpts) {
          const io = item as Record<string, unknown>;
          if (typeof io.value === 'string' && io.value) models.push({ id: io.value, label: typeof io.name === 'string' ? io.name : io.value, pricingNote: 'Model offered by ACP session' });
          else if (Array.isArray(io.group)) {
            for (const sub of io.group) {
              const so = sub as Record<string, unknown>;
              if (typeof so.value === 'string') models.push({ id: so.value, label: typeof so.name === 'string' ? so.name : so.value });
            }
          }
        }
      }
      const agentName = (proc.initResponse?.agentInfo as { title?: string; name?: string } | undefined)?.title
        || (proc.initResponse?.agentInfo as { name?: string } | undefined)?.name
        || 'ACP agent';
      return applyResult('ready', `${agentName} ACP handshake verified. ${models.length ? `${models.length} models offered.` : 'Models managed by agent default.'}`, models);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return applyResult('installed', `ACP connection check failed: ${msg.slice(0, 400)}`);
    } finally {
      if (proc) await proc.stop().catch(() => undefined);
    }
  }

  async fetchModels(connectionId: string): Promise<{ models: ProviderModelInfo[]; note: string }> {
    const record = this.getStored(connectionId);
    if (!record) throw new AppError('NOT_FOUND', 'Provider connection not found');
    const pub = await this.testConnection(connectionId);
    return { models: pub.models, note: pub.statusDetail };
  }

  async openRouterFreeModels(): Promise<{ models: ProviderModelInfo[]; note: string }> {
    try {
      const models = await listOpenRouterFreeModels();
      return {
        models,
        note: `${models.length} live $0-priced models from OpenRouter's public catalog. Free models require an OpenRouter API key to run and are subject to rate limits and provider terms.`,
      };
    } catch (err) {
      throw new AppError('PROVIDER_NETWORK_ERROR', `Could not fetch OpenRouter live model catalog: ${(err as Error).message}`);
    }
  }

  // ---------------------------------------------------------------- Official login flows (PTY terminal, no token extraction)

  async startLogin(connectionId: string): Promise<{ terminalId: string; flow: { connectionId: string; label: string; instructions: string } }> {
    const record = this.getStored(connectionId);
    if (!record) throw new AppError('NOT_FOUND', 'Provider connection not found (use built-in Kimi login button for default Kimi)');
    const entry = getCatalogEntry(record.providerId);
    const opt = getMethodOption(record.providerId, record.method);
    const loginArgs = opt?.loginCommand || [];

    if (!loginArgs.length) {
      throw new AppError('INVALID_METHOD', 'This connection method does not use an interactive CLI login; use ACP sign-in or API key entry.');
    }
    const binary = record.binaryPath;
    if (!binary || !fs.existsSync(binary)) throw new AppError('ENGINE_NOT_FOUND', 'CLI binary not found for login');

    // Reuse an already running login terminal for this connection.
    const existingId = this.loginTerminals.get(connectionId);
    if (existingId) {
      const existing = this.terminals.list().find((t) => t.id === existingId && !t.exited);
      if (existing) return { terminalId: existing.id, flow: { connectionId, label: entry?.name || record.label, instructions: 'Complete sign-in in this terminal window.' } };
    }

    const loginCwd = path.join(this.appDataDir, 'provider-logins', connectionId);
    fs.mkdirSync(loginCwd, { recursive: true, mode: 0o700 });

    // Prefer a real PTY via user_terminal shell so interactive paste-code OAuth flows work.
    const ptyPath = this.hooks.getPtyHelperPath ? this.hooks.getPtyHelperPath() : null;
    const usePty = Boolean(ptyPath && fs.existsSync(ptyPath));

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
      const cmdLine = `${[binary, ...loginArgs].map(shellQuote).join(' ')}; exit\n`;
      setTimeout(() => {
        try { this.terminals.write(termId, cmdLine); } catch { /* ignore */ }
      }, 300);
    } else {
      const term = this.terminals.create({
        kind: 'login',
        cwd: loginCwd,
        allowedRoots: [this.appDataDir],
        command: binary,
        args: loginArgs,
        timeoutMs: 10 * 60_000,
        title: `${entry?.name || record.label} official sign-in`,
      });
      termId = term.id;
    }

    this.loginTerminals.set(connectionId, termId);
    this.hooks.emitStream?.({
      kind: 'terminal_output',
      data: {
        terminalId: termId,
        sessionId: termId,
        kind: usePty ? 'user_terminal' : 'login',
        title: `${entry?.name || record.label} official sign-in`,
        data: `Launching official sign-in: ${binary} ${loginArgs.join(' ')}\nCredentials are handled by the official tool and never extracted by Kimia.\n`,
      },
    });

    const poll = setInterval(() => {
      const t = this.terminals.list().find((x) => x.id === termId);
      if (!t || t.exited) {
        clearInterval(poll);
        if (this.loginTerminals.get(connectionId) === termId) this.loginTerminals.delete(connectionId);
        void this.testConnection(connectionId).catch(() => undefined);
      }
    }, 1000);

    return {
      terminalId: termId,
      flow: {
        connectionId,
        label: `${entry?.name || record.label} Sign-in`,
        instructions: 'Follow the official sign-in prompt or open the verification URL shown below. If asked for a code, paste it in the input box and press Enter.',
      },
    };
  }

  async cancelLogin(connectionId: string): Promise<{ ok: boolean }> {
    const termId = this.loginTerminals.get(connectionId);
    if (termId) {
      try { this.terminals.kill(termId); } catch { /* ignore */ }
      this.loginTerminals.delete(connectionId);
    }
    return { ok: true };
  }

  async authenticateAcp(connectionId: string, methodId?: string): Promise<{ ok: boolean; detail: string; methodId: string | null }> {
    const record = this.getStored(connectionId);
    if (!record || record.transportKind !== 'acp') throw new AppError('INVALID_METHOD', 'Connection is not an ACP provider connection');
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
        // Maybe env key already authenticates — verify by opening a session.
        try {
          await proc.conn.newSession({ cwd: tmpCwd, mcpServers: [] });
          const tested = await this.testConnection(connectionId);
          return { ok: tested.status === 'ready', detail: tested.statusDetail, methodId: null };
        } catch (e) {
          return { ok: false, detail: `Agent did not advertise ACP auth methods and new session failed: ${(e as Error).message}`, methodId: null };
        }
      }
      const chosen = methodId
        ? methods.find((m) => m.id === methodId)
        : (methods.find((m) => /oauth|personal|google|browser/i.test(m.id)) || methods[0]);
      if (!chosen) return { ok: false, detail: `Authentication method '${methodId}' is not offered by this agent`, methodId: null };

      await proc.withTimeout(proc.conn.authenticate({ methodId: chosen.id }), 180_000, 'ACP authenticate');
      await proc.stop().catch(() => undefined);
      proc = null;
      const tested = await this.testConnection(connectionId);
      return { ok: tested.status === 'ready', detail: tested.statusDetail, methodId: chosen.id };
    } catch (err) {
      return { ok: false, detail: `ACP sign-in failed or was cancelled: ${(err as Error).message}`, methodId: null };
    } finally {
      if (proc) await proc.stop().catch(() => undefined);
    }
  }

  // ---------------------------------------------------------------- Per-agent engine assignment

  private readAssignmentsMap(): Record<string, AgentEngineAssignment> {
    return this.store.getKv<Record<string, AgentEngineAssignment>>(ASSIGNMENTS_KV_KEY, {}) || {};
  }

  private writeAssignmentsMap(map: Record<string, AgentEngineAssignment>): void {
    this.store.setKv(ASSIGNMENTS_KV_KEY, map);
  }

  getAgentAssignment(agentId: string): AgentEngineAssignment {
    const map = this.readAssignmentsMap();
    const found = map[agentId];
    if (found && (found.connectionId === DEFAULT_KIMI_CONNECTION_ID || this.getStored(found.connectionId))) {
      return { agentId, connectionId: found.connectionId, model: found.model ?? null };
    }
    return { agentId, connectionId: DEFAULT_KIMI_CONNECTION_ID, model: null };
  }

  setAgentAssignment(agentId: string, connectionId: string, model?: string | null): AgentEngineAssignment {
    const agent = this.store.getAgent(agentId);
    if (!agent) throw new AppError('NOT_FOUND', 'Agent not found');
    if (connectionId !== DEFAULT_KIMI_CONNECTION_ID) {
      const rec = this.getStored(connectionId);
      if (!rec) throw new AppError('NOT_FOUND', 'Provider connection not found');
      if (rec.status === 'auth_required') {
        throw new AppError('AUTH_REQUIRED', `Connection '${rec.label}' requires sign-in or API key before agents can use it. Open Settings → Providers to authenticate.`);
      }
    }
    const cleanModel = model?.trim() || null;
    const map = this.readAssignmentsMap();
    if (connectionId === DEFAULT_KIMI_CONNECTION_ID && !cleanModel) delete map[agentId];
    else map[agentId] = { agentId, connectionId, model: cleanModel };
    this.writeAssignmentsMap(map);
    this.notifyChanged();
    return this.getAgentAssignment(agentId);
  }

  listAgentAssignments(projectId?: string): AgentEngineAssignment[] {
    const map = this.readAssignmentsMap();
    const out: AgentEngineAssignment[] = [];
    for (const [agentId, a] of Object.entries(map)) {
      if (projectId) {
        const ag = this.store.getAgent(agentId);
        if (!ag || ag.projectId !== projectId) continue;
      }
      if (a.connectionId === DEFAULT_KIMI_CONNECTION_ID) {
        out.push({ agentId, connectionId: DEFAULT_KIMI_CONNECTION_ID, model: a.model ?? null });
      } else {
        out.push(this.getAgentAssignment(agentId));
      }
    }
    return out;
  }

  getStoredInternal(connectionId: string): StoredProviderConnection | null {
    return this.getStored(connectionId);
  }

  getDecryptedKeyForExecution(secretRef: string | null): string | null {
    return this.decryptKey(secretRef);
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

function shellQuote(arg: string): string {
  if (/^[A-Za-z0-9_\/.\-=]+$/.test(arg)) return arg;
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

function storeTransaction(store: RepositoryStore, fn: () => void): void {
  store.db.tx(fn);
}
