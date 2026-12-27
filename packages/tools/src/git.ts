import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { AppError } from '@kimi-bot/protocol';
import { minimalChildEnv } from '@kimi-bot/kimi-adapter';
import { canonicalExisting, safeSlug } from './paths.js';

const execFileAsync = promisify(execFile);

export interface GitExecResult {
  stdout: string;
  stderr: string;
  code: number;
}

export async function runGit(cwd: string, args: string[], timeoutMs = 30000): Promise<GitExecResult> {
  try {
    const res = await execFileAsync('git', args, {
      cwd: canonicalExisting(cwd),
      encoding: 'utf8',
      timeout: timeoutMs,
      maxBuffer: 16 * 1024 * 1024,
      env: { ...minimalChildEnv(), GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat', PAGER: 'cat' },
    });
    return { stdout: String(res.stdout), stderr: String(res.stderr), code: 0 };
  } catch (err) {
    const e = err as { code?: number; stdout?: string; stderr?: string; message?: string };
    throw new AppError('GIT_ERROR', (e.stderr || e.message || 'git command failed').trim().slice(0, 1000), { code: e.code, args });
  }
}

export interface RepoInspection {
  canonicalPath: string;
  isGit: boolean;
  branch: string | null;
  baseCommit: string | null;
  remoteUrl: string | null;
  defaultRef: string | null;
  dirty: boolean;
  statusSummary: string;
  changedFiles: string[];
}

export async function inspectGitRepo(dir: string): Promise<RepoInspection> {
  const canonicalPath = canonicalExisting(dir);
  try {
    const inside = await runGit(canonicalPath, ['rev-parse', '--is-inside-work-tree']);
    if (!inside.stdout.trim().startsWith('true')) {
      return { canonicalPath, isGit: false, branch: null, baseCommit: null, remoteUrl: null, defaultRef: null, dirty: false, statusSummary: 'Not a git repository', changedFiles: [] };
    }
  } catch {
    return { canonicalPath, isGit: false, branch: null, baseCommit: null, remoteUrl: null, defaultRef: null, dirty: false, statusSummary: 'Not a git repository', changedFiles: [] };
  }

  const branchRes = await runGit(canonicalPath, ['symbolic-ref', '--short', 'HEAD']).catch(() => runGit(canonicalPath, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => ({ stdout: '', stderr: '', code: 1 })));
  const branch = branchRes.stdout.trim() || null;
  let baseCommit: string | null = null;
  try {
    baseCommit = (await runGit(canonicalPath, ['rev-parse', 'HEAD'])).stdout.trim() || null;
  } catch {
    baseCommit = null;
  }
  let remoteUrl: string | null = null;
  try {
    remoteUrl = (await runGit(canonicalPath, ['remote', 'get-url', 'origin'])).stdout.trim() || null;
  } catch {
    remoteUrl = null;
  }
  let defaultRef: string | null = null;
  try {
    defaultRef = (await runGit(canonicalPath, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])).stdout.trim() || null;
  } catch {
    defaultRef = branch;
  }
  const status = (await runGit(canonicalPath, ['status', '--porcelain'])).stdout;
  const lines = status.split('\n').filter(Boolean);
  const changedFiles = lines.map((l) => l.slice(3).trim());
  return {
    canonicalPath,
    isGit: true,
    branch,
    baseCommit,
    remoteUrl,
    defaultRef,
    dirty: lines.length > 0,
    statusSummary: `${lines.length} changed file(s) on branch ${branch ?? 'unknown'}`,
    changedFiles: changedFiles.slice(0, 200),
  };
}

export async function getRepoDiff(cwd: string, baseRef?: string): Promise<{ diff: string; truncated: boolean; untracked: string[] }> {
  const canonical = canonicalExisting(cwd);
  const args = baseRef ? ['diff', `${baseRef}...HEAD`] : ['diff', 'HEAD'];
  let diff = '';
  try {
    diff = (await runGit(canonical, args)).stdout;
  } catch {
    diff = (await runGit(canonical, ['diff'])).stdout;
  }
  const staged = (await runGit(canonical, ['diff', '--cached'])).stdout;
  if (!baseRef && staged && !diff.includes(staged.slice(0, 200))) diff = `${diff}\n${staged}`;
  const untracked = (await runGit(canonical, ['ls-files', '--others', '--exclude-standard'])).stdout.split('\n').filter(Boolean).slice(0, 100);
  const limit = 400_000;
  return { diff: diff.slice(0, limit), truncated: diff.length > limit, untracked };
}

export async function listBranches(cwd: string): Promise<string[]> {
  const out = (await runGit(canonicalExisting(cwd), ['branch', '--format=%(refname:short)'])).stdout;
  return out.split('\n').map((s) => s.trim()).filter(Boolean);
}

