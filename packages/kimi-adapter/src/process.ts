import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { Readable, Writable } from 'node:stream';
import {
  ClientSideConnection,
  PROTOCOL_VERSION,
  ndJsonStream,
  type Client,
  type InitializeResponse,
  type PermissionOption,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionNotification,
  type CreateElicitationRequest,
  type CreateElicitationResponse,
  type ReadTextFileRequest,
  type ReadTextFileResponse,
  type WriteTextFileRequest,
  type WriteTextFileResponse,
  type CreateTerminalRequest,
  type CreateTerminalResponse,
  type TerminalOutputRequest,
  type TerminalOutputResponse,
  type ReleaseTerminalRequest,
  type ReleaseTerminalResponse,
  type WaitForTerminalExitRequest,
  type WaitForTerminalExitResponse,
  type KillTerminalRequest,
  type KillTerminalResponse,
} from '@agentclientprotocol/sdk';
import { minimalChildEnv } from './discovery.js';
import { redactValue } from './normalize.js';

export interface ClientBridgeHooks {
  onSessionUpdate(params: SessionNotification): void | Promise<void>;
  onPermissionRequest(externalKey: string, params: RequestPermissionRequest): void | Promise<void>;
  onElicitationRequest?(externalKey: string, params: CreateElicitationRequest): void | Promise<void>;
  onFsRead?(params: ReadTextFileRequest): Promise<ReadTextFileResponse>;
  onFsWrite?(params: WriteTextFileRequest): Promise<WriteTextFileResponse | void>;
  onTerminalCreate?(params: CreateTerminalRequest): Promise<CreateTerminalResponse>;
  onTerminalOutput?(params: TerminalOutputRequest): Promise<TerminalOutputResponse>;
  onTerminalRelease?(params: ReleaseTerminalRequest): Promise<ReleaseTerminalResponse | void>;
  onTerminalWait?(params: WaitForTerminalExitRequest): Promise<WaitForTerminalExitResponse>;
  onTerminalKill?(params: KillTerminalRequest): Promise<KillTerminalResponse | void>;
  onProcessExit(info: { code: number | null; signal: string | null; expected: boolean }): void;
  onStderrLine?(line: string): void;
}

export interface SpawnAcpOptions {
  traceFile?: string;
  binaryPath: string;
  args?: string[];
  clientInfo?: { name: string; title: string; version: string };
  cwd: string;
  extraEnv?: Record<string, string>;
  fsCapable?: boolean;
  terminalCapable?: boolean;
  elicitationCapable?: boolean;
  noticesCapable?: boolean;
  hooks: ClientBridgeHooks;
  timeoutMs?: number;
}

export interface PendingPermissionHandle {
  externalKey: string;
  sessionId: string;
  options: PermissionOption[];
}

function traceInit(res: InitializeResponse): void {
  if (!process.env.KIMI_BOT_ACP_TRACE) return;
  try {
    fs.appendFileSync(process.env.KIMI_BOT_ACP_TRACE, JSON.stringify({ ev: 'initialized', proto: res.protocolVersion, agent: res.agentInfo, caps: res.agentCapabilities }) + '\n');
  } catch {}
}

export class AcpProcess {
  readonly child: ChildProcessWithoutNullStreams;
  readonly conn: ClientSideConnection;
  readonly pid: number | undefined;
  private closed = false;
  private expectedExit = false;
  private exitInfo: { code: number | null; signal: string | null } | null = null;
  private pendingPermissions = new Map<string, { sessionId: string; resolve: (r: RequestPermissionResponse) => void }>();
  private pendingElicitations = new Map<string, { sessionId: string | null; resolve: (r: CreateElicitationResponse) => void }>();
  private stderrTail: string[] = [];
  private exitWaiters: Array<() => void> = [];
  initResponse: InitializeResponse | null = null;

  private constructor(child: ChildProcessWithoutNullStreams, conn: ClientSideConnection) {
    this.child = child;
    this.conn = conn;
    this.pid = child.pid;
  }

