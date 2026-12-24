import { spawn, execFileSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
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
  getOutput(): string;
}

interface InternalTerminal {
  info: ManagedTerminal;
  proc: ChildProcessWithoutNullStreams;
  chunks: string[];
  bytes: number;
  maxBytes: number;
  waiters: Array<() => void>;
  timeoutTimer?: NodeJS.Timeout;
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
    const maxBytes = opts.maxOutputBytes ?? 512 * 1024;

    let proc: ChildProcessWithoutNullStreams;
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
        // Fallback non-pty shell with clean startup flags.
        proc = spawn(shell, ['-f'], {
          cwd,
          env: minimalChildEnv({ PS1: 'kimi-bot$ ', PROMPT: 'kimi-bot$ ' }),
          stdio: ['pipe', 'pipe', 'pipe'],
          shell: false,
        });
      }
    } else if (opts.command) {
      const exe = resolveExecutable(opts.command);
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
        getOutput: () => '',
      },
      proc,
      chunks: [],
      bytes: 0,
      maxBytes,
      waiters: [],
    };
    internal.info.getOutput = () => internal.chunks.join('');

    const onData = (buf: Buffer) => {
      const s = buf.toString('utf8');
      internal.chunks.push(s);
      internal.bytes += buf.byteLength;
      while (internal.bytes > internal.maxBytes && internal.chunks.length > 1) {
        const removed = internal.chunks.shift()!;
        internal.bytes -= Buffer.byteLength(removed, 'utf8');
        internal.info.truncated = true;
      }
      this.emit({ terminalId: id, sessionId: id, kind: opts.kind, title: internal.info.title, data: s });
    };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    proc.on('error', (err) => {
      onData(Buffer.from(`\n[process error: ${err.message}]\n`));
    });
    proc.on('exit', (code, signal) => {
      internal.info.exited = true;
      internal.info.exitCode = code;
      internal.info.signal = signal;
      if (internal.timeoutTimer) clearTimeout(internal.timeoutTimer);
      for (const w of internal.waiters.splice(0)) w();
      this.emit({ terminalId: id, sessionId: id, kind: opts.kind, title: internal.info.title, exited: true, exitCode: code, signal });
    });

    if (opts.timeoutMs && opts.kind !== 'user_terminal') {
      internal.timeoutTimer = setTimeout(() => this.kill(id), opts.timeoutMs);
    }

    this.terms.set(id, internal);
    return { ...internal.info, getOutput: () => internal.chunks.join('') };
  }

  write(id: string, data: string): void {
    const t = this.terms.get(id);
    if (!t || t.info.exited) throw new AppError('TERMINAL_CLOSED', 'Terminal is closed');
    t.proc.stdin.write(data);
  }

  resize(id: string, cols: number, rows: number): void {
    const t = this.terms.get(id);
    if (!t || t.info.exited) return;
    const control = t.proc.stdio[3] as NodeJS.WritableStream | null | undefined;
    if (control && 'write' in control) control.write(JSON.stringify({ cols, rows }) + '\n');
  }

  output(id: string): { output: string; truncated: boolean; exitStatus?: { exitCode?: number | null; signal?: string | null } | null } {
    const t = this.terms.get(id);
    if (!t) throw new AppError('TERMINAL_NOT_FOUND', 'Terminal not found');
    return {
      output: t.chunks.join(''),
      truncated: t.info.truncated,
      exitStatus: t.info.exited ? { exitCode: t.info.exitCode, signal: t.info.signal } : null,
    };
  }

  async waitForExit(id: string, timeoutMs = 30000): Promise<{ exitCode?: number | null; signal?: string | null }> {
    const t = this.terms.get(id);
    if (!t) throw new AppError('TERMINAL_NOT_FOUND', 'Terminal not found');
    if (!t.info.exited) {
      await Promise.race([new Promise<void>((r) => t.waiters.push(r)), new Promise<void>((r) => setTimeout(r, timeoutMs))]);
    }
    return { exitCode: t.info.exitCode, signal: t.info.signal };
  }

  kill(id: string): void {
    const t = this.terms.get(id);
    if (!t || t.info.exited) return;
    try {
      if (t.proc.pid) {
        try {
          process.kill(-t.proc.pid, 'SIGTERM');
        } catch {
          t.proc.kill('SIGTERM');
        }
      }
    } catch {
      // ignore
    }
    setTimeout(() => {
      if (!t.info.exited) {
        try {
          if (t.proc.pid) process.kill(-t.proc.pid, 'SIGKILL');
          else t.proc.kill('SIGKILL');
        } catch {
          // ignore
        }
      }
    }, 2000).unref();
  }

  release(id: string): void {
    this.kill(id);
    this.terms.delete(id);
  }

  list(): Array<Omit<ManagedTerminal, 'getOutput'> & { exited: boolean }> {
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
    for (const id of [...this.terms.keys()]) this.kill(id);
  }
}

export function execSafeBinary(binary: string, args: string[], opts?: { timeoutMs?: number; cwd?: string }): string {
  return execFileSync(binary, args, { encoding: 'utf8', timeout: opts?.timeoutMs ?? 10000, cwd: opts?.cwd, env: minimalChildEnv(), shell: false }).toString();
}
