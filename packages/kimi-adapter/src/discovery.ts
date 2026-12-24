import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const OFFICIAL_INSTALL_COMMAND = 'curl -fsSL https://code.kimi.ai/kimi-code/install.sh | bash';
export const OFFICIAL_DOCS_URL = 'https://moonshotai.github.io/kimi-code/en/guides/getting-started';

export interface BinaryCandidateResult {
  path: string;
  realPath: string;
  version: string | null;
  versionMajor: number | null;
  arch: string | null;
  compatible: boolean;
  error: string | null;
}

const SECRET_ENV_PATTERN = /(_KEY|_TOKEN|_SECRET|_PASSWORD|API_KEY|AUTHORIZATION|COOKIE)$/i;
const ALLOWED_SECRETISH = new Set<string>(['SSH_AUTH_SOCK']);

export function minimalChildEnv(extra: Record<string, string> = {}): Record<string, string> {
  const home = os.homedir();
  const defaultPath = [
    `${home}/.kimi-code/bin`,
    `${home}/.local/bin`,
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
    '/usr/sbin',
    '/sbin',
  ].join(':');
  const base: Record<string, string> = {
    HOME: home,
    USER: process.env.USER || os.userInfo().username,
    LOGNAME: process.env.LOGNAME || process.env.USER || '',
    SHELL: process.env.SHELL || '/bin/zsh',
    PATH: defaultPath,
    LANG: 'en_US.UTF-8',
    LC_ALL: 'en_US.UTF-8',
    TERM: 'xterm-256color',
    TMPDIR: os.tmpdir(),
  };
  for (const key of ['SSH_AUTH_SOCK', 'KIMI_CODE_HOME']) {
    if (process.env[key]) base[key] = process.env[key]!;
  }
  const merged = { ...base, ...extra };
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(merged)) {
    if (typeof v !== 'string') continue;
    if (SECRET_ENV_PATTERN.test(k) && !ALLOWED_SECRETISH.has(k)) continue;
    clean[k] = v;
  }
  return clean;
}

export function parseSemverMajor(version: string | null | undefined): number | null {
  if (!version) return null;
  const m = version.trim().replace(/^v/, '').match(/^(\d+)\.(\d+)\.(\d+)/);
  return m ? Number(m[1]) : null;
}

export function inspectKimiBinary(candidate: string): BinaryCandidateResult {
  let realPath = candidate;
  try {
    realPath = fs.realpathSync(candidate);
    const st = fs.statSync(realPath);
    if (!st.isFile()) {
      return { path: candidate, realPath, version: null, versionMajor: null, arch: null, compatible: false, error: 'Not a regular file' };
    }
    fs.accessSync(realPath, fs.constants.X_OK);
  } catch (err) {
    return {
      path: candidate,
      realPath,
      version: null,
      versionMajor: null,
      arch: null,
      compatible: false,
      error: `Binary not found or not executable: ${(err as Error).message}`,
    };
  }

  const res = spawnSync(realPath, ['--version'], {
    encoding: 'utf8',
    timeout: 8000,
    env: minimalChildEnv(),
    shell: false,
  });
  if (res.error || res.status !== 0) {
    return {
      path: candidate,
      realPath,
      version: null,
      versionMajor: null,
      arch: null,
      compatible: false,
      error: res.error ? res.error.message : `--version exited with ${res.status}: ${(res.stderr || '').slice(0, 200)}`,
    };
  }
  const version = (res.stdout || '').trim().split(/\s+/)[0] || null;
  const versionMajor = parseSemverMajor(version);

  let arch: string | null = null;
  try {
    const f = spawnSync('/usr/bin/file', ['-b', realPath], { encoding: 'utf8', timeout: 3000 });
    if (f.status === 0) arch = (f.stdout || '').trim().slice(0, 120);
  } catch {
    // best-effort architecture label
  }

  const compatible = versionMajor !== null && versionMajor >= 2;
  return {
    path: candidate,
    realPath,
    version,
    versionMajor,
    arch,
    compatible,
    error: compatible ? null : `Expected Kimi Code CLI 2.x or newer, got ${version ?? 'unknown'}`,
  };
}

export function discoverKimiCandidates(overridePath?: string | null): string[] {
  const home = os.homedir();
  const list: Array<{ p: string; priority: number }> = [];
  if (overridePath && overridePath.trim()) {
    return [overridePath.trim()];
  }
  if (process.env.KIMI_BOT_KIMI_PATH) list.push({ p: process.env.KIMI_BOT_KIMI_PATH, priority: 0 });
  list.push(
    { p: `${home}/.kimi-code/bin/kimi`, priority: 1 },
    { p: `${home}/.local/bin/kimi`, priority: 2 },
    { p: '/opt/homebrew/bin/kimi', priority: 3 },
    { p: '/usr/local/bin/kimi', priority: 4 },
    { p: '/usr/bin/kimi', priority: 5 },
  );
  const envPath = process.env.PATH || '';
  for (const dir of envPath.split(':')) {
    if (dir && path.isAbsolute(dir)) list.push({ p: path.join(dir, 'kimi'), priority: 6 });
  }
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const item of list.sort((a, b) => a.priority - b.priority)) {
    if (!seen.has(item.p)) {
      seen.add(item.p);
      unique.push(item.p);
    }
  }
  return unique;
}

export interface DiscoveryOutcome {
  selected: BinaryCandidateResult | null;
  rejected: BinaryCandidateResult[];
}

export function discoverKimiBinary(overridePath?: string | null): DiscoveryOutcome {
  const candidates = discoverKimiCandidates(overridePath);
  const rejected: BinaryCandidateResult[] = [];
  for (const c of candidates) {
    const inspected = inspectKimiBinary(c);
    if (inspected.compatible) return { selected: inspected, rejected };
    rejected.push(inspected);
  }
  return { selected: null, rejected };
}