  static async start(opts: SpawnAcpOptions): Promise<AcpProcess> {
    const traceFile = opts.traceFile ?? process.env.KIMI_BOT_ACP_TRACE;
    const trace = (rec: Record<string, unknown>) => {
      if (!traceFile) return;
      try {
        fs.appendFileSync(traceFile, JSON.stringify({ at: new Date().toISOString(), ...rec }) + '\n');
      } catch {
        // ignore trace io
      }
    };
    trace({ ev: 'spawn', binary: opts.binaryPath, cwd: opts.cwd });
    const child = spawn(opts.binaryPath, opts.args ?? ['acp'], {
      cwd: opts.cwd,
      env: minimalChildEnv(opts.extraEnv),
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
    });
    if (!child.stdin || !child.stdout || !child.stderr) {
      child.kill('SIGKILL');
      throw new Error('Failed to open stdio pipes for kimi acp');
    }

    let instance!: AcpProcess;
    const clientImpl: Client = {
      sessionUpdate: async (params: SessionNotification) => {
        trace({ ev: 'session/update', sid: params.sessionId, kind: (params.update as { sessionUpdate?: string }).sessionUpdate });
        await opts.hooks.onSessionUpdate(params);
      },
      requestPermission: async (params: RequestPermissionRequest): Promise<RequestPermissionResponse> => {
        trace({ ev: 'requestPermission RECEIVED', sid: params.sessionId, title: params.toolCall?.title });
        const externalKey = randomUUID();
        return new Promise<RequestPermissionResponse>((resolve) => {
          instance.pendingPermissions.set(externalKey, { sessionId: params.sessionId, resolve });
          void opts.hooks.onPermissionRequest(externalKey, params);
        });
      },
      ...(opts.elicitationCapable
        ? {
            createElicitation: async (params: CreateElicitationRequest): Promise<CreateElicitationResponse> => {
              const externalKey = randomUUID();
              return new Promise<CreateElicitationResponse>((resolve) => {
                const sid = 'sessionId' in params ? String(params.sessionId) : null;
                instance.pendingElicitations.set(externalKey, { sessionId: sid, resolve });
                if (opts.hooks.onElicitationRequest) void opts.hooks.onElicitationRequest(externalKey, params);
                else resolve({ action: 'cancel' });
              });
            },
          }
        : {}),
      ...(opts.fsCapable
        ? {
            readTextFile: async (params: ReadTextFileRequest) => {
              if (!opts.hooks.onFsRead) throw new Error('fs read not supported');
              return opts.hooks.onFsRead(params);
            },
            writeTextFile: async (params: WriteTextFileRequest) => {
              if (!opts.hooks.onFsWrite) throw new Error('fs write not supported');
              return opts.hooks.onFsWrite(params);
            },
          }
        : {}),
      ...(opts.terminalCapable
        ? {
            createTerminal: async (params: CreateTerminalRequest) => {
              if (!opts.hooks.onTerminalCreate) throw new Error('terminal not supported');
              return opts.hooks.onTerminalCreate(params);
            },
            terminalOutput: async (params: TerminalOutputRequest) => {
              if (!opts.hooks.onTerminalOutput) throw new Error('terminal not supported');
              return opts.hooks.onTerminalOutput(params);
            },
            releaseTerminal: async (params: ReleaseTerminalRequest) => {
              if (!opts.hooks.onTerminalRelease) return {};
              return opts.hooks.onTerminalRelease(params);
            },
            waitForTerminalExit: async (params: WaitForTerminalExitRequest) => {
              if (!opts.hooks.onTerminalWait) throw new Error('terminal not supported');
              return opts.hooks.onTerminalWait(params);
            },
            killTerminal: async (params: KillTerminalRequest) => {
              if (!opts.hooks.onTerminalKill) return {};
              return opts.hooks.onTerminalKill(params);
            },
          }
        : {}),
    };

    const stream = ndJsonStream(
      Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
      Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
    );
    const conn = new ClientSideConnection(() => clientImpl, stream);

    const promise = new Promise<AcpProcess>((resolve, reject) => {
      let settled = false;
      const inst = new AcpProcess(child, conn);
      instance = inst;

      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk: string) => {
        for (const line of chunk.split('\n')) {
          if (!line.trim()) continue;
          const clean = String(redactValue(line, 2)).slice(0, 500);
          inst.stderrTail.push(clean);
          if (inst.stderrTail.length > 200) inst.stderrTail.shift();
          trace({ ev: 'stderr', line: clean });
      opts.hooks.onStderrLine?.(clean);
        }
      });

      child.on('error', (err) => {
        if (!settled) {
          settled = true;
          inst.closed = true;
          inst.rejectAllPending(err);
          try { child.kill('SIGKILL'); } catch { /* ignore */ }
          reject(err);
        }
      });

      child.on('exit', (code, signal) => {
        inst.closed = true;
        inst.exitInfo = { code, signal };
        inst.rejectAllPending(new Error('ACP process exited'));
        for (const w of inst.exitWaiters) w();
        inst.exitWaiters = [];
        if (!settled) {
          settled = true;
          reject(new Error(`ACP process exited during startup (code=${code}, signal=${signal}): ${inst.stderrTail.slice(-5).join(' | ')}`));
          return;
        }
        opts.hooks.onProcessExit({ code, signal, expected: inst.expectedExit });
      });

      inst
        .initialize(opts)
        .then(() => {
          if (!settled) {
            settled = true;
            resolve(inst);
          }
        })
        .catch((err) => {
          if (!settled) {
            settled = true;
            inst.expectedExit = true;
            inst.closed = true;
            inst.rejectAllPending(err instanceof Error ? err : new Error(String(err)));
            try { child.kill('SIGTERM'); } catch { /* ignore */ }
            const killer = setTimeout(() => {
              if (!child.killed || child.exitCode === null) {
                try { child.kill('SIGKILL'); } catch { /* ignore */ }
              }
            }, 2000);
            killer.unref();
            reject(err);
          }
        });
    });

    return promise;
  }

  private async initialize(opts: SpawnAcpOptions): Promise<void> {
    const res = await this.withTimeout(
      this.conn.initialize({
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: {
          fs: { readTextFile: Boolean(opts.fsCapable), writeTextFile: Boolean(opts.fsCapable) },
          terminal: Boolean(opts.terminalCapable),
          session: opts.noticesCapable ? { notices: {} } : undefined,
          elicitation: opts.elicitationCapable ? { form: {} } : undefined,
        },
        clientInfo: opts.clientInfo ?? { name: 'kimi-bot', title: 'Kimi Bot', version: '0.1.0' },
      }),
      opts.timeoutMs ?? 20000,
      'ACP initialize',
    );
    this.initResponse = res;
    traceInit(res);
  }

  private rejectAllPending(err: Error): void {
    void err;
    for (const [, p] of this.pendingPermissions) p.resolve({ outcome: { outcome: 'cancelled' } });
    this.pendingPermissions.clear();
    for (const [, p] of this.pendingElicitations) p.resolve({ action: 'cancel' });
    this.pendingElicitations.clear();
  }

  async withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        p,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            const err = new Error(`${label} timed out after ${ms}ms`) as Error & { code?: string };
            err.code = 'ACP_TIMEOUT';
            reject(err);
          }, ms);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  get isClosed(): boolean {
    return this.closed;
  }

  get stderrTailLines(): string[] {
    return [...this.stderrTail];
  }

  resolvePermission(externalKey: string, optionId: string | null): boolean {
    const p = this.pendingPermissions.get(externalKey);
    if (!p) return false;
    this.pendingPermissions.delete(externalKey);
    if (optionId === null) p.resolve({ outcome: { outcome: 'cancelled' } });
    else p.resolve({ outcome: { outcome: 'selected', optionId } });
    return true;
  }

  resolveElicitation(externalKey: string, response: CreateElicitationResponse): boolean {
    const p = this.pendingElicitations.get(externalKey);
    if (!p) return false;
    this.pendingElicitations.delete(externalKey);
    p.resolve(response);
    return true;
  }

  cancelPermissionsForSession(externalSessionId: string): void {
    for (const [key, p] of this.pendingPermissions.entries()) {
      if (p.sessionId === externalSessionId) {
        this.pendingPermissions.delete(key);
        p.resolve({ outcome: { outcome: 'cancelled' } });
      }
    }
    for (const [key, p] of this.pendingElicitations.entries()) {
      if (p.sessionId === externalSessionId) {
        this.pendingElicitations.delete(key);
        p.resolve({ action: 'cancel' });
      }
    }
  }

  onExit(cb: () => void): void {
    if (this.closed) cb();
    else this.exitWaiters.push(cb);
  }

  async stop(): Promise<void> {
    this.expectedExit = true;
    if (!this.closed) {
      try {
        this.child.stdin.end();
      } catch {
        // ignore
      }
      await Promise.race([
        new Promise<void>((r) => this.exitWaiters.push(r)),
        new Promise<void>((r) => setTimeout(r, 2500)),
      ]);
      if (!this.closed) {
        try {
          this.child.kill('SIGTERM');
        } catch {
          // ignore
        }
        await Promise.race([
          new Promise<void>((r) => this.exitWaiters.push(r)),
          new Promise<void>((r) => setTimeout(r, 2000)),
        ]);
      }
      if (!this.closed) {
        try {
          this.child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }
    }
    this.closed = true;
    this.rejectAllPending(new Error('ACP process stopped'));
  }
}
