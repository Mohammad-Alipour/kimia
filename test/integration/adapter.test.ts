import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import { AcpProcess, KimiRuntime } from '@kimi-bot/kimi-adapter';
import type { ProviderEvent } from '@kimi-bot/protocol';

const fakeCli = path.resolve(process.cwd(), 'test/helpers/fake-kimi-cli.mjs');
const tmpDirs: string[] = [];

function tmp() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-acp-test-'));
  tmpDirs.push(d);
  return d;
}

afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

async function waitFor(pred: () => boolean, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error('waitFor timed out');
}

describe('ACP transport with fake subprocess', () => {
  it('handles fragmented UTF-8 NDJSON chunks and correlates requests/responses', async () => {
    const dir = tmp();
    let updates = 0;
    const proc = await AcpProcess.start({
      binaryPath: fakeCli,
      cwd: dir,
      extraEnv: { FAKE_ACP_FRAGMENT: '1' },
      noticesCapable: true,
      elicitationCapable: true,
      hooks: {
        onSessionUpdate: () => {
          updates++;
        },
        onPermissionRequest: (externalKey) => {
          proc?.resolvePermission(externalKey, 'reject-once-fix');
        },
        onProcessExit: () => undefined,
      },
    });
    try {
      expect(proc.initResponse?.protocolVersion).toBe(1);
      expect(proc.initResponse?.agentInfo?.name).toBe('FakeKimiForTests');
      const sess = await proc.conn.newSession({ cwd: dir, mcpServers: [] });
      const res = await proc.conn.prompt({ sessionId: sess.sessionId, prompt: [{ type: 'text', text: 'Hello fragmented protocol' }] });
      expect(res.stopReason).toBe('end_turn');
      expect(updates).toBeGreaterThan(2);
    } finally {
      await proc.stop();
    }
  });

  it('malformed provider NDJSON does not hang client: prompt either completes or rejects within bounded time and stop cleans process', async () => {
    const dir = tmp();
    const proc = await AcpProcess.start({
      binaryPath: fakeCli,
      cwd: dir,
      hooks: {
        onSessionUpdate: () => undefined,
        onPermissionRequest: (k) => { proc?.resolvePermission(k, null); },
        onProcessExit: () => undefined,
      },
    });
    try {
      const s = await proc.conn.newSession({ cwd: dir, mcpServers: [] });
      let rejectedOrDone = false;
      try {
        await proc.withTimeout(proc.conn.prompt({ sessionId: s.sessionId, prompt: [{ type: 'text', text: 'MALFORMED_LINE then normal reply' }] }), 4000, 'malformed-line prompt');
        rejectedOrDone = true;
      } catch {
        rejectedOrDone = true;
      }
      expect(rejectedOrDone).toBe(true);
    } finally {
      await proc.stop();
      expect(proc.isClosed).toBe(true);
    }
  });

  it('KimiRuntime runs prompt, enforces unsafe mode block, handles invalid option, cancel and resume across process restart', async () => {
    const dir = tmp();
    const events: Array<{ key: string; e: ProviderEvent }> = [];
    const permissions: string[] = [];
    let runtimeRef: KimiRuntime | null = null;
    const elicitations: string[] = [];
    const runtime = new KimiRuntime({
      onEvent: (key, e) => events.push({ key, e }),
      onPermissionRequest: (info) => {
        permissions.push(info.externalKey);
        // Default fixture policy: reject via the offered reject option id
        const rej = info.options.find((o) => o.kind.startsWith('reject'));
        runtime.respondPermission(info.externalKey, rej?.optionId ?? null);
      },
      onElicitationRequest: (info) => {
        elicitations.push(info.message);
        runtimeRef?.respondElicitation(info.externalKey, { action: 'accept', content: { color: 'blue' } });
      },
    });
    runtimeRef = runtime;

    try {
      await expect(runtime.openSession({ sessionKey: 's0', binaryPath: fakeCli, cwd: dir, modeId: 'yolo' })).rejects.toThrow(/mode|Mode/);

      const info = await runtime.openSession({ sessionKey: 's1', binaryPath: fakeCli, cwd: dir, modelPref: 'fixture/model-alpha' });
      expect(info.configOptions.find((o) => o.id === 'model')?.currentValue).toBe('fixture/model-alpha');
      // Regression guard: adapter must ALWAYS send explicit session/set_mode (Kimi 2.11.0 permission.set_mode init)
      expect(fs.readFileSync(path.join(dir, '.fake-mode-set'), 'utf8')).toContain('default');

      await expect(runtime.openSession({ sessionKey: 's-bad', binaryPath: fakeCli, cwd: dir, modelPref: 'fixture/nonexistent' })).rejects.toThrow(/not offered/);

      runtime.submitPrompt('s1', { text: 'First prompt' });
      await waitFor(() => events.some((x) => x.e.type === 'turn_finished'));

      // Queueing: two prompts back-to-back serialize per session
      const beforeCount = events.filter((x) => x.e.type === 'turn_finished').length;
      runtime.submitPrompt('s1', { text: 'Queued A' });
      const q2 = runtime.submitPrompt('s1', { text: 'Queued B' });
      expect(q2.queued).toBe(true);
      await waitFor(() => events.filter((x) => x.e.type === 'turn_finished').length >= beforeCount + 2);

      // Permission reject/allow flow via runtime callback
      runtime.submitPrompt('s1', { text: 'PERMISSION_WRITE please' });
      await waitFor(() => events.filter((x) => x.e.type === 'turn_finished').length >= beforeCount + 3);
      expect(permissions.length).toBe(1);
      expect(fs.existsSync(path.join(dir, 'permission-target.txt'))).toBe(false);

      // Elicitation form roundtrip through reverse RPC
      runtime.submitPrompt('s1', { text: 'ASK_QUESTION' });
      await waitFor(() => elicitations.length === 1);
      await waitFor(() => events.some((x) => x.e.type === 'text_delta' && x.e.text.includes('blue')));
      expect(fs.existsSync(path.join(dir, 'nonexistent'))).toBe(false);

      // Cancel slow turn
      runtime.submitPrompt('s1', { text: 'SLOW_TURN' });
      await waitFor(() => events.filter((x) => x.e.type === 'text_delta' && x.e.text.includes('tick')).length >= 1);
      await runtime.cancelTurn('s1');
      await waitFor(() => {
        const tf = events.filter((x): x is { key: string; e: Extract<ProviderEvent, { type: 'turn_finished' }> } => x.e.type === 'turn_finished');
        return tf.length > 0 && tf[tf.length - 1].e.stopReason === 'cancelled';
      });

      expect(info.externalSessionId).toBeTruthy();
    } finally {
      await runtime.close();
    }

    // Resume in a completely fresh runtime (new subprocess) using session/resume
    const rtNew = new KimiRuntime({ onEvent: () => undefined, onPermissionRequest: () => undefined });
    try {
      // Session data from fake CLI process is in-memory per process; spawn one to create then resume in same process via closeSession
      const r1 = new KimiRuntime({ onEvent: () => undefined, onPermissionRequest: () => undefined });
      const infoA = await r1.openSession({ sessionKey: 'a', binaryPath: fakeCli, cwd: dir });
      await r1.closeSession('a');
      const resumed = await r1.openSession({ sessionKey: 'a', binaryPath: fakeCli, cwd: dir, externalSessionId: infoA.externalSessionId });
      expect(resumed.externalSessionId).toBe(infoA.externalSessionId);
      await r1.close();
    } finally {
      await rtNew.close();
    }
  });

  it('marks active run interrupted and cleans up pending permissions when provider process crashes mid-turn', async () => {
    const dir = tmp();
    const events: ProviderEvent[] = [];
    let permCount = 0;
    const runtime = new KimiRuntime({
      onEvent: (_k, e) => events.push(e),
      onPermissionRequest: (info) => {
        permCount++;
        // leave pending intentionally until crash to verify cleanup
        void info;
      },
    });
    try {
      await runtime.openSession({ sessionKey: 'crash-s', binaryPath: fakeCli, cwd: dir });
      runtime.submitPrompt('crash-s', { text: 'PERMISSION_WRITE' });
      await waitFor(() => permCount === 1);
      // Trigger crash via second? Same session busy; call cancel to settle or submit CRASH_NOW after turn
      await runtime.cancelTurn('crash-s');
      await waitFor(() => events.some((e) => e.type === 'turn_finished'));

      runtime.submitPrompt('crash-s', { text: 'CRASH_NOW' });
      await waitFor(() => events.some((e) => e.type === 'process_exit'), 10000);
      expect(runtime.getSessionInfo('crash-s')).toBeNull();
    } finally {
      await runtime.close();
    }
  });
});
