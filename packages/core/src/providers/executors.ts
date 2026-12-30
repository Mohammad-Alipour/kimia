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

export interface ExternalTurnInput {
  connectionId: string;
  model: string | null;
  turnId: string;
  promptText: string;
  systemPreamble: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  cwd: string;
  externalSessionId: string | null;
  signal: AbortSignal;
  emitEvent: (ev: ProviderEvent) => void;
}

export interface ExternalTurnResult {
  externalSessionId?: string | null;
  stopReason: string;
  error?: { code?: number; message: string; dataCode?: string } | null;
}

export interface ExternalTurnExecutor {
  handlesAgent(agentId: string): boolean;
  getConnectionIdForAgent(agentId: string): string | null;
  getModelForAgent(agentId: string): string | null;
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
}

interface PendingCliProc {
  child: ChildProcessWithoutNullStreams;
  connectionId: string;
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
  if (record.providerId === 'openai-codex' || record.providerId === 'openai-api') return 'gpt-4o-mini';
  if (record.providerId === 'anthropic-claude' || record.providerId === 'anthropic-api') return 'claude-sonnet-4-5';
  if (record.providerId === 'google-gemini' || record.providerId === 'gemini-api') return 'gemini-2.5-flash';
  return '';
}

export function errorResultFrom(err: unknown, aborted = false): ExternalTurnResult {
  if (aborted) return { stopReason: 'cancelled', error: null };
  const code = (err as { code?: string | number })?.code;
  const msg = (err as { message?: string })?.message || String(err);
  return {
    stopReason: 'error',
    error: {
      ...(code === -32000 ? { code: 401 } : code === 'AUTH_REQUIRED' ? { code: 401 } : {}),
      dataCode: typeof code === 'string' ? code : undefined,
      message: msg.slice(0, 1200),
    },
  };
}

