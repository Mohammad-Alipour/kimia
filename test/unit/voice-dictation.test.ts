import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { VoiceDictationManager } from '../../apps/desktop/src/main/voice-dictation.js';
import type { VoiceSnapshot } from '@kimi-bot/protocol';

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function makeHelper(scriptBody: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-voice-test-'));
  tmpDirs.push(dir);
  const p = path.join(dir, 'helper.mjs');
  fs.writeFileSync(p, `#!/usr/bin/env node\n${scriptBody}\n`, { mode: 0o755 });
  fs.chmodSync(p, 0o755);
  return p;
}

const protocolScript = `
import readline from 'node:readline';
const args = process.argv.slice(2);
if (args[0] === 'status') {
  process.stdout.write(JSON.stringify({ event: 'status', localeSupported: true, available: true, onDeviceSupported: true, speechAuth: 'authorized', micAuth: 'authorized', locale: args[1] || 'en-US' }) + '\\n');
  process.exit(0);
}
const rl = readline.createInterface({ input: process.stdin });
process.stdout.write(JSON.stringify({ event: 'ready', continuous: false }) + '\\n');
setTimeout(() => { process.stdout.write(JSON.stringify({ event: 'partial', text: 'hello' }) + '\\n'); }, 20);
setTimeout(() => { process.stdout.write(JSON.stringify({ event: 'level', level: 0.5 }) + '\\n'); }, 30);
setTimeout(() => { if (!rl.closed) process.stdout.write(JSON.stringify({ event: 'partial', text: 'hello world' }) + '\\n'); }, 60);
rl.on('line', (l) => {
  const c = JSON.parse(l).cmd;
  if (c === 'stop') {
    process.stdout.write(JSON.stringify({ event: 'done', text: 'hello world final' }) + '\\n');
    process.exit(0);
  }
  if (c === 'cancel') {
    process.stdout.write(JSON.stringify({ event: 'cancelled' }) + '\\n');
    process.exit(0);
  }
});
process.stdin.on('end', () => process.exit(0));
setTimeout(() => {}, 30000);
`;

const waitFor = async (pred: () => boolean, ms = 3000) => {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('Timed out waiting for voice state');
};

describe('VoiceDictationManager (real child-process stdio JSON protocol)', () => {
  it('reports truthful unsupported status when helper binary is missing and refuses to fake start', async () => {
    const snaps: VoiceSnapshot[] = [];
    const mgr = new VoiceDictationManager({ helperPath: '/nonexistent/kb-speech', emit: (s) => snaps.push(s) });
    const st = await mgr.getStatus();
    expect(st.supported).toBe(false);
    expect(st.binaryPresent).toBe(false);
    expect(st.reason).toMatch(/not built/i);
    await expect(mgr.start('dictate')).rejects.toThrow(/not built/i);
    mgr.dispose();
  });

  it('streams real partial transcripts from child, preserves them on graceful stop and reports status', async () => {
    const helper = makeHelper(protocolScript);
    const snaps: VoiceSnapshot[] = [];
    const mgr = new VoiceDictationManager({ helperPath: helper, emit: (s) => snaps.push(s) });

    const st = await mgr.getStatus('en-US');
    expect(st.supported).toBe(true);
    expect(st.onDeviceSupported).toBe(true);

    await mgr.start('dictate', 'en-US');
    await waitFor(() => snaps.some((s) => s.phase === 'listening' && s.sessionText === 'hello world'));
    await mgr.stop();
    await waitFor(() => snaps.some((s) => s.phase === 'idle' && !s.cancelled && s.sessionText === 'hello world final'));
    mgr.dispose();
  });

  it('cancel restores idle cancelled state with empty sessionText and terminates child', async () => {
    const helper = makeHelper(protocolScript);
    const snaps: VoiceSnapshot[] = [];
    const mgr = new VoiceDictationManager({ helperPath: helper, emit: (s) => snaps.push(s) });
    await mgr.start('voice', 'en-US');
    await waitFor(() => snaps.some((s) => s.sessionText.length > 0));
    await mgr.cancel();
    await waitFor(() => snaps.some((s) => s.phase === 'idle' && s.cancelled === true));
    expect(mgr['child']).toBeNull();
    mgr.dispose();
  });

  it('surfaces helper error events and unexpected crashes as truthful error state instead of hanging', async () => {
    const errHelper = makeHelper(`
      process.stdout.write(JSON.stringify({ event: 'error', code: 'MIC_PERMISSION_DENIED', message: 'Microphone permission denied by user' }) + '\\n');
      setTimeout(() => process.exit(3), 50);
      setTimeout(() => {}, 10000);
    `);
    const snaps: VoiceSnapshot[] = [];
    const mgr = new VoiceDictationManager({ helperPath: errHelper, emit: (s) => snaps.push(s) });
    await mgr.start('dictate');
    await waitFor(() => snaps.some((s) => s.phase === 'error' && /Microphone permission denied/.test(s.error || '')));
    mgr.dispose();

    const crashHelper = makeHelper(`setTimeout(() => process.exit(42), 40); setTimeout(() => {}, 10000);`);
    const snaps2: VoiceSnapshot[] = [];
    const mgr2 = new VoiceDictationManager({ helperPath: crashHelper, emit: (s) => snaps2.push(s) });
    await mgr2.start('dictate');
    await waitFor(() => snaps2.some((s) => s.phase === 'error'));
    expect(snaps2.find((s) => s.phase === 'error')?.error).toMatch(/exited unexpectedly|42/i);
    mgr2.dispose();
  });
});
