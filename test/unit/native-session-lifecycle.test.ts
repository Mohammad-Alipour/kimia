import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { TerminalManager } from '../../packages/tools/src/terminal.js';
import { VoiceDictationManager } from '../../apps/desktop/src/main/voice-dictation.js';
import type { TerminalOutputEvent, VoiceSnapshot } from '@kimi-bot/protocol';

const tmpDirs: string[] = [];
afterEach(() => {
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
