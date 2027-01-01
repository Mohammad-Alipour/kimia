import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import {
  AppError,
  DEFAULT_KIMI_CONNECTION_ID,
  type ApprovalOption,
  type ProviderEvent,
} from '@kimi-bot/protocol';
import { AcpProcess, minimalChildEnv } from '@kimi-bot/kimi-adapter';
import type { UniversalProviderManager, StoredProviderConnection } from './manager.js';
import { defaultCliSearchDirs } from './discovery.js';
import { redactSecretsInText } from '../mcp-secrets.js';
import {
  streamAnthropicChat,
  streamGeminiChat,
  streamOllamaChat,
  streamOpenAiChat,
  type ChatMessageInput,
} from './api-clients.js';
import {
  createAnthropicToolProvider,
  createGeminiToolProvider,
  createOllamaToolProvider,
  createOpenAiToolProvider,
  type ToolLoopProvider,
} from './tool-clients.js';
import { runToolLoop, type ToolApprovalRequest } from './tool-loop.js';

export interface ExternalTurnInput {
  connectionId: string;
  model: string | null;
  turnId: string;
  conversationId: string;
  agentId: string;
  projectId: string;
  promptText: string;
  systemPreamble: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  cwd: string;
  readOnlyPolicy: boolean;
  signal: AbortSignal;
  emitEvent: (ev: ProviderEvent) => void;
  requestApproval: (req: ToolApprovalRequest) => Promise<{ approved: boolean }>;
  emitNotice: (text: string) => void;
  promptTimeoutMs?: number;
  cancelGraceMs?: number;
}

export interface ExternalTurnResult {
  externalSessionId?: string | null;
  stopReason: string;
  error?: { code?: number; message: string; dataCode?: string } | null;
}

export interface ExternalTurnExecutor {
  handlesAgent(agentId: string): boolean;
  getConnectionIdForAgent(agentId: string): string | null;
  getProviderLabelForAgent?(agentId: string): string | null;
  getModelForAgent(agentId: string): string | null;
  getSessionAndContext(conversationId: string, agentId: string, connectionId: string): { includeHistory: boolean; externalSessionId: string | null; contextSinceIso: string | null; contextGeneration: number };
  getBuiltinSessionGeneration?(conversationId: string, agentId: string): { externalSessionId: string; generation: number; connectionId: string } | null;
  recordBuiltinSessionGeneration?(conversationId: string, agentId: string, externalSessionId: string | null | undefined, generation: number): void;
  recordExternalSession(conversationId: string, agentId: string, connectionId: string, sessionId: string | null | undefined): void;
  allowChatSandboxWithoutWorkspace(agentId: string): boolean;
  execute(sessionKey: string, input: ExternalTurnInput): Promise<ExternalTurnResult>;
  closeSession?(sessionKey: string): Promise<void>;
  closeConnectionSessions?(connectionId: string): Promise<void>;
  respondPermission?(sessionKey: string, externalKey: string, optionId: string | null): boolean;
  listSessionKeys?(): string[];
  disposeAll?(): Promise<void>;
}

interface PooledAcpSession {
  sessionKey: string;
  proc: AcpProcess;
  externalSessionId: string;
  cwd: string;
  connectionId: string;
  currentTurnId: string | null;
  emitEvent: (ev: ProviderEvent) => void;
  quarantined: boolean;
}

function mergeConsecutiveRoles(messages: Array<{ role: 'user' | 'assistant'; content: string }>): Array<{ role: 'user' | 'assistant'; content: string }> {
  const out: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  for (const m of messages) {
    if (!m.content) continue;
    const prev = out[out.length - 1];
    if (prev && prev.role === m.role) prev.content = `${prev.content}\n\n${m.content}`;
    else out.push({ role: m.role, content: m.content });
  }
  return out;
}

function fallbackModelFor(record: StoredProviderConnection): string {
  if (record.providerId === 'openai') return 'gpt-4o-mini';
  if (record.providerId === 'anthropic') return 'claude-sonnet-4-5';
  if (record.providerId === 'google') return 'gemini-2.5-flash';
  return '';
}

export function errorResultFrom(err: unknown, aborted = false): ExternalTurnResult {
  if (aborted) return { stopReason: 'cancelled', error: null };
  const code = (err as { code?: string | number })?.code;
  const msg = (err as { message?: string })?.message || String(err);
  return {
    stopReason: 'error',
    error: {
      ...(code === -32000 || code === 'AUTH_REQUIRED' ? { code: 401 } : {}),
      dataCode: typeof code === 'string' ? code : undefined,
      message: msg.slice(0, 1200),
    },
  };
}

function errStringMessage(err: unknown): string {
  const e = err as { message?: string; data?: unknown };
  let msg = e?.message || String(err);
  if (e?.data && typeof e.data === 'object' && typeof (e.data as Record<string, unknown>).message === 'string') {
    msg += ': ' + String((e.data as Record<string, unknown>).message);
  }
  return msg.slice(0, 900);
}

function extractAcpText(content: unknown): string {
  if (!content || typeof content !== 'object') return '';
  const c = content as { type?: string; text?: unknown };
  return c.type === 'text' && typeof c.text === 'string' ? c.text : '';
}

function extractLocations(locations: unknown): string[] {
  if (!Array.isArray(locations)) return [];
  return locations.map((l) => (l && typeof l === 'object' && typeof (l as { path?: unknown }).path === 'string' ? String((l as { path: string }).path) : typeof l === 'string' ? l : '')).filter(Boolean);
}

