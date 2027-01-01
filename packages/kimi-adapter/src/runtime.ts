import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type {
  ContentBlock,
  McpServer,
  PermissionOption,
  RequestPermissionRequest,
  SessionNotification,
} from '@agentclientprotocol/sdk';
import type { ProviderCapabilitiesSummary, ProviderEvent, SessionConfigOption } from '@kimi-bot/protocol';
import { AppError } from '@kimi-bot/protocol';
import { AcpProcess, type SpawnAcpOptions } from './process.js';
import { classifyOperation, mapConfigOptions, optionValues, summarizeCapabilities, updateKind } from './normalize.js';

export interface RuntimeHooks {
  onEvent(sessionKey: string, event: ProviderEvent, meta?: { replay?: boolean }): void;
  onPermissionRequest(info: {
    externalKey: string;
    sessionKey: string;
    externalSessionId: string;
    toolCallId: string | null;
    toolTitle: string;
    toolKind: string | null;
    rawInput: unknown;
    locations: string[];
    options: PermissionOption[];
  }): void;
  onElicitationRequest?(info: {
    externalKey: string;
    sessionKey: string | null;
    message: string;
    requestedSchema: Record<string, unknown> | null;
    url: string | null;
  }): void;
  onFsRead?(sessionKey: string, path: string, line?: number | null, limit?: number | null): Promise<string>;
  onFsWrite?(sessionKey: string, path: string, content: string): Promise<void>;
  onTerminalCreate?(sessionKey: string, params: { command: string; args: string[]; cwd?: string | null; outputByteLimit?: number | null }): Promise<string>;
  onTerminalOutput?(terminalId: string): { output: string; truncated: boolean; exitStatus?: { exitCode?: number | null; signal?: string | null } | null };
  onTerminalRelease?(terminalId: string): void;
  onTerminalKill?(terminalId: string): void;
  onTerminalWait?(terminalId: string): Promise<{ exitCode?: number | null; signal?: string | null }>;
  onProcessExit?(sessionKeys: string[], info: { code: number | null; signal: string | null; expected: boolean }): void;
  onSessionClosed?(sessionKey: string): void;
}

export interface McpStdioGatewaySpec {
  name: string;
  command: string;
  args: string[];
  env: Record<string, string>;
}

export interface OpenSessionInput {
  sessionKey: string;
  binaryPath: string;
  cwd: string;
  externalSessionId?: string | null;
  loadWithReplay?: boolean;
  additionalDirectories?: string[];
  mcpServers?: McpServer[];
  gatewayMcp?: McpStdioGatewaySpec | null;
  modelPref?: string | null;
  thinkingPref?: string | null;
  modeId?: string | null;
  fsCapable?: boolean;
  terminalCapable?: boolean;
  elicitationCapable?: boolean;
  initializeTimeoutMs?: number;
  promptTimeoutMs?: number;
  cancelGraceMs?: number;
  extraEnv?: Record<string, string>;
}

export interface LiveSessionInfo {
  sessionKey: string;
  externalSessionId: string;
  cwd: string;
  pid: number | undefined;
  alive: boolean;
  configOptions: SessionConfigOption[];
  modes: { currentModeId: string; availableModes: Array<{ id: string; name: string; description?: string | null }> } | null;
  currentModeId: string | null;
  capabilities: ProviderCapabilitiesSummary;
  activeTurnId: string | null;
  recoveryRequired: boolean;
  queuedCount: number;
  authMethods: Array<Record<string, unknown>>;
  agentInfo?: Record<string, unknown> | null;
  protocolVersion?: number;
}

interface ActiveTurn {
  turnId: string;
  startedAt: string;
  settled: boolean;
  timedOut: boolean;
  rpcSettled: boolean;
  notifyRpcSettled?: () => void;
}

interface QueuedTurn {
  turnId: string;
  blocks: ContentBlock[];
}

interface LiveSession {
  sessionKey: string;
  externalSessionId: string;
  cwd: string;
  process: AcpProcess;
  configOptions: SessionConfigOption[];
  modes: LiveSessionInfo['modes'];
  currentModeId: string | null;
  capabilities: ProviderCapabilitiesSummary;
  activeTurn: ActiveTurn | null;
  queue: QueuedTurn[];
  contextPreamble: string | null;
  defaultMcpServers: McpServer[];
  additionalDirectories: string[];
  closed: boolean;
  recoveryRequired: boolean;
  promptTimeoutMs: number;
  cancelGraceMs: number;
  loadingReplay?: boolean;
  closeNotified?: boolean;
}

const MAX_QUEUE_PER_SESSION = 20;
const DEFAULT_PROMPT_TIMEOUT_MS = 30 * 60 * 1000;
const DEFAULT_CANCEL_GRACE_MS = 5000;
const SAFE_MODES = new Set(['default', 'plan']);

export class KimiRuntime {
  private processes = new Set<AcpProcess>();
  private processHooks = new Map<AcpProcess, SpawnAcpOptions['hooks']>();
  private sessions = new Map<string, LiveSession>();
  private byExternalId = new Map<string, string>();
  private openInFlight = new Map<string, { promise: Promise<LiveSessionInfo>; externalSessionId: string | null | undefined }>();
  private hooks: RuntimeHooks;
  private closed = false;

