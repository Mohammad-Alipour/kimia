import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Orchestrator } from '@kimi-bot/core';
import { newId, nowIso } from '@kimi-bot/storage';
import type { SecretCipher } from '@kimi-bot/core';
import { ensureTestGatewayBuilt } from '../helpers/build-test-gateway';

const fakeCli = path.resolve(process.cwd(), 'test/helpers/fake-kimi-cli.mjs');
const tmpDirs: string[] = [];

function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-p16-int-'));
  tmpDirs.push(d);
  return d;
}

afterEach(() => {
  while (tmpDirs.length) {
    try { fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

const cipher: SecretCipher = {
  kind: 'p16-test-cipher',
  isAvailable: () => true,
  encrypt: (p) => 'P16:' + Buffer.from(p, 'utf8').toString('base64'),
  decrypt: (c) => Buffer.from(c.slice(4), 'base64').toString('utf8'),
};

async function makeOrch(dir: string): Promise<Orchestrator> {
  const gatewayScript = await ensureTestGatewayBuilt();
  const orch = new Orchestrator({
    appDataDir: dir,
    appVersion: '0.7.0-p16-test',
    gatewayScriptPath: gatewayScript,
    ptyHelperPath: null,
    cuHelperPath: '/nonexistent',
    secretCipher: cipher,
  });
  await orch.init({ autoProbeEngine: false, startRoutines: false });
  return orch;
}

async function withDeadline<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error('test operation timed out')), ms))]);
}

async function waitFor(pred: () => boolean, ms = 10000, label = 'condition'): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function stubLiveSession(orch: Orchestrator, sessionKey: string) {
  const origGet = orch.turnEngine.runtime.getSessionInfo.bind(orch.turnEngine.runtime);
  orch.turnEngine.runtime.getSessionInfo = (key: string) => {
    if (key === sessionKey) return { sessionKey, externalSessionId: 'ext-p16', cwd: '/tmp', alive: true } as never;
    return origGet(key);
  };
}

function setFakeActiveJob(orch: Orchestrator, args: { jobId: string; sessionKey: string; conversationId: string; projectId: string; agentId: string } | null) {
  const map = (orch.turnEngine as unknown as { activeBySession: Map<string, Record<string, unknown>> }).activeBySession;
  if (!args) { map.clear(); return; }
  map.set(args.sessionKey, {
    jobId: args.jobId, conversationId: args.conversationId, agentId: args.agentId, projectId: args.projectId, text: '',
    taskId: null, priority: 50, enqueuedAt: Date.now(), groupMode: false, engineSessionKey: args.sessionKey,
    runId: null, hadSideEffects: false, cancelRequested: false, lastAssistantText: '', startedAt: nowIso(),
  });
}