function errStringMessage(err: unknown): string {
  const e = err as { message?: string; data?: unknown; code?: unknown };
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
  private activeCliBySession = new Map<string, PendingCliProc>();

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
  ) {}

  handlesAgent(agentId: string): boolean {
    return this.manager.getAgentAssignment(agentId).connectionId !== DEFAULT_KIMI_CONNECTION_ID;
  }

  getConnectionIdForAgent(agentId: string): string | null {
    return this.manager.getAgentAssignment(agentId).connectionId;
  }

  getModelForAgent(agentId: string): string | null {
    return this.manager.getAgentAssignment(agentId).model;
  }

  listSessionKeys(): string[] {
    return [...this.acpPool.keys()];
  }

  respondPermission(sessionKey: string, externalKey: string, optionId: string | null): boolean {
    const key = this.externalKeyToSessionKey.get(externalKey);
    if (key && key !== sessionKey) return false;
    const pooled = this.acpPool.get(sessionKey);
    if (!pooled) return false;
    this.externalKeyToSessionKey.delete(externalKey);
    return pooled.proc.resolvePermission(externalKey, optionId);
  }

  async closeSession(sessionKey: string): Promise<void> {
    const pooled = this.acpPool.get(sessionKey);
    this.acpPool.delete(sessionKey);
    if (pooled) {
      try { await pooled.proc.conn.closeSession({ sessionId: pooled.externalSessionId }); } catch { /* optional ACP capability */ }
      await pooled.proc.stop().catch(() => undefined);
    }
    const cli = this.activeCliBySession.get(sessionKey);
    if (cli) {
      try { cli.child.kill('SIGKILL'); } catch { /* ignore */ }
      this.activeCliBySession.delete(sessionKey);
    }
  }

  async closeConnectionSessions(connectionId: string): Promise<void> {
    const keys: string[] = [];
    for (const [k, p] of this.acpPool) if (p.connectionId === connectionId) keys.push(k);
    for (const [k, c] of this.activeCliBySession) if (c.connectionId === connectionId) keys.push(k);
    for (const k of keys) await this.closeSession(k);
  }

  async disposeAll(): Promise<void> {
    for (const k of [...this.acpPool.keys()]) await this.closeSession(k);
  }

  async execute(sessionKey: string, input: ExternalTurnInput): Promise<ExternalTurnResult> {
    const record = input.connectionId && input.connectionId !== DEFAULT_KIMI_CONNECTION_ID ? this.manager.getStoredInternal(input.connectionId) : null;
    if (!record) return { stopReason: 'error', error: { message: 'Assigned provider connection no longer exists. Choose another engine for this agent.' } };

    const model = input.model || record.defaultModel || record.models[0]?.id || fallbackModelFor(record);
    try {
      if (record.transportKind === 'api' || record.transportKind === 'local') {
        return await this.executeApi(record, model, input);
      }
      if (record.transportKind === 'cli') {
        return await this.executeCli(sessionKey, record, model, input);
      }
      if (record.transportKind === 'acp') {
        return await this.executeAcp(sessionKey, record, model, input);
      }
      return { stopReason: 'error', error: { message: 'Unsupported connection transport for external execution' } };
    } catch (err) {
      if (input.signal.aborted || (err instanceof AppError && err.code === 'TURN_CANCELLED')) return { stopReason: 'cancelled', error: null };
      return errorResultFrom(err);
    }
  }

  private async executeApi(record: StoredProviderConnection, model: string, input: ExternalTurnInput): Promise<ExternalTurnResult> {
    if (!model) throw new AppError('MODEL_REQUIRED', 'No model selected for this connection. Choose or enter a model in Settings → Providers.');
    const key = this.manager.getDecryptedKeyForExecution(record.secretRef);
    const style = record.apiStyle || 'openai';
    const baseUrl = record.baseUrl!;
    const emitDelta = (t: string) => {
      if (t) input.emitEvent({ type: 'text_delta', text: t, messageId: null, turnId: input.turnId, externalTurnId: null });
    };
    const emitThought = (t: string) => {
      if (t) input.emitEvent({ type: 'thought_delta', text: t, turnId: input.turnId, messageId: null });
    };

    if (style === 'ollama') {
      const messages: ChatMessageInput[] = [
        ...(input.systemPreamble ? [{ role: 'system', content: input.systemPreamble } as ChatMessageInput] : []),
        ...input.history.map((m) => ({ role: m.role, content: m.content } as ChatMessageInput)),
        { role: 'user', content: input.promptText },
      ];
      await streamOllamaChat({ baseUrl, model, messages, signal: input.signal, onText: emitDelta });
      return { externalSessionId: null, stopReason: input.signal.aborted ? 'cancelled' : 'end_turn' };
    }

    if (style === 'anthropic') {
      if (!key) throw new AppError('AUTH_REQUIRED', 'Anthropic API key missing for this connection');
      const conv = mergeConsecutiveRoles([...input.history, { role: 'user', content: input.promptText }]);
      await streamAnthropicChat({ baseUrl, apiKey: key, model, system: input.systemPreamble, messages: conv, signal: input.signal, onText: emitDelta, onReasoning: emitThought });
      return { externalSessionId: null, stopReason: input.signal.aborted ? 'cancelled' : 'end_turn' };
    }

    if (style === 'gemini') {
      if (!key) throw new AppError('AUTH_REQUIRED', 'Gemini API key missing for this connection');
      const conv = mergeConsecutiveRoles([...input.history, { role: 'user', content: input.promptText }]);
      await streamGeminiChat({ baseUrl, apiKey: key, model, system: input.systemPreamble, messages: conv, signal: input.signal, onText: emitDelta, onReasoning: emitThought });
      return { externalSessionId: null, stopReason: input.signal.aborted ? 'cancelled' : 'end_turn' };
    }

    const messages: ChatMessageInput[] = [
      ...(input.systemPreamble ? [{ role: 'system', content: input.systemPreamble } as ChatMessageInput] : []),
      ...input.history.map((m) => ({ role: m.role, content: m.content } as ChatMessageInput)),
      { role: 'user', content: input.promptText },
    ];
    await streamOpenAiChat({ baseUrl, apiKey: key, model, messages, signal: input.signal, onText: emitDelta, onReasoning: emitThought });
    return { externalSessionId: null, stopReason: input.signal.aborted ? 'cancelled' : 'end_turn' };
  }

  private async executeCli(sessionKey: string, record: StoredProviderConnection, model: string, input: ExternalTurnInput): Promise<ExternalTurnResult> {
    const binary = record.binaryPath!;
    const key = this.manager.getDecryptedKeyForExecution(record.secretRef);
    const extraEnv: Record<string, string> = {};
    if (key) {
      const envKey = record.envKeyName || (record.cliKind === 'cursor' ? 'CURSOR_API_KEY' : record.cliKind === 'claude' ? 'ANTHROPIC_API_KEY' : 'OPENAI_API_KEY');
      extraEnv[envKey] = key;
    }
    const env = minimalChildEnv({ ...extraEnv, PATH: [path.dirname(binary), ...defaultCliSearchDirs()].join(':') });
    const cliKind = record.cliKind || 'codex';
    const secrets = key ? [key] : [];

    let args: string[];
    let stdinText: string | null = null;
    let emitPromptMode: 'stdin' | 'argv' = 'stdin';

    if (cliKind === 'claude') {
      args = ['-p', '--output-format', 'stream-json', '--verbose', '--permission-prompts', 'none'];
      if (model) args.push('--model', model);
      if (input.externalSessionId) args.push('--resume', input.externalSessionId);
      else args.push('--session-id', randomUUID());
      const preamble = input.systemPreamble ? `${input.systemPreamble}\n\n---\n\n` : '';
      stdinText = `${preamble}User message to respond to:\n${input.promptText}`;
    } else if (cliKind === 'codex') {
      if (input.externalSessionId) {
        args = ['exec', 'resume', input.externalSessionId, '--json', '--skip-git-repo-check'];
      } else {
        args = ['exec', '--json', '--skip-git-repo-check', '-s', 'read-only'];
        if (model) args.push('-m', model);
      }
      const preamble = !input.externalSessionId && input.systemPreamble ? `${input.systemPreamble}\n\n---\n\n` : '';
      args.push('-');
      stdinText = `${preamble}User message to respond to:\n${input.promptText}`;
    } else {
      // Cursor Agent headless read-only Q&A mode
      args = ['-p', '--output-format', 'stream-json', '--stream-partial-output', '--trust', '--mode', 'ask', '--workspace', input.cwd];
      if (model) args.push('--model', model);
      if (input.externalSessionId) args.push('--resume', input.externalSessionId);
      args.push(input.promptText);
      emitPromptMode = 'argv';
    }
    void emitPromptMode;

    return new Promise<ExternalTurnResult>((resolve) => {
      let settled = false;
      let fullAssistant = '';
      const seenClaudeIds = new Set<string>();
      let capturedSessionId: string | null = input.externalSessionId || null;
      let stderrTail = '';
      let resultError: string | null = null;
      const seenItemIds = new Set<string>();

      const finish = (res: ExternalTurnResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(killTimer);
        input.signal.removeEventListener('abort', onAbort);
        this.activeCliBySession.delete(sessionKey);
        resolve(res);
      };

      let child: ChildProcessWithoutNullStreams;
      try {
        child = spawn(binary, args, {
          cwd: input.cwd,
          env,
          stdio: ['pipe', 'pipe', 'pipe'],
          shell: false,
        });
      } catch (err) {
        resolve(errorResultFrom(err, input.signal.aborted));
        return;
      }

      this.activeCliBySession.set(sessionKey, { child, connectionId: record.id });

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
            if (ev.is_error === true) resultError = String(ev.result || 'Claude Code turn returned an error').slice(0, 500);
            else if (typeof ev.result === 'string' && !fullAssistant.trim() && ev.result) {
              fullAssistant = ev.result;
              input.emitEvent({ type: 'text_delta', text: ev.result, messageId: null, turnId: input.turnId, externalTurnId: capturedSessionId });
            }
          }
        } else if (cliKind === 'codex') {
          if (ev.type === 'item.completed') {
            const item = (ev.item && typeof ev.item === 'object' ? ev.item : {}) as Record<string, unknown>;
            if (item.type === 'agent_message' && typeof item.text === 'string' && item.text) {
              const idKey = typeof item.id === 'string' ? item.id : String(item.text);
              if (!seenItemIds.has(idKey)) {
                seenItemIds.add(idKey);
                fullAssistant += item.text;
                input.emitEvent({ type: 'text_delta', text: item.text, messageId: typeof item.id === 'string' ? item.id : null, turnId: input.turnId, externalTurnId: capturedSessionId });
              }
            }
          } else if (ev.type === 'turn.failed') {
            const errObj = (ev.error && typeof ev.error === 'object' ? ev.error : {}) as Record<string, unknown>;
            resultError = String(errObj.message || ev.message || 'Codex turn failed').slice(0, 500);
          } else if (ev.type === 'error' && typeof ev.message === 'string') {
            resultError = ev.message.slice(0, 500);
          }
        } else {
          // Cursor Agent stream-json (adaptive cumulative vs delta handling)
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
              } else if (!text.includes(fullAssistant.slice(-20)) || !fullAssistant) {
                // Treat as incremental chunk when it does not look like a cumulative prefix.
                const looksLikeRepeat = fullAssistant.endsWith(text);
                if (!looksLikeRepeat) {
                  fullAssistant += text;
                  input.emitEvent({ type: 'text_delta', text, messageId: null, turnId: input.turnId, externalTurnId: capturedSessionId });
                }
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
      child.stderr.on('data', (chunk: string) => {
        stderrTail = (stderrTail + chunk).slice(-4000);
      });

      child.on('error', (err) => {
        finish(errorResultFrom(new AppError('ENGINE_PROCESS_ERROR', `Failed to launch CLI: ${err.message}`), input.signal.aborted));
      });

      child.on('close', (code, _signal) => {
        if (buf.trim()) handleLine(buf);
        if (input.signal.aborted) {
          finish({ externalSessionId: capturedSessionId, stopReason: 'cancelled', error: null });
          return;
        }
        const cleanErr = redactSecretsInText(resultError || (code !== 0 ? `CLI exited with code ${code}: ${stderrTail.trim().split('\n').slice(-3).join(' | ')}` : ''), secrets).slice(0, 600);
        if (code !== 0 || resultError) {
          const isAuth = /auth|login|sign in|api key|unauthorized|401/i.test(cleanErr);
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

  private async executeAcp(sessionKey: string, record: StoredProviderConnection, model: string, input: ExternalTurnInput): Promise<ExternalTurnResult> {
    let pooled = this.acpPool.get(sessionKey) || null;
    const connectionMismatch = pooled && pooled.connectionId !== record.id;
    if (pooled && (pooled.proc.isClosed || connectionMismatch || path.resolve(pooled.cwd) !== path.resolve(input.cwd))) {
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
            const turnId = poolEntry?.currentTurnId || input.turnId;
            const u = params.update as Record<string, unknown>;
            const kind = u.sessionUpdate;
            if (kind === 'agent_message_chunk') {
              const text = extractAcpText(u.content);
              if (text) input.emitEvent({ type: 'text_delta', text, messageId: null, turnId, externalTurnId: params.sessionId });
            } else if (kind === 'agent_thought_chunk') {
              const text = extractAcpText(u.content);
              if (text) input.emitEvent({ type: 'thought_delta', text, turnId, messageId: null });
            } else if (kind === 'tool_call') {
              input.emitEvent({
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
              input.emitEvent({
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
            void poolEntry;
          },
          onProcessExit: () => {
            const poolEntry = this.acpPool.get(sessionKey);
            if (poolEntry && poolEntry.proc === procRef.current) this.acpPool.delete(sessionKey);
          },
        },
      });
      procRef.current = proc;

      let sessionRes;
      try {
        sessionRes = await proc.withTimeout(proc.conn.newSession({ cwd: input.cwd, mcpServers: [] }), 30_000, 'ACP session/new');
      } catch (err) {
        await proc.stop().catch(() => undefined);
        const code = (err as { code?: number }).code;
        if (code === -32000) {
          return { stopReason: 'error', error: { code: 401, dataCode: 'AUTH_REQUIRED', message: `Agent requires sign-in (${errStringMessage(err)}). Open Settings → Providers and click Sign in, or add an API key.` } };
        }
        throw err;
      }

      const externalSessionId = sessionRes.sessionId;
      const newPooled: PooledAcpSession = { sessionKey, proc, externalSessionId, cwd: input.cwd, connectionId: record.id, currentTurnId: input.turnId };
      this.acpPool.set(sessionKey, newPooled);
      pooled = newPooled;

      // Apply selected model via ACP session config option when the agent exposes a model selector.
      const modelOpts = ((sessionRes.configOptions || []) as Array<Record<string, unknown>>).filter((o) => o.id === 'model' || o.category === 'model');
      if (model && modelOpts.length) {
        const firstOpt = modelOpts[0];
        const rawOpts = Array.isArray(firstOpt.options) ? firstOpt.options : [];
        const allowedValues = rawOpts.map((item) => String((item as Record<string, unknown>).value ?? '')).filter(Boolean);
        const optId = String(firstOpt.id || 'model');
        try {
          if (!allowedValues.length || allowedValues.includes(model)) {
            await proc.withTimeout(proc.conn.setSessionConfigOption({ sessionId: externalSessionId, configId: optId, value: model }), 5000, 'set model');
          }
        } catch {
          // Non-fatal: agent default model remains active and error is surfaced if rejected at prompt time.
        }
      }
    }

    pooled.currentTurnId = input.turnId;
    const activePooled = pooled;
    const onAbort = () => {
      activePooled.proc.conn.cancel({ sessionId: activePooled.externalSessionId }).catch(() => undefined);
    };
    input.signal.addEventListener('abort', onAbort, { once: true });

    const promptBlocks: Array<{ type: 'text'; text: string }> = [];
    if (input.history.length === 0 && input.systemPreamble) {
      promptBlocks.push({ type: 'text', text: `${input.systemPreamble}\n\n---\n\nUser message:\n${input.promptText}` });
    } else {
      promptBlocks.push({ type: 'text', text: input.promptText });
    }

    try {
      const res = await activePooled.proc.withTimeout(
        activePooled.proc.conn.prompt({ sessionId: activePooled.externalSessionId, prompt: promptBlocks }),
        30 * 60_000,
        'ACP session/prompt',
      );
      return { externalSessionId: activePooled.externalSessionId, stopReason: res.stopReason || 'end_turn', error: null };
    } catch (err) {
      if (input.signal.aborted) return { externalSessionId: activePooled.externalSessionId, stopReason: 'cancelled', error: null };
      const code = (err as { code?: number }).code;
      if (code === -32000) {
        return { externalSessionId: activePooled.externalSessionId, stopReason: 'error', error: { code: 401, dataCode: 'AUTH_REQUIRED', message: 'Agent session requires sign-in. Open Settings → Providers and click Sign in.' } };
      }
      return { externalSessionId: activePooled.externalSessionId, stopReason: 'error', error: { dataCode: typeof code === 'number' ? String(code) : undefined, message: errStringMessage(err) } };
    } finally {
      input.signal.removeEventListener('abort', onAbort);
      activePooled.currentTurnId = null;
    }
  }
}
