import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { evaluateReleaseCommitPolicy, verifyReleaseTagInDir } from '../../scripts/verify-release-tag.mjs';

const tmpDirs: string[] = [];
function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-tag-verify-'));
  tmpDirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

interface RepoFixture {
  root: string;
  work: string;
  shaA: string;
  shaB: string;
}

/** Real git repo with a local bare `origin` remote; main has commit A, branch `feat` has unmerged commit B. */
function setupGitRepo(version = '0.3.0'): RepoFixture {
  const root = tmp();
  const bare = path.join(root, 'origin.git');
  const work = path.join(root, 'repo');
  execFileSync('git', ['init', '--bare', '-q', '-b', 'main', bare]);
  fs.mkdirSync(work, { recursive: true });
  git(work, ['init', '-q', '-b', 'main']);
  git(work, ['config', 'user.email', 'tag-test@example.com']);
  git(work, ['config', 'user.name', 'Tag Test']);
  fs.writeFileSync(path.join(work, 'package.json'), JSON.stringify({ name: 'tag-fixture', version }));
  fs.writeFileSync(path.join(work, 'README.md'), 'initial\n');
  git(work, ['add', '.']);
  git(work, ['commit', '-qm', 'commit A']);
  const shaA = git(work, ['rev-parse', 'HEAD']);
  git(work, ['remote', 'add', 'origin', bare]);
  git(work, ['push', '-q', 'origin', 'main']);
  git(work, ['checkout', '-qb', 'feat']);
  fs.writeFileSync(path.join(work, 'FEATURE.txt'), 'unmerged work\n');
  git(work, ['add', 'FEATURE.txt']);
  git(work, ['commit', '-qm', 'commit B unmerged']);
  const shaB = git(work, ['rev-parse', 'HEAD']);
  git(work, ['push', '-q', 'origin', 'feat']);
  return { root, work, shaA, shaB };
}