describe('Phase 16 — ACP write approval bound to target content version', () => {
  it('rejects pre-approved and app-action writes when target file changed since approval, while unchanged writes succeed', async () => {
    const dataDir = tmp();
    const ws = tmp();
    const orch = await makeOrch(dataDir);
    try {
      await orch.engineProbe({ overridePath: fakeCli, force: true });
      const p = await orch.projectCreate({ path: ws });
      const a = orch.agentCreate({ projectId: p.id, name: 'Bind16', role: 'backend', instructions: '' });
      const conv = orch.conversationCreate({ projectId: p.id, kind: 'direct', agentIds: [a.id] });
      const sessionKey = 'es-p16-bind';
      orch.store.upsertEngineSession({ id: sessionKey, projectId: p.id, agentId: a.id, conversationId: conv.id, cwd: ws });
      stubLiveSession(orch, sessionKey);
      orch.turnEngine.runtime.respondPermission = (() => true) as never;

      const te = orch.turnEngine as unknown as {
        handleClientFsWrite(sk: string, path: string, content: string): Promise<void>;
        handlePermissionRequest(info: Record<string, unknown>): void;
      };
      const target = path.join(ws, 'versioned.txt');
      fs.writeFileSync(target, 'VERSION-1', 'utf8');
      setFakeActiveJob(orch, { jobId: 'turn-1', sessionKey, conversationId: conv.id, projectId: p.id, agentId: a.id });

      // (A) Pre-approved write where file is UNCHANGED -> succeeds.
      te.handlePermissionRequest({
        externalKey: 'perm-p16-ok', sessionKey, externalSessionId: 'ext-p16', toolCallId: 'tc-ok',
        toolTitle: 'Edit file', toolKind: 'edit', rawInput: { path: target, content: 'CONTENT-APPROVED-OK' },
        locations: [target], options: [{ optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' }],
      });
      const cardOk = orch.approvalsList({ status: 'pending' }).find((x) => x.id === 'perm-p16-ok')!;
      orch.approvalDecide({ approvalId: cardOk.id, optionId: 'allow-once', digest: cardOk.digest });
      await withDeadline(te.handleClientFsWrite(sessionKey, target, 'CONTENT-APPROVED-OK'), 6000);
      expect(fs.readFileSync(target, 'utf8')).toBe('CONTENT-APPROVED-OK');

      // (B) Pre-approved write where target file changed after approval -> rejected, external edit preserved.
      te.handlePermissionRequest({
        externalKey: 'perm-p16-race', sessionKey, externalSessionId: 'ext-p16', toolCallId: 'tc-race',
        toolTitle: 'Edit file', toolKind: 'edit', rawInput: { path: target, content: 'CONTENT-APPROVED-LATE' },
        locations: [target], options: [{ optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' }],
      });
      const cardRace = orch.approvalsList({ status: 'pending' }).find((x) => x.id === 'perm-p16-race')!;
      orch.approvalDecide({ approvalId: cardRace.id, optionId: 'allow-once', digest: cardRace.digest });
      fs.writeFileSync(target, 'EXTERNAL-EDIT-AFTER-APPROVAL', 'utf8');
      await expect(withDeadline(te.handleClientFsWrite(sessionKey, target, 'CONTENT-APPROVED-LATE'), 6000)).rejects.toThrow(/changed|modified|version|concurrent/i);
      expect(fs.readFileSync(target, 'utf8')).toBe('EXTERNAL-EDIT-AFTER-APPROVAL');

      // (C) app_action approval where file changed while user deciding -> rejected even after user clicks Allow.
      const wp = withDeadline(te.handleClientFsWrite(sessionKey, target, 'APP-ACTION-APPROVED'), 8000);
      wp.catch(() => undefined);
      await waitFor(() => orch.approvalsList({ status: 'pending' }).some((x) => x.kind === 'app_action'), 5000, 'app_action card');
      const appCard = orch.approvalsList({ status: 'pending' }).find((x) => x.kind === 'app_action')!;
      fs.writeFileSync(target, 'EXTERNAL-DURING-USER-DECISION', 'utf8');
      orch.approvalDecide({ approvalId: appCard.id, optionId: 'allow_once', digest: appCard.digest });
      await expect(wp).rejects.toThrow(/changed|modified|version|concurrent/i);
      expect(fs.readFileSync(target, 'utf8')).toBe('EXTERNAL-DURING-USER-DECISION');
    } finally {
      setFakeActiveJob(orch, null);
      await orch.close();
    }
  }, 60000);
});

describe('Phase 16 — artifact ownership, bounded operations and cross-project memory/attachments', () => {
  it('enforces consistent app-owned artifact scope on preview/export/delete, explicit overwrite consent and project match', async () => {
    const dataDir = tmp();
    const ws = tmp();
    const outside = tmp();
    const orch = await makeOrch(dataDir);
    try {
      const pA = await orch.projectCreate({ path: ws });
      const pB = await orch.projectCreate({ path: tmp() });

      // Persian UTF-8 attachment import & preview
      const srcFa = path.join(outside, 'یادداشت.txt');
      fs.writeFileSync(srcFa, 'سلام دنیا — محتوای فارسی و 🌟\n', 'utf8');
      const [art] = orch.importAttachments({ projectId: pA.id, paths: [srcFa] });
      expect(art.sizeBytes).toBe(Buffer.byteLength('سلام دنیا — محتوای فارسی و 🌟\n', 'utf8'));
      const prev = orch.artifactPreview({ artifactId: art.id, projectId: pA.id } as never);
      expect(prev.type).toBe('text');
      if (prev.type === 'text') expect(prev.text).toContain('سلام دنیا — محتوای فارسی و 🌟');

      // Wrong project ownership on preview -> rejected
      expect(() => orch.artifactPreview({ artifactId: art.id, projectId: pB.id } as never)).toThrow(/project|scope/i);

      // Export to new destination works, then refuses overwrite without explicit consent
      const dest = path.join(outside, 'export-out.txt');
      const exp1 = orch.artifactExport({ artifactId: art.id, destPath: dest, projectId: pA.id } as never);
      expect(exp1.exportedTo).toBe(dest);
      expect(fs.readFileSync(dest, 'utf8')).toContain('سلام دنیا');

      fs.writeFileSync(dest, 'DO-NOT-OVERWRITE-WITHOUT-CONSENT', 'utf8');
      expect(() => orch.artifactExport({ artifactId: art.id, destPath: dest, projectId: pA.id } as never)).toThrow(/overwrite|confirm|exists/i);
      expect(fs.readFileSync(dest, 'utf8')).toBe('DO-NOT-OVERWRITE-WITHOUT-CONSENT');
      // With explicit overwrite consent it succeeds
      orch.artifactExport({ artifactId: art.id, destPath: dest, overwriteConfirmed: true, projectId: pA.id } as never);
      expect(fs.readFileSync(dest, 'utf8')).toContain('سلام دنیا');

      // Foreign artifact row pointing outside app-owned roots: preview/export/delete must not touch outside file.
      const outsideSecret = path.join(outside, 'workspace-external.txt');
      fs.writeFileSync(outsideSecret, 'EXTERNAL WORKSPACE DATA');
      const foreignArt = orch.store.insertArtifact({
        projectId: pA.id, conversationId: null, taskId: null, name: 'external.txt',
        canonicalPath: outsideSecret, contentType: 'text/plain', sizeBytes: 21,
        sha256: '0'.repeat(64), provenance: 'user-attachment',
      });
      expect(() => orch.artifactPreview({ artifactId: foreignArt.id })).toThrow(/scope|outside/i);
      const dest2 = path.join(outside, 'stolen-copy.txt');
      expect(() => orch.artifactExport({ artifactId: foreignArt.id, destPath: dest2, overwriteConfirmed: true })).toThrow(/scope|outside/i);
      expect(fs.existsSync(dest2)).toBe(false);
      expect(() => orch.artifactDelete({ artifactId: foreignArt.id })).toThrow(/scope|outside/i);
      expect(fs.readFileSync(outsideSecret, 'utf8')).toBe('EXTERNAL WORKSPACE DATA');

      // Deleted/moved artifact file -> truthful FILE_MISSING style error
      const movedSrc = path.join(outside, 'moved.txt');
      fs.writeFileSync(movedSrc, 'to be moved', 'utf8');
      const [art2] = orch.importAttachments({ projectId: pA.id, paths: [movedSrc] });
      fs.renameSync(art2.canonicalPath, path.join(outside, 'moved-elsewhere.txt'));
      expect(() => orch.artifactPreview({ artifactId: art2.id })).toThrow(/moved|deleted|missing/i);
      expect(() => orch.artifactExport({ artifactId: art2.id, destPath: path.join(outside, 'x.txt'), overwriteConfirmed: true })).toThrow(/moved|deleted|missing/i);

      // Legitimate explicit delete removes app-owned attachment file and row
      const delRes = orch.artifactDelete({ artifactId: art.id, projectId: pA.id } as never);
      expect(delRes.deleted).toBe(true);
      expect(orch.store.getArtifact(art.id)).toBeNull();
    } finally {
      await orch.close();
    }
  }, 60000);

  it('enforces attachment count limits, blocks cross-project task artifact linking and isolates task context paths', async () => {
    const dataDir = tmp();
    const wsA = tmp();
    const wsB = tmp();
    const srcDir = tmp();
    const orch = await makeOrch(dataDir);
    try {
      const pA = await orch.projectCreate({ path: wsA });
      const pB = await orch.projectCreate({ path: wsB });
      const aA = orch.agentCreate({ projectId: pA.id, name: 'AgentA', role: 'backend', instructions: '' });
      const convA = orch.conversationCreate({ projectId: pA.id, kind: 'direct', agentIds: [aA.id] });

      const artIdsA: string[] = [];
      for (let i = 0; i < 21; i++) {
        const f = path.join(srcDir, `f${i}.txt`);
        fs.writeFileSync(f, `content ${i}`);
        const [imp] = orch.importAttachments({ projectId: pA.id, paths: [f] });
        artIdsA.push(imp.id);
      }
      // Passing 21 attachments in one message must fail count limit before linking/queuing.
      await expect(orch.conversationSend({
        conversationId: convA.id, text: 'too many files', mentions: [], clientRequestId: 'att-limit-21',
        attachmentIds: artIdsA, asTask: false,
      })).rejects.toThrow(/20|limit|many|attachments/i);

      // Cross-project task linking must be refused by storage/orchestrator.
      const tA = await orch.taskCreate({ projectId: pA.id, agentId: aA.id, brief: 'Task A', priority: 50, dependsOnIds: [], attachmentIds: [] } as never);
      const taskIdA = (tA as unknown as { id: string }).id;
      orch.store.setArtifactsTaskId([artIdsA[20]!], taskIdA);
      // Simulate corrupted direct SQL cross-project link -> taskBriefWithAttachments must still exclude foreign project artifact.
      const artFromB = orch.importAttachments({ projectId: pB.id, paths: [path.join(srcDir, 'f0.txt')] })[0]!;
      orch.store.db.run('UPDATE artifacts SET task_id = ? WHERE id = ?', taskIdA, artFromB.id);
      const taskObj = orch.store.getTask(taskIdA)!;
      const brief = (orch as unknown as { taskBriefWithAttachments(t: typeof taskObj): string }).taskBriefWithAttachments(taskObj);
      expect(brief).not.toContain(artFromB.canonicalPath);
    } finally {
      await orch.close();
    }
  }, 60000);

  it('preserves cross-project memory visibility rules (user-scoped visible, private/project isolated) and immediate scope revocation', async () => {
    const dataDir = tmp();
    const orch = await makeOrch(dataDir);
    try {
      const p1 = await orch.projectCreate({ path: tmp() });
      const p2 = await orch.projectCreate({ path: tmp() });
      const a1 = orch.agentCreate({ projectId: p1.id, name: 'M1', role: 'backend', instructions: '' });
      const a2 = orch.agentCreate({ projectId: p2.id, name: 'M2', role: 'backend', instructions: '' });

      const userGlobal = orch.memoryCreate({
        projectId: p1.id, ownerType: 'user', ownerId: 'user-local', body: 'globalUserTokenPhrase for all workspaces',
        title: 'User global note', visibility: 'user', state: 'confirmed',
      });
      orch.memoryCreate({
        projectId: p1.id, ownerType: 'project', ownerId: p1.id, body: 'projectOnlyTokenPhrase only project one',
        title: 'P1 project note', visibility: 'project', state: 'confirmed',
      });
      orch.memoryCreate({
        projectId: p1.id, ownerType: 'agent', ownerId: a1.id, body: 'agentPrivateTokenPhrase only agent one',
        title: 'A1 private note', visibility: 'private', state: 'confirmed',
      });

      expect(orch.store.retrieveContextMemories(p2.id, a2.id, 'globalUserTokenPhrase', 6000).some((m) => m.id === userGlobal.id)).toBe(true);
      expect(orch.store.retrieveContextMemories(p1.id, a1.id, 'globalUserTokenPhrase', 6000).some((m) => m.id === userGlobal.id)).toBe(true);
      // Cross-project private and project notes must not leak
      expect(orch.store.retrieveContextMemories(p2.id, a2.id, 'projectOnlyTokenPhrase', 6000)).toHaveLength(0);
      expect(orch.store.retrieveContextMemories(p2.id, a2.id, 'agentPrivateTokenPhrase', 6000)).toHaveLength(0);

      // Scope revocation (state change away from confirmed) removes global user memory from ALL projects immediately.
      orch.memorySetState({ memoryId: userGlobal.id, state: 'rejected' });
      expect(orch.store.retrieveContextMemories(p1.id, a1.id, 'globalUserTokenPhrase', 6000)).toHaveLength(0);
      expect(orch.store.retrieveContextMemories(p2.id, a2.id, 'globalUserTokenPhrase', 6000)).toHaveLength(0);
    } finally {
      await orch.close();
    }
  }, 60000);
});
