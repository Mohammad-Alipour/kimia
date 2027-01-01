import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { AppError, ProjectPolicySchema } from '@kimi-bot/protocol';
import { AppDatabase, RepositoryStore } from '@kimi-bot/storage';
import {
  MCP_SECRET_MASK,
  SECRET_REF_PREFIX,
  isMcpSecretRef,
  publicMcpTransport,
  redactSecretsInText,
  resolveMcpTransportSecrets,
  sealMcpTransportForStorage,
  secretRefOf,
} from '@kimi-bot/core';
import { classifyBrowserClickApproval, checkAgentTabOwnership, verifyPostApprovalExecution } from '@kimi-bot/core';
import { recordBrowserDownloadArtifact } from '@kimi-bot/core';
import { RoutineScheduler, nextCronAfter, computeMissedPolicyAction } from '@kimi-bot/core';
import { ComputerUseBridge, runCuHelper } from '@kimi-bot/tools';
import type { SecretCipher } from '@kimi-bot/core';

const dirs: string[] = [];
function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-sec-reg-'));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const testCipher: SecretCipher = {
  kind: 'deterministic-test-cipher',
  isAvailable: () => true,
  encrypt(plain: string) {
    return 'TESTCIPH:' + Buffer.from(`x:${plain}:y`, 'utf8').toString('base64');
  },
  decrypt(ct: string) {
    const s = Buffer.from(ct.slice('TESTCIPH:'.length), 'base64').toString('utf8');
    return s.slice(2, -2);
  },
};

function makeStore(): { db: AppDatabase; store: RepositoryStore; projectId: string } {
  const db = new AppDatabase(':memory:');
  const store = new RepositoryStore(db);
  const p = store.createProject({ name: 'P', policy: ProjectPolicySchema.parse({}) });
  return { db, store, projectId: p.id };
}

describe('Issue 6: MCP secret encryption at rest and redaction', () => {
  it('seals sensitive env/headers, stores only refs+ciphertext, masks public view and resolves for execution', async () => {
    const { db, store } = makeStore();
    const input = {
      type: 'stdio' as const,
      command: 'node',
      args: ['server.js'],
      env: { API_TOKEN: 'sk-secret-abcdef123456', PLAIN_MODE: 'safe-mode', DB_PASSWORD: 'p@ssw0rd-9988' },
    };
    const sealed = sealMcpTransportForStorage({ transport: input, previous: null, store, cipher: testCipher });
    expect(sealed.env.PLAIN_MODE).toBe('safe-mode');
    expect(isMcpSecretRef(sealed.env.API_TOKEN)).toBe(true);
    expect(isMcpSecretRef(sealed.env.DB_PASSWORD)).toBe(true);
    expect(secretRefOf(sealed.env.API_TOKEN)).not.toContain('sk-secret');
    expect(Object.keys(store.listMcpServers())).toBeDefined();

    store.upsertMcpServer({
      id: 'mcp1', name: 'SecMcp', scope: 'project', projectId: 'p1',
      transport: sealed, enabled: false, trusted: false, lastStatus: 'never-tested', lastError: null, tools: [],
    });
    const rawRow = db.get("SELECT transport_json FROM mcp_servers WHERE id = 'mcp1'")!;
    expect(String(rawRow.transport_json)).not.toContain('sk-secret-abcdef123456');
    expect(String(rawRow.transport_json)).not.toContain('p@ssw0rd-9988');
    expect(String(rawRow.transport_json)).toContain(SECRET_REF_PREFIX);
    const blobs = db.all('SELECT ciphertext FROM secret_blobs');
    expect(blobs).toHaveLength(2);
    expect(JSON.stringify(blobs)).not.toContain('sk-secret');

    const pub = publicMcpTransport(sealed);
    expect(pub.type === 'stdio' && pub.env.API_TOKEN).toBe(MCP_SECRET_MASK);
    expect(pub.type === 'stdio' && pub.env.PLAIN_MODE).toBe('safe-mode');

    const resolved = resolveMcpTransportSecrets(sealed, store, testCipher);
    expect(resolved).toEqual(input);

    // Mask round-trip preserves secrets and does not create duplicate blobs.
    const maskedAsInput = pub;
    const resealed = sealMcpTransportForStorage({ transport: maskedAsInput, previous: sealed, store, cipher: testCipher });
    expect(resealed).toEqual(sealed);
    expect(db.all('SELECT ref FROM secret_blobs')).toHaveLength(2);

    // Removing a key cleans up its secret blob.
    const reduced = sealMcpTransportForStorage({
      transport: { type: 'stdio', command: 'node', args: ['server.js'], env: { API_TOKEN: MCP_SECRET_MASK } },
      previous: sealed,
      store,
      cipher: testCipher,
    });
    expect(reduced.env).not.toHaveProperty('DB_PASSWORD');
    expect(db.all('SELECT ref FROM secret_blobs')).toHaveLength(1);

    // HTTP headers with Authorization are sealed too, and error strings redact secret values.
    const httpSealed = sealMcpTransportForStorage({
      transport: { type: 'http', url: 'https://example.com/mcp', headers: { Authorization: 'Bearer topsecret-bearer-777', 'X-Team': 'eng' } },
      previous: null, store, cipher: testCipher,
    });
    expect(JSON.stringify(httpSealed)).not.toContain('topsecret-bearer-777');
    expect(redactSecretsInText('Failed auth with topsecret-bearer-777 header', ['topsecret-bearer-777'])).not.toContain('topsecret-bearer-777');

    // Without an available cipher, secrets are refused (never plaintext fallback).
    expect(() => sealMcpTransportForStorage({ transport: input, previous: null, store, cipher: undefined })).toThrow(/unavailable|plaintext/i);
    db.close();
  });
});