  constructor(hooks: RuntimeHooks) {
    this.hooks = hooks;
  }

  private emit(sessionKey: string, event: ProviderEvent, meta?: { replay?: boolean }): void {
    const s = this.sessions.get(sessionKey);
    const replay = meta?.replay ?? Boolean(s?.loadingReplay);
    this.hooks.onEvent(sessionKey, event, { replay });
  }

  private getProcess(session: LiveSession): AcpProcess | null {
    if (session.process.isClosed) return null;
    return session.process;
  }

  private async acquireProcess(input: OpenSessionInput): Promise<AcpProcess> {
    const poolKey = this.poolKey(input);
    // Dedicated ACP subprocess per live engine session so parallel turns (especially parent delegating to child
    // while waiting on its own MCP tool) never block each other on a shared model lane or MCP connection.
    void poolKey;
    const hooks: SpawnAcpOptions['hooks'] = {
      onSessionUpdate: (params: SessionNotification) => this.handleSessionUpdate(params),
      onPermissionRequest: (externalKey, params) => this.handlePermissionRequest(externalKey, params),
      onElicitationRequest: input.elicitationCapable !== false
        ? (externalKey, params) => {
            const sessionId = 'sessionId' in params && params.sessionId ? String(params.sessionId) : null;
            const sessionKey = sessionId ? this.byExternalId.get(sessionId) ?? null : null;
            this.hooks.onElicitationRequest?.({
              externalKey,
              sessionKey,
              message: params.message,
              requestedSchema: 'requestedSchema' in params ? (params.requestedSchema as unknown as Record<string, unknown>) : null,
              url: 'url' in params ? String(params.url) : null,
            });
          }
        : undefined,
      onFsRead: input.fsCapable
        ? async (params) => {
            const sessionKey = this.byExternalId.get(params.sessionId);
            if (!sessionKey || !this.hooks.onFsRead) throw new Error('Filesystem access denied: unregistered session');
            const content = await this.hooks.onFsRead(sessionKey, params.path, params.line, params.limit);
            return { content };
          }
        : undefined,
      onFsWrite: input.fsCapable
        ? async (params) => {
            const sessionKey = this.byExternalId.get(params.sessionId);
            const session = sessionKey ? this.sessions.get(sessionKey) : undefined;
            if (!sessionKey || !session || session.closed || session.recoveryRequired || !this.hooks.onFsWrite) {
              throw new Error('Filesystem access denied: session turn inactive or quarantined');
            }
            await this.hooks.onFsWrite(sessionKey, params.path, params.content);
            return {};
          }
        : undefined,
      onTerminalCreate: input.terminalCapable
        ? async (params) => {
            const sessionKey = this.byExternalId.get(params.sessionId);
            const session = sessionKey ? this.sessions.get(sessionKey) : undefined;
            if (!sessionKey || !session || session.closed || session.recoveryRequired || !this.hooks.onTerminalCreate) {
              throw new Error('Terminal access denied: session turn inactive or quarantined');
            }
            const terminalId = await this.hooks.onTerminalCreate(sessionKey, {
              command: params.command,
              args: params.args ?? [],
              cwd: params.cwd,
              outputByteLimit: params.outputByteLimit,
            });
            return { terminalId };
          }
        : undefined,
      onTerminalOutput: input.terminalCapable
        ? async (params) => {
            if (!this.hooks.onTerminalOutput) throw new Error('Terminal access denied');
            return this.hooks.onTerminalOutput(params.terminalId) as never;
          }
        : undefined,
      onTerminalRelease: input.terminalCapable
        ? async (params) => {
            this.hooks.onTerminalRelease?.(params.terminalId);
            return {};
          }
        : undefined,
      onTerminalWait: input.terminalCapable
        ? async (params) => {
            if (!this.hooks.onTerminalWait) throw new Error('Terminal access denied');
            const status = await this.hooks.onTerminalWait(params.terminalId);
            return status;
          }
        : undefined,
      onTerminalKill: input.terminalCapable
        ? async (params) => {
            this.hooks.onTerminalKill?.(params.terminalId);
            return {};
          }
        : undefined,
      onProcessExit: (info) => this.handleProcessExit(proc, info),
      onStderrLine: undefined,
    };

    const proc = await AcpProcess.start({
      binaryPath: input.binaryPath,
      cwd: input.cwd,
      extraEnv: input.extraEnv,
      fsCapable: input.fsCapable,
      terminalCapable: input.terminalCapable,
      elicitationCapable: input.elicitationCapable ?? true,
      noticesCapable: true,
      hooks,
      timeoutMs: input.initializeTimeoutMs ?? 20000,
    });
    void poolKey;
    this.processes.add(proc);
    this.processHooks.set(proc, hooks);
    return proc;
  }

  private poolKey(input: OpenSessionInput): string {
    return [input.binaryPath, `fs=${input.fsCapable ? 1 : 0}`, `term=${input.terminalCapable ? 1 : 0}`].join('|');
  }

  private buildAcpMcpServers(input: OpenSessionInput): McpServer[] {
    const list: McpServer[] = [...(input.mcpServers ?? [])];
    if (input.gatewayMcp) {
      list.push({
        name: input.gatewayMcp.name,
        command: input.gatewayMcp.command,
        args: input.gatewayMcp.args,
        env: Object.entries(input.gatewayMcp.env).map(([name, value]) => ({ name, value })),
      });
    }
    return list;
  }

