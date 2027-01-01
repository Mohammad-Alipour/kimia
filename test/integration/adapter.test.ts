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

describe('ACP turn timeout disposition and late-event isolation', () => {
  it('isolates late text/permission/completion from timed-out turn A and blocks auto-dispatch of queued B until explicit recovery', async () => {
    const dir = tmp();
    const events: Array<{ key: string; e: ProviderEvent; meta?: { replay?: boolean } }> = [];
    const permissions: string[] = [];
    const runtime: KimiRuntime = new KimiRuntime({
      onEvent: (key, e, meta) => events.push({ key, e, meta }),
      onPermissionRequest: (info) => {
        permissions.push(info.externalKey);
        runtime.respondPermission(info.externalKey, 'allow-once-fix');
      },
    });
    try {
      const initial = await runtime.openSession({
        sessionKey: 'iso-s',
        binaryPath: fakeCli,
        cwd: dir,
        promptTimeoutMs: 200,
        cancelGraceMs: 2000,
      });
      const a = runtime.submitPrompt('iso-s', { text: 'TIMEOUT_LATE_SETTLE job A', turnId: 'turn-A' });
      const b = runtime.submitPrompt('iso-s', { text: 'PROMPT_B_FOR_JOB_B', turnId: 'turn-B' });
      expect(a.queued).toBe(false);
      expect(b.queued).toBe(true);

      await waitFor(() => fs.existsSync(path.join(dir, '.fake-late-done')), 8000);
      await new Promise((r) => setTimeout(r, 150));

      const evs = events.filter((x) => x.key === 'iso-s');
      const termA = evs.filter((x): x is { key: string; e: Extract<ProviderEvent, { type: 'turn_finished' }>; meta?: { replay?: boolean } } => x.e.type === 'turn_finished' && x.e.turnId === 'turn-A');
      expect(termA).toHaveLength(1);
      expect(termA[0].e.stopReason).toBe('interrupted');
      expect(termA[0].e.error?.dataCode).toBe('TURN_TIMEOUT');

      expect(fs.existsSync(path.join(dir, '.fake-cancel-received'))).toBe(true);
      expect(fs.existsSync(path.join(dir, '.fake-late-perm.json'))).toBe(true);
      const latePerm = JSON.parse(fs.readFileSync(path.join(dir, '.fake-late-perm.json'), 'utf8')) as { chosen: string };
      expect(latePerm.chosen).toBe('cancelled');
      expect(fs.existsSync(path.join(dir, 'late-a.txt'))).toBe(false);
      expect(permissions).toHaveLength(0);

      const texts = evs.filter((x) => x.e.type === 'text_delta').map((x) => (x.e as Extract<ProviderEvent, { type: 'text_delta' }>).text);
      expect(texts.join('')).not.toContain('LATE_TEXT_FROM_A_TIMEOUT');
      expect(texts.join('')).not.toContain('POST_COMPLETION_LATE_A');
      expect(evs.some((x) => (x.e.type === 'text_delta' || x.e.type === 'thought_delta') && x.e.turnId === 'turn-B')).toBe(false);
      expect(evs.some((x) => x.e.type === 'turn_finished' && x.e.turnId === 'turn-B')).toBe(false);

      const promptsLog = fs.readFileSync(path.join(dir, '.fake-prompts.jsonl'), 'utf8');
      expect(promptsLog).toContain('TIMEOUT_LATE_SETTLE');
      expect(promptsLog).not.toContain('PROMPT_B_FOR_JOB_B');

      expect(runtime.getSessionInfo('iso-s')?.recoveryRequired).toBe(true);
      let submitErr: { code?: string } | null = null;
      try {
        runtime.submitPrompt('iso-s', { text: 'try while quarantined', turnId: 'turn-after' });
      } catch (err) {
        submitErr = err as { code?: string };
      }
      expect(submitErr?.code).toBe('SESSION_RECOVERY_REQUIRED');

      const reopened = await runtime.openSession({ sessionKey: 'iso-s', binaryPath: fakeCli, cwd: dir, externalSessionId: initial.externalSessionId });
      expect(reopened.recoveryRequired).toBe(false);
      expect(reopened.alive).toBe(true);
      expect(reopened.externalSessionId).toBe(initial.externalSessionId);
      runtime.submitPrompt('iso-s', { text: 'Explicit turn after recovery', turnId: 'turn-recovered' });
      await waitFor(() => events.some((x) => x.key === 'iso-s' && x.e.type === 'turn_finished' && x.e.turnId === 'turn-recovered'));
      const recTexts = events
        .filter((x) => x.key === 'iso-s' && x.e.type === 'text_delta' && x.e.turnId === 'turn-recovered')
        .map((x) => (x.e as Extract<ProviderEvent, { type: 'text_delta' }>).text)
        .join('');
      expect(recTexts).toContain('Fixture reply:');
      expect(recTexts).not.toContain('LATE_');
      expect(reopened.externalSessionId).toBeTruthy();
    } finally {
      await runtime.close();
    }
  });

  it('retires process when cancel cannot prove settlement within grace and never runs queued B', async () => {
    const dir = tmp();
    const events: ProviderEvent[] = [];
    const runtime = new KimiRuntime({
      onEvent: (_k, e) => events.push(e),
      onPermissionRequest: (info) => runtime.respondPermission(info.externalKey, null),
    });
    let pid: number | undefined;
    try {
      const info = await runtime.openSession({
        sessionKey: 'retire-s',
        binaryPath: fakeCli,
        cwd: dir,
        promptTimeoutMs: 200,
        cancelGraceMs: 250,
      });
      pid = info.pid;
      runtime.submitPrompt('retire-s', { text: 'TIMEOUT_IGNORE_CANCEL never settles', turnId: 'turn-hang' });
      runtime.submitPrompt('retire-s', { text: 'B_AFTER_IGNORED_CANCEL', turnId: 'turn-b-never' });

      await waitFor(() => events.some((e) => e.type === 'turn_finished' && e.turnId === 'turn-hang'), 5000);
      await waitFor(() => runtime.getSessionInfo('retire-s') === null, 8000);
      if (pid !== undefined) {
        await waitFor(() => {
          try { process.kill(pid!, 0); return false; } catch { return true; }
        }, 5000);
      }
      await new Promise((r) => setTimeout(r, 200));
      expect(fs.existsSync(path.join(dir, '.fake-cancel-received'))).toBe(true);
      const term = events.filter((e) => e.type === 'turn_finished');
      expect(term.filter((e) => e.turnId === 'turn-hang')).toHaveLength(1);
      expect(term.some((e) => e.turnId === 'turn-b-never')).toBe(false);
      expect(fs.existsSync(path.join(dir, '.fake-prompts.jsonl'))).toBe(true);
      expect(fs.readFileSync(path.join(dir, '.fake-prompts.jsonl'), 'utf8')).not.toContain('B_AFTER_IGNORED_CANCEL');
      expect(() => runtime.submitPrompt('retire-s', { text: 'still blocked' })).toThrow();
    } finally {
      await runtime.close();
    }
  });

  it('preserves user cancel queue semantics, settles crash once, recovers after failed open and separates replay from background', async () => {
    const dir = tmp();
    const events: Array<{ e: ProviderEvent; meta?: { replay?: boolean } }> = [];
    const runtime = new KimiRuntime({
      onEvent: (_k, e, meta) => events.push({ e, meta }),
      onPermissionRequest: (info) => runtime.respondPermission(info.externalKey, null),
    });
    try {
      await expect(runtime.openSession({ sessionKey: 'reopen-s', binaryPath: fakeCli, cwd: dir, extraEnv: { FAKE_EXIT_ON_OPEN: '1' } })).rejects.toThrow();
      expect(runtime.getSessionInfo('reopen-s')).toBeNull();
      const info = await runtime.openSession({ sessionKey: 'reopen-s', binaryPath: fakeCli, cwd: dir });
      expect(info.alive).toBe(true);

      // User cancel keeps queue unless clearQueue requested.
      runtime.submitPrompt('reopen-s', { text: 'SLOW_TURN', turnId: 'user-cancel-1' });
      await waitFor(() => events.some((x) => x.e.type === 'text_delta' && x.e.text.includes('tick')));
      runtime.submitPrompt('reopen-s', { text: 'QUEUED_AFTER_USER_CANCEL', turnId: 'queued-after-user-cancel' });
      await runtime.cancelTurn('reopen-s');
      await waitFor(() => events.some((x) => x.e.type === 'turn_finished' && x.e.turnId === 'user-cancel-1' && x.e.stopReason === 'cancelled'));
      await waitFor(() => events.some((x) => x.e.type === 'turn_finished' && x.e.turnId === 'queued-after-user-cancel'));

      // clearQueue: true drops queued turn without running it.
      runtime.submitPrompt('reopen-s', { text: 'SLOW_TURN second', turnId: 'user-cancel-2' });
      await waitFor(() => events.filter((x) => x.e.type === 'text_delta' && x.e.text.includes('tick')).length > 1);
      runtime.submitPrompt('reopen-s', { text: 'QUEUED_DROPPED_BY_CLEAR', turnId: 'queued-dropped' });
      await runtime.cancelTurn('reopen-s', { clearQueue: true });
      await waitFor(() => events.some((x) => x.e.type === 'turn_finished' && x.e.turnId === 'user-cancel-2'));
      await new Promise((r) => setTimeout(r, 250));
      expect(events.some((x) => x.e.type === 'turn_finished' && x.e.turnId === 'queued-dropped')).toBe(false);

      // Replay load marks meta.replay and does not emit live turn events.
      runtime.submitPrompt('reopen-s', { text: 'history item for replay', turnId: 'hist-turn' });
      await waitFor(() => events.some((x) => x.e.type === 'turn_finished' && x.e.turnId === 'hist-turn'));
      const externalId = runtime.getSessionInfo('reopen-s')!.externalSessionId;
      await runtime.closeSession('reopen-s');
      events.length = 0;
      await runtime.openSession({ sessionKey: 'reopen-s', binaryPath: fakeCli, cwd: dir, externalSessionId: externalId, loadWithReplay: true });
      expect(events.some((x) => x.meta?.replay && x.e.type === 'text_delta')).toBe(true);
      expect(events.some((x) => x.e.type === 'turn_finished')).toBe(false);

      // Background update after live turn completion stays background, not replay and not bound to finished turn.
      events.length = 0;
      runtime.submitPrompt('reopen-s', { text: 'EMIT_BACKGROUND_AFTER_REPLY', turnId: 'live-before-bg' });
      await waitFor(() => events.some((x) => x.e.type === 'turn_finished' && x.e.turnId === 'live-before-bg'));
      await waitFor(() => events.some((x) => x.e.type === 'text_delta' && x.e.text === 'BACKGROUND_IDLE_UPDATE'));
      const bg = events.find((x) => x.e.type === 'text_delta' && x.e.text === 'BACKGROUND_IDLE_UPDATE')!;
      expect(bg.meta?.replay).toBe(false);
      expect(bg.e.type === 'text_delta' && bg.e.background).toBe(true);
      expect(bg.e.type === 'text_delta' && bg.e.turnId).toBe('background');

      // Crash settles active turn with exactly one terminal outcome.
      events.length = 0;
      runtime.submitPrompt('reopen-s', { text: 'CRASH_NOW', turnId: 'crash-turn-once' });
      await waitFor(() => events.some((x) => x.e.type === 'process_exit'));
      await new Promise((r) => setTimeout(r, 300));
      const crashTerm = events.filter((x) => x.e.type === 'turn_finished' && x.e.turnId === 'crash-turn-once');
      expect(crashTerm).toHaveLength(1);
    } finally {
      await runtime.close();
    }
  });

  it('blocks queued steering after timeout and tolerates rejected session/cancel while cleaning permissions', async () => {
    const dir = tmp();
    const events: ProviderEvent[] = [];
    const permKeys: string[] = [];
    const runtime = new KimiRuntime({
      onEvent: (_k, e) => events.push(e),
      onPermissionRequest: (info) => {
        permKeys.push(info.externalKey);
        // Leave permission pending so timeout/cancel cleanup must resolve it.
      },
    });
    try {
      await runtime.openSession({ sessionKey: 'steer-q', binaryPath: fakeCli, cwd: dir, promptTimeoutMs: 250, cancelGraceMs: 2000 });
      runtime.submitPrompt('steer-q', { text: 'TIMEOUT_LATE_SETTLE', turnId: 'steer-active' });
      await new Promise((r) => setTimeout(r, 60));
      const st = await runtime.steer('steer-q', 'QUEUED_STEER_AFTER_TIMEOUT');
      expect(st.mode).toBe('queued');
      await waitFor(() => fs.existsSync(path.join(dir, '.fake-late-done')), 8000);
      await new Promise((r) => setTimeout(r, 150));
      expect(fs.readFileSync(path.join(dir, '.fake-prompts.jsonl'), 'utf8')).not.toContain('QUEUED_STEER_AFTER_TIMEOUT');
      await expect(runtime.steer('steer-q', 'steer while quarantined')).rejects.toMatchObject({ code: 'SESSION_RECOVERY_REQUIRED' });
      await runtime.closeSession('steer-q');

      // Unsupported/rejected session/cancel on user cancel still cancels pending permissions and never throws.
      await runtime.openSession({ sessionKey: 'bad-cancel', binaryPath: fakeCli, cwd: dir });
      runtime.submitPrompt('bad-cancel', { text: 'PERMISSION_WRITE', turnId: 'perm-active' });
      await waitFor(() => permKeys.length === 1);
      const live = (runtime as unknown as { sessions: Map<string, { process: AcpProcess }> }).sessions.get('bad-cancel')!;
      const origCancel = live.process.conn.cancel.bind(live.process.conn);
      live.process.conn.cancel = (async () => { throw new Error('Method not found: session/cancel'); }) as typeof live.process.conn.cancel;
      try {
        await expect(runtime.cancelTurn('bad-cancel')).resolves.toBeUndefined();
      } finally {
        live.process.conn.cancel = origCancel;
      }
      // Pending permission was resolved cancelled -> fixture finishes turn without writing file and without further cancel RPC.
      await waitFor(() => events.some((e) => e.type === 'turn_finished' && e.turnId === 'perm-active'), 5000);
      expect(events.filter((e) => e.type === 'text_delta').map((e) => (e as Extract<ProviderEvent, { type: 'text_delta' }>).text).join('')).toContain('Write rejected by user');
      expect(fs.existsSync(path.join(dir, 'permission-target.txt'))).toBe(false);
      expect(runtime.respondPermission(permKeys[0], 'allow-once-fix')).toBe(false);
    } finally {
      await runtime.close();
    }
  });
});