describe('Issue 5: Conservative browser action policy, lease ownership and post-approval recheck', () => {
  it('uses DOM structure/form semantics rather than button text regex', () => {
    expect(classifyBrowserClickApproval({ found: true, tag: 'button', label: 'Continue', inForm: true }).requiresApproval).toBe(true);
    expect(classifyBrowserClickApproval({ found: true, tag: 'button', type: 'button', label: 'Delete item', inForm: false }).requiresApproval).toBe(true);
    expect(classifyBrowserClickApproval({ found: true, tag: 'input', type: 'checkbox' }).requiresApproval).toBe(true);
    expect(classifyBrowserClickApproval({ found: true, tag: 'a', href: 'javascript:doPost()' }).requiresApproval).toBe(true);
    expect(classifyBrowserClickApproval({ found: true, tag: 'a', href: '/pricing' }).requiresApproval).toBe(false);
    expect(classifyBrowserClickApproval({ found: true, tag: 'button', type: 'button', ariaExpanded: false }).requiresApproval).toBe(false);
    expect(classifyBrowserClickApproval({ found: true, tag: 'div', role: 'tab' }).requiresApproval).toBe(false);
  });

  it('enforces exact agent ownership and re-verifies lease, origin and target after approval', () => {
    const tab = { id: 't1', projectId: 'p1', controller: 'agent' as const, agentId: 'agentA', url: 'https://a.example/form' };
    expect(checkAgentTabOwnership({ agentId: 'agentB', projectId: 'p1' }, tab).ok).toBe(false);
    expect(checkAgentTabOwnership({ agentId: 'agentA', projectId: 'p1' }, tab).ok).toBe(true);
    expect(checkAgentTabOwnership({ agentId: 'agentA', projectId: 'p1' }, { ...tab, controller: 'user' }).ok).toBe(false);

    const baseDesc = { found: true, tag: 'button', label: 'Pay', formAction: 'https://a.example/pay' };
    const args = {
      identity: { agentId: 'agentA', projectId: 'p1' },
      beforeUrl: 'https://a.example/form',
      approvedScope: 'https://a.example/form',
      beforeDesc: baseDesc,
      emergencyStopped: false,
    };
    expect(verifyPostApprovalExecution({ ...args, tabAfter: tab, afterDesc: baseDesc }).ok).toBe(true);
    expect(verifyPostApprovalExecution({ ...args, tabAfter: { ...tab, url: 'https://a.example/other-page' }, afterDesc: baseDesc }).ok).toBe(false);
    expect(verifyPostApprovalExecution({ ...args, tabAfter: { ...tab, url: 'https://a.example/form?step=2' }, afterDesc: baseDesc }).ok).toBe(false);
    expect(verifyPostApprovalExecution({ ...args, tabAfter: { ...tab, url: 'https://a.example/form#section' }, afterDesc: baseDesc }).ok).toBe(true);
    expect(verifyPostApprovalExecution({ ...args, tabAfter: { ...tab, url: 'https://evil.example/' }, afterDesc: baseDesc }).ok).toBe(false);
    expect(verifyPostApprovalExecution({ ...args, tabAfter: { ...tab, controller: 'user' as const }, afterDesc: baseDesc }).ok).toBe(false);
    expect(verifyPostApprovalExecution({ ...args, tabAfter: tab, afterDesc: { ...baseDesc, formAction: 'https://other.example/pay' } }).ok).toBe(false);
    expect(verifyPostApprovalExecution({ ...args, tabAfter: tab, afterDesc: baseDesc, emergencyStopped: true }).ok).toBe(false);
  });
});

