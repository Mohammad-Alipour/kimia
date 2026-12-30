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

export class VoiceDictationManager {
  private child: ChildProcess | null = null;
  private sessionText = '';
  private mode: VoiceMode = 'dictate';
  private level = 0;
  private phase: VoiceSnapshot['phase'] = 'idle';
  private startingTimer: NodeJS.Timeout | null = null;
  private stopKillTimer: NodeJS.Timeout | null = null;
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
    this.opts.emit(this.snapshot(extra));
  }

  private clearTimers(): void {
    if (this.startingTimer) { clearTimeout(this.startingTimer); this.startingTimer = null; }
    if (this.stopKillTimer) { clearTimeout(this.stopKillTimer); this.stopKillTimer = null; }
  }

  async start(mode: VoiceMode, locale = 'en-US'): Promise<VoiceSnapshot> {
    if (this.disposed) throw new Error('Voice manager is disposed');
    if (!this.helperExists()) {
      throw new Error('Speech recognition helper (kb-speech) is not built yet. Run npm run cu:build.');
    }
    if (this.child) await this.cancel();
    this.mode = mode;
    this.sessionText = '';
    this.level = 0;
    this.phase = 'starting';
    this.emitSnap();

    const proc = spawn(this.opts.helperPath, ['dictate', '--locale', locale, '--continuous', mode === 'voice' ? '1' : '0'], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child = proc;
    let terminalEmitted = false;
    let stderrTail = '';

    const rl = readline.createInterface({ input: proc.stdout! });
    rl.on('line', (line) => {
      if (this.child !== proc || !line.trim()) return;
      let ev: HelperEvent;
      try { ev = JSON.parse(line) as HelperEvent; } catch { return; }
      if (ev.event === 'ready') {
        if (this.startingTimer) { clearTimeout(this.startingTimer); this.startingTimer = null; }
        this.phase = 'listening';
        this.emitSnap();
      } else if (ev.event === 'partial') {
        this.sessionText = String(ev.text ?? '');
        if (this.phase !== 'stopping') this.phase = 'listening';
        this.emitSnap({ level: this.level });
      } else if (ev.event === 'level') {
        this.level = Math.max(0, Math.min(1, Number(ev.level ?? 0)));
        this.emitSnap({ level: this.level });
      } else if (ev.event === 'stopping') {
        this.phase = 'stopping';
        this.emitSnap();
      } else if (ev.event === 'done') {
        terminalEmitted = true;
        this.clearTimers();
        this.phase = 'idle';
        this.sessionText = String(ev.text ?? this.sessionText);
        this.child = null;
        rl.close();
        this.emitSnap({ phase: 'idle', cancelled: false, sessionText: this.sessionText });
      } else if (ev.event === 'cancelled') {
        terminalEmitted = true;
        this.clearTimers();
        this.phase = 'idle';
        this.sessionText = '';
        this.child = null;
        rl.close();
        this.emitSnap({ phase: 'idle', cancelled: true, sessionText: '' });
      } else if (ev.event === 'error') {
        terminalEmitted = true;
        this.clearTimers();
        this.phase = 'error';
        this.child = null;
        rl.close();
        this.emitSnap({ phase: 'error', error: String(ev.message ?? 'Speech recognition failed') });
      }
    });

    proc.stderr.on('data', (d) => { stderrTail = (stderrTail + d.toString('utf8')).slice(-600); });

    proc.on('error', (err) => {
      if (terminalEmitted) return;
      terminalEmitted = true;
      this.clearTimers();
      this.child = null;
      this.phase = 'error';
      this.emitSnap({ phase: 'error', error: `Failed to run speech helper: ${err.message}` });
    });

    proc.on('close', (code) => {
      if (this.startingTimer) { clearTimeout(this.startingTimer); this.startingTimer = null; }
      if (this.stopKillTimer) { clearTimeout(this.stopKillTimer); this.stopKillTimer = null; }
      if (this.child === proc) this.child = null;
      if (terminalEmitted) return;
      terminalEmitted = true;
      // Process exited without a terminal event (e.g. killed, crash or unexpected EOF)
      if (this.phase === 'idle' && code === 0) return;
      const msg = stderrTail.trim() || `Speech helper exited unexpectedly (code ${code ?? 'signal'})`;
      this.phase = 'error';
      this.emitSnap({ phase: 'error', error: msg });
    });

    this.startingTimer = setTimeout(() => {
      if (this.child === proc && this.phase === 'starting') {
        this.cancel().catch(() => undefined);
        this.emitSnap({ phase: 'error', error: 'Timed out waiting for microphone and speech permission approval.' });
      }
    }, 90_000);

    return this.snapshot();
  }

  async stop(): Promise<void> {
    if (!this.child || this.child.exitCode !== null) return;
    if (this.phase === 'listening') { this.phase = 'stopping'; this.emitSnap(); }
    try { this.child.stdin?.write(JSON.stringify({ cmd: 'stop' }) + '\n'); } catch { /* ignore */ }
    this.stopKillTimer = setTimeout(() => {
      if (this.child && this.child.exitCode === null) this.child.kill('SIGKILL');
    }, 6000);
  }

  async cancel(): Promise<void> {
    const proc = this.child;
    if (!proc || proc.exitCode !== null) {
      if (this.phase !== 'idle') { this.phase = 'idle'; this.sessionText = ''; this.emitSnap({ cancelled: true }); }
      return;
    }
    try { proc.stdin?.write(JSON.stringify({ cmd: 'cancel' }) + '\n'); } catch { /* ignore */ }
    await new Promise<void>((resolve) => {
      const t = setTimeout(() => {
        if (proc.exitCode === null) proc.kill('SIGKILL');
        resolve();
      }, 2000);
      proc.once('close', () => { clearTimeout(t); resolve(); });
    });
  }

  dispose(): void {
    this.disposed = true;
    this.clearTimers();
    if (this.child && this.child.exitCode === null) {
      try { this.child.stdin?.end(); } catch { /* ignore */ }
      this.child.kill('SIGKILL');
      this.child = null;
    }
  }
}
