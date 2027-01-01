import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import readline from 'node:readline';
import type { VoiceCapabilityStatus, VoiceMode, VoiceSnapshot } from '@kimi-bot/protocol';

export interface VoiceManagerOptions {
  helperPath: string;
  emit: (snap: VoiceSnapshot) => void;
}

interface HelperEvent {
  event?: string;
  text?: string;
  level?: number;
  code?: string;
  message?: string;
  available?: boolean;
  localeSupported?: boolean;
  onDeviceSupported?: boolean;
  speechAuth?: string;
  micAuth?: string;
  locale?: string;
}

interface VoiceSessionCtx {
  proc: ChildProcess;
  rl: readline.Interface | null;
  phase: VoiceSnapshot['phase'];
  sessionText: string;
  level: number;
  settled: boolean;
  cancelRequested: boolean;
  stopRequested: boolean;
  stderrTail: string;
  startingTimer: NodeJS.Timeout | null;
  stopKillTimer: NodeJS.Timeout | null;
}

export class VoiceDictationManager {
  private child: ChildProcess | null = null;
  private session: VoiceSessionCtx | null = null;
  private sessionText = '';
  private mode: VoiceMode = 'dictate';
  private level = 0;
  private phase: VoiceSnapshot['phase'] = 'idle';
  private disposed = false;

  constructor(private readonly opts: VoiceManagerOptions) {}

  private helperExists(): boolean {
    return fs.existsSync(this.opts.helperPath);
  }

