import { spawn, execFileSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import fs from 'node:fs';
import path from 'node:path';
import { AppError, type TerminalOutputEvent } from '@kimi-bot/protocol';
import { minimalChildEnv } from '@kimi-bot/kimi-adapter';
import { assertWithinScope, canonicalExisting } from './paths.js';

export interface TerminalOptions {
  kind: TerminalOutputEvent['kind'];
  cwd: string;
  allowedRoots: string[];
  command?: string;
  args?: string[];
  ptyHelperPath?: string | null;
  title?: string;
  maxOutputBytes?: number;
  timeoutMs?: number;
}

export interface ManagedTerminal {
  id: string;
  kind: TerminalOutputEvent['kind'];
  cwd: string;
  title: string;
  pid: number | undefined;
  exited: boolean;
  exitCode: number | null;
  signal: string | null;
  truncated: boolean;
  startedAt: string;
}

interface InternalTerminal {
  info: ManagedTerminal;
  proc: ChildProcessWithoutNullStreams;
  chunks: Buffer[];
  bytes: number;
  maxBytes: number;
  waiters: Array<() => void>;
  timeoutTimer?: NodeJS.Timeout;
  killTimer?: NodeJS.Timeout;
  errorSettleTimer?: NodeJS.Timeout;
  settled: boolean;
  released: boolean;
  detached: boolean;
}

function resolveExecutable(cmd: string): string {
  if (cmd.includes('/')) return canonicalExisting(cmd);
  const dirs = (minimalChildEnv().PATH || '/usr/bin:/bin').split(':');
  for (const d of dirs) {
    const p = path.join(d, cmd);
    try {
      fs.accessSync(p, fs.constants.X_OK);
      if (fs.statSync(p).isFile()) return fs.realpathSync(p);
    } catch {
      // continue
    }
  }
  throw new AppError('EXECUTABLE_NOT_FOUND', `Executable '${cmd}' not found in safe PATH`);
}

export class TerminalManager {
  private terms = new Map<string, InternalTerminal>();
  private listeners = new Set<(ev: TerminalOutputEvent) => void>();

  onEvent(cb: (ev: TerminalOutputEvent) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private emit(ev: TerminalOutputEvent): void {
    for (const l of this.listeners) {
      try {
        l(ev);
      } catch {
        // listener isolation
      }
    }
  }

  create(opts: TerminalOptions): ManagedTerminal {
    const cwd = canonicalExisting(assertWithinScope(opts.cwd, opts.allowedRoots));
    const id = randomUUID();
    const maxBytes = Math.max(1024, opts.maxOutputBytes ?? 512 * 1024);

    let proc: ChildProcessWithoutNullStreams;
    let detached = false;
    if (opts.kind === 'user_terminal') {
      const shell = process.env.SHELL && fs.existsSync(process.env.SHELL) ? process.env.SHELL : '/bin/zsh';
      if (opts.ptyHelperPath && fs.existsSync(opts.ptyHelperPath)) {
        proc = spawn(opts.ptyHelperPath, ['--cwd', cwd, '--', shell, '-f'], {
          cwd,
          env: minimalChildEnv({ TERM: 'xterm-256color', PROMPT: 'kimi-bot %1~ %# ', PS1: 'kimi-bot %1~ %# ' }),
          stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
          shell: false,
        });
      } else {
        // Fallback non-pty shell in its own process group so tree kill can reach shell children.
        detached = true;
        proc = spawn(shell, ['-f'], {
          cwd,
          env: minimalChildEnv({ PS1: 'kimi-bot$ ', PROMPT: 'kimi-bot$ ' }),
          stdio: ['pipe', 'pipe', 'pipe'],
          shell: false,
          detached: true,
        });
      }
    } else if (opts.command) {
      const exe = resolveExecutable(opts.command);
      detached = true;
      proc = spawn(exe, opts.args ?? [], {
        cwd,
        env: minimalChildEnv(opts.kind === 'acp_agent' ? {} : {}),
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: false,
        detached: true,
      });
    } else {
      throw new AppError('INVALID_TERMINAL', 'Command is required for non-user terminal');
    }

    const internal: InternalTerminal = {
      info: {
        id,
        kind: opts.kind,
        cwd,
        title: opts.title ?? (opts.command ? [opts.command, ...(opts.args ?? [])].join(' ') : 'Terminal'),
        pid: proc.pid,
        exited: false,
        exitCode: null,
        signal: null,
        truncated: false,
        startedAt: new Date().toISOString(),
      },
      proc,
      chunks: [],
      bytes: 0,
      maxBytes,
      waiters: [],
      settled: false,
      released: false,
      detached,
    };

    proc.stdin?.on('error', () => undefined);
    const controlStream = proc.stdio[3] as NodeJS.WritableStream | null | undefined;
    if (controlStream && typeof (controlStream as unknown as NodeJS.EventEmitter).on === 'function') {
      (controlStream as unknown as NodeJS.EventEmitter).on('error', () => undefined);
    }

    const clearInternalTimers = () => {
      if (internal.timeoutTimer) { clearTimeout(internal.timeoutTimer); internal.timeoutTimer = undefined; }
      if (internal.killTimer) { clearTimeout(internal.killTimer); internal.killTimer = undefined; }
      if (internal.errorSettleTimer) { clearTimeout(internal.errorSettleTimer); internal.errorSettleTimer = undefined; }
    };

    const pushBytes = (buf: Buffer) => {
      if (!buf.byteLength) return;
      internal.chunks.push(buf);
      internal.bytes += buf.byteLength;
      while (internal.bytes > internal.maxBytes && internal.chunks.length > 0) {
        if (internal.chunks.length === 1) {
          const only = internal.chunks[0]!;
          internal.chunks[0] = only.subarray(only.byteLength - internal.maxBytes);
          internal.bytes = internal.chunks[0].byteLength;
          internal.info.truncated = true;
          break;
        }
        const removed = internal.chunks.shift()!;
        internal.bytes -= removed.byteLength;
        internal.info.truncated = true;
      }
    };

    const outDecoder = new StringDecoder('utf8');
    const errDecoder = new StringDecoder('utf8');
    const onDecoded = (s: string) => {
      if (!s) return;
      pushBytes(Buffer.from(s, 'utf8'));
      if (!internal.released) {
        this.emit({ terminalId: id, sessionId: id, kind: opts.kind, title: internal.info.title, data: s });
      }
    };

    const settle = (code: number | null, signal: string | null) => {
      if (internal.settled) return;
      internal.settled = true;
      internal.info.exited = true;
      internal.info.exitCode = code;
      internal.info.signal = signal;
      clearInternalTimers();
      for (const w of internal.waiters.splice(0)) w();
      if (!internal.released) {
        this.emit({ terminalId: id, sessionId: id, kind: opts.kind, title: internal.info.title, exited: true, exitCode: code, signal });
      }
    };

    proc.stdout.on('data', (buf: Buffer) => onDecoded(outDecoder.write(buf)));
    proc.stderr.on('data', (buf: Buffer) => onDecoded(errDecoder.write(buf)));
    proc.on('error', (err) => {
      onDecoded(`\n[process error: ${err.message}]\n`);
      if (!internal.settled && !internal.errorSettleTimer) {
        internal.errorSettleTimer = setTimeout(() => settle(null, null), 1000);
      }
    });
    proc.on('exit', (code, signal) => {
      settle(code, signal);
    });
    proc.on('close', (code, signal) => {
      onDecoded(outDecoder.end());
      onDecoded(errDecoder.end());
      settle(code, signal);
    });

    if (opts.timeoutMs && opts.kind !== 'user_terminal') {
      internal.timeoutTimer = setTimeout(() => this.kill(id), opts.timeoutMs);
    }

    this.terms.set(id, internal);
    return { ...internal.info };
  }

  write(id: string, data: string): void {
    const t = this.terms.get(id);
    if (!t || t.info.exited) throw new AppError('TERMINAL_CLOSED', 'Terminal is closed');
    try {
      t.proc.stdin.write(data, (err) => { void err; });
    } catch {
      throw new AppError('TERMINAL_CLOSED', 'Terminal stdin is closed');
    }
  }

  resize(id: string, cols: number, rows: number): void {
    const t = this.terms.get(id);
    if (!t || t.info.exited) return;
    const colsSafe = Math.max(1, Math.min(1000, Math.floor(cols)));
    const rowsSafe = Math.max(1, Math.min(1000, Math.floor(rows)));
    const control = t.proc.stdio[3] as NodeJS.WritableStream | null | undefined;
    if (control && 'write' in control) {
      try { control.write(JSON.stringify({ cols: colsSafe, rows: rowsSafe }) + '\n'); } catch { /* control pipe closing */ }
    }
  }

  output(id: string): { output: string; truncated: boolean; exitStatus?: { exitCode?: number | null; signal?: string | null } | null } {
    const t = this.terms.get(id);
    if (!t) throw new AppError('TERMINAL_NOT_FOUND', 'Terminal not found');
    return {
      output: Buffer.concat(t.chunks).toString('utf8'),
      truncated: t.info.truncated,
      exitStatus: t.info.exited ? { exitCode: t.info.exitCode, signal: t.info.signal } : null,
    };
  }

  async waitForExit(id: string, timeoutMs = 30000): Promise<{ exitCode?: number | null; signal?: string | null; timedOut: boolean }> {
    const t = this.terms.get(id);
    if (!t) throw new AppError('TERMINAL_NOT_FOUND', 'Terminal not found');
    if (!t.info.exited) {
      await new Promise<void>((resolve) => {
        let done = false;
        const onExit = () => finish();
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          const idx = t.waiters.indexOf(onExit);
          if (idx >= 0) t.waiters.splice(idx, 1);
          resolve();
        };
        const timer = setTimeout(finish, Math.max(0, timeoutMs));
        t.waiters.push(onExit);
        if (t.info.exited) finish();
      });
    }
    // Sealed exit fields are reported only for an exited terminal; timeout reports timedOut separately.
    return t.info.exited
      ? { exitCode: t.info.exitCode, signal: t.info.signal, timedOut: false }
      : { exitCode: null, signal: null, timedOut: true };
  }

  kill(id: string): void {
    const t = this.terms.get(id);
    if (!t || t.info.exited) return;
    if (t.timeoutTimer) { clearTimeout(t.timeoutTimer); t.timeoutTimer = undefined; }
    try { t.proc.stdin.end(); } catch { /* ignore */ }
    if (t.detached && t.proc.pid) {
      try { process.kill(-t.proc.pid, 'SIGTERM'); } catch { /* process group already gone */ }
    }
    try { t.proc.kill('SIGTERM'); } catch { /* ignore */ }
    if (!t.killTimer) {
      t.killTimer = setTimeout(() => {
        t.killTimer = undefined;
        if (!t.info.exited) {
          if (t.detached && t.proc.pid) {
            try { process.kill(-t.proc.pid, 'SIGKILL'); } catch { /* group already gone */ }
          }
          try { t.proc.kill('SIGKILL'); } catch { /* ignore */ }
        }
      }, 2000);
      t.killTimer.unref();
    }
  }

  release(id: string): void {
    const t = this.terms.get(id);
    if (!t) return;
    this.kill(id);
    t.released = true;
    this.terms.delete(id);
  }

  list(): ManagedTerminal[] {
    return [...this.terms.values()].map((t) => ({
      id: t.info.id,
      kind: t.info.kind,
      cwd: t.info.cwd,
      title: t.info.title,
      pid: t.info.pid,
      exited: t.info.exited,
      exitCode: t.info.exitCode,
      signal: t.info.signal,
      truncated: t.info.truncated,
      startedAt: t.info.startedAt,
    }));
  }

  disposeAll(): void {
    for (const t of [...this.terms.values()]) {
      this.kill(t.info.id);
      if (t.timeoutTimer) { clearTimeout(t.timeoutTimer); t.timeoutTimer = undefined; }
    }
    this.terms.clear();
  }
}

export function execSafeBinary(binary: string, args: string[], opts?: { timeoutMs?: number; cwd?: string }): string {
  return execFileSync(binary, args, { encoding: 'utf8', timeout: opts?.timeoutMs ?? 10000, cwd: opts?.cwd, env: minimalChildEnv(), shell: false }).toString();
}
