import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TerminalManager } from '../../packages/tools/src/terminal.js';
import { ComputerUseBridge } from '../../packages/tools/src/cu.js';
import { VoiceDictationManager } from '../../apps/desktop/src/main/voice-dictation.js';
import type { TerminalOutputEvent, VoiceSnapshot } from '@kimi-bot/protocol';

const fakeSpeechHelper = path.resolve(process.cwd(), 'test/helpers/fake-speech-helper.mjs');

const tmpDirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});



function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-nlc-'));
  tmpDirs.push(d);
  return d;
}

function makeHelper(dir: string, body: string, name = 'helper.mjs'): string {
  const p = path.join(dir, name);
  fs.writeFileSync(p, `#!/usr/bin/env node\n${body}\n`, { mode: 0o755 });
  fs.chmodSync(p, 0o755);
  return p;
}

const waitFor = async (pred: () => boolean, ms = 6000, label = 'condition'): Promise<void> => {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timed out waiting for ${label}`);
};

function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

describe('VoiceDictationManager session lifecycle races', () => {
  it('cancel of a cancel-ignoring helper settles idle/cancelled (not crash error) and kills child', async () => {
    const dir = tmp();
    const helper = makeHelper(dir, `
      import readline from 'node:readline';
      process.stdout.write(JSON.stringify({ event: 'ready' }) + '\\n');
      const rl = readline.createInterface({ input: process.stdin });
      rl.on('line', (l) => {
        const c = JSON.parse(l).cmd;
        // Deliberately ignore 'cancel' — never emit cancelled, never exit on command.
        void c;
      });
      setTimeout(() => {}, 60000);
    `);
    const snaps: VoiceSnapshot[] = [];
    const mgr = new VoiceDictationManager({ helperPath: helper, emit: (s) => snaps.push(s) });
    await mgr.start('dictate');
    await waitFor(() => mgr['child'] !== null && snaps.some((s) => s.phase === 'listening'));
    await mgr.cancel();
    await waitFor(() => mgr['child'] === null && snaps.at(-1)?.phase === 'idle' && snaps.at(-1)?.cancelled === true, 3000, 'cancelled idle terminal snapshot');
    const last = snaps.at(-1)!;
    expect(last.phase).toBe('idle');
    expect(last.cancelled).toBe(true);
    expect(last.sessionText).toBe('');
    expect(last.error).toBeNull();
    expect(snaps.some((s) => s.phase === 'error' && /exited unexpectedly/i.test(s.error ?? ''))).toBe(false);
    mgr.dispose();
  }, 10000);

  it('superseding a hung old helper never lets its late close clobber the new session phase or timers', async () => {
    const dir = tmp();
    let counter = 0;
    const counterFile = path.join(dir, 'count');
    fs.writeFileSync(counterFile, '0');
    const helper = makeHelper(dir, `
      import fs from 'node:fs';
      import readline from 'node:readline';
      const cf = ${JSON.stringify(counterFile)};
      const idx = Number(fs.readFileSync(cf, 'utf8')) + 1;
      fs.writeFileSync(cf, String(idx));
      process.stdout.write(JSON.stringify({ event: 'ready' }) + '\\n');
      if (idx === 1) {
        // First session: ignore cancel command entirely so cancel path hits 2s SIGKILL escalation.
        readline.createInterface({ input: process.stdin }).on('line', () => {});
        setTimeout(() => {}, 60000);
      } else {
        // Second session: healthy, emits ready then partial text.
        setTimeout(() => { process.stdout.write(JSON.stringify({ event: 'partial', text: 'second-session-ok' }) + '\\n'); }, 60);
        const rl = readline.createInterface({ input: process.stdin });
        rl.on('line', (l) => {
          const c = JSON.parse(l).cmd;
          if (c === 'cancel') { process.stdout.write(JSON.stringify({ event: 'cancelled' }) + '\\n'); process.exit(0); }
        });
        process.stdin.on('end', () => process.exit(0));
        setTimeout(() => {}, 60000);
      }
    `);
    const snaps: VoiceSnapshot[] = [];
    const mgr = new VoiceDictationManager({ helperPath: helper, emit: (s) => snaps.push(s) });
    await mgr.start('dictate');
    await waitFor(() => snaps.some((s) => s.phase === 'listening'), 4000, 'first session listening');

    const snapsBeforeSecond = snaps.length;
    await mgr.start('dictate');
    await waitFor(() => snaps.slice(snapsBeforeSecond).some((s) => s.phase === 'listening' && s.sessionText === 'second-session-ok'), 4000, 'second session listening with text');
    await new Promise((r) => setTimeout(r, 250));

    const secondSnaps = snaps.slice(snapsBeforeSecond);
    expect(secondSnaps.some((s) => s.phase === 'error')).toBe(false);
    expect(snaps.at(-1)!.sessionText).toBe('second-session-ok');
    expect(snaps.at(-1)!.phase).toBe('listening');
    mgr.dispose();
  }, 15000);

  it('double stop does not leave an untracked 6s SIGKILL timer that kills the next session', async () => {
    const dir = tmp();
    const counterFile = path.join(dir, 'count');
    fs.writeFileSync(counterFile, '0');
    const helper = makeHelper(dir, `
      import fs from 'node:fs';
      import readline from 'node:readline';
      const cf = ${JSON.stringify(counterFile)};
      const idx = Number(fs.readFileSync(cf, 'utf8')) + 1;
      fs.writeFileSync(cf, String(idx));
      process.stdout.write(JSON.stringify({ event: 'ready' }) + '\\n');
      const rl = readline.createInterface({ input: process.stdin });
      if (idx === 1) {
        let stops = 0;
        rl.on('line', (l) => {
          const c = JSON.parse(l).cmd;
          if (c === 'stop') {
            stops++;
            // Delay first done slightly so second stop() creates an orphaned overwrite timer pre-fix.
            const delay = stops === 1 ? 120 : 200;
            setTimeout(() => {
              process.stdout.write(JSON.stringify({ event: 'done', text: 'first-done' }) + '\\n');
              process.exit(0);
            }, delay);
          }
        });
      } else {
        fs.writeFileSync(${JSON.stringify(path.join(dir, 'second-ready'))}, '1');
        setTimeout(() => { process.stdout.write(JSON.stringify({ event: 'partial', text: 'keep-second-alive' }) + '\\n'); }, 80);
        rl.on('line', (l) => {
          if (JSON.parse(l).cmd === 'cancel') { process.stdout.write(JSON.stringify({ event: 'cancelled' }) + '\\n'); process.exit(0); }
        });
        process.stdin.on('end', () => process.exit(0));
      }
      setTimeout(() => {}, 60000);
    `);
    const snaps: VoiceSnapshot[] = [];
    const mgr = new VoiceDictationManager({ helperPath: helper, emit: (s) => snaps.push(s) });
    await mgr.start('dictate');
    await waitFor(() => snaps.some((s) => s.phase === 'listening'));
    const tStop = Date.now();
    void mgr.stop();
    await mgr.stop();
    await waitFor(() => snaps.some((s) => s.sessionText === 'first-done'), 3000, 'first session graceful done');
    await mgr.start('dictate');
    await waitFor(() => snaps.some((s) => s.sessionText === 'keep-second-alive'), 3000, 'second session streaming');
    const secondPid = mgr['child']!.pid!;

    // Wait past the 6s stop grace window measured from first stop.
    const remain = 6400 - (Date.now() - tStop);
    if (remain > 0) await new Promise((r) => setTimeout(r, remain));
    expect(pidAlive(secondPid)).toBe(true);
    expect(mgr['child']?.pid).toBe(secondPid);
    expect(snaps.some((s) => s.phase === 'error' && /exited unexpectedly/i.test(s.error ?? ''))).toBe(false);
    expect(snaps.at(-1)!.sessionText).toBe('keep-second-alive');
    mgr.dispose();
  }, 20000);

  it('uses shared fake-speech-helper.mjs fixture with exactly one terminal outcome per session on stop and on cancel', async () => {
    // Session 1: graceful stop -> exactly one done outcome, no error.
    const s1: VoiceSnapshot[] = [];
    const m1 = new VoiceDictationManager({ helperPath: fakeSpeechHelper, emit: (s) => s1.push(s) });
    const st = await m1.getStatus('en-US');
    expect(st.supported).toBe(true);
    await m1.start('dictate', 'en-US');
    await waitFor(() => s1.some((s) => s.sessionText === 'Voice draft hello world'), 4000, 'fixture partial transcript');
    await m1.stop();
    await waitFor(() => s1.some((s) => s.phase === 'idle' && s.sessionText === 'Voice draft hello world final'), 4000, 'fixture done outcome');
    expect(s1.some((s) => s.phase === 'error')).toBe(false);
    expect(s1.filter((s) => s.phase === 'idle').length).toBe(1);
    m1.dispose();

    // Session 2: cancel -> exactly one cancelled outcome, child cleared.
    const s2: VoiceSnapshot[] = [];
    const m2 = new VoiceDictationManager({ helperPath: fakeSpeechHelper, emit: (s) => s2.push(s) });
    await m2.start('voice', 'en-US');
    await waitFor(() => s2.some((s) => s.phase === 'listening'), 4000, 'fixture listening');
    await m2.cancel();
    await waitFor(() => s2.some((s) => s.phase === 'idle' && s.cancelled === true), 4000, 'fixture cancelled outcome');
    expect(s2.filter((s) => s.phase === 'idle' || s.phase === 'error').length).toBe(1);
    expect(s2.filter((s) => s.phase === 'idle')[0].cancelled).toBe(true);
    expect(m2['child']).toBeNull();
    m2.dispose();
  }, 12000);

  it('handles start -> cancel (unawaited) -> start before old helper exits and emits one terminal outcome for final session', async () => {
    const dir = tmp();
    const helper = makeHelper(dir, `
      import readline from 'node:readline';
      const rl = readline.createInterface({ input: process.stdin });
      process.stdout.write(JSON.stringify({ event: 'ready' }) + '\\n');
      setTimeout(() => { process.stdout.write(JSON.stringify({ event: 'partial', text: 'session-' + process.pid }) + '\\n'); }, 30);
      rl.on('line', (l) => {
        const c = JSON.parse(l).cmd;
        if (c === 'cancel') {
          // Slow close: emits cancelled 150ms later — superseding start must invalidate this old session first.
          setTimeout(() => { process.stdout.write(JSON.stringify({ event: 'cancelled' }) + '\\n'); process.exit(0); }, 150);
        }
      });
      process.stdin.on('end', () => {});
      setTimeout(() => {}, 30000);
    `);
    const snaps: VoiceSnapshot[] = [];
    const mgr = new VoiceDictationManager({ helperPath: helper, emit: (s) => snaps.push(s) });
    await mgr.start('dictate');
    await waitFor(() => snaps.some((s) => s.phase === 'listening'), 4000);

    const snapsBeforeSecond = snaps.length;
    const cPromise = mgr.cancel();
    const sPromise = mgr.start('dictate');
    await Promise.all([cPromise, sPromise]);
    await waitFor(() => snaps.slice(snapsBeforeSecond).some((s) => s.phase === 'listening' && s.sessionText.startsWith('session-')), 4000, 'third session active after slow cancel');
    const thirdSnapsStart = snaps.length;
    await mgr.cancel();
    await waitFor(() => snaps.slice(thirdSnapsStart).some((s) => s.phase === 'idle' && s.cancelled), 4000, 'third session cancelled');
    await new Promise((r) => setTimeout(r, 200));

    // Old session's delayed 'cancelled' must never appear as an extra outcome after third session started/cancelled.
    const finalOutcomeEvents = snaps.slice(snapsBeforeSecond).filter((s) => s.phase === 'error' || (s.phase === 'idle' && (s.cancelled || s.sessionText !== '')));
    // Only session 3's cancelled terminal outcome (or any earlier session outcomes before it were already emitted) — count post-third-cancel region:
    expect(snaps.slice(thirdSnapsStart).filter((s) => s.phase === 'idle' || s.phase === 'error')).toHaveLength(1);
    expect(finalOutcomeEvents.at(-1)!.phase).toBe('idle');
    expect(finalOutcomeEvents.at(-1)!.cancelled).toBe(true);
    expect(snaps.slice(snapsBeforeSecond).some((s) => s.phase === 'error')).toBe(false);
    mgr.dispose();
  }, 10000);

  it('dispose kills child and emits no snapshots after dispose', async () => {
    const dir = tmp();
    const helper = makeHelper(dir, `
      import readline from 'node:readline';
      process.stdout.write(JSON.stringify({ event: 'ready' }) + '\\n');
      readline.createInterface({ input: process.stdin });
      process.stdin.on('end', () => process.exit(0));
      setTimeout(() => {}, 30000);
    `);
    const snaps: VoiceSnapshot[] = [];
    const mgr = new VoiceDictationManager({ helperPath: helper, emit: (s) => snaps.push(s) });
    await mgr.start('dictate');
    await waitFor(() => snaps.some((s) => s.phase === 'listening'));
    const pid = mgr['child']!.pid!;
    mgr.dispose();
    const countAfter = snaps.length;
    await waitFor(() => !pidAlive(pid), 1500, 'child process killed and reaped after dispose');
    await new Promise((r) => setTimeout(r, 100));
    expect(snaps.length).toBe(countAfter);
  });
});

describe('TerminalManager lifecycle and stream decoding races', () => {
  it('settles exited state on spawn ENOENT without exit event and resolves waitForExit', async () => {
    const dir = tmp();
    const bad = path.join(dir, 'bad-shebang');
    fs.writeFileSync(bad, '#!/nonexistent-kb-interpreter-xyz\n', { mode: 0o755 });
    fs.chmodSync(bad, 0o755);
    const mgr = new TerminalManager();
    const t = mgr.create({ kind: 'login', cwd: dir, allowedRoots: [dir], command: bad, timeoutMs: 5000 });
    await waitFor(() => mgr.list().find((x) => x.id === t.id)?.exited === true, 3000, 'terminal marked exited after spawn error');
    const w = await mgr.waitForExit(t.id, 500);
    expect(w).toBeTruthy();
    expect(mgr.output(t.id).output).toContain('process error');
    expect(() => mgr.write(t.id, 'x')).toThrow(/closed/i);
    mgr.disposeAll();
    expect(mgr.list()).toHaveLength(0);
  });

  it('waitForExit timeouts do not leak waiters or timers and kill escalation handles SIGTERM-ignoring child', async () => {
    const dir = tmp();
    const mgr = new TerminalManager();
    const t = mgr.create({
      kind: 'acp_agent',
      cwd: dir,
      allowedRoots: [dir],
      command: process.execPath,
      args: ['-e', 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000);'],
      timeoutMs: 30000,
    });
    const internal = (mgr as unknown as { terms: Map<string, { waiters: unknown[]; timeoutTimer?: unknown; killTimer?: unknown }> }).terms.get(t.id)!;
    await mgr.waitForExit(t.id, 60);
    await mgr.waitForExit(t.id, 60);
    expect(internal.waiters.length).toBe(0);

    mgr.kill(t.id);
    mgr.kill(t.id);
    await waitFor(() => mgr.list().find((x) => x.id === t.id)?.exited === true, 4500, 'SIGKILL escalation terminated ignoring process');
    expect(await mgr.waitForExit(t.id, 100)).toBeTruthy();
    expect(internal.waiters.length).toBe(0);
    expect(internal.killTimer).toBeUndefined();
    mgr.disposeAll();
  }, 8000);

  it('decodes multi-byte UTF-8 characters split across 1-byte writes without replacement chars', async () => {
    const dir = tmp();
    const mgr = new TerminalManager();
    const evs: TerminalOutputEvent[] = [];
    mgr.onEvent((e) => evs.push(e));
    const phrase = 'سلام دنیا ✅';
    const t = mgr.create({
      kind: 'acp_agent',
      cwd: dir,
      allowedRoots: [dir],
      command: process.execPath,
      args: ['-e', `const b = Buffer.from(${JSON.stringify(phrase)}); (async () => { for (const byte of b) { process.stdout.write(Buffer.from([byte])); await new Promise(r => setTimeout(r, 3)); } })();`],
    });
    await mgr.waitForExit(t.id, 5000);
    expect(mgr.output(t.id).output).toContain(phrase);
    expect(mgr.output(t.id).output).not.toContain('�');
    const streamText = evs.map((e) => e.data ?? '').join('');
    expect(streamText).toContain(phrase);
    expect(streamText).not.toContain('�');
    mgr.disposeAll();
  });

  it('bounds a single oversized chunk to maxOutputBytes and distinguishes waitForExit timeout from sealed exit', async () => {
    const dir = tmp();
    const mgr = new TerminalManager();
    const t = mgr.create({
      kind: 'acp_agent',
      cwd: dir,
      allowedRoots: [dir],
      maxOutputBytes: 4096,
      command: process.execPath,
      args: ['-e', 'process.stdout.write("x".repeat(65536)); setTimeout(() => {}, 600);'],
    });
    await waitFor(() => mgr.output(t.id).output.length > 0, 2000, 'chunk arrived');
    // Give child a moment to write entire 64k burst, still alive and running.
    await new Promise((r) => setTimeout(r, 60));
    const runningOut = mgr.output(t.id);
    expect(mgr.list()[0].exited).toBe(false);
    expect(Buffer.byteLength(runningOut.output, 'utf8')).toBeLessThanOrEqual(4096);
    expect(runningOut.truncated).toBe(true);

    const timeoutRes = await mgr.waitForExit(t.id, 50);
    expect(timeoutRes.timedOut).toBe(true);
    expect(timeoutRes.exitCode).toBeNull();
    expect(mgr.list()[0].exited).toBe(false);

    const exitRes = await mgr.waitForExit(t.id, 3000);
    expect(exitRes.timedOut).toBe(false);
    expect(exitRes.exitCode).toBe(0);
    expect(mgr.list()[0].exited).toBe(true);
    mgr.disposeAll();
  }, 8000);

  it('release stops further terminal events and disposeAll clears all terminals', async () => {
    const dir = tmp();
    const mgr = new TerminalManager();
    const t = mgr.create({
      kind: 'user_terminal',
      cwd: dir,
      allowedRoots: [dir],
      ptyHelperPath: path.resolve(process.cwd(), 'resources/native/kb-pty'),
    });
    expect(t.exited).toBe(false);
    mgr.release(t.id);
    expect(mgr.list().find((x) => x.id === t.id)).toBeUndefined();
    expect(() => mgr.write(t.id, 'echo after-release\n')).toThrow();
    mgr.disposeAll();
    expect(mgr.list()).toHaveLength(0);
  });
});

describe('Computer Use lease expiry with injected clock and permission fakes', () => {
  function writeCuFakeHelper(dir: string): string {
    const script = path.join(dir, 'cu-fake-helper.sh');
    fs.writeFileSync(script, `#!/bin/bash
cmd="$1"
DIR="${dir}"
if [ "$cmd" = "permissions" ]; then
  if [ -f "$DIR/denied.txt" ]; then echo '{"accessibility":false,"screenRecording":true}'; else echo '{"accessibility":true,"screenRecording":true}'; fi
  exit 0
fi
if [ "$cmd" = "resolve-target" ]; then
  echo '{"pid":4242,"windowId":901,"bounds":{"x":10,"y":20,"width":400,"height":300},"name":"FakeWindow"}'
  exit 0
fi
if [ "$cmd" = "window-info" ]; then
  echo '{"pid":4242,"windowId":901,"bounds":{"x":10,"y":20,"width":400,"height":300},"frontmost":true}'
  exit 0
fi
if [ "$cmd" = "screenshot" ]; then
  out="$3"
  printf 'PNG' > "$out"
  exit 0
fi
# Slow input action so injected clock can expire lease mid-run
for i in 1 2 3 4 5 6 7 8 9 10; do echo "fx-$i" >> "$DIR/fx.log"; /bin/sleep 0.05; done
exit 0
`, { mode: 0o755 });
    fs.chmodSync(script, 0o755);
    return script;
  }

  it('expires exactly at expiresAt boundary and rejects invalid durations without disturbing current lease', async () => {
    const dir = tmp();
    const bridge = new ComputerUseBridge(writeCuFakeHelper(dir));
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    await bridge.startLease({ projectId: 'p1', targetName: 'FakeWindow', maxMinutes: 0.5 }); // 30s
    expect(bridge.getLease()?.active).toBe(true);

    now += 29_999;
    expect(bridge.getLease()).not.toBeNull();
    now += 1; // exactly expiresAt
    expect(bridge.getLease()).toBeNull();

    // Rejected invalid durations must not kill a healthy current lease or return null cast to lease.
    const l2 = await bridge.startLease({ projectId: 'p1', targetName: 'FakeWindow', maxMinutes: 5 });
    expect(l2.windowId).toBe(901);
    for (const bad of [0, -2, NaN, Infinity, 5000]) {
      await expect(bridge.startLease({ projectId: 'p1', targetName: 'FakeWindow', maxMinutes: bad })).rejects.toMatchObject({ code: 'INVALID_CU_LEASE_DURATION' });
      expect(bridge.getLease()?.windowId).toBe(901);
    }
  });

  it('watchdog aborts an in-flight helper when injected clock crosses expiry and keeps TCC revocation boundaries intact', async () => {
    const dir = tmp();
    const bridge = new ComputerUseBridge(writeCuFakeHelper(dir));
    let now = 2_000_000;
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    await bridge.startLease({ projectId: 'p1', targetName: 'FakeWindow', maxMinutes: 0.05 }); // 3000ms

    const p = bridge.executeStep('type', { text: 'expiring text' }, tmp());
    p.catch(() => undefined);
    await waitFor(() => fs.existsSync(path.join(dir, 'fx.log')) && fs.readFileSync(path.join(dir, 'fx.log'), 'utf8').includes('fx-'), 2000, 'helper side effects started');
    now += 3500; // cross lease expiry while helper still running
    await expect(p).rejects.toMatchObject({ code: 'CU_LEASE_INVALIDATED' });
    expect(bridge.getLease()).toBeNull();

    // TCC accessibility denial still revokes lease with specific boundary code when permission flips.
    await bridge.startLease({ projectId: 'p1', targetName: 'FakeWindow', maxMinutes: 5 });
    fs.writeFileSync(path.join(dir, 'denied.txt'), '1');
    await expect(bridge.executeStep('click', { x: 20, y: 30 }, tmp())).rejects.toMatchObject({ code: 'CU_ACCESSIBILITY_DENIED' });
    expect(bridge.getLease()).toBeNull();
    spy.mockRestore();
  }, 10000);
});