  openSession(input: OpenSessionInput): Promise<LiveSessionInfo> {
    if (this.closed) return Promise.reject(new AppError('RUNTIME_CLOSED', 'Runtime is closed'));
    const inflight = this.openInFlight.get(input.sessionKey);
    if (inflight) {
      if ((inflight.externalSessionId ?? null) !== (input.externalSessionId ?? null)) {
        return Promise.reject(new AppError('SESSION_CONFLICT', 'Session key is already opening with a different external session ID'));
      }
      return inflight.promise;
    }
    const promise = this.doOpenSession(input).finally(() => {
      if (this.openInFlight.get(input.sessionKey)?.promise === promise) this.openInFlight.delete(input.sessionKey);
    });
    this.openInFlight.set(input.sessionKey, { promise, externalSessionId: input.externalSessionId });
    return promise;
  }

  private async doOpenSession(input: OpenSessionInput): Promise<LiveSessionInfo> {
    if (this.closed) throw new AppError('RUNTIME_CLOSED', 'Runtime is closed');
    if (!path.isAbsolute(input.cwd)) throw new AppError('INVALID_CWD', 'Workspace cwd must be an absolute path');
    if (input.modeId && !SAFE_MODES.has(input.modeId)) {
      throw new AppError('UNSAFE_MODE_BLOCKED', 'Kimi Bot only permits Default (Always Ask) and Plan modes');
    }

    const existing = this.sessions.get(input.sessionKey);
    if (existing && !existing.closed && !existing.process.isClosed) {
      if (existing.recoveryRequired) {
        // Explicit openSession is the recovery boundary for a quarantined session.
        await this.closeSession(existing.sessionKey).catch(() => undefined);
      } else {
        if (input.externalSessionId && input.externalSessionId !== existing.externalSessionId) {
          throw new AppError('SESSION_CONFLICT', 'Session key is already bound to a different engine session');
        }
        return this.info(existing);
      }
    }
    if (existing && this.sessions.get(input.sessionKey) === existing) this.removeSessionRecord(existing);

    if (!this.sessions.has(input.sessionKey) && this.sessions.size >= 8) {
      const idleEntry = [...this.sessions.values()].find((x) => !x.activeTurn && !x.closed);
      if (idleEntry) await this.closeSession(idleEntry.sessionKey).catch(() => undefined);
    }

    let spawnedProc: AcpProcess | null = null;
    const mcpServers = this.buildAcpMcpServers(input);
    const addDirs = input.additionalDirectories ?? [];
    const permissionMode = input.modeId ?? 'default';
    if (!SAFE_MODES.has(permissionMode)) throw new AppError('UNSAFE_MODE_BLOCKED', 'Mode is not permitted');

    let externalSessionId = '';
    let rawConfig: unknown = null;
    let rawModes: LiveSessionInfo['modes'] = null;
    let isReplayLoad = false;

    try {
      const proc = await this.acquireProcess(input);
      spawnedProc = proc;
      const caps = summarizeCapabilities(proc.initResponse!);
      if (this.closed) throw new AppError('RUNTIME_CLOSED', 'Runtime closed while opening session');
      if (input.externalSessionId) {
        if (caps.resumeSession && !input.loadWithReplay) {
          const res = await proc.withTimeout(
            proc.conn.resumeSession({
              sessionId: input.externalSessionId,
              cwd: input.cwd,
              additionalDirectories: addDirs.length ? addDirs : undefined,
              mcpServers,
            }),
            30000,
            'session/resume',
          );
          externalSessionId = input.externalSessionId;
          rawConfig = res.configOptions;
          rawModes = (res.modes as LiveSessionInfo['modes']) ?? null;
        } else if (caps.loadSession) {
          isReplayLoad = true;
          externalSessionId = input.externalSessionId;
          const preSession: LiveSession = {
            sessionKey: input.sessionKey,
            externalSessionId,
            cwd: input.cwd,
            process: proc,
            configOptions: [],
            modes: null,
            currentModeId: permissionMode,
            capabilities: caps,
            activeTurn: null,
            queue: [],
            contextPreamble: null,
            defaultMcpServers: mcpServers,
            additionalDirectories: addDirs,
            closed: false,
            recoveryRequired: false,
            promptTimeoutMs: input.promptTimeoutMs ?? DEFAULT_PROMPT_TIMEOUT_MS,
            cancelGraceMs: input.cancelGraceMs ?? DEFAULT_CANCEL_GRACE_MS,
            loadingReplay: true,
          };
          this.sessions.set(input.sessionKey, preSession);
          this.byExternalId.set(input.externalSessionId, input.sessionKey);
          try {
            const res = await proc.withTimeout(
              proc.conn.loadSession({
                sessionId: input.externalSessionId,
                cwd: input.cwd,
                additionalDirectories: addDirs.length ? addDirs : undefined,
                mcpServers,
              }),
              60000,
              'session/load',
            );
            rawConfig = res.configOptions;
            rawModes = (res.modes as LiveSessionInfo['modes']) ?? null;
          } catch (err) {
            preSession.closed = true;
            this.sessions.delete(input.sessionKey);
            this.byExternalId.delete(externalSessionId);
            throw err;
          }
          // Complete existing pre-registered session and preserve context flags.
          preSession.loadingReplay = false;
          preSession.configOptions = mapConfigOptions(rawConfig);
          preSession.modes = rawModes;
          preSession.currentModeId = rawModes?.currentModeId ?? permissionMode;
          if (input.modelPref) {
            const opt = preSession.configOptions.find((o) => o.id === 'model');
            const vals = optionValues(opt);
            if (!opt || !vals.includes(input.modelPref)) throw new AppError('INVALID_OPTION_VALUE', `Preferred model '${input.modelPref}' is not offered on resume`);
            const mr = await proc.withTimeout(proc.conn.setSessionConfigOption({ sessionId: externalSessionId, configId: 'model', value: input.modelPref }), 15000, 'set model');
            preSession.configOptions = mapConfigOptions(mr.configOptions);
          }
          if (input.thinkingPref) {
            const opt = preSession.configOptions.find((o) => o.id === 'thinking');
            const vals = optionValues(opt);
            if (!opt || !vals.includes(input.thinkingPref)) throw new AppError('INVALID_OPTION_VALUE', `Preferred thinking '${input.thinkingPref}' is not offered on resume`);
            const tr = await proc.withTimeout(proc.conn.setSessionConfigOption({ sessionId: externalSessionId, configId: 'thinking', value: input.thinkingPref }), 15000, 'set thinking');
            preSession.configOptions = mapConfigOptions(tr.configOptions);
          }
          await proc.withTimeout(proc.conn.setSessionMode({ sessionId: externalSessionId, modeId: permissionMode }), 15000, 'set mode');
          preSession.currentModeId = permissionMode;
          return this.info(preSession);
        } else {
          throw new AppError('RESUME_UNSUPPORTED', 'Kimi CLI does not support resuming this session');
        }
      } else {
        const res = await proc.withTimeout(
          proc.conn.newSession({ cwd: input.cwd, mcpServers, additionalDirectories: addDirs.length ? addDirs : undefined }),
          30000,
          'session/new',
        );
        externalSessionId = res.sessionId;
        rawConfig = res.configOptions;
        rawModes = (res.modes as LiveSessionInfo['modes']) ?? null;
      }

      const session: LiveSession = {
        sessionKey: input.sessionKey,
        externalSessionId,
        cwd: input.cwd,
        process: proc,
        configOptions: mapConfigOptions(rawConfig),
        modes: rawModes,
        currentModeId: rawModes?.currentModeId ?? permissionMode,
        capabilities: caps,
        activeTurn: null,
        queue: [],
        contextPreamble: null,
        defaultMcpServers: mcpServers,
        additionalDirectories: addDirs,
        closed: false,
        recoveryRequired: false,
        promptTimeoutMs: input.promptTimeoutMs ?? DEFAULT_PROMPT_TIMEOUT_MS,
        cancelGraceMs: input.cancelGraceMs ?? DEFAULT_CANCEL_GRACE_MS,
      };

      // CRITICAL (observed on Kimi CLI 2.11.0): session/new may report currentModeId 'default'
      // while engine permission mode is NOT initialized to 'manual' until session/set_mode is
      // explicitly called (permission.set_mode event in session wire). Never skip this call.
      await proc.withTimeout(proc.conn.setSessionMode({ sessionId: externalSessionId, modeId: permissionMode }), 15000, 'session/set_mode');
      session.currentModeId = permissionMode;

      // Apply model / thinking only from negotiated options.
      for (const [configId, pref] of [
        ['model', input.modelPref],
        ['thinking', input.thinkingPref],
      ] as const) {
        if (!pref) continue;
        const opt = session.configOptions.find((o) => o.id === configId);
        const vals = optionValues(opt);
        if (!opt || vals.length === 0) throw new AppError('UNSUPPORTED_OPTION', `Session does not expose config option '${configId}'`);
        if (!vals.includes(pref)) {
          throw new AppError('INVALID_OPTION_VALUE', `Model/thinking value '${pref}' is not offered by the provider for ${configId}`, { values: vals });
        }
        const res = await proc.withTimeout(proc.conn.setSessionConfigOption({ sessionId: externalSessionId, configId, value: pref }), 15000, 'session/set_config_option');
        session.configOptions = mapConfigOptions(res.configOptions);
      }

      this.sessions.set(session.sessionKey, session);
      this.byExternalId.set(externalSessionId, session.sessionKey);
      if (isReplayLoad) {
        // Mark session replayed; core deduplicates persisted messages by external_message_id.
        void isReplayLoad;
      }
      return this.info(session);
    } catch (err) {
      for (const k of [externalSessionId, input.externalSessionId]) {
        if (k && this.byExternalId.get(k) === input.sessionKey) this.byExternalId.delete(k);
      }
      const partial = this.sessions.get(input.sessionKey);
      if (partial && partial.process === spawnedProc) {
        partial.closeNotified = true;
        this.sessions.delete(input.sessionKey);
        this.hooks.onSessionClosed?.(input.sessionKey);
      }
      if (spawnedProc) {
        this.processes.delete(spawnedProc);
        this.processHooks.delete(spawnedProc);
        await spawnedProc.stop().catch(() => undefined);
      }
      if (err instanceof AppError) throw err;
      const msg = (err as Error).message || String(err);
      const code = (err as { code?: number }).code;
      if (code === -32000 || /auth/i.test(msg)) {
        throw new AppError('AUTH_REQUIRED', `Kimi authentication required: ${msg}`);
      }
      throw new AppError('SESSION_OPEN_FAILED', msg);
    }
  }