export async function createGitWorktree(repoPath: string, worktreesRoot: string, branch: string, baseRef?: string): Promise<{ path: string; branch: string; baseCommit: string }> {
  const repo = canonicalExisting(repoPath);
  await runGit(repo, ['check-ref-format', '--branch', branch]);
  const fsCheck = await runGit(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).catch(() => ({ stdout: '', code: 1 }));
  const baseCandidate = baseRef ?? 'HEAD';
  const baseCheck = await runGit(repo, ['rev-parse', '--verify', '--quiet', `${baseCandidate}^{commit}`]).catch(() => ({ stdout: '', code: 1 }));
  const dir = path.join(worktreesRoot, safeSlug(path.basename(repo)), `${safeSlug(branch, 32)}-${Date.now().toString(36).slice(-4)}`);
  fs.mkdirSync(path.dirname(dir), { recursive: true, mode: 0o700 });
  if (fsCheck.code === 0) {
    await runGit(repo, ['worktree', 'add', dir, branch]);
  } else {
    if (baseCheck.code !== 0 || !baseCheck.stdout.trim()) {
      throw new AppError('REPO_NO_COMMITS', 'Base reference has no commit yet; create an initial commit in the repository before creating a worktree');
    }
    await runGit(repo, ['worktree', 'add', '-b', branch, dir, baseCheck.stdout.trim()]);
  }
  const baseCommit = (await runGit(dir, ['rev-parse', 'HEAD'])).stdout.trim();
  return { path: dir, branch, baseCommit };
}

export async function removeGitWorktree(repoPath: string, wtPath: string, forceDirty: boolean): Promise<void> {
  const repo = canonicalExisting(repoPath);
  const canonicalWt = canonicalExisting(wtPath);
  if (!forceDirty) {
    const status = (await runGit(canonicalWt, ['status', '--porcelain'])).stdout.trim();
    if (status) throw new AppError('WORKTREE_DIRTY', 'Worktree has uncommitted changes; review or explicitly confirm discard cleanup');
  }
  await runGit(repo, forceDirty ? ['worktree', 'remove', '--force', canonicalWt] : ['worktree', 'remove', canonicalWt]);
  await runGit(repo, ['worktree', 'prune']);
}

export async function commitInDir(cwd: string, message: string, includeAllTracked: boolean): Promise<{ commit: string; summary: string }> {
  const canonical = canonicalExisting(cwd);
  if (includeAllTracked) await runGit(canonical, ['add', '-u']);
  await runGit(canonical, ['commit', '-m', message]);
  const sha = (await runGit(canonical, ['rev-parse', 'HEAD'])).stdout.trim();
  const summary = (await runGit(canonical, ['log', '-1', '--stat', '--oneline'])).stdout.trim().slice(0, 4000);
  return { commit: sha, summary };
}

export async function listRegisteredWorktreePaths(repoPath: string): Promise<string[]> {
  const out = (await runGit(repoPath, ['worktree', 'list', '--porcelain'])).stdout;
  const paths: string[] = [];
  for (const line of out.split('\n')) {
    if (line.startsWith('worktree ')) {
      const p = line.slice('worktree '.length).trim();
      if (fs.existsSync(p)) paths.push(canonicalExisting(p));
    }
  }
  return paths;
}

export async function pushAndCreateDraftPr(cwd: string, title: string, body: string, base?: string, defaultBranch?: string): Promise<{ prUrl: string; branch: string }> {
  const canonical = canonicalExisting(cwd);
  const branch = (await runGit(canonical, ['rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim();
  const protectedBranches = new Set(['main', 'master', ...(defaultBranch ? [defaultBranch] : [])]);
  if (!branch || branch === 'HEAD' || protectedBranches.has(branch)) {
    throw new AppError('UNSAFE_PR_BRANCH', `Refusing to push directly from default/detached branch '${branch || 'HEAD'}' without a feature branch`);
  }
  await runGit(canonical, ['push', '-u', 'origin', branch], 90000);
  const args = ['pr', 'create', '--draft', '--title', title, '--body', body];
  if (base) args.push('--base', base);
  try {
    const { stdout } = await new Promise<{ stdout: string }>((resolve, reject) => {
      execFile('gh', args, { cwd: canonical, env: minimalChildEnv(), timeout: 60000, encoding: 'utf8' }, (err, stdout) => {
        if (err) reject(err);
        else resolve({ stdout: String(stdout) });
      });
    });
    const prUrl = stdout.trim().split('\n').find((l) => l.startsWith('https://')) ?? stdout.trim();
    return { prUrl, branch };
  } catch (err) {
    throw new AppError('PR_CREATE_FAILED', `gh pr create failed: ${(err as Error).message.slice(0, 500)}`);
  }
}
