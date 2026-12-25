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

export interface CuBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function runCuHelper(helperPath: string, args: string[], timeoutMs = 10000): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(helperPath, args, { encoding: 'utf8', timeout: timeoutMs, env: minimalChildEnv(), shell: false }, (err, stdout, stderr) => {
      const rawCode = (err as NodeJS.ErrnoException | null)?.code;
      if (err && rawCode === 'ENOENT') {
        reject(new AppError('CU_HELPER_MISSING', 'Computer Use helper binary is not built'));
        return;
      }
      const code = typeof rawCode === 'number' ? rawCode : err ? 1 : 0;
      resolve({ code, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

function assertHelperOk(r: { code: number; stdout: string; stderr: string }, label: string): void {
  if (r.code !== 0) {
    throw new AppError('CU_HELPER_FAILED', `${label} failed (exit code ${r.code}): ${(r.stderr.trim() || r.stdout.trim() || 'helper rejected the operation').slice(0, 400)}`, { exitCode: r.code });
  }
}

export class ComputerUseBridge {
  private lease: { projectId: string; targetName: string; pid: number; windowId: number; bounds: CuBounds; expiresAt: number; startedAt: string } | null = null;
  private actionLog: Array<{ at: string; action: string; summary: string }> = [];

  constructor(private helperPath: string) {}

  async status(): Promise<CuStatus> {
    const helperAvailable = fs.existsSync(this.helperPath);
    if (!helperAvailable) return { helperAvailable, helperPath: this.helperPath, accessibility: false, screenRecording: false };
    try {
      const r = await runCuHelper(this.helperPath, ['permissions'], 5000);
      if (r.code !== 0) return { helperAvailable, helperPath: this.helperPath, accessibility: false, screenRecording: false };
      const j = JSON.parse(r.stdout) as { accessibility: boolean; screenRecording: boolean };
      return { helperAvailable, helperPath: this.helperPath, accessibility: Boolean(j.accessibility), screenRecording: Boolean(j.screenRecording) };
    } catch {
      return { helperAvailable, helperPath: this.helperPath, accessibility: false, screenRecording: false };
    }
  }

  async requestAccess(kind: 'accessibility' | 'screen'): Promise<CuStatus> {
    if (!fs.existsSync(this.helperPath)) throw new AppError('CU_HELPER_MISSING', 'Computer Use helper is not built');
    const r = await runCuHelper(this.helperPath, kind === 'accessibility' ? ['request-accessibility'] : ['request-screen'], 15000);
    assertHelperOk(r, `request-${kind}`);
    return this.status();
  }

  async startLease(input: { projectId: string; targetName: string; maxMinutes: number }): Promise<{ projectId: string; targetName: string; pid: number; windowId: number; bounds: CuBounds; expiresAt: string; startedAt: string }> {
    // Never leave a stale previous lease active if starting the new target lease fails.
    this.stopLease();
    if (!fs.existsSync(this.helperPath)) throw new AppError('CU_HELPER_MISSING', 'Computer Use helper is not built');
    const r = await runCuHelper(this.helperPath, ['resolve-target', '--name', input.targetName.slice(0, 120)], 10000);
    assertHelperOk(r, 'Resolve target window');
    let parsed: { pid?: number; windowId?: number; bounds?: CuBounds; name?: string };
    try {
      parsed = JSON.parse(r.stdout);
    } catch {
      throw new AppError('CU_TARGET_INVALID', 'Target resolver returned invalid JSON');
    }
    if (!parsed.pid || !parsed.windowId || !parsed.bounds || parsed.bounds.width <= 0 || parsed.bounds.height <= 0) {
      throw new AppError('CU_TARGET_INVALID', 'Target resolver did not return a concrete on-screen window');
    }
    const expiresMs = Date.now() + input.maxMinutes * 60_000;
    const name = parsed.name || input.targetName;
    this.lease = { projectId: input.projectId, targetName: name, pid: parsed.pid, windowId: parsed.windowId, bounds: parsed.bounds, expiresAt: expiresMs, startedAt: new Date().toISOString() };
    this.actionLog = [];
    return this.getLease()!;
  }

  getLease(): { projectId: string; targetName: string; pid: number; windowId: number; bounds: CuBounds; expiresAt: string; startedAt: string; active: boolean } | null {
    if (!this.lease) return null;
    if (this.lease.expiresAt <= Date.now()) {
      this.lease = null;
      return null;
    }
    return {
      projectId: this.lease.projectId,
      targetName: this.lease.targetName,
      pid: this.lease.pid,
      windowId: this.lease.windowId,
      bounds: { ...this.lease.bounds },
      expiresAt: new Date(this.lease.expiresAt).toISOString(),
      startedAt: this.lease.startedAt,
      active: true,
    };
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

  private async runScopedHelper(args: string[], label: string, timeoutMs = 10000, revokeCodes: number[] = [3, 7, 9]) {
    const r = await runCuHelper(this.helperPath, args, timeoutMs);
    if (r.code !== 0 && revokeCodes.includes(r.code)) {
      this.log('lease_revoked', `${label}: lease invalidated (helper exit ${r.code})`);
      this.stopLease();
    }
    assertHelperOk(r, label);
    return r;
  }

  async executeStep(action: 'screenshot' | 'move' | 'click' | 'type' | 'key', params: { x?: number; y?: number; text?: string; button?: 'left' | 'right'; key?: string }, outDir: string): Promise<{ ok: boolean; outputPath?: string; bounds?: CuBounds; message: string }> {
    const lease = this.getLease();
    if (!lease) throw new AppError('CU_LEASE_REQUIRED', 'No active Computer Use lease; start one explicitly first');
    const st = await this.status();
    if (!st.accessibility && action !== 'screenshot') {
      this.log('lease_revoked', 'Accessibility permission missing or revoked during step');
      this.stopLease();
      throw new AppError('CU_ACCESSIBILITY_DENIED', 'macOS Accessibility permission not granted or revoked; Computer Use lease has been revoked');
    }
    if (action === 'screenshot' && !st.screenRecording) {
      this.log('lease_revoked', 'Screen Recording permission missing or revoked during step');
      this.stopLease();
      throw new AppError('CU_SCREEN_DENIED', 'macOS Screen Recording permission not granted or revoked; Computer Use lease has been revoked');
    }

    const wid = String(lease.windowId);
    const pidArg = String(lease.pid);
    const expectedBounds = `${lease.bounds.x},${lease.bounds.y},${lease.bounds.width},${lease.bounds.height}`;
    const frameArgs = ['--window-id', wid, '--pid', pidArg, '--expected-bounds', expectedBounds];

    switch (action) {
      case 'screenshot': {
        fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });
        const out = `${outDir}/cu-${Date.now()}-${lease.windowId}.png`;
        await this.runScopedHelper(['screenshot', '--out', out, '--window-id', wid], 'Window screenshot', 10000, [7]);
        if (!fs.existsSync(out)) throw new AppError('CU_SCREENSHOT_MISSING', 'Helper exited 0 but screenshot file was not created');
        // Fresh screenshot re-anchors the lease window bounds for subsequent click coordinates.
        const info = await runCuHelper(this.helperPath, ['window-info', '--window-id', wid], 5000);
        if (info.code === 0) {
          try {
            const parsed = JSON.parse(info.stdout) as { pid?: number; bounds?: CuBounds };
            if (parsed.pid && parsed.pid !== lease.pid) {
              this.stopLease();
              throw new AppError('CU_TARGET_CHANGED', 'Window owner process changed during screenshot; Computer Use lease revoked');
            }
            if (parsed.pid === lease.pid && parsed.bounds && this.lease) this.lease.bounds = parsed.bounds;
          } catch { /* keep lease bounds */ }
        }
        this.log(action, `Window ${wid} captured and frame anchored`);
        return { ok: true, outputPath: out, bounds: this.lease ? { ...this.lease.bounds } : undefined, message: out };
      }
      case 'move': {
        if (!Number.isFinite(params.x) || !Number.isFinite(params.y)) throw new AppError('INVALID_COORD', 'x and y required');
        const x = String(Math.round(params.x!));
        const y = String(Math.round(params.y!));
        await this.runScopedHelper(['move', ...frameArgs, '--x', x, '--y', y], 'Move pointer');
        this.log(action, `${x},${y} in window ${wid}`);
        return { ok: true, message: 'Moved pointer inside leased target window' };
      }
      case 'click': {
        if (!Number.isFinite(params.x) || !Number.isFinite(params.y)) throw new AppError('INVALID_COORD', 'x and y required');
        const x = String(Math.round(params.x!));
        const y = String(Math.round(params.y!));
        await this.runScopedHelper(['click', ...frameArgs, '--x', x, '--y', y, '--button', params.button ?? 'left'], 'Click');
        this.log(action, `click ${x},${y} (${params.button ?? 'left'}) in window ${wid}`);
        return { ok: true, message: 'Clicked inside leased target window' };
      }
      case 'type': {
        const text = (params.text ?? '').slice(0, 2000);
        if (!text) throw new AppError('INVALID_TEXT', 'Text required');
        await this.runScopedHelper(['type', ...frameArgs, '--text', text], 'Type text', 15000);
        this.log(action, `Typed ${text.length} characters into window ${wid} (content redacted)`);
        return { ok: true, message: `Typed ${text.length} characters` };
      }
      case 'key': {
        if (!params.key) throw new AppError('INVALID_KEY', 'Key name required');
        await this.runScopedHelper(['key', ...frameArgs, '--key', params.key], 'Key press');
        this.log(action, `key ${params.key} in window ${wid}`);
        return { ok: true, message: `Pressed ${params.key}` };
      }
    }
  }
}