  info(session: LiveSession): LiveSessionInfo {
    return {
      sessionKey: session.sessionKey,
      externalSessionId: session.externalSessionId,
      cwd: session.cwd,
      pid: this.getProcess(session)?.pid,
      alive: Boolean(this.getProcess(session)),
      configOptions: session.configOptions,
      modes: session.modes,
      currentModeId: session.currentModeId,
      capabilities: session.capabilities,
      activeTurnId: session.activeTurn?.turnId ?? null,
      recoveryRequired: session.recoveryRequired,
      queuedCount: session.queue.length,
      authMethods: (session.process.initResponse?.authMethods ?? []) as Array<Record<string, unknown>>,
      agentInfo: (session.process.initResponse?.agentInfo ?? null) as Record<string, unknown> | null,
      protocolVersion: session.process.initResponse?.protocolVersion ?? 1,
    };
  }

  getSessionInfo(sessionKey: string): LiveSessionInfo | null {
    const s = this.sessions.get(sessionKey);
    return s ? this.info(s) : null;
  }

  listLiveSessions(): LiveSessionInfo[] {
    return [...this.sessions.values()].filter((s) => !s.closed).map((s) => this.info(s));
  }

  setContextPreamble(sessionKey: string, preamble: string | null): void {
    const s = this.sessions.get(sessionKey);
    if (s) s.contextPreamble = preamble;
  }