describe('Issue 8: Browser download artifact FK safety', () => {
  it('records real download under owning project and fails cleanly on invalid project or file', async () => {
    const { db, store, projectId } = makeStore();
    const dir = tmp();
    const f = path.join(dir, 'report.pdf');
    fs.writeFileSync(f, 'PDFDATA');
    const art = recordBrowserDownloadArtifact(store, { projectId, tabId: 'tab-1', filePath: f, fileName: 'report.pdf', mimeType: 'application/pdf' });
    expect(art.projectId).toBe(projectId);
    expect(art.sizeBytes).toBe(7);
    expect(art.sha256).toBe(crypto.createHash('sha256').update('PDFDATA').digest('hex'));

    expect(() => recordBrowserDownloadArtifact(store, { projectId: '', tabId: 'tab-1', filePath: f, fileName: 'x' })).toThrow(/project/i);
    expect(() => recordBrowserDownloadArtifact(store, { projectId: 'missing-project', tabId: null, filePath: f, fileName: 'x' })).toThrow(/project/i);
    expect(() => recordBrowserDownloadArtifact(store, { projectId, tabId: null, filePath: path.join(dir, 'nope.pdf'), fileName: 'x' })).toThrow(/not found/i);
    db.close();
  });
});

describe('Issue 5b: Computer Use target lease binding and non-zero exit handling', () => {
  function writeFakeHelper(): string {
    const dir = tmp();
    const script = path.join(dir, 'fake-cu.sh');
    const failFile = path.join(dir, 'fail-click');
    const body = `#!/bin/bash
cmd="$1"
if [ "$cmd" = "permissions" ]; then echo '{"accessibility":true,"screenRecording":true}'; exit 0; fi
if [ "$cmd" = "resolve-target" ]; then
  if [ "$3" = "MissingApp" ]; then echo "no running regular application named MissingApp" >&2; exit 5; fi
  echo '{"pid":4242,"windowId":777,"bounds":{"x":10,"y":20,"width":800,"height":600},"name":"FakeApp"}'
  exit 0
fi
if [ "$cmd" = "click" ]; then
  if [ -f "${failFile}" ]; then echo "target application is not frontmost" >&2; exit 6; fi
  if [ "$3" != "777" ]; then echo "window mismatch" >&2; exit 7; fi
  exit 0
fi
if [ "$cmd" = "screenshot" ]; then
  if [ -f "${failFile}" ]; then echo "screen capture failed" >&2; exit 1; fi
  touch "$3"
  exit 0
fi
exit 9
`;
    fs.writeFileSync(script, body, { mode: 0o755 });
    return script;
  }

  it('binds lease to concrete pid/windowId, rejects unresolved targets and surfaces helper non-zero exits', async () => {
    const script = writeFakeHelper();
    const failFile = path.join(path.dirname(script), 'fail-click');
    const bridge = new ComputerUseBridge(script);

    await expect(bridge.startLease({ projectId: 'p1', targetName: 'MissingApp', maxMinutes: 5 })).rejects.toThrow(/no running regular application/i);
    expect(bridge.getLease()).toBeNull();

    const lease = await bridge.startLease({ projectId: 'p1', targetName: 'FakeApp', maxMinutes: 5 });
    expect(lease.pid).toBe(4242);
    expect(lease.windowId).toBe(777);

    const ok = await bridge.executeStep('click', { x: 50, y: 60 }, tmp());
    expect(ok.ok).toBe(true);

    fs.writeFileSync(failFile, '1');
    await expect(bridge.executeStep('click', { x: 50, y: 60 }, tmp())).rejects.toThrow(/exit code 6|frontmost/i);
    await expect(bridge.executeStep('screenshot', {}, tmp())).rejects.toThrow(/exit code 1/i);

    bridge.stopLease();
    await expect(bridge.executeStep('click', { x: 50, y: 60 }, tmp())).rejects.toThrow(/lease/i);
  });

  it('real compiled helper resolve-target exits non-zero cleanly for nonexistent app (no TCC prompt)', async () => {
    const helper = path.resolve(process.cwd(), 'resources/native/kb-cu-helper');
    if (!fs.existsSync(helper)) return;
    const r = await runCuHelper(helper, ['resolve-target', '--name', 'DefinitelyMissingApp-12345'], 5000);
    expect(r.code).not.toBe(0);
    expect(r.stderr).toContain('no running regular application');
  });
});

