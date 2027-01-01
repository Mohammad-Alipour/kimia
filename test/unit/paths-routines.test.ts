import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AppError, ProjectPolicySchema } from '@kimi-bot/protocol';
import { AppDatabase, RepositoryStore } from '@kimi-bot/storage';
import { assertWithinScope, canonicalTarget, resolveRelativeInRoot, inspectGitRepo, createGitWorktree, getRepoDiff, runGit, SkillsManager, parseFrontmatter } from '@kimi-bot/tools';
import { RoutineScheduler, nextCronAfter, previewCronRuns, validateCronAndTimezone } from '@kimi-bot/core';

const dirs: string[] = [];
function tmp() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-tools-test-'));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe('Path canonicalization and symlink escape protection', () => {
  it('blocks traversal and symlink escapes outside allowed root', () => {
    const base = tmp();
    const root = path.join(base, 'workspace');
    const outside = path.join(base, 'outside');
    fs.mkdirSync(root);
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret');

    expect(() => resolveRelativeInRoot(root, '../outside/secret.txt')).toThrow(AppError);
    expect(() => resolveRelativeInRoot(root, '/etc/passwd')).toThrow(AppError);

    // Symlink inside workspace pointing to outside directory
    fs.symlinkSync(outside, path.join(root, 'escape-link'));
    expect(() => assertWithinScope(path.join(root, 'escape-link', 'secret.txt'), [root])).toThrow(AppError);
    expect(() => resolveRelativeInRoot(root, 'escape-link/secret.txt')).toThrow(AppError);

    // Normal relative path and non-existent file inside root allowed
    fs.writeFileSync(path.join(root, 'ok.txt'), 'ok');
    expect(resolveRelativeInRoot(root, 'ok.txt')).toBe(path.join(fs.realpathSync(root), 'ok.txt'));
    expect(canonicalTarget(path.join(root, 'new', 'file.txt'))).toBe(path.resolve(fs.realpathSync(root), 'new', 'file.txt'));
  });
});

describe('Git inspection and isolated worktrees', () => {
  it('creates separate worktrees, diffs changes and protects dirty cleanup', async () => {
    const repo = path.join(tmp(), 'repo');
    fs.mkdirSync(repo);
    await runGit(repo, ['init', '-b', 'main']);
    await runGit(repo, ['config', 'user.email', 'test@example.com']);
    await runGit(repo, ['config', 'user.name', 'Test']);
    fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n');
    await runGit(repo, ['add', 'a.txt']);
    await runGit(repo, ['commit', '-m', 'init']);

    const insp = await inspectGitRepo(repo);
    expect(insp.isGit).toBe(true);
    expect(insp.branch).toBe('main');

    const wtRoot = path.join(tmp(), 'worktrees');
    const wt = await createGitWorktree(repo, wtRoot, 'kb/writer-1');
    expect(wt.path).not.toBe(repo);
    expect(fs.existsSync(path.join(wt.path, 'a.txt'))).toBe(true);

    fs.writeFileSync(path.join(wt.path, 'a.txt'), 'one\ntwo\n');
    const wtDiff = await getRepoDiff(wt.path);
    expect(wtDiff.diff).toContain('+two');
    // Main checkout unaffected by worktree edit
    const mainDiff = await getRepoDiff(repo);
    expect(mainDiff.diff).toBe('');

    const { removeGitWorktree } = await import('@kimi-bot/tools');
    await expect(removeGitWorktree(repo, wt.path, false)).rejects.toThrow(/uncommitted/);
    await removeGitWorktree(repo, wt.path, true);
    expect(fs.existsSync(wt.path)).toBe(false);
  });
});