  submitPrompt(sessionKey: string, input: { text: string; blocks?: ContentBlock[]; turnId?: string }): { turnId: string; queued: boolean; position: number } {
    const s = this.sessions.get(sessionKey);
    if (!s || s.closed) throw new AppError('SESSION_NOT_OPEN', 'Engine session is not open');
    if (s.recoveryRequired) {
      throw new AppError('SESSION_RECOVERY_REQUIRED', 'A previous turn on this session timed out with uncertain outcome. Recover the session explicitly before sending new prompts.');
    }
    if (!this.getProcess(s)) throw new AppError('ENGINE_DISCONNECTED', 'Kimi ACP process is not running');
    const turnId = input.turnId ?? randomUUID();
    const text = input.text;
    const blocks = buildPromptBlocks(text, input.blocks);
    if (s.activeTurn || s.queue.length > 0) {
      if (s.queue.length >= MAX_QUEUE_PER_SESSION) throw new AppError('QUEUE_FULL', 'Session prompt queue is full');
      s.queue.push({ turnId, blocks });
      return { turnId, queued: true, position: s.queue.length };
    }
    this.startTurn(s, turnId, blocks);
    return { turnId, queued: false, position: 0 };
  }

  private startTurn(s: LiveSession, turnId: string, blocks: ContentBlock[]): void {
    if (s.closed || s.recoveryRequired) return;
    const proc = this.getProcess(s);
    if (!proc) {
      this.emit(s.sessionKey, {
        type: 'turn_finished',
        turnId,
        stopReason: 'error',
        error: { message: 'Kimi ACP process is disconnected' },
      });
      return;
    }
    const active: ActiveTurn = {
      turnId,
      startedAt: new Date().toISOString(),
      settled: false,
      timedOut: false,
      rpcSettled: false,
    };
    s.activeTurn = active;
    let finalBlocks = blocks;
    if (s.contextPreamble) {
      const pre = s.contextPreamble;
      s.contextPreamble = null;
      finalBlocks = [{ type: 'text', text: pre }, ...blocks];
    }

    const promptPromise = proc.conn.prompt({ sessionId: s.externalSessionId, prompt: finalBlocks });
    const timer = setTimeout(() => {
      void this.handleTurnTimeout(s, active, proc);
    }, s.promptTimeoutMs);

    const finishTurn = (fn: () => void) => {
      clearTimeout(timer);
      active.rpcSettled = true;
      active.notifyRpcSettled?.();
      active.notifyRpcSettled = undefined;
      if (active.settled) return;
      active.settled = true;
      try {
        fn();
      } finally {
        this.advanceQueueAfterTurn(s, active);
      }
    };

    void promptPromise.then(
      (res) => {
        finishTurn(() => {
          this.emit(s.sessionKey, { type: 'turn_finished', turnId, stopReason: res.stopReason, error: null });
        });
      },
      (err: unknown) => {
        finishTurn(() => {
          const e = err as { code?: number; message?: string; data?: unknown };
          const dataCode = e?.data && typeof e.data === 'object' ? String((e.data as Record<string, unknown>).code ?? '') : '';
          this.emit(s.sessionKey, {
            type: 'turn_finished',
            turnId,
            stopReason: 'error',
            error: { code: typeof e?.code === 'number' ? e.code : undefined, message: e?.message ?? String(err), dataCode: dataCode || undefined },
          });
        });
      },
    );
  }