describe('Issue 9: Atomic routine claim, restart missed policy and skip/catch_up_once', () => {
  function createHourlyRoutine(store: RepositoryStore, projectId: string, missedPolicy: 'skip' | 'catch_up_once', nextAt: string) {
    const ag = store.createAgent({
      projectId, name: 'RAgent', role: 'general', avatarSeed: 'r', instructions: '',
      modelPref: null, thinkingPref: null, modePref: null,
      scope: { repoIds: [], allowDelegation: false, allowBrowser: false, allowTerminal: false, allowComputerUse: false, allowMemoryWrite: true, maxDelegationDepth: 2, maxFanOut: 4 },
      toolSettings: { allowedMcpServerIds: [], enabledSkillIds: [], fsViaClient: false, terminalViaClient: false },
    });
    return store.createRoutine({
      projectId, agentId: ag.id, name: 'Hourly', prompt: 'tick', cron: '0 * * * *', timezone: 'UTC', enabled: true,
      missedPolicy, cooldownMinutes: 0, maxRunMinutes: 10, maxCostTokens: null, nextAt,
    });
  }

  it('atomically claims occurrence before onTrigger so concurrent schedulers never double-start', async () => {
    const { db, store, projectId } = makeStore();
    const base = Date.parse('2026-12-25T09:00:00.000Z');
    const r = createHourlyRoutine(store, projectId, 'catch_up_once', '2026-12-25T09:00:00.000Z');
    let triggers = 0;
    const onTrigger = async (routine: { id: string; projectId: string; agentId: string; prompt: string }) => {
      triggers++;
      await new Promise((res) => setTimeout(res, 80));
      return store.createTask({ projectId: routine.projectId, agentId: routine.agentId, brief: routine.prompt }).id;
    };
    const s1 = new RoutineScheduler(store, onTrigger as never);
    const s2 = new RoutineScheduler(store, onTrigger as never);
    await Promise.all([s1.tickAt(base + 1000), s2.tickAt(base + 1000)]);
    expect(triggers).toBe(1);
    expect(store.listTasks({ projectId })).toHaveLength(1);
    expect(store.listRoutineRuns({ routineId: r.id })).toHaveLength(1);
    expect(store.getRoutine(r.id)!.nextAt).toBe('2026-12-25T10:00:00.000Z');
    db.close();
  });

  it('handles restart after sleep with catch_up_once (at most one catch-up) and skip (no execution) and advances nextAt', async () => {
    expect(computeMissedPolicyAction({ nextAtMs: 1000, nowMs: 400_000, lastTickMs: 0, missedPolicy: 'skip' })).toBe('skip-missed');
    expect(computeMissedPolicyAction({ nextAtMs: 1000, nowMs: 400_000, lastTickMs: 0, missedPolicy: 'catch_up_once' })).toBe('fire');

    for (const policy of ['catch_up_once', 'skip'] as const) {
      const { db, store, projectId } = makeStore();
      createHourlyRoutine(store, projectId, policy, '2026-12-25T09:00:00.000Z');
      // Scheduler previously ticked at 08:45, then app closed / host slept until 11:05.
      store.setKv('routines.lastTickAtMs', Date.parse('2026-12-25T08:45:00.000Z'));
      let runs = 0;
      const sched = new RoutineScheduler(store, async (r) => {
        runs++;
        return store.createTask({ projectId: r.projectId, agentId: r.agentId, brief: r.prompt }).id;
      });
      const t11 = Date.parse('2026-12-25T11:05:00.000Z');
      await sched.tickAt(t11);
      expect(runs).toBe(policy === 'catch_up_once' ? 1 : 0);
      const after = store.getRoutine(store.listRoutines()[0].id)!;
      expect(after.nextAt).toBe('2026-12-25T12:00:00.000Z');
      await sched.tickAt(t11 + 60_000);
      expect(runs).toBe(policy === 'catch_up_once' ? 1 : 0);
      const rr = store.listRoutineRuns();
      if (policy === 'skip') expect(rr.some((x) => x.status === 'missed')).toBe(true);
      else expect(rr.filter((x) => x.status === 'started' || x.status === 'completed')).toHaveLength(1);
      db.close();
    }
  });

  it('nextCronAfter sanity for hourly schedule', () => {
    expect(nextCronAfter('0 * * * *', 'UTC', new Date('2026-12-25T09:00:00.000Z'))).toBe('2026-12-25T10:00:00.000Z');
  });
});

