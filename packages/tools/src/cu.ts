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

export function runCuHelper(
  helperPath: string,
  args: string[],
  timeoutMs = 10000,
  opts?: { signal?: AbortSignal },
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      helperPath,
      args,
      { encoding: 'utf8', timeout: timeoutMs, killSignal: 'SIGKILL', signal: opts?.signal, env: minimalChildEnv(), shell: false },
      (err, stdout, stderr) => {
        const anyErr = err as (NodeJS.ErrnoException & { name?: string }) | null;
        if (anyErr && anyErr.code === 'ENOENT') {
          reject(new AppError('CU_HELPER_MISSING', 'Computer Use helper binary is not built'));
          return;
        }
        if (opts?.signal?.aborted || anyErr?.name === 'AbortError') {
          resolve({ code: -2, stdout: String(stdout ?? ''), stderr: 'Computer Use helper aborted (lease invalidated)' });
          return;
        }
        const rawCode = anyErr?.code;
        const code = typeof rawCode === 'number' ? rawCode : err ? 1 : 0;
        resolve({ code, stdout: String(stdout), stderr: String(stderr) });
      },
    );
  });
}

function assertHelperOk(r: { code: number; stdout: string; stderr: string }, label: string): void {
  if (r.code !== 0) {
    throw new AppError('CU_HELPER_FAILED', `${label} failed (exit code ${r.code}): ${(r.stderr.trim() || r.stdout.trim() || 'helper rejected the operation').slice(0, 400)}`, { exitCode: r.code });
  }
}

interface InternalCuLease {
  projectId: string;
  targetName: string;
  pid: number;
  windowId: number;
  bounds: CuBounds;
  expiresAt: number;
  startedAt: string;
}

export class ComputerUseBridge {
  private lease: InternalCuLease | null = null;
  private leaseGen = 0;
  private activeAborts = new Set<AbortController>();
  private emergencyCheck: () => boolean = () => false;
  private actionLog: Array<{ at: string; action: string; summary: string }> = [];

  constructor(private helperPath: string) {}

  setEmergencyStopProvider(fn: () => boolean): void {
    this.emergencyCheck = fn;
  }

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

  private stopLeaseInternal(expectedGen?: number): void {
    if (expectedGen !== undefined && this.leaseGen !== expectedGen) return;
    this.lease = null;
    this.leaseGen += 1;
    for (const c of this.activeAborts) {
      try { c.abort(); } catch { /* ignore */ }
    }
    this.activeAborts.clear();
  }

  async startLease(input: { projectId: string; targetName: string; maxMinutes: number }): Promise<{ projectId: string; targetName: string; pid: number; windowId: number; bounds: CuBounds; expiresAt: string; startedAt: string }> {
    if (!Number.isFinite(input.maxMinutes) || input.maxMinutes <= 0 || input.maxMinutes > 1440) {
      throw new AppError('INVALID_CU_LEASE_DURATION', 'Computer Use lease duration must be a finite number of minutes greater than 0 and at most 1440');
    }
    // Atomically invalidate and abort any previous lease (and its running helper processes) before resolving the new target.
    const myGen = ++this.leaseGen;
    this.lease = null;
    for (const c of this.activeAborts) {
      try { c.abort(); } catch { /* ignore */ }
    }
    this.activeAborts.clear();

    if (!fs.existsSync(this.helperPath)) throw new AppError('CU_HELPER_MISSING', 'Computer Use helper is not built');
    const r = await runCuHelper(this.helperPath, ['resolve-target', '--name', input.targetName.slice(0, 120)], 10000);
    if (this.leaseGen !== myGen) throw new AppError('CU_LEASE_SUPERSEDED', 'Lease start was cancelled or replaced while resolving target window');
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
    if (this.emergencyCheck()) {
      this.stopLeaseInternal(myGen);
      throw new AppError('EMERGENCY_STOP_ACTIVE', 'Emergency Stop became active while starting lease; lease not granted');
    }
    const expiresMs = Math.min(Number.MAX_SAFE_INTEGER, Date.now() + input.maxMinutes * 60_000);
    const name = parsed.name || input.targetName;
    this.lease = { projectId: input.projectId, targetName: name, pid: parsed.pid, windowId: parsed.windowId, bounds: parsed.bounds, expiresAt: expiresMs, startedAt: new Date().toISOString() };
    this.actionLog = [];
    return this.getLease()!;
  }