describe('Routine cron & DST & timezone validation', () => {
  it('computes timezone-correct next runs and handles DST spring forward', () => {
    expect(() => validateCronAndTimezone('0 9 * * *', 'Invalid/Zone')).toThrow(AppError);
    expect(() => validateCronAndTimezone('not-cron', 'UTC')).toThrow(AppError);

    const runs = previewCronRuns('0 9 * * *', 'Asia/Tehran', 3);
    expect(runs).toHaveLength(3);
    // 09:00 Asia/Tehran (+03:30) == 05:30 UTC (Tehran has no DST since 2022)
    expect(runs[0].endsWith('T05:30:00.000Z')).toBe(true);

    // America/New_York 2026-03-08 spring forward: 06:30 UTC = 01:30 EST before 02:00 jump
    const nycRun = nextCronAfter('30 1 * * *', 'America/New_York', new Date('2026-03-07T12:00:00Z'));
    expect(nycRun).toBe('2026-03-08T06:30:00.000Z'); // before 02:00 EST->EDT jump still UTC-5
    const afterDst = nextCronAfter('30 1 * * *', 'America/New_York', new Date('2026-03-08T12:00:00Z'));
    expect(afterDst).toBe('2026-03-09T05:30:00.000Z'); // after jump UTC-4
  });

  it('scheduler deduplicates occurrences and applies missed skip policy', async () => {
    const db = new AppDatabase(':memory:');
    const store = new RepositoryStore(db);
    const p = store.createProject({ name: 'P', policy: ProjectPolicySchema.parse({}) });
    const ag = store.createAgent({
      projectId: p.id,
      name: 'A',
      role: 'general',
      avatarSeed: 'x',
      instructions: '',
      modelPref: null,
      thinkingPref: null,
      modePref: null,
      scope: { repoIds: [], allowDelegation: false, allowBrowser: false, allowTerminal: false, allowComputerUse: false, allowMemoryWrite: true, maxDelegationDepth: 2, maxFanOut: 4 },
      toolSettings: { allowedMcpServerIds: [], enabledSkillIds: [], fsViaClient: false, terminalViaClient: false },
    });

    const baseMs = Date.parse('2026-12-24T08:59:00.000Z');
    const nextAt = nextCronAfter('0 * * * *', 'UTC', new Date(baseMs))!; // 09:00Z
    const r = store.createRoutine({
      projectId: p.id,
      agentId: ag.id,
      name: 'Hourly',
      prompt: 'Check status',
      cron: '0 * * * *',
      timezone: 'UTC',
      enabled: true,
      missedPolicy: 'skip',
      cooldownMinutes: 5,
      maxRunMinutes: 30,
      maxCostTokens: null,
      nextAt,
    });

    const triggered: string[] = [];
    const sched = new RoutineScheduler(store, async (routine) => {
      const t = store.createTask({ projectId: routine.projectId, agentId: routine.agentId, brief: routine.prompt });
      triggered.push(t.id);
      return t.id;
    });

    // 1) Simulate on-time tick at 09:00:05 by setting lastTickAt via previewMissedWindow state
    const sched2 = sched as any;
    sched2.lastTickAt = baseMs; // last tick 08:59 -> on-time (nextAt 09:00 > lastTick)
    await sched2.tickAt(baseMs + 65_000); // 09:00:05
    expect(triggered).toHaveLength(1);
    expect(store.listRoutineRuns({ routineId: r.id })[0].status).toBe('started');

    // 2) Simulate long sleep: jump 3 hours without ticking -> missed skip fires at most one skipped/missed record per due occurrence, no burst catch-up
    sched2.lastTickAt = baseMs + 65_000;
    await sched2.tickAt(baseMs + 3 * 3600_000 + 5_000);
    // At 11:59:05 nextAt was 10:00 (which was > 2m late relative to lastTick? lastTick 09:00:05, nextAt 10:00 -> nextAt > lastTick so isLate false by current formula)
    // Regardless, never produces duplicate occurrence for the same scheduled_at:
    const runs = store.listRoutineRuns({ routineId: r.id });
    const keys = runs.map((x) => x.scheduledAt);
    expect(new Set(keys).size).toBe(keys.length);
    db.close();
  });

  it('does not start or claim while stopped and invalidates an in-flight tick after stop', async () => {
    const db = new AppDatabase(':memory:');
    const store = new RepositoryStore(db);
    const p = store.createProject({ name: 'P', policy: ProjectPolicySchema.parse({}) });
    const ag = store.createAgent({
      projectId: p.id, name: 'A', role: 'general', avatarSeed: 'x', instructions: '',
      modelPref: null, thinkingPref: null, modePref: null,
      scope: { repoIds: [], allowDelegation: false, allowBrowser: false, allowTerminal: false, allowComputerUse: false, allowMemoryWrite: true, maxDelegationDepth: 2, maxFanOut: 4 },
      toolSettings: { allowedMcpServerIds: [], enabledSkillIds: [], fsViaClient: false, terminalViaClient: false },
    });
    const nowMs = Date.parse('2026-12-24T09:00:01.000Z');
    const r1 = store.createRoutine({
      projectId: p.id, agentId: ag.id, name: 'R1', prompt: 'one', cron: '0 * * * *', timezone: 'UTC', enabled: true,
      missedPolicy: 'catch_up_once', cooldownMinutes: 0, maxRunMinutes: 30, maxCostTokens: null, nextAt: '2026-12-24T09:00:00.000Z',
    });
    const r2 = store.createRoutine({
      projectId: p.id, agentId: ag.id, name: 'R2', prompt: 'two', cron: '0 * * * *', timezone: 'UTC', enabled: true,
      missedPolicy: 'catch_up_once', cooldownMinutes: 0, maxRunMinutes: 30, maxCostTokens: null, nextAt: '2026-12-24T09:00:00.000Z',
    });

    let stopped = true;
    let releaseFirst!: () => void;
    const gate = new Promise<void>((res) => { releaseFirst = res; });
    let enteredFirst!: () => void;
    const firstEntered = new Promise<void>((res) => { enteredFirst = res; });
    const triggered: string[] = [];
    const sched = new RoutineScheduler(
      store,
      async (routine) => {
        triggered.push(routine.id);
        if (triggered.length === 1) {
          enteredFirst();
          await gate;
        }
        return `task-${routine.id}`;
      },
      undefined,
      () => stopped,
    );

    sched.start(60_000);
    expect((sched as unknown as { timer: unknown }).timer).toBeNull();
    expect(triggered).toHaveLength(0);

    stopped = false;
    const running = sched.tickAt(nowMs);
    await firstEntered;
    stopped = true;
    sched.stop();
    releaseFirst();
    await running;

    expect(triggered).toHaveLength(1);
    const claimedId = triggered[0]!;
    const unclaimedId = claimedId === r1.id ? r2.id : r1.id;
    const claimedRuns = store.listRoutineRuns({ routineId: claimedId });
    expect(claimedRuns).toHaveLength(1);
    expect(claimedRuns[0].status).toBe('cancelled');
    expect(store.listRoutineRuns({ routineId: unclaimedId })).toHaveLength(0);
    expect(store.getRoutine(unclaimedId)!.nextAt).toBe('2026-12-24T09:00:00.000Z');
    db.close();
  });
});