describe('Release tag and build commit equality with real git repositories (no mocks)', () => {
  it('annotated tag peel commit must equal checked-out build commit (annotated tag object SHA is not confused with commit SHA)', () => {
    const f = setupGitRepo('0.3.0');
    git(f.work, ['tag', '-a', 'v0.3.0', f.shaA, '-m', 'release v0.3.0']);
    const tagObjectSha = git(f.work, ['rev-parse', 'refs/tags/v0.3.0']);
    expect(tagObjectSha).not.toBe(f.shaA); // annotated tag object differs from commit SHA
    git(f.work, ['push', '-q', 'origin', 'refs/tags/v0.3.0']);
    git(f.work, ['checkout', '-q', f.shaA]);

    const res = verifyReleaseTagInDir(f.work, { tag: 'v0.3.0', expectedCommitSha: f.shaA, eventName: 'push', allowUnmergedDraft: false });
    expect(res).toMatchObject({ tag: 'v0.3.0', version: '0.3.0', commitSha: f.shaA, tagExists: true, draftWithoutTag: false });

    // Checkout/tag equal, but caller tries to pass a different expected build commit -> rejected.
    expect(() => verifyReleaseTagInDir(f.work, { tag: 'v0.3.0', expectedCommitSha: f.shaB, eventName: 'push' })).toThrowError(/does not equal expected build commit/);

    // Tag on commit A while HEAD is commit B -> tag vs build mismatch rejected even for draft-only dispatch.
    git(f.work, ['checkout', '-q', f.shaB]);
    expect(() => verifyReleaseTagInDir(f.work, { tag: 'v0.3.0', expectedCommitSha: f.shaB, eventName: 'workflow_dispatch', allowUnmergedDraft: true }))
      .toThrowError(/points to commit .* build commit is /);
  });

  it('Draft-only workflow_dispatch works WITHOUT an existing tag on origin and targets exact built commit; public release refuses', () => {
    const f = setupGitRepo('0.3.0');
    git(f.work, ['checkout', '-q', 'main']);
    fs.writeFileSync(path.join(f.work, 'package.json'), JSON.stringify({ name: 'tag-fixture', version: '0.3.1' }));
    git(f.work, ['add', 'package.json']);
    git(f.work, ['commit', '-qm', 'bump version to 0.3.1 unmerged']);
    const shaC = git(f.work, ['rev-parse', 'HEAD']);
    git(f.work, ['push', '-q', 'origin', 'HEAD:refs/heads/feat-no-tag']);

    // Tag v0.3.1 intentionally does NOT exist locally or on origin.
    expect(() => git(f.work, ['ls-remote', '--exit-code', '--tags', 'origin', 'refs/tags/v0.3.1'])).toThrow();

    const res = verifyReleaseTagInDir(f.work, { tag: 'v0.3.1', expectedCommitSha: shaC, eventName: 'workflow_dispatch', allowUnmergedDraft: true, publishPublic: false });
    expect(res).toMatchObject({ tag: 'v0.3.1', version: '0.3.1', commitSha: shaC, tagExists: false, draftWithoutTag: true });

    // Same missing tag refused for non-draft release or publish_public=true.
    expect(() => verifyReleaseTagInDir(f.work, { tag: 'v0.3.1', expectedCommitSha: shaC, eventName: 'workflow_dispatch', allowUnmergedDraft: false, publishPublic: false }))
      .toThrowError(/does not exist on origin or locally/);
    expect(() => verifyReleaseTagInDir(f.work, { tag: 'v0.3.1', expectedCommitSha: shaC, eventName: 'workflow_dispatch', allowUnmergedDraft: true, publishPublic: true }))
      .toThrowError(/does not exist on origin or locally/);
    expect(() => verifyReleaseTagInDir(f.work, { tag: 'v0.3.1', expectedCommitSha: shaC, eventName: 'push', allowUnmergedDraft: false }))
      .toThrowError(/does not exist on origin or locally/);

    // Draft without tag still refuses if HEAD moved away from the expected build commit.
    expect(git(f.work, ['rev-parse', 'HEAD'])).toBe(shaC);
    expect(() => verifyReleaseTagInDir(f.work, { tag: 'v0.3.1', expectedCommitSha: f.shaB, eventName: 'workflow_dispatch', allowUnmergedDraft: true }))
      .toThrowError(/does not equal expected build commit/);
  });

  it('non-draft public release requires tag commit on origin/main; Draft with existing tag still requires tag==build commit', () => {
    const f = setupGitRepo('0.3.0');
    // Tag pointing at unmerged commit B (not in origin/main).
    git(f.work, ['tag', '-a', 'v0.3.0', f.shaB, '-m', 'unmerged tag']);
    git(f.work, ['push', '-q', 'origin', 'refs/tags/v0.3.0']);

    expect(() => verifyReleaseTagInDir(f.work, { tag: 'v0.3.0', expectedCommitSha: f.shaB, eventName: 'push', allowUnmergedDraft: false }))
      .toThrowError(/not merged into origin\/main/);
    expect(() => verifyReleaseTagInDir(f.work, { tag: 'v0.3.0', expectedCommitSha: f.shaB, eventName: 'workflow_dispatch', allowUnmergedDraft: false, publishPublic: true }))
      .toThrowError(/not merged into origin\/main/);

    // Manual Draft-only on exact tag commit B is allowed and tag exists (no drift).
    const draftOk = verifyReleaseTagInDir(f.work, { tag: 'v0.3.0', expectedCommitSha: f.shaB, eventName: 'workflow_dispatch', allowUnmergedDraft: true, publishPublic: false });
    expect(draftOk).toMatchObject({ tagExists: true, draftWithoutTag: false, commitSha: f.shaB });

    // Remote tag pointing somewhere else while checkout is main A is rejected even if ancestry of A is on main.
    git(f.work, ['tag', '-f', 'v0.3.0', f.shaA]);
    git(f.work, ['push', '-q', 'origin', 'refs/tags/v0.3.0', '--force']); // only disposable local test bare repo
    git(f.work, ['checkout', '-q', f.shaA]);
    const res = verifyReleaseTagInDir(f.work, { tag: 'v0.3.0', expectedCommitSha: f.shaA, eventName: 'workflow_dispatch', allowUnmergedDraft: false, publishPublic: true });
    expect(res.commitSha).toBe(f.shaA);
  });

  it('pure policy enforces all boundary combinations cleanly', () => {
    const base = {
      tag: 'v0.3.0', pkgVersion: '0.3.0',
      buildSha: 'a'.repeat(40), headSha: 'a'.repeat(40),
      tagCommitSha: 'a'.repeat(40), remoteTagCommitSha: 'a'.repeat(40), tagExistsOnRemote: true,
      isPushTagEvent: true, allowUnmergedDraft: false, publishPublic: false, tagIsOnMain: true,
    };
    expect(evaluateReleaseCommitPolicy(base).commitSha).toBe('a'.repeat(40));
    expect(() => evaluateReleaseCommitPolicy({ ...base, tagCommitSha: 'b'.repeat(40), remoteTagCommitSha: 'b'.repeat(40) })).toThrowError(/points to commit/);
    expect(() => evaluateReleaseCommitPolicy({ ...base, tagCommitSha: 'b'.repeat(40) })).toThrowError(/disagrees with origin tag/);
    expect(() => evaluateReleaseCommitPolicy({ ...base, buildSha: 'short' })).toThrowError(/40-char git SHAs/);
    expect(() => evaluateReleaseCommitPolicy({ ...base, tagExistsOnRemote: false, tagCommitSha: null, remoteTagCommitSha: null, isPushTagEvent: true, allowUnmergedDraft: true })).toThrowError(/does not exist/);
  });
});
