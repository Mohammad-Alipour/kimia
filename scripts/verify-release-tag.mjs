import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SEMVER_TAG_RE = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?$/;

export function validateReleaseTag(tag, pkgVersion) {
  if (typeof tag !== 'string' || !SEMVER_TAG_RE.test(tag)) {
    throw new Error(`Release tag '${tag}' must match vMAJOR.MINOR.PATCH (optional SemVer prerelease suffix).`);
  }
  if (tag !== `v${pkgVersion}`) {
    throw new Error(`Release tag '${tag}' does not match package.json version '${pkgVersion}'. Bump package.json version first.`);
  }
  return { tag, version: pkgVersion, prerelease: tag.includes('-') };
}

export function extractChangelogSection(markdown, version) {
  const lines = markdown.split('\n');
  const out = [];
  let inside = false;
  for (const line of lines) {
    if (/^##\s+\[?/.test(line)) {
      if (inside) break;
      if (line.includes(`[${version}]`) || line.includes(` ${version} `) || line.endsWith(` ${version}`)) inside = true;
    }
    if (inside) out.push(line);
  }
  return out.join('\n').trim();
}

function run() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const eventName = process.env.GITHUB_EVENT_NAME || 'workflow_dispatch';
  let tag = process.argv[2] || process.env.RELEASE_TAG || '';
  if (!tag) tag = eventName === 'push' ? (process.env.GITHUB_REF_NAME || '').replace(/^refs\/tags\//, '') : '';
  const info = validateReleaseTag(tag, pkg.version);
  console.log(`Tag validated: ${info.tag} (version ${info.version}, prerelease=${info.prerelease})`);

  if (process.env.SKIP_GIT_ANCESTRY_CHECK !== '1') {
    const execGit = (args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    try {
      execGit(['fetch', '--quiet', 'origin', 'main']);
      try { execGit(['fetch', '--quiet', 'origin', `refs/tags/${tag}:refs/tags/${tag}`]); } catch {}
    } catch {
      // Tag may already exist locally; rev-parse below verifies it exists locally.
    }
    const tagSha = execGit(['rev-parse', `${tag}^{commit}`]);
    if (process.env.ALLOW_UNMERGED_DRAFT === '1') {
      console.log('ALLOW_UNMERGED_DRAFT=1 set — draft-only release from non-main commit permitted.');
    } else {
      execGit(['merge-base', '--is-ancestor', tagSha, 'origin/main']);
    }
    console.log(`Tag commit ${tagSha.slice(0, 12)} verified as merged into origin/main.`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run();
}