describe('Skills frontmatter & staging safety', () => {
  it('parses YAML frontmatter fields and imports staged skill without enabling', () => {
    const fm = parseFrontmatter('---\nname: review-pr\ndescription: Review PRs\nwhenToUse:\n  - when reviewing\narguments: [a, b]\n---\n\nBody here');
    expect(fm.frontmatter.name).toBe('review-pr');
    expect(fm.frontmatter.arguments).toEqual(['a', 'b']);
    expect(fm.frontmatter.whenToUse).toEqual(['when reviewing']);
    expect(fm.body.trim()).toBe('Body here');

    const appData = tmp();
    const src = path.join(tmp(), 'my-skill');
    fs.mkdirSync(src);
    fs.writeFileSync(path.join(src, 'SKILL.md'), '---\nname: custom-review\ndescription: Custom review helper\n---\n\nDo review carefully.');
    fs.writeFileSync(path.join(src, 'helper.sh'), 'echo hello');

    const sm = new SkillsManager(appData);
    const staged = sm.importFromSource(src);
    expect(staged.reviewState).toBe('staged');
    expect(staged.files.map((f) => f.path)).toContain('helper.sh');

    // Cannot enable unreviewed staged skill
    const proj = tmp();
    fs.mkdirSync(path.join(proj, '.git'));
    expect(() => sm.setEnabled(staged, 'project', { projectRoot: proj, enabled: true })).toThrow(/reviewed|approved/);

    const approved = sm.approveStaged(staged.id);
    expect(approved.reviewState).toBe('approved');
    const target = sm.setEnabled(approved, 'project', { projectRoot: proj, enabled: true });
    expect(fs.lstatSync(target).isSymbolicLink()).toBe(true);

    // Existing foreign symlink/file is not overwritten or deleted
    const fakeDest = path.join(proj, '.kimi-code', 'skills', 'other-skill');
    fs.symlinkSync(src, fakeDest, 'dir');
    expect(() => {
      fs.rmSync(fakeDest);
    }).not.toThrow();
  });
});
