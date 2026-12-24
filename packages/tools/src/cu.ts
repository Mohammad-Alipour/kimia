import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { AppError } from '@kimi-bot/protocol';
import { minimalChildEnv } from '@kimi-bot/kimi-adapter';

export interface CuStatus {
  helperAvailable: boolean;
  helperPath: string;
  accessibility: boolean;
  screenRecording: boolean;
}

export function runCuHelper(helperPath: string, args: string[], timeoutMs = 10000): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(helperPath, args, { encoding: 'utf8', timeout: timeoutMs, env: minimalChildEnv(), shell: false }, (err, stdout, stderr) => {
      const code = typeof (err as { code?: number } | null)?.code === 'number' ? ((err as unknown as { code: number }).code) : err ? 1 : 0;
      if (err && (err as NodeJS.ErrnoException).code === 'ENOENT') reject(new AppError('CU_HELPER_MISSING', 'Computer Use helper binary is not built'));
      else resolve({ code, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

export class ComputerUseBridge {
  private lease: { projectId: string; targetName: string; expiresAt: number; startedAt: string } | null = null;
  private actionLog: Array<{ at: string; action: string; summary: string }> = [];

  constructor(private helperPath: string) {}

  async status(): Promise<CuStatus> {
    const helperAvailable = fs.existsSync(this.helperPath);
    if (!helperAvailable) return { helperAvailable, helperPath: this.helperPath, accessibility: false, screenRecording: false };
    try {
      const r = await runCuHelper(this.helperPath, ['permissions'], 5000);
      const j = JSON.parse(r.stdout) as { accessibility: boolean; screenRecording: boolean };
      return { helperAvailable, helperPath: this.helperPath, accessibility: Boolean(j.accessibility), screenRecording: Boolean(j.screenRecording) };
    } catch {
      return { helperAvailable, helperPath: this.helperPath, accessibility: false, screenRecording: false };
    }
  }

  async requestAccess(kind: 'accessibility' | 'screen'): Promise<CuStatus> {
    if (!fs.existsSync(this.helperPath)) throw new AppError('CU_HELPER_MISSING', 'Computer Use helper is not built');
    await runCuHelper(this.helperPath, kind === 'accessibility' ? ['request-accessibility'] : ['request-screen'], 15000);
    return this.status();
  }

  startLease(input: { projectId: string; targetName: string; maxMinutes: number }): { projectId: string; targetName: string; expiresAt: string; startedAt: string } {
    const expiresMs = Date.now() + input.maxMinutes * 60_000;
    this.lease = { projectId: input.projectId, targetName: input.targetName, expiresAt: expiresMs, startedAt: new Date().toISOString() };
    this.actionLog = [];
    return { projectId: input.projectId, targetName: input.targetName, expiresAt: new Date(expiresMs).toISOString(), startedAt: this.lease.startedAt };
  }

  getLease(): { projectId: string; targetName: string; expiresAt: string; startedAt: string; active: boolean } | null {
    if (!this.lease) return null;
    if (this.lease.expiresAt <= Date.now()) {
      this.lease = null;
      return null;
    }
    return { projectId: this.lease.projectId, targetName: this.lease.targetName, expiresAt: new Date(this.lease.expiresAt).toISOString(), startedAt: this.lease.startedAt, active: true };
  }

  stopLease(): void {
    this.lease = null;
  }

  log(action: string, summary: string): void {
    this.actionLog.push({ at: new Date().toISOString(), action, summary: summary.slice(0, 300) });
    if (this.actionLog.length > 200) this.actionLog.shift();
  }

  getLog() {
    return [...this.actionLog];
  }

  async executeStep(action: 'screenshot' | 'move' | 'click' | 'type' | 'key', params: { x?: number; y?: number; text?: string; button?: 'left' | 'right'; key?: string }, outDir: string): Promise<{ ok: boolean; outputPath?: string; message: string }> {
    if (!this.getLease()) throw new AppError('CU_LEASE_REQUIRED', 'No active Computer Use lease; start one explicitly first');
    const st = await this.status();
    if (!st.accessibility && action !== 'screenshot') throw new AppError('CU_ACCESSIBILITY_DENIED', 'macOS Accessibility permission not granted');
    if (action === 'screenshot' && !st.screenRecording) throw new AppError('CU_SCREEN_DENIED', 'macOS Screen Recording permission not granted');

    let args: string[];
    switch (action) {
      case 'screenshot':
        fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });
        const out = `${outDir}/cu-${Date.now()}.png`;
        args = ['screenshot', '--out', out];
        await runCuHelper(this.helperPath, args);
        this.log(action, out);
        return { ok: fs.existsSync(out), outputPath: out, message: out };
      case 'move':
        if (!Number.isFinite(params.x) || !Number.isFinite(params.y)) throw new AppError('INVALID_COORD', 'x and y required');
        await runCuHelper(this.helperPath, ['move', String(Math.round(params.x!)), String(Math.round(params.y!))]);
        this.log(action, `${Math.round(params.x!)},${Math.round(params.y!)}`);
        return { ok: true, message: 'Moved pointer' };
      case 'click':
        if (!Number.isFinite(params.x) || !Number.isFinite(params.y)) throw new AppError('INVALID_COORD', 'x and y required');
        await runCuHelper(this.helperPath, ['click', String(Math.round(params.x!)), String(Math.round(params.y!)), params.button ?? 'left']);
        this.log(action, `${Math.round(params.x!)},${Math.round(params.y!)} ${params.button ?? 'left'}`);
        return { ok: true, message: 'Clicked' };
      case 'type': {
        const text = (params.text ?? '').slice(0, 2000);
        if (!text) throw new AppError('INVALID_TEXT', 'Text required');
        await runCuHelper(this.helperPath, ['type', text], 15000);
        this.log(action, `Typed ${text.length} characters (content redacted)`);
        return { ok: true, message: `Typed ${text.length} characters` };
      }
      case 'key':
        if (!params.key) throw new AppError('INVALID_KEY', 'Key name required');
        await runCuHelper(this.helperPath, ['key', params.key]);
        this.log(action, params.key);
        return { ok: true, message: `Pressed ${params.key}` };
    }
  }
}