export class UniversalTurnRunner implements ExternalTurnExecutor {
  private acpPool = new Map<string, PooledAcpSession>();
  private externalKeyToSessionKey = new Map<string, string>();

  constructor(
    private manager: UniversalProviderManager,
    private permissionBridge: (info: {
      externalKey: string;
      sessionKey: string;
      externalSessionId: string;
      toolCallId: string | null;
      toolTitle: string;
      toolKind: string | null;
      rawInput: unknown;
      locations: string[];
      options: ApprovalOption[];
    }) => void,
    private onRateLimitHeaders?: (connectionId: string, providerId: string, headers: Headers) => void,
  ) {}

  handlesAgent(agentId: string): boolean {
    return this.manager.getAgentAssignment(agentId).connectionId !== DEFAULT_KIMI_CONNECTION_ID;
  }

  getConnectionIdForAgent(agentId: string): string | null {
    return this.manager.getAgentAssignment(agentId).connectionId;
  }

  getProviderLabelForAgent(agentId: string): string | null {
    const connId = this.getConnectionIdForAgent(agentId);
    if (!connId || connId === DEFAULT_KIMI_CONNECTION_ID) return null;
    const record = this.manager.getStoredInternal(connId);
    return record?.label || record?.providerId || null;
  }

  getModelForAgent(agentId: string): string | null {
    return this.manager.getAgentAssignment(agentId).model;
  }

  getSessionAndContext(conversationId: string, agentId: string, connectionId: string): { includeHistory: boolean; externalSessionId: string | null; contextSinceIso: string | null; contextGeneration: number } {
    return this.manager.getContextPolicyForAgent(conversationId, agentId, connectionId);
  }

  getBuiltinSessionGeneration(conversationId: string, agentId: string): { externalSessionId: string; generation: number; connectionId: string } | null {
    return this.manager.getBuiltinSessionGeneration(conversationId, agentId);
  }

  recordBuiltinSessionGeneration(conversationId: string, agentId: string, externalSessionId: string | null | undefined, generation: number): void {
    this.manager.recordBuiltinSessionGeneration(conversationId, agentId, externalSessionId, generation);
  }

  recordExternalSession(conversationId: string, agentId: string, connectionId: string, sessionId: string | null | undefined): void {
    this.manager.saveExternalSessionId(conversationId, agentId, connectionId, sessionId);
  }

  allowChatSandboxWithoutWorkspace(agentId: string): boolean {
    const a = this.manager.getAgentAssignment(agentId);
    if (a.connectionId === DEFAULT_KIMI_CONNECTION_ID) return false;
    const rec = this.manager.getStoredInternal(a.connectionId);
    if (!rec) return false;
    return rec.executionMode === 'chat-only' || !rec.capabilities.toolCalling;
  }

  listSessionKeys(): string[] {
    return [...this.acpPool.keys()];
  }

  respondPermission(sessionKey: string, externalKey: string, optionId: string | null): boolean {
    const key = this.externalKeyToSessionKey.get(externalKey);
    if (key && key !== sessionKey) return false;
    const pooled = this.acpPool.get(sessionKey);
    if (!pooled || pooled.quarantined) {
      if (key === sessionKey) this.externalKeyToSessionKey.delete(externalKey);
      return false;
    }
    this.externalKeyToSessionKey.delete(externalKey);
    return pooled.proc.resolvePermission(externalKey, optionId);
  }

  async closeSession(sessionKey: string): Promise<void> {
    const pooled = this.acpPool.get(sessionKey);
    this.acpPool.delete(sessionKey);
    if (pooled) {
      pooled.quarantined = true;
      pooled.currentTurnId = null;
      pooled.proc.cancelPermissionsForSession(pooled.externalSessionId);
      for (const [k, v] of this.externalKeyToSessionKey) if (v === sessionKey) this.externalKeyToSessionKey.delete(k);
      try {
        await pooled.proc.withTimeout(pooled.proc.conn.closeSession({ sessionId: pooled.externalSessionId }), 5000, 'external ACP session/close').catch(() => undefined);
      } catch { /* optional capability */ }
      await pooled.proc.stop().catch(() => undefined);
    }
  }

  async closeConnectionSessions(connectionId: string): Promise<void> {
    for (const [k, p] of [...this.acpPool.entries()]) {
      if (p.connectionId === connectionId) await this.closeSession(k);
    }
  }

  async disposeAll(): Promise<void> {
    for (const k of [...this.acpPool.keys()]) await this.closeSession(k);
  }