  getLease(): { projectId: string; targetName: string; pid: number; windowId: number; bounds: CuBounds; expiresAt: string; startedAt: string; active: boolean } | null {
    if (!this.lease) return null;
    if (this.lease.expiresAt <= Date.now()) {
      this.stopLeaseInternal();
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
    this.stopLeaseInternal();
  }

  log(action: string, summary: string): void {
    this.actionLog.push({ at: new Date().toISOString(), action, summary: summary.slice(0, 300) });
    if (this.actionLog.length > 200) this.actionLog.shift();
  }

  getLog() {
    return [...this.actionLog];
  }

  private async runScopedHelper(
    args: string[],
    label: string,
    timeoutMs: number,
    revokeCodes: number[],
    signal: AbortSignal,
    assertValid: (phase: string) => void,
  ) {
    const r = await runCuHelper(this.helperPath, args, timeoutMs, { signal });
    if (signal.aborted) assertValid(`helper aborted during ${label}`);
    if (r.code !== 0 && revokeCodes.includes(r.code)) {
      assertValid('before lease revocation');
      this.log('lease_revoked', `${label}: lease invalidated (helper exit ${r.code})`);
      this.stopLeaseInternal();
    }
    assertHelperOk(r, label);
    assertValid(`after ${label}`);
    return r;
  }

  async executeStep(action: 'screenshot' | 'move' | 'click' | 'type' | 'key', params: { x?: number; y?: number; text?: string; button?: 'left' | 'right'; key?: string }, outDir: string): Promise<{ ok: boolean; outputPath?: string; bounds?: CuBounds; message: string }> {
    const lease = this.getLease();
    if (!lease) throw new AppError('CU_LEASE_REQUIRED', 'No active Computer Use lease; start one explicitly first');
    const gen = this.leaseGen;
    const expiresAtMs = Date.parse(lease.expiresAt);

    const abort = new AbortController();
    this.activeAborts.add(abort);
    let invalidationReason: string | null = null;

    const assertValid = (phase: string) => {
      if (!invalidationReason) {
        if (this.leaseGen !== gen || !this.lease) invalidationReason = `lease stopped, revoked or replaced (${phase})`;
        else if (Date.now() >= expiresAtMs) invalidationReason = `lease expired (${phase})`;
        else if (this.emergencyCheck()) invalidationReason = `Emergency Stop active (${phase})`;
      }
      if (invalidationReason) {
        if (this.leaseGen === gen) this.stopLeaseInternal(gen);
        abort.abort();
        throw new AppError('CU_LEASE_INVALIDATED', `Computer Use ${action} aborted: ${invalidationReason}`);
      }
    };

    // Watchdog aborts an in-flight child helper immediately (SIGKILL via AbortSignal) on Stop, expiry, replacement or Emergency Stop.
    const watchdog = setInterval(() => {
      try { assertValid('watchdog while helper running'); } catch { /* error thrown to caller */ }
    }, 40);
    watchdog.unref?.();

    try {
      assertValid('before permission check');
      const st = await this.status();
      assertValid('after permission check');
      if (!st.accessibility && action !== 'screenshot') {
        this.log('lease_revoked', 'Accessibility permission missing or revoked during step');
        this.stopLeaseInternal(gen);
        throw new AppError('CU_ACCESSIBILITY_DENIED', 'macOS Accessibility permission not granted or revoked; Computer Use lease has been revoked');
      }
      if (action === 'screenshot' && !st.screenRecording) {
        this.log('lease_revoked', 'Screen Recording permission missing or revoked during step');
        this.stopLeaseInternal(gen);
        throw new AppError('CU_SCREEN_DENIED', 'macOS Screen Recording permission not granted or revoked; Computer Use lease has been revoked');
      }

      assertValid('before launching helper');
      const wid = String(lease.windowId);
      const pidArg = String(lease.pid);
      const expectedBounds = `${lease.bounds.x},${lease.bounds.y},${lease.bounds.width},${lease.bounds.height}`;
      const frameArgs = ['--window-id', wid, '--pid', pidArg, '--expected-bounds', expectedBounds];

      switch (action) {
        case 'screenshot': {
          fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });
          const out = `${outDir}/cu-${Date.now()}-${lease.windowId}.png`;
          await this.runScopedHelper(['screenshot', '--out', out, '--window-id', wid], 'Window screenshot', 10000, [7], abort.signal, assertValid);
          if (!fs.existsSync(out)) throw new AppError('CU_SCREENSHOT_MISSING', 'Helper exited 0 but screenshot file was not created');
          const info = await runCuHelper(this.helperPath, ['window-info', '--window-id', wid], 5000, { signal: abort.signal });
          assertValid('after window bounds query');
          let currentBounds = { ...lease.bounds };
          if (info.code === 0) {
            try {
              const parsed = JSON.parse(info.stdout) as { pid?: number; bounds?: CuBounds };
              if (parsed.pid && parsed.pid !== lease.pid) {
                if (this.leaseGen === gen) this.stopLeaseInternal(gen);
                throw new AppError('CU_TARGET_CHANGED', 'Window owner process changed during screenshot; Computer Use lease revoked');
              }
              if (parsed.bounds) currentBounds = parsed.bounds;
            } catch (err) {
              if (err instanceof AppError) throw err;
            }
          }
          assertValid('before screenshot success');
          if (this.lease && this.leaseGen === gen) this.lease.bounds = currentBounds;
          this.log(action, `Window ${wid} captured and frame anchored`);
          return { ok: true, outputPath: out, bounds: currentBounds, message: out };
        }
        case 'move': {
          if (!Number.isFinite(params.x) || !Number.isFinite(params.y)) throw new AppError('INVALID_COORD', 'x and y required');
          const x = String(Math.round(params.x!));
          const y = String(Math.round(params.y!));
          await this.runScopedHelper(['move', ...frameArgs, '--x', x, '--y', y], 'Move pointer', 10000, [3, 7, 9], abort.signal, assertValid);
          assertValid('before move success');
          this.log(action, `${x},${y} in window ${wid}`);
          return { ok: true, message: 'Moved pointer inside leased target window' };
        }
        case 'click': {
          if (!Number.isFinite(params.x) || !Number.isFinite(params.y)) throw new AppError('INVALID_COORD', 'x and y required');
          const x = String(Math.round(params.x!));
          const y = String(Math.round(params.y!));
          await this.runScopedHelper(['click', ...frameArgs, '--x', x, '--y', y, '--button', params.button ?? 'left'], 'Click', 10000, [3, 7, 9], abort.signal, assertValid);
          assertValid('before click success');
          this.log(action, `click ${x},${y} (${params.button ?? 'left'}) in window ${wid}`);
          return { ok: true, message: 'Clicked inside leased target window' };
        }
        case 'type': {
          const text = (params.text ?? '').slice(0, 2000);
          if (!text) throw new AppError('INVALID_TEXT', 'Text required');
          await this.runScopedHelper(['type', ...frameArgs, '--text', text], 'Type text', 15000, [3, 7, 9], abort.signal, assertValid);
          assertValid('before type success');
          this.log(action, `Typed ${text.length} characters into window ${wid} (content redacted)`);
          return { ok: true, message: `Typed ${text.length} characters` };
        }
        case 'key': {
          if (!params.key) throw new AppError('INVALID_KEY', 'Key name required');
          await this.runScopedHelper(['key', ...frameArgs, '--key', params.key], 'Key press', 10000, [3, 7, 9], abort.signal, assertValid);
          assertValid('before key success');
          this.log(action, `key ${params.key} in window ${wid}`);
          return { ok: true, message: `Pressed ${params.key}` };
        }
      }
    } finally {
      clearInterval(watchdog);
      this.activeAborts.delete(abort);
    }
  }
}