  async getStatus(locale = 'en-US'): Promise<VoiceCapabilityStatus> {
    if (!this.helperExists()) {
      return {
        supported: false, binaryPresent: false, localeSupported: false, recognizerAvailable: false,
        onDeviceSupported: false, speechAuth: 'unknown', micAuth: 'unknown', locale,
        reason: 'Speech recognition helper (kb-speech) is not built yet. Run npm run cu:build.',
      };
    }
    return new Promise<VoiceCapabilityStatus>((resolve) => {
      const proc = spawn(this.opts.helperPath, ['status', locale], { stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) { settled = true; proc.kill('SIGKILL'); resolve(this.unavailableStatus(locale, 'Timed out querying native speech recognition status.')); }
      }, 8000);
      proc.stdout.on('data', (d) => { out += d.toString('utf8'); });
      proc.on('error', (err) => {
        if (settled) return;
        settled = true; clearTimeout(timer);
        resolve(this.unavailableStatus(locale, `Could not launch speech helper: ${err.message}`));
      });
      proc.on('close', () => {
        if (settled) return;
        settled = true; clearTimeout(timer);
        try {
          const line = out.trim().split('\n').pop() || '{}';
          const j = JSON.parse(line) as HelperEvent;
          const localeSupported = Boolean(j.localeSupported);
          const supported = Boolean(j.available && localeSupported);
          resolve({
            supported, binaryPresent: true, localeSupported,
            recognizerAvailable: Boolean(j.available), onDeviceSupported: Boolean(j.onDeviceSupported),
            speechAuth: String(j.speechAuth ?? 'unknown'), micAuth: String(j.micAuth ?? 'unknown'), locale: String(j.locale ?? locale),
            reason: supported ? null : (!localeSupported ? `Speech recognition locale '${locale}' is not supported by macOS on this Mac.` : 'Apple Speech recognizer is currently unavailable on this Mac.'),
          });
        } catch {
          resolve(this.unavailableStatus(locale, `Unexpected speech helper status output: ${out.slice(0, 200)}`));
        }
      });
    });
  }

  private unavailableStatus(locale: string, reason: string): VoiceCapabilityStatus {
    return {
      supported: false, binaryPresent: this.helperExists(), localeSupported: false, recognizerAvailable: false,
      onDeviceSupported: false, speechAuth: 'unknown', micAuth: 'unknown', locale, reason,
    };
  }

  private snapshot(extra: Partial<VoiceSnapshot> = {}): VoiceSnapshot {
    return { phase: this.phase, mode: this.mode, sessionText: this.sessionText, level: extra.phase === 'idle' || extra.phase === 'error' ? 0 : this.level, error: null, cancelled: false, ...extra };
  }

  private emitSnap(extra: Partial<VoiceSnapshot> = {}): void {
    if (this.disposed) return;
    this.opts.emit(this.snapshot(extra));
  }

  private clearSessionTimers(s: VoiceSessionCtx): void {
    if (s.startingTimer) { clearTimeout(s.startingTimer); s.startingTimer = null; }
    if (s.stopKillTimer) { clearTimeout(s.stopKillTimer); s.stopKillTimer = null; }
  }

  private isCurrent(s: VoiceSessionCtx): boolean {
    return !this.disposed && this.session === s && !s.settled;
  }

  private killProc(proc: ChildProcess): void {
    if (proc.exitCode === null && proc.signalCode === null) {
      try { proc.kill('SIGKILL'); } catch { /* already gone */ }
    }
  }

  private schedulePostSettleKill(s: VoiceSessionCtx, delayMs: number): void {
    const t = setTimeout(() => {
      if (s.proc.exitCode === null) this.killProc(s.proc);
    }, delayMs);
    t.unref?.();
  }

  private settleSession(s: VoiceSessionCtx, kind: 'done' | 'cancelled' | 'error', opts?: { text?: string; error?: string }): void {
    if (s.settled) return;
    s.settled = true;
    this.clearSessionTimers(s);
    try { s.rl?.close(); } catch { /* already closed */ }
    const isCurrent = this.session === s;
    if (isCurrent) {
      this.session = null;
      if (this.child === s.proc) this.child = null;
    }
    if (!isCurrent || this.disposed) {
      this.killProc(s.proc);
      return;
    }

    if (kind === 'done') {
      s.phase = 'idle';
      s.sessionText = opts?.text ?? s.sessionText;
      s.level = 0;
      this.phase = 'idle';
      this.sessionText = s.sessionText;
      this.level = 0;
      this.emitSnap({ phase: 'idle', cancelled: false, error: null, sessionText: s.sessionText });
      this.schedulePostSettleKill(s, 2500);
    } else if (kind === 'cancelled') {
      s.phase = 'idle';
      s.sessionText = '';
      s.level = 0;
      this.phase = 'idle';
      this.sessionText = '';
      this.level = 0;
      this.emitSnap({ phase: 'idle', cancelled: true, error: null, sessionText: '' });
      this.schedulePostSettleKill(s, 1500);
    } else {
      s.phase = 'error';
      s.level = 0;
      this.phase = 'error';
      this.level = 0;
      this.emitSnap({ phase: 'error', error: opts?.error ?? 'Speech recognition failed' });
      this.schedulePostSettleKill(s, 1500);
    }
  }

  private supersedeSession(s: VoiceSessionCtx): void {
    if (!s.settled) {
      s.settled = true;
      this.clearSessionTimers(s);
      try { s.rl?.close(); } catch { /* ignore */ }
    }
    if (this.session === s) {
      this.session = null;
      if (this.child === s.proc) this.child = null;
    }
    try { s.proc.stdin?.end(); } catch { /* ignore */ }
    this.killProc(s.proc);
  }

  async start(mode: VoiceMode, locale = 'en-US'): Promise<VoiceSnapshot> {
    if (this.disposed) throw new Error('Voice manager is disposed');
    if (!this.helperExists()) {
      throw new Error('Speech recognition helper (kb-speech) is not built yet. Run npm run cu:build.');
    }
    // Synchronous supersession: never leave an async cancel window that can overlap another start.
    if (this.session) this.supersedeSession(this.session);
    else if (this.child) {
      this.killProc(this.child);
      this.child = null;
    }

    this.mode = mode;
    this.sessionText = '';
    this.level = 0;
    this.phase = 'starting';
    this.emitSnap();

    let proc: ChildProcess;
    try {
      proc = spawn(this.opts.helperPath, ['dictate', '--locale', locale, '--continuous', mode === 'voice' ? '1' : '0'], {
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      this.phase = 'error';
      const msg = `Failed to launch speech helper: ${(err as Error).message}`;
      this.emitSnap({ phase: 'error', error: msg });
      throw new Error(msg);
    }

    const s: VoiceSessionCtx = {
      proc,
      rl: null,
      phase: 'starting',
      sessionText: '',
      level: 0,
      settled: false,
      cancelRequested: false,
      stopRequested: false,
      stderrTail: '',
      startingTimer: null,
      stopKillTimer: null,
    };
    this.session = s;
    this.child = proc;
    proc.stdin?.on('error', () => undefined);

    const rl = readline.createInterface({ input: proc.stdout! });
    s.rl = rl;
    rl.on('line', (line) => {
      if (!this.isCurrent(s) || !line.trim()) return;
      let ev: HelperEvent;
      try { ev = JSON.parse(line) as HelperEvent; } catch { return; }
      if (ev.event === 'ready') {
        if (s.startingTimer) { clearTimeout(s.startingTimer); s.startingTimer = null; }
        s.phase = 'listening';
        this.phase = 'listening';
        this.emitSnap();
      } else if (ev.event === 'partial') {
        s.sessionText = String(ev.text ?? '');
        this.sessionText = s.sessionText;
        if (s.phase !== 'stopping') {
          s.phase = 'listening';
          this.phase = 'listening';
        }
        this.emitSnap({ level: this.level });
      } else if (ev.event === 'level') {
        s.level = Math.max(0, Math.min(1, Number(ev.level ?? 0)));
        this.level = s.level;
        this.emitSnap({ level: this.level });
      } else if (ev.event === 'stopping') {
        s.phase = 'stopping';
        this.phase = 'stopping';
        this.emitSnap();
      } else if (ev.event === 'done') {
        this.settleSession(s, 'done', { text: String(ev.text ?? s.sessionText) });
      } else if (ev.event === 'cancelled') {
        this.settleSession(s, 'cancelled');
      } else if (ev.event === 'error') {
        this.settleSession(s, 'error', { error: String(ev.message ?? 'Speech recognition failed') });
      }
    });

    proc.stderr?.on('data', (d) => { s.stderrTail = (s.stderrTail + d.toString('utf8')).slice(-600); });

    proc.on('error', (err) => {
      if (!this.isCurrent(s)) return;
      this.settleSession(s, 'error', { error: `Failed to run speech helper: ${err.message}` });
    });

    proc.on('close', (code) => {
      this.clearSessionTimers(s);
      if (s.settled || this.disposed || this.session !== s) {
        if (this.session === s) this.session = null;
        if (this.child === s.proc) this.child = null;
        return;
      }
      if (s.cancelRequested) {
        this.settleSession(s, 'cancelled');
        return;
      }
      if (s.stopRequested || (s.phase === 'idle' && code === 0)) {
        this.settleSession(s, 'done', { text: s.sessionText });
        return;
      }
      const msg = s.stderrTail.trim() || `Speech helper exited unexpectedly (code ${code ?? 'signal'})`;
      this.settleSession(s, 'error', { error: msg });
    });

    s.startingTimer = setTimeout(() => {
      s.startingTimer = null;
      if (this.isCurrent(s) && s.phase === 'starting') {
        this.settleSession(s, 'error', { error: 'Timed out waiting for microphone and speech permission approval.' });
        this.killProc(s.proc);
      }
    }, 90_000);

    return this.snapshot();
  }

  async stop(): Promise<void> {
    const s = this.session;
    if (!s || s.settled || !this.child || this.child.exitCode !== null) return;
    s.stopRequested = true;
    if (s.phase === 'listening') {
      s.phase = 'stopping';
      this.phase = 'stopping';
      this.emitSnap();
    }
    try { s.proc.stdin?.write(JSON.stringify({ cmd: 'stop' }) + '\n'); } catch { /* ignore */ }
    if (s.stopKillTimer) clearTimeout(s.stopKillTimer);
    s.stopKillTimer = setTimeout(() => {
      s.stopKillTimer = null;
      // Only ever SIGKILL the session's own captured process, never a newer this.child.
      if (s.proc.exitCode === null) this.killProc(s.proc);
    }, 6000);
  }

  async cancel(): Promise<void> {
    const s = this.session;
    if (!s || s.settled) {
      if (this.phase !== 'idle') {
        this.phase = 'idle';
        this.sessionText = '';
        this.level = 0;
        this.emitSnap({ phase: 'idle', cancelled: true, error: null, sessionText: '' });
      }
      return;
    }
    s.cancelRequested = true;
    if (s.startingTimer) { clearTimeout(s.startingTimer); s.startingTimer = null; }
    if (s.stopKillTimer) { clearTimeout(s.stopKillTimer); s.stopKillTimer = null; }
    try { s.proc.stdin?.write(JSON.stringify({ cmd: 'cancel' }) + '\n'); } catch { /* ignore */ }

    // Local timer/listener pair owned only by this cancel call: never cancelled by unrelated session cleanup.
    await new Promise<void>((resolve) => {
      let done = false;
      const onClose = () => finish();
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        s.proc.removeListener('close', onClose);
        resolve();
      };
      const timer = setTimeout(() => {
        if (s.proc.exitCode === null) this.killProc(s.proc);
        finish();
      }, 2000);
      s.proc.once('close', onClose);
      if (s.proc.exitCode !== null) finish();
    });

    if (!s.settled) {
      // Helper ignored cancel or exited without a cancelled line: settle cancelled once, never overwrite with crash error.
      this.settleSession(s, 'cancelled');
      if (s.proc.exitCode === null) this.killProc(s.proc);
    }
  }

  dispose(): void {
    this.disposed = true;
    const s = this.session;
    this.session = null;
    const legacyChild = this.child;
    this.child = null;
    if (s) {
      s.settled = true;
      this.clearSessionTimers(s);
      try { s.rl?.close(); } catch { /* ignore */ }
      try { s.proc.stdin?.end(); } catch { /* ignore */ }
      this.killProc(s.proc);
    }
    if (legacyChild && legacyChild.exitCode === null) {
      try { legacyChild.stdin?.end(); } catch { /* ignore */ }
      this.killProc(legacyChild);
    }
    this.phase = 'idle';
    this.sessionText = '';
    this.level = 0;
  }
}