  async execute(sessionKey: string, input: ExternalTurnInput): Promise<ExternalTurnResult> {
    const record = input.connectionId && input.connectionId !== DEFAULT_KIMI_CONNECTION_ID ? this.manager.getStoredInternal(input.connectionId) : null;
    if (!record) return { stopReason: 'error', error: { message: 'Assigned provider connection no longer exists. Choose another connection for this agent.' } };

    // Defense-in-depth: never reuse a session ID belonging to another connection, and only pass approved history scope.
    const ctxPolicy = this.manager.getContextPolicyForAgent(input.conversationId, input.agentId, record.id);
    const history = input.history;
    const systemPreamble = input.systemPreamble;
    const externalSessionId = ctxPolicy.externalSessionId;
    const model = input.model || record.defaultModel || record.models[0]?.id || fallbackModelFor(record);

    try {
      let result: ExternalTurnResult;
      if (record.transportKind === 'api' || record.transportKind === 'local') {
        result = await this.executeApi(record, model, history, systemPreamble, input);
      } else if (record.transportKind === 'cli') {
        result = await this.executeCli(sessionKey, record, model, history, systemPreamble, externalSessionId, input);
      } else if (record.transportKind === 'acp') {
        result = await this.executeAcp(sessionKey, record, model, systemPreamble, externalSessionId, input);
      } else {
        return { stopReason: 'error', error: { message: 'Unsupported connection transport for external execution' } };
      }

      if (result.stopReason === 'end_turn' || result.stopReason === 'max_tokens') {
        this.manager.markConnectionTurnResult(record.id, true);
      } else if (result.error) {
        this.manager.markConnectionTurnResult(record.id, false, result.error.message);
      }
      return result;
    } catch (err) {
      if (input.signal.aborted || (err instanceof AppError && err.code === 'TURN_CANCELLED')) return { stopReason: 'cancelled', error: null };
      const res = errorResultFrom(err);
      if (res.error) this.manager.markConnectionTurnResult(record.id, false, res.error.message);
      return res;
    }
  }

  private async executeApi(record: StoredProviderConnection, model: string, history: Array<{ role: 'user' | 'assistant'; content: string }>, systemPreamble: string, input: ExternalTurnInput): Promise<ExternalTurnResult> {
    if (!model) throw new AppError('MODEL_REQUIRED', 'Select a model for this connection before starting an agent turn.');
    const key = this.manager.getDecryptedKeyForExecution(record.secretRef);
    const style = record.apiStyle || 'openai';
    const baseUrl = record.baseUrl!;
    const emitDelta = (t: string) => {
      if (t) input.emitEvent({ type: 'text_delta', text: t, messageId: null, turnId: input.turnId, externalTurnId: null });
    };
    const emitThought = (t: string) => {
      if (t) input.emitEvent({ type: 'thought_delta', text: t, turnId: input.turnId, messageId: null });
    };

    const modelInfo = record.models.find((m) => m.id === model);
    const allowTools = record.executionMode === 'agent' && record.capabilities.toolCalling !== false && record.adapterKey !== 'kimi-builtin' && modelInfo?.supportsTools !== false;
    // Note: connection.capabilities.toolCalling may be false when stale; for API/local with adapter loop check executionMode directly.
    const useToolLoop = record.executionMode === 'agent' && modelInfo?.supportsTools !== false && (style === 'openai' || style === 'anthropic' || style === 'gemini' || style === 'ollama');
    void allowTools;

    if (useToolLoop) {
      const messages: ChatMessageInput[] = [
        ...(systemPreamble ? [{ role: 'system', content: systemPreamble } as ChatMessageInput] : []),
        ...history.map((m) => ({ role: m.role, content: m.content } as ChatMessageInput)),
        { role: 'user', content: input.promptText },
      ];
      const anthMessages: Array<{ role: 'user' | 'assistant'; content: unknown }> = [
        ...mergeConsecutiveRoles(history).map((m) => ({ role: m.role, content: m.content })),
        { role: 'user', content: input.promptText },
      ];
      const gemMessages: ChatMessageInput[] = [...history.map((m) => ({ role: m.role, content: m.content } as ChatMessageInput)), { role: 'user', content: input.promptText }];
      const ollamaMessages: Array<Record<string, unknown>> = messages.map((m) => ({ role: m.role, content: m.content }));

      let toolProvider: ToolLoopProvider;
      if (style === 'anthropic') {
        if (!key) throw new AppError('AUTH_REQUIRED', 'Anthropic API key missing for this connection');
        toolProvider = createAnthropicToolProvider({ baseUrl, apiKey: key, model, system: systemPreamble, messages: anthMessages, onText: emitDelta, signal: input.signal });
      } else if (style === 'gemini') {
        if (!key) throw new AppError('AUTH_REQUIRED', 'Gemini API key missing for this connection');
        toolProvider = createGeminiToolProvider({ baseUrl, apiKey: key, model, system: systemPreamble, messages: gemMessages, onText: emitDelta, signal: input.signal });
      } else if (style === 'ollama') {
        toolProvider = createOllamaToolProvider({ baseUrl, model, messages: ollamaMessages, onText: emitDelta, signal: input.signal });
      } else {
        toolProvider = createOpenAiToolProvider({ baseUrl, apiKey: key, model, messages, onText: emitDelta, onReasoning: emitThought, signal: input.signal });
      }

      try {
        const loop = await runToolLoop({
          provider: toolProvider,
          systemPreamble,
          workspaceRoot: input.cwd,
          appDataDir: this.manager.getAppDataDirForToolBoundary(),
          readOnlyPolicy: input.readOnlyPolicy,
          maxSteps: 12,
          turnId: input.turnId,
          providerId: record.providerId,
          apiStyle: style,
          signal: input.signal,
          onEvent: input.emitEvent,
          requestApproval: input.requestApproval,
        });
        if (loop.stopReason === 'end_turn' && loop.stepsUsed >= 12) {
          input.emitNotice('Reached the maximum number of agent tool steps (12) for this turn; partial results were preserved.');
        }
        return { externalSessionId: null, stopReason: loop.stopReason, error: null };
      } catch (err) {
        // If provider rejects tools on the first request without side effects, degrade truthfully to Chat Only for this model.
        if (err instanceof AppError && err.code === 'TOOLS_UNSUPPORTED') {
          this.manager.markModelToolsUnsupported(record.id, model);
          input.emitNotice(`Model '${model}' does not accept tool calling; answered in Chat Only mode.`);
          // Fall through to plain chat streaming below.
        } else {
          throw err;
        }
      }
    }

    if (style === 'ollama') {
      const messages: ChatMessageInput[] = [
        ...(systemPreamble ? [{ role: 'system', content: systemPreamble } as ChatMessageInput] : []),
        ...history.map((m) => ({ role: m.role, content: m.content } as ChatMessageInput)),
        { role: 'user', content: input.promptText },
      ];
      const t0 = Date.now();
      const sr = await streamOllamaChat({ baseUrl, model, messages, signal: input.signal, onText: emitDelta });
      if (sr.usage) input.emitEvent({ type: 'usage', usage: { ...sr.usage, _providerId: record.providerId, _model: model, _apiStyle: 'ollama', _durationMs: Date.now() - t0 } });
      return { externalSessionId: null, stopReason: input.signal.aborted ? 'cancelled' : 'end_turn' };
    }
    if (style === 'anthropic') {
      if (!key) throw new AppError('AUTH_REQUIRED', 'Anthropic API key missing for this connection');
      const conv = mergeConsecutiveRoles([...history, { role: 'user', content: input.promptText }]);
      const t0 = Date.now();
      const sr = await streamAnthropicChat({
        baseUrl,
        apiKey: key,
        model,
        system: systemPreamble,
        messages: conv,
        signal: input.signal,
        onText: emitDelta,
        onReasoning: emitThought,
        onHeaders: (h) => this.onRateLimitHeaders?.(record.id, record.providerId, h),
      });
      if (sr.usage) input.emitEvent({ type: 'usage', usage: { ...sr.usage, _providerId: record.providerId, _model: sr.model || model, _apiStyle: 'anthropic', _durationMs: Date.now() - t0 } });
      return { externalSessionId: null, stopReason: input.signal.aborted ? 'cancelled' : 'end_turn' };
    }
    if (style === 'gemini') {
      if (!key) throw new AppError('AUTH_REQUIRED', 'Gemini API key missing for this connection');
      const conv = mergeConsecutiveRoles([...history, { role: 'user', content: input.promptText }]);
      const t0 = Date.now();
      const sr = await streamGeminiChat({ baseUrl, apiKey: key, model, system: systemPreamble, messages: conv, signal: input.signal, onText: emitDelta, onReasoning: emitThought });
      if (sr.usage) input.emitEvent({ type: 'usage', usage: { ...sr.usage, _providerId: record.providerId, _model: sr.model || model, _apiStyle: 'gemini', _durationMs: Date.now() - t0 } });
      return { externalSessionId: null, stopReason: input.signal.aborted ? 'cancelled' : 'end_turn' };
    }

    const messages: ChatMessageInput[] = [
      ...(systemPreamble ? [{ role: 'system', content: systemPreamble } as ChatMessageInput] : []),
      ...history.map((m) => ({ role: m.role, content: m.content } as ChatMessageInput)),
      { role: 'user', content: input.promptText },
    ];
    const t0 = Date.now();
    const sr = await streamOpenAiChat({
      baseUrl,
      apiKey: key,
      model,
      messages,
      signal: input.signal,
      onText: emitDelta,
      onReasoning: emitThought,
      onHeaders: (h) => this.onRateLimitHeaders?.(record.id, record.providerId, h),
    });
    if (sr.usage) input.emitEvent({ type: 'usage', usage: { ...sr.usage, _providerId: record.providerId, _model: sr.model || model, _apiStyle: 'openai', _durationMs: Date.now() - t0 } });
    return { externalSessionId: null, stopReason: input.signal.aborted ? 'cancelled' : 'end_turn' };
  }