  private advanceQueueAfterTurn(s: LiveSession, active: ActiveTurn): void {
    if (s.activeTurn === active) s.activeTurn = null;
    // A timed-out or quarantined session must never auto-dispatch queued prompts.
    if (active.timedOut || s.closed || s.recoveryRequired || s.process.isClosed) return;
    const next = s.queue.shift();
    if (next) this.startTurn(s, next.turnId, next.blocks);
  }

  private async handleTurnTimeout(s: LiveSession, active: ActiveTurn, proc: AcpProcess): Promise<void> {
    if (active.settled || s.closed) return;
    active.timedOut = true;
    active.settled = true;
    s.recoveryRequired = true;
    if (s.activeTurn === active) s.activeTurn = null;
    proc.cancelPermissionsForSession(s.externalSessionId);

    this.emit(s.sessionKey, {
      type: 'turn_finished',
      turnId: active.turnId,
      stopReason: 'interrupted',
      error: {
        message: `session/prompt timed out after ${s.promptTimeoutMs}ms; outcome and side effects are uncertain and new dispatch on this session is stopped until explicit recovery`,
        dataCode: 'TURN_TIMEOUT',
      },
    });

    // Bounded cancel grace: give the engine a chance to prove prompt settlement before retiring the process.
    void Promise.resolve(proc.conn.cancel({ sessionId: s.externalSessionId })).catch(() => undefined);

    const graceMs = s.cancelGraceMs;
    const settledInGrace = active.rpcSettled || proc.isClosed || await new Promise<boolean>((resolve) => {
      let done = false;
      const finish = (val: boolean) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        active.notifyRpcSettled = undefined;
        resolve(val);
      };
      const timer = setTimeout(() => finish(false), graceMs);
      active.notifyRpcSettled = () => finish(true);
      proc.onExit(() => finish(false));
    });