describe('Phase 12 — form destination and method rechecked after approval', () => {
  it('rejects changed form method, target, formaction or form association after approval', () => {
    const tab = { id: 't1', projectId: 'p1', controller: 'agent' as const, agentId: 'agentA', url: 'http://127.0.0.1:3000/form' };
    const before = { found: true, tag: 'input', type: 'text', label: 'q', formAction: 'http://127.0.0.1:3000/submit-a', inForm: true, formMethod: 'post', formTarget: '_self', formaction: '' };
    const args = { identity: { agentId: 'agentA', projectId: 'p1' }, tabAfter: tab, beforeUrl: tab.url, approvedScope: tab.url, beforeDesc: before, afterDesc: { ...before }, emergencyStopped: false };
    expect(verifyPostApprovalExecution(args).ok).toBe(true);
    expect(verifyPostApprovalExecution({ ...args, afterDesc: { ...before, formMethod: 'get' } }).ok).toBe(false);
    expect(verifyPostApprovalExecution({ ...args, afterDesc: { ...before, formTarget: '_blank' } }).ok).toBe(false);
    expect(verifyPostApprovalExecution({ ...args, afterDesc: { ...before, formaction: 'http://evil.example/post' } }).ok).toBe(false);
    expect(verifyPostApprovalExecution({ ...args, afterDesc: { ...before, inForm: false } }).ok).toBe(false);
  });
});