  private async executeCli(sessionKey: string, record: StoredProviderConnection, model: string, history: Array<{ role: 'user' | 'assistant'; content: string }>, systemPreamble: string, externalSessionId: string | null, input: ExternalTurnInput): Promise<ExternalTurnResult> {
    void history;
    const binary = record.binaryPath!;
    const key = this.manager.getDecryptedKeyForExecution(record.secretRef);
    const cliKind = record.cliKind || 'codex';
    const extraEnv: Record<string, string> = {};
    let gapExtraEnv: Record<string, string> = {};
    let gapSecrets: string[] = [];
    if (cliKind === 'gapcode') {
      const gp = await this.manager.prepareGapCodeRuntime(record);
      gapExtraEnv = gp.extraEnv;
      gapSecrets = gp.secrets;
    } else if (key) {
      const envKey = record.envKeyName || (record.cliKind === 'cursor' ? 'CURSOR_API_KEY' : record.cliKind === 'claude' ? 'ANTHROPIC_API_KEY' : 'OPENAI_API_KEY');
      extraEnv[envKey] = key;
    }
    const env = minimalChildEnv({ ...extraEnv, ...gapExtraEnv, PATH: [path.dirname(binary), ...defaultCliSearchDirs()].join(':') });
    const secrets = [...(key && cliKind !== 'gapcode' ? [key] : []), ...gapSecrets];
    const modelSelection = record.capabilities.modelSelection;

    let args: string[];
    let stdinText: string | null = null;

    if (cliKind === 'claude') {
      args = ['-p', '--output-format', 'stream-json', '--verbose', '--permission-prompts', 'none'];
      if (input.readOnlyPolicy) args.push('--permission-mode', 'plan');
      if (model && modelSelection !== 'engine-managed') args.push('--model', model);
      if (externalSessionId) args.push('--resume', externalSessionId);
      else args.push('--session-id', randomUUID());
      const preamble = systemPreamble ? `${systemPreamble}\n\n---\n\n` : '';
      stdinText = `${preamble}User message to respond to:\n${input.promptText}`;
    } else if (cliKind === 'gapcode') {
      // Verified against real GapCode CLI 0.180.0: -s belongs before resume subcommand or via -c on resume; never pass bypass flags.
      if (externalSessionId) {
        args = ['exec', 'resume', externalSessionId, '--json', '--skip-git-repo-check', '-c', 'approval_policy="never"', '-c', 'sandbox_mode="read-only"'];
        if (model && modelSelection !== 'engine-managed') args.push('-m', model);
      } else {
        args = ['exec', '--json', '-s', 'read-only', '-c', 'approval_policy="never"', '-C', input.cwd, '--skip-git-repo-check'];
        if (model && modelSelection !== 'engine-managed') args.push('-m', model);
      }
      args.push('-');
      const preamble = !externalSessionId && systemPreamble ? `${systemPreamble}\n\n---\n\n` : '';
      stdinText = `${preamble}${input.promptText}\n`;
    } else if (cliKind === 'codex') {
      // Strict sandbox_mode=read-only and approval_policy=never enforced on EVERY turn, including resume.
      const safetyCfg = ['-c', 'sandbox_mode="read-only"', '-c', 'approval_policy="never"'];
      if (externalSessionId) {
        args = ['exec', 'resume', externalSessionId, '--json', '--skip-git-repo-check', ...safetyCfg];
      } else {
        args = ['exec', '--json', '--skip-git-repo-check', '-s', 'read-only', ...safetyCfg];
        if (model && modelSelection !== 'engine-managed') args.push('-m', model);
      }
      args.push('-');
      const preamble = !externalSessionId && systemPreamble ? `${systemPreamble}\n\n---\n\n` : '';
      stdinText = `${preamble}User message to respond to:\n${input.promptText}`;
    } else {
      args = ['-p', '--output-format', 'stream-json', '--stream-partial-output', '--trust', '--mode', 'ask', '--workspace', input.cwd];
      if (model && modelSelection === 'list') args.push('--model', model);
      if (externalSessionId) args.push('--resume', externalSessionId);
      args.push(input.promptText);
    }

    return new Promise<ExternalTurnResult>((resolve) => {
      let settled = false;
      let fullAssistant = '';
      const seenClaudeIds = new Set<string>();
      const seenItemIds = new Set<string>();
      let capturedSessionId: string | null = externalSessionId || null;
      let stderrTail = '';
      let resultError: string | null = null;

      const finish = (res: ExternalTurnResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(killTimer);
        input.signal.removeEventListener('abort', onAbort);
        resolve(res);
      };

      let child: ChildProcessWithoutNullStreams;
      try {
        child = spawn(binary, args, { cwd: input.cwd, env, stdio: ['pipe', 'pipe', 'pipe'], shell: false });
      } catch (err) {
        resolve(errorResultFrom(err, input.signal.aborted));
        return;
      }

      const onAbort = () => {
        try { child.kill('SIGTERM'); } catch { /* ignore */ }
        setTimeout(() => { if (child.exitCode === null) { try { child.kill('SIGKILL'); } catch { /* ignore */ } } }, 2000).unref();
      };
      input.signal.addEventListener('abort', onAbort, { once: true });
      if (input.signal.aborted) onAbort();

      const killTimer = setTimeout(() => {
        resultError = 'Agent CLI turn timed out after 20 minutes';
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
      }, 20 * 60_000);

      child.stdout.setEncoding('utf8');
      let buf = '';
      const handleLine = (line: string) => {
        const t = line.trim();
        if (!t || !t.startsWith('{')) return;
        let ev: Record<string, unknown>;
        try { ev = JSON.parse(t) as Record<string, unknown>; } catch { return; }
        if (typeof ev.session_id === 'string' && ev.session_id) capturedSessionId = ev.session_id;
        if (ev.type === 'thread.started' && typeof ev.thread_id === 'string') capturedSessionId = ev.thread_id;

        if (cliKind === 'claude') {
          if (ev.type === 'assistant') {
            const message = (ev.message && typeof ev.message === 'object' ? ev.message : {}) as Record<string, unknown>;
            const content = Array.isArray(message.content) ? message.content : [];
            let msgText = '';
            for (const block of content) {
              const b = block as Record<string, unknown>;
              if (b && b.type === 'text' && typeof b.text === 'string') msgText += b.text;
            }
            const mid = typeof message.id === 'string' ? message.id : (typeof ev.uuid === 'string' ? ev.uuid : `m-${seenClaudeIds.size + 1}`);
            if (msgText && !seenClaudeIds.has(mid)) {
              seenClaudeIds.add(mid);
              fullAssistant += msgText;
              input.emitEvent({ type: 'text_delta', text: msgText, messageId: typeof ev.uuid === 'string' ? ev.uuid : null, turnId: input.turnId, externalTurnId: capturedSessionId });
            }
          } else if (ev.type === 'result') {
            if (typeof ev.session_id === 'string') capturedSessionId = ev.session_id;
            const rawUsage = (ev.usage && typeof ev.usage === 'object') ? (ev.usage as Record<string, unknown>) : {};
            const totalCostUsd = typeof ev.total_cost_usd === 'number' ? ev.total_cost_usd : undefined;
            if (Object.keys(rawUsage).length > 0 || totalCostUsd !== undefined) {
              input.emitEvent({
                type: 'usage',
                usage: {
                  ...rawUsage,
                  ...(totalCostUsd !== undefined ? { total_cost_usd: totalCostUsd } : {}),
                  _providerId: record.providerId,
                  _model: model || undefined,
                  _apiStyle: 'cli',
                },
              });
            }
            if (ev.is_error === true) resultError = String(ev.result || 'Claude Code turn returned an error').slice(0, 500);
            else if (typeof ev.result === 'string' && !fullAssistant.trim() && ev.result) {
              fullAssistant = ev.result;
              input.emitEvent({ type: 'text_delta', text: ev.result, messageId: null, turnId: input.turnId, externalTurnId: capturedSessionId });
            }
          }
        } else if (cliKind === 'codex' || cliKind === 'gapcode') {
          if (ev.type === 'item.completed') {
            const item = (ev.item && typeof ev.item === 'object' ? ev.item : {}) as Record<string, unknown>;
            if (item.type === 'agent_message' && typeof item.text === 'string' && item.text) {
              const idKey = typeof item.id === 'string' ? item.id : String(item.text);
              if (!seenItemIds.has(idKey)) {
                seenItemIds.add(idKey);
                fullAssistant += item.text;
                input.emitEvent({ type: 'text_delta', text: item.text, messageId: typeof item.id === 'string' ? item.id : null, turnId: input.turnId, externalTurnId: capturedSessionId });
              }
            } else if (item.type === 'error' && item.severity !== 'warning' && typeof item.message === 'string') {
              resultError = item.message.slice(0, 500);
            }
          } else if (ev.type === 'turn.failed') {
            const errObj = (ev.error && typeof ev.error === 'object' ? ev.error : {}) as Record<string, unknown>;
            resultError = String(errObj.message || ev.message || 'Agent turn failed').slice(0, 500);
          } else if (ev.type === 'turn.completed') {
            if (ev.usage && typeof ev.usage === 'object') {
              input.emitEvent({
                type: 'usage',
                usage: {
                  ...(ev.usage as Record<string, unknown>),
                  _providerId: record.providerId,
                  _model: model || undefined,
                  _apiStyle: 'cli',
                },
              });
            }
            resultError = null;
          } else if (ev.type === 'error' && typeof ev.message === 'string' && !/^reconnecting/i.test(ev.message)) {
            resultError = ev.message.slice(0, 500);
          }
        } else {
          if (ev.type === 'assistant') {
            const message = (ev.message && typeof ev.message === 'object' ? ev.message : {}) as Record<string, unknown>;
            const content = Array.isArray(message.content) ? message.content : [];
            let text = '';
            for (const b of content) {
              const bb = b as Record<string, unknown>;
              if (bb && bb.type === 'text' && typeof bb.text === 'string') text += bb.text;
            }
            if (text) {
              if (fullAssistant && text.startsWith(fullAssistant)) {
                const delta = text.slice(fullAssistant.length);
                fullAssistant = text;
                if (delta) input.emitEvent({ type: 'text_delta', text: delta, messageId: null, turnId: input.turnId, externalTurnId: capturedSessionId });
              } else if (!fullAssistant.endsWith(text)) {
                fullAssistant += text;
                input.emitEvent({ type: 'text_delta', text, messageId: null, turnId: input.turnId, externalTurnId: capturedSessionId });
              }
            }
          } else if (ev.type === 'result') {
            if (typeof ev.session_id === 'string') capturedSessionId = ev.session_id;
            if (ev.is_error === true || ev.subtype === 'error') resultError = String(ev.result || ev.error || 'Cursor Agent error').slice(0, 500);
            else if (typeof ev.result === 'string' && !fullAssistant.trim() && ev.result) {
              fullAssistant = ev.result;
              input.emitEvent({ type: 'text_delta', text: ev.result, messageId: null, turnId: input.turnId, externalTurnId: capturedSessionId });
            }
          }
        }
      };

      child.stdout.on('data', (chunk: string) => {
        buf += chunk;
        let idx: number;
        while ((idx = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, idx);
          buf = buf.slice(idx + 1);
          handleLine(line);
        }
        if (buf.length > 2_000_000) buf = buf.slice(-100_000);
      });
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk: string) => { stderrTail = (stderrTail + chunk).slice(-4000); });
      child.on('error', (err) => finish(errorResultFrom(new AppError('ENGINE_PROCESS_ERROR', `Failed to launch CLI: ${err.message}`), input.signal.aborted)));

      child.on('close', (code) => {
        if (buf.trim()) handleLine(buf);
        if (input.signal.aborted) {
          finish({ externalSessionId: capturedSessionId, stopReason: 'cancelled', error: null });
          return;
        }
        const cleanErr = redactSecretsInText(resultError || (code !== 0 ? `CLI exited with code ${code}: ${stderrTail.trim().split('\n').slice(-3).join(' | ')}` : ''), secrets).slice(0, 600);
        if (code !== 0 || resultError) {
          const isAuth = /\b(401|unauthorized|unauthenticated|invalid[_ ]api[_ ]key|incorrect api key|authentication required|not logged in|please (?:log ?in|sign ?in)|login required|auth(?:entication)? failed)\b/i.test(cleanErr);
          finish({ externalSessionId: capturedSessionId, stopReason: 'error', error: { ...(isAuth ? { code: 401 } : {}), dataCode: isAuth ? 'AUTH_REQUIRED' : undefined, message: cleanErr || 'Agent CLI failed' } });
          return;
        }
        if (!fullAssistant.trim()) {
          finish({ externalSessionId: capturedSessionId, stopReason: 'error', error: { message: 'Agent CLI exited successfully but produced no assistant text' } });
          return;
        }
        finish({ externalSessionId: capturedSessionId, stopReason: 'end_turn', error: null });
      });

      child.stdin.on('error', () => undefined);
      if (stdinText !== null) child.stdin.end(stdinText);
      else child.stdin.end();
    });
  }

  private async executeAcp(sessionKey: string, record: StoredProviderConnection, model: string, systemPreamble: string, _externalSessionId: string | null, input: ExternalTurnInput): Promise<ExternalTurnResult> {
    void _externalSessionId;
    let pooled = this.acpPool.get(sessionKey) || null;
    if (pooled && (pooled.proc.isClosed || pooled.connectionId !== record.id || path.resolve(pooled.cwd) !== path.resolve(input.cwd))) {
      await this.closeSession(sessionKey);
      pooled = null;
    }

    const key = this.manager.getDecryptedKeyForExecution(record.secretRef);
    const extraEnv: Record<string, string> = {};
    if (key) extraEnv[record.envKeyName || 'GEMINI_API_KEY'] = key;

    if (!pooled) {
      const procRef: { current: AcpProcess | null } = { current: null };
      const proc = await AcpProcess.start({
        binaryPath: record.binaryPath!,
        args: record.acpArgs?.length ? record.acpArgs : ['acp'],
        cwd: input.cwd,
        extraEnv,
        fsCapable: false,
        terminalCapable: false,
        elicitationCapable: false,
        timeoutMs: 30_000,
        hooks: {
          onSessionUpdate: (params) => {
            const poolEntry = this.acpPool.get(sessionKey);
            if (!poolEntry || poolEntry.proc !== procRef.current || poolEntry.quarantined || !poolEntry.currentTurnId) return;
            if (params.sessionId !== poolEntry.externalSessionId) return;
            const turnId = poolEntry.currentTurnId;
            const emitEvent = poolEntry.emitEvent;
            const u = params.update as Record<string, unknown>;
            const kind = u.sessionUpdate;
            if (kind === 'agent_message_chunk') {
              const text = extractAcpText(u.content);
              if (text) emitEvent({ type: 'text_delta', text, messageId: null, turnId, externalTurnId: params.sessionId });
            } else if (kind === 'agent_thought_chunk') {
              const text = extractAcpText(u.content);
              if (text) emitEvent({ type: 'thought_delta', text, turnId, messageId: null });
            } else if (kind === 'tool_call') {
              emitEvent({
                type: 'tool_call',
                toolCallId: String(u.toolCallId || randomUUID()),
                title: String(u.title || 'Tool call'),
                kind: u.kind != null ? String(u.kind) : null,
                status: u.status != null ? String(u.status) : null,
                rawInput: u.rawInput ?? null,
                locations: extractLocations(u.locations),
                content: u.content ?? null,
              });
            } else if (kind === 'tool_call_update') {
              emitEvent({
                type: 'tool_update',
                toolCallId: String(u.toolCallId || ''),
                title: typeof u.title === 'string' ? u.title : null,
                status: typeof u.status === 'string' ? u.status : null,
                rawOutput: u.rawOutput ?? null,
                content: u.content ?? null,
                locations: u.locations ? extractLocations(u.locations) : null,
              });
            }
          },
          onPermissionRequest: (externalKey, params) => {
            const poolEntry = this.acpPool.get(sessionKey);
            if (!poolEntry || poolEntry.proc !== procRef.current || poolEntry.quarantined || !poolEntry.currentTurnId || params.sessionId !== poolEntry.externalSessionId) {
              procRef.current?.resolvePermission(externalKey, null);
              return;
            }
            this.externalKeyToSessionKey.set(externalKey, sessionKey);
            this.permissionBridge({
              externalKey,
              sessionKey,
              externalSessionId: params.sessionId,
              toolCallId: params.toolCall?.toolCallId ? String(params.toolCall.toolCallId) : null,
              toolTitle: params.toolCall?.title ? String(params.toolCall.title) : 'Agent tool action',
              toolKind: params.toolCall?.kind != null ? String(params.toolCall.kind) : null,
              rawInput: params.toolCall?.rawInput ?? null,
              locations: extractLocations(params.toolCall?.locations),
              options: (params.options || []).map((o) => ({ optionId: o.optionId, name: o.name, kind: o.kind })),
            });
          },
          onProcessExit: () => {
            const poolEntry = this.acpPool.get(sessionKey);
            if (poolEntry && poolEntry.proc === procRef.current) this.acpPool.delete(sessionKey);
            for (const [k, v] of this.externalKeyToSessionKey) if (v === sessionKey) this.externalKeyToSessionKey.delete(k);
          },
        },
      });
      procRef.current = proc;

      const mcpServers = this.manager.getMcpServersForExternalAgent(input.projectId);
      let sessionRes;
      try {
        sessionRes = await proc.withTimeout(proc.conn.newSession({ cwd: input.cwd, mcpServers }), 30_000, 'ACP session/new');
      } catch (err) {
        await proc.stop().catch(() => undefined);
        const code = (err as { code?: number }).code;
        if (code === -32000) {
          return { stopReason: 'error', error: { code: 401, dataCode: 'AUTH_REQUIRED', message: `Agent requires sign-in (${errStringMessage(err)}). Open Settings → Providers and click Reconnect.` } };
        }
        throw err;
      }

      const externalSessionId = sessionRes.sessionId;
      const newPooled: PooledAcpSession = {
        sessionKey,
        proc,
        externalSessionId,
        cwd: input.cwd,
        connectionId: record.id,
        currentTurnId: null,
        emitEvent: input.emitEvent,
        quarantined: false,
      };
      this.acpPool.set(sessionKey, newPooled);
      pooled = newPooled;

      const modelOpts = ((sessionRes.configOptions || []) as Array<Record<string, unknown>>).filter((o) => o.id === 'model' || o.category === 'model');
      if (model && modelOpts.length && record.capabilities.modelSelection !== 'engine-managed') {
        const firstOpt = modelOpts[0];
        const rawOpts = Array.isArray(firstOpt.options) ? firstOpt.options : [];
        const allowedValues = rawOpts.map((item) => String((item as Record<string, unknown>).value ?? '')).filter(Boolean);
        try {
          if (!allowedValues.length || allowedValues.includes(model)) {
            await proc.withTimeout(proc.conn.setSessionConfigOption({ sessionId: externalSessionId, configId: String(firstOpt.id || 'model'), value: model }), 5000, 'set model');
          }
        } catch { /* non-fatal */ }
      }
    }

    pooled.quarantined = false;
    pooled.currentTurnId = input.turnId;
    pooled.emitEvent = input.emitEvent;
    const activePooled = pooled;
    const onAbort = () => { activePooled.proc.conn.cancel({ sessionId: activePooled.externalSessionId }).catch(() => undefined); };
    input.signal.addEventListener('abort', onAbort, { once: true });
    if (input.signal.aborted) onAbort();

    const timeoutMs = input.promptTimeoutMs ?? 30 * 60_000;
    const graceMs = input.cancelGraceMs ?? 3000;
    let rpcSettled = false;
    let notifyRpcSettled: (() => void) | null = null;
    const promptRaw = activePooled.proc.conn.prompt({ sessionId: activePooled.externalSessionId, prompt: [{ type: 'text', text: systemPreamble ? `${systemPreamble}\n\n---\n\n${input.promptText}` : input.promptText }] });
    void promptRaw.then(() => { rpcSettled = true; notifyRpcSettled?.(); }, () => { rpcSettled = true; notifyRpcSettled?.(); });

    try {
      const res = await activePooled.proc.withTimeout(promptRaw, timeoutMs, 'ACP session/prompt');
      return { externalSessionId: activePooled.externalSessionId, stopReason: res.stopReason || 'end_turn', error: null };
    } catch (err) {
      if (input.signal.aborted && (err as { code?: unknown })?.code !== 'ACP_TIMEOUT') {
        return { externalSessionId: activePooled.externalSessionId, stopReason: 'cancelled', error: null };
      }
      const code = (err as { code?: number | string })?.code;
      if (code === 'ACP_TIMEOUT') {
        activePooled.quarantined = true;
        activePooled.currentTurnId = null;
        activePooled.proc.cancelPermissionsForSession(activePooled.externalSessionId);
        void activePooled.proc.withTimeout(activePooled.proc.conn.cancel({ sessionId: activePooled.externalSessionId }), 1000, 'external ACP session/cancel').catch(() => undefined);

        const settledInGrace = rpcSettled || activePooled.proc.isClosed || await new Promise<boolean>((resolve) => {
          const timer = setTimeout(() => { notifyRpcSettled = null; resolve(false); }, graceMs);
          notifyRpcSettled = () => { clearTimeout(timer); notifyRpcSettled = null; resolve(true); };
        });

        // Never reuse an ACP process after a prompt timeout; retire it so late output cannot reach another turn.
        if (this.acpPool.get(sessionKey) === activePooled) this.acpPool.delete(sessionKey);
        for (const [k, v] of this.externalKeyToSessionKey) if (v === sessionKey) this.externalKeyToSessionKey.delete(k);
        await activePooled.proc.stop().catch(() => undefined);

        return {
          externalSessionId: activePooled.externalSessionId,
          stopReason: 'interrupted',
          error: {
            dataCode: 'TURN_TIMEOUT',
            message: `External ACP prompt timed out after ${timeoutMs}ms (settled within grace: ${settledInGrace ? 'yes' : 'no'}); engine process retired and turn outcome is uncertain`,
          },
        };
      }
      if (input.signal.aborted) return { externalSessionId: activePooled.externalSessionId, stopReason: 'cancelled', error: null };
      if (code === -32000) {
        return { externalSessionId: activePooled.externalSessionId, stopReason: 'error', error: { code: 401, dataCode: 'AUTH_REQUIRED', message: 'Agent session requires sign-in. Open Settings → Providers and click Reconnect.' } };
      }
      return { externalSessionId: activePooled.externalSessionId, stopReason: 'error', error: { dataCode: typeof code === 'number' ? String(code) : undefined, message: errStringMessage(err) } };
    } finally {
      input.signal.removeEventListener('abort', onAbort);
      activePooled.currentTurnId = null;
    }
  }
}