    if (proc.isClosed || s.closed) {
      if (this.sessions.get(s.sessionKey) === s && proc.isClosed) {
        // Process exited without prompt settlement proof; drop quarantined queue and mark closed.
        this.removeSessionRecord(s);
      }
      return;
    }
    if (!settledInGrace) {
      if (this.sessions.get(s.sessionKey) === s) this.removeSessionRecord(s);
      this.processes.delete(proc);
      this.processHooks.delete(proc);
      await proc.stop().catch(() => undefined);
    }
  }

  async cancelTurn(sessionKey: string, opts?: { clearQueue?: boolean }): Promise<void> {
    const s = this.sessions.get(sessionKey);
    if (!s || s.closed) return;
    if (opts?.clearQueue) s.queue = [];
    if (this.getProcess(s)) {
      try {
        await s.process.conn.cancel({ sessionId: s.externalSessionId });
      } catch {
        // process may already be exiting
      }
      s.process.cancelPermissionsForSession(s.externalSessionId);
    }
  }

  async steer(sessionKey: string, text: string): Promise<{ mode: 'steered' | 'queued' }> {
    const s = this.sessions.get(sessionKey);
    if (!s || !this.getProcess(s)) throw new AppError('SESSION_NOT_OPEN', 'Engine session is not open');
    if (s.recoveryRequired) throw new AppError('SESSION_RECOVERY_REQUIRED', 'Session requires explicit recovery after timeout before steering or new prompts');
    if (!s.capabilities.steering || !s.activeTurn) {
      this.submitPrompt(sessionKey, { text });
      return { mode: 'queued' };
    }
    try {
      const res = (await s.process.withTimeout(
        s.process.conn.extMethod('_session/steering', { sessionId: s.externalSessionId, prompt: [{ type: 'text', text }] }),
        15000,
        '_session/steering',
      )) as { outcome?: string };
      if (res?.outcome === 'injected') return { mode: 'steered' };
      this.submitPrompt(sessionKey, { text });
      return { mode: 'queued' };
    } catch {
      this.submitPrompt(sessionKey, { text });
      return { mode: 'queued' };
    }
  }

  async setConfigOption(sessionKey: string, configId: string, value: string): Promise<SessionConfigOption[]> {
    const s = this.sessions.get(sessionKey);
    if (!s || !this.getProcess(s)) throw new AppError('SESSION_NOT_OPEN', 'Engine session is not open');
    const opt = s.configOptions.find((o) => o.id === configId);
    if (!opt) throw new AppError('UNSUPPORTED_OPTION', `Option '${configId}' is not offered by this session`);
    if (configId === 'mode' && !SAFE_MODES.has(value)) {
      throw new AppError('UNSAFE_MODE_BLOCKED', 'Kimi Bot only permits Default (Always Ask) and Plan modes');
    }
    if (opt.type !== 'boolean') {
      const vals = optionValues(opt);
      if (!vals.includes(value)) throw new AppError('INVALID_OPTION_VALUE', `'${value}' is not a supported value for ${configId}`);
    }
    const res = await s.process.withTimeout(
      s.process.conn.setSessionConfigOption({ sessionId: s.externalSessionId, configId, value }),
      15000,
      'session/set_config_option',
    );
    s.configOptions = mapConfigOptions(res.configOptions);
    return s.configOptions;
  }

  async setMode(sessionKey: string, modeId: string): Promise<void> {
    const s = this.sessions.get(sessionKey);
    if (!s || !this.getProcess(s)) throw new AppError('SESSION_NOT_OPEN', 'Engine session is not open');
    if (!SAFE_MODES.has(modeId)) throw new AppError('UNSAFE_MODE_BLOCKED', 'Kimi Bot only permits Default (Always Ask) and Plan modes');
    await s.process.withTimeout(s.process.conn.setSessionMode({ sessionId: s.externalSessionId, modeId }), 15000, 'session/set_mode');
    s.currentModeId = modeId;
  }

  respondPermission(externalKey: string, optionId: string | null): boolean {
    for (const p of this.processes) {
      if (p.resolvePermission(externalKey, optionId)) return true;
    }
    return false;
  }

  respondElicitation(externalKey: string, response: { action: 'accept' | 'decline' | 'cancel'; content?: Record<string, unknown> }): boolean {
    for (const p of this.processes) {
      if (p.resolveElicitation(externalKey, response as never)) return true;
    }
    return false;
  }

  async closeSession(sessionKey: string, opts?: { deleteProviderSession?: boolean }): Promise<void> {
    const s = this.sessions.get(sessionKey);
    if (!s) return;
    const proc = this.getProcess(s);
    s.closed = true;
    if (proc) {
      try {
        if (opts?.deleteProviderSession && s.capabilities.deleteSession) {
          await proc.withTimeout(proc.conn.deleteSession({ sessionId: s.externalSessionId }), 10000, 'session/delete');
        } else if (s.capabilities.closeSession) {
          await proc.withTimeout(proc.conn.closeSession({ sessionId: s.externalSessionId }), 10000, 'session/close');
        }
      } catch {
        // best effort close; session state still removed locally
      }
    }
    this.removeSessionRecord(s);
    if (proc) {
      this.processes.delete(proc);
      await proc.stop().catch(() => undefined);
    }
  }

  private removeSessionRecord(s: LiveSession): void {
    s.closed = true;
    s.queue = [];
    if (this.byExternalId.get(s.externalSessionId) === s.sessionKey) this.byExternalId.delete(s.externalSessionId);
    this.sessions.delete(s.sessionKey);
    if (!s.closeNotified) {
      s.closeNotified = true;
      this.hooks.onSessionClosed?.(s.sessionKey);
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    this.openInFlight.clear();
    for (const s of [...this.sessions.values()]) {
      s.closed = true;
      s.queue = [];
      if (this.getProcess(s)?.initResponse?.agentCapabilities?.sessionCapabilities?.close) {
        try {
          await s.process.withTimeout(s.process.conn.closeSession({ sessionId: s.externalSessionId }), 4000, 'session/close');
        } catch {
          // ignore close timeout; process stop below is bounded
        }
      }
      this.removeSessionRecord(s);
    }
    this.sessions.clear();
    this.byExternalId.clear();
    const procs = [...this.processes];
    this.processes.clear();
    this.processHooks.clear();
    await Promise.allSettled(procs.map((p) => p.stop()));
  }

  private findSessionByExternal(externalId: string): LiveSession | undefined {
    const key = this.byExternalId.get(externalId);
    if (key) return this.sessions.get(key);
    for (const s of this.sessions.values()) {
      if (s.externalSessionId === externalId) return s;
    }
    return undefined;
  }

  private handleSessionUpdate(params: SessionNotification): void {
    const s = this.findSessionByExternal(params.sessionId);
    if (!s || s.closed || s.recoveryRequired) return;
    const u = params.update;
    const kind = updateKind(u);
    const replayMeta = s.loadingReplay ? { replay: true } : undefined;
    const turnId = s.loadingReplay ? 'replay' : s.activeTurn?.turnId ?? 'background';
    const isBackground = !s.activeTurn && !s.loadingReplay;
    switch (kind) {
      case 'agent_message_chunk': {
        const chunk = u as Extract<SessionNotification['update'], { sessionUpdate: 'agent_message_chunk' }>;
        if (chunk.content?.type === 'text') {
          this.emit(s.sessionKey, { type: 'text_delta', text: chunk.content.text, messageId: chunk.messageId ?? null, turnId, externalTurnId: null, background: isBackground }, replayMeta);
        }
        break;
      }
      case 'agent_thought_chunk': {
        const chunk = u as Extract<SessionNotification['update'], { sessionUpdate: 'agent_thought_chunk' }>;
        if (chunk.content?.type === 'text') {
          this.emit(s.sessionKey, { type: 'thought_delta', text: chunk.content.text, messageId: chunk.messageId ?? null, turnId }, replayMeta);
        }
        break;
      }
      case 'user_message_chunk': {
        const chunk = u as Extract<SessionNotification['update'], { sessionUpdate: 'user_message_chunk' }>;
        if (chunk.content?.type === 'text') {
          this.emit(s.sessionKey, { type: 'user_chunk', text: chunk.content.text, messageId: chunk.messageId ?? null, replay: true }, { replay: true });
        }
        break;
      }
      case 'tool_call': {
        const t = u as Extract<SessionNotification['update'], { sessionUpdate: 'tool_call' }>;
        this.emit(s.sessionKey, {
          type: 'tool_call',
          toolCallId: t.toolCallId,
          title: t.title || 'Tool call',
          kind: t.kind ?? null,
          status: t.status ?? null,
          rawInput: t.rawInput ?? null,
          locations: (t.locations ?? []).map((l) => l.path),
          content: t.content ?? null,
        });
        break;
      }
      case 'tool_call_update': {
        const t = u as Extract<SessionNotification['update'], { sessionUpdate: 'tool_call_update' }>;
        this.emit(s.sessionKey, {
          type: 'tool_update',
          toolCallId: t.toolCallId,
          title: t.title ?? null,
          status: t.status ?? null,
          rawOutput: t.rawOutput ?? null,
          content: t.content ?? null,
          locations: t.locations ? t.locations.map((l) => l.path) : null,
        });
        break;
      }
      case 'plan': {
        const p = u as Extract<SessionNotification['update'], { sessionUpdate: 'plan' }>;
        this.emit(s.sessionKey, {
          type: 'plan',
          entries: p.entries.map((e) => ({ content: e.content, priority: e.priority ?? null, status: e.status })),
        });
        break;
      }
      case 'config_option_update': {
        const c = u as Extract<SessionNotification['update'], { sessionUpdate: 'config_option_update' }>;
        s.configOptions = mapConfigOptions((c as unknown as Record<string, unknown>).configOptions);
        this.emit(s.sessionKey, { type: 'config_update', configOptions: s.configOptions });
        break;
      }
      case 'current_mode_update': {
        const m = u as Extract<SessionNotification['update'], { sessionUpdate: 'current_mode_update' }>;
        s.currentModeId = m.currentModeId;
        this.emit(s.sessionKey, { type: 'mode_update', modeId: m.currentModeId });
        break;
      }
      case 'available_commands_update': {
        const a = u as Extract<SessionNotification['update'], { sessionUpdate: 'available_commands_update' }>;
        this.emit(s.sessionKey, { type: 'commands', commands: a.availableCommands.map((c) => ({ name: c.name, description: c.description })) });
        break;
      }
      case 'usage_update': {
        this.emit(s.sessionKey, { type: 'usage', usage: u as unknown as Record<string, unknown> });
        break;
      }
      case 'session_info_update': {
        this.emit(s.sessionKey, { type: 'session_info', info: u as unknown as Record<string, unknown> });
        break;
      }
      case 'notice': {
        const n = u as unknown as Record<string, unknown>;
        this.emit(s.sessionKey, {
          type: 'session_info',
          info: { notice: true, severity: n.severity ?? 'info', title: n.title ?? '', description: n.description ?? null },
        });
        break;
      }
      default:
        this.emit(s.sessionKey, { type: 'unknown_update', kind });
    }
  }

  private handlePermissionRequest(externalKey: string, params: RequestPermissionRequest): void {
    const s = this.findSessionByExternal(params.sessionId);
    if (!s || s.closed || s.recoveryRequired || !s.activeTurn || s.activeTurn.timedOut) {
      // Unmapped, quarantined or idle session: never surface to user or approve.
      if (s) s.process.resolvePermission(externalKey, null);
      else for (const p of this.processes) if (p.resolvePermission(externalKey, null)) break;
      return;
    }
    const tc = params.toolCall;
    const rawInput = tc.rawInput ?? null;
    const locations = (tc.locations ?? []).map((l) => l.path);
    classifyOperation(tc.kind ?? null, tc.title ?? '', rawInput);
    this.hooks.onPermissionRequest({
      externalKey,
      sessionKey: s.sessionKey,
      externalSessionId: s.externalSessionId,
      toolCallId: tc.toolCallId ?? null,
      toolTitle: tc.title || 'Tool action',
      toolKind: tc.kind ?? null,
      rawInput,
      locations,
      options: params.options,
    });
  }

  private handleProcessExit(proc: AcpProcess, info: { code: number | null; signal: string | null; expected: boolean }): void {
    this.processes.delete(proc);
    const affectedKeys: string[] = [];
    for (const s of [...this.sessions.values()]) {
      if (s.process === proc) {
        affectedKeys.push(s.sessionKey);
        const active = s.activeTurn;
        s.activeTurn = null;
        if (active && !active.settled) {
          active.settled = true;
          active.notifyRpcSettled?.();
          active.notifyRpcSettled = undefined;
          this.emit(s.sessionKey, {
            type: 'turn_finished',
            turnId: active.turnId,
            stopReason: 'interrupted',
            error: { message: `Kimi ACP process exited (code=${info.code}, signal=${info.signal})` },
          });
        }
        this.emit(s.sessionKey, { type: 'process_exit', code: info.code, signal: info.signal, expected: info.expected });
        this.removeSessionRecord(s);
      }
    }
    this.hooks.onProcessExit?.(affectedKeys, info);
  }
}

export function buildPromptBlocks(text: string, extra?: ContentBlock[]): ContentBlock[] {
  const attachments = (extra ?? []).filter((b) => b.type !== 'text');
  const blocks: ContentBlock[] = [];
  if (text) blocks.push({ type: 'text', text });
  for (const b of attachments) blocks.push(b);
  if (blocks.length === 0) blocks.push({ type: 'text', text: '' });
  return blocks;
}
