import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SEMVER_TAG_RE = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?$/;
const SHA40_RE = /^[0-9a-f]{40}$/i;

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

/**
 * Pure policy guaranteeing the built commit equals the release tag commit.
 * Draft-only workflow_dispatch without an existing tag targets the exact built commit (`buildSha`).
 */
export function evaluateReleaseCommitPolicy(opts) {
  const { tag, pkgVersion, buildSha, headSha, tagCommitSha, remoteTagCommitSha, tagExistsOnRemote, isPushTagEvent, allowUnmergedDraft, publishPublic, tagIsOnMain } = opts;
  const info = validateReleaseTag(tag, pkgVersion);
  if (!SHA40_RE.test(String(buildSha)) || !SHA40_RE.test(String(headSha))) {
    throw new Error(`Build commit and HEAD must be 40-char git SHAs (build=${buildSha}, head=${headSha}).`);
  }
  if (buildSha !== headSha) {
    throw new Error(`Checked-out HEAD (${headSha}) does not equal expected build commit (${buildSha}). Refusing release.`);
  }
  if (tagCommitSha && remoteTagCommitSha && tagCommitSha !== remoteTagCommitSha) {
    throw new Error(`Local tag ${tag} (${tagCommitSha}) disagrees with origin tag (${remoteTagCommitSha}). Refusing release.`);
  }

  const tagExists = Boolean(tagCommitSha || remoteTagCommitSha || tagExistsOnRemote);
  const draftOnly = Boolean(allowUnmergedDraft && !publishPublic && !isPushTagEvent);

  if (tagExists) {
    const resolvedTagCommit = remoteTagCommitSha || tagCommitSha;
    if (resolvedTagCommit && resolvedTagCommit !== buildSha) {
      throw new Error(`Release tag ${tag} points to commit ${resolvedTagCommit}, but build commit is ${buildSha}. Build commit must equal tag commit.`);
    }
    if (!draftOnly && !tagIsOnMain) {
      throw new Error(`Release tag ${tag} commit ${resolvedTagCommit} is not merged into origin/main (required for non-draft releases).`);
    }
    return { tag: info.tag, version: info.version, commitSha: buildSha, prerelease: info.prerelease, tagExists: true, draftWithoutTag: false };
  }

  // Tag does not exist on origin or locally.
  if (draftOnly) {
    return { tag: info.tag, version: info.version, commitSha: buildSha, prerelease: info.prerelease, tagExists: false, draftWithoutTag: true };
  }
  throw new Error(`Release tag ${tag} does not exist on origin or locally. Non-draft release requires an existing tag on the exact built commit ${buildSha}.`);
}

function gitRun(root, args, allowFail = false) {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'] });
  if (r.error || (r.status !== 0 && !allowFail)) {
    throw new Error(`git ${args.join(' ')} failed: ${String(r.stderr || r.error?.message || '').trim().slice(0, 240)}`);
  }
  return { status: r.status, out: (r.stdout || '').trim() };
}

export function verifyReleaseTagInDir(root, options = {}) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const eventName = options.eventName || process.env.GITHUB_EVENT_NAME || 'workflow_dispatch';
  let tag = options.tag || process.argv[2] || process.env.RELEASE_TAG || '';
  if (!tag && eventName === 'push') tag = (process.env.GITHUB_REF_NAME || '').replace(/^refs\/tags\//, '');
  validateReleaseTag(tag, pkg.version);

  const skipGit = options.skipGit ?? (process.env.SKIP_GIT_ANCESTRY_CHECK === '1');
  const allowUnmergedDraft = options.allowUnmergedDraft ?? (process.env.ALLOW_UNMERGED_DRAFT === '1');
  const publishPublic = options.publishPublic ?? (process.env.PUBLISH_PUBLIC === '1');
  const headSha = gitRun(root, ['rev-parse', 'HEAD']).out.toLowerCase();
  const buildSha = String(options.expectedCommitSha || process.env.EXPECTED_COMMIT_SHA || process.env.GITHUB_SHA || headSha).trim().toLowerCase();

  if (skipGit) {
    const res = evaluateReleaseCommitPolicy({
      tag, pkgVersion: pkg.version, buildSha, headSha,
      tagCommitSha: headSha, remoteTagCommitSha: null, tagExistsOnRemote: true,
      isPushTagEvent: eventName === 'push', allowUnmergedDraft, publishPublic, tagIsOnMain: true,
    });
    return res;
  }

  gitRun(root, ['fetch', '--quiet', 'origin', 'main'], true);

  // Query remote tag refs; failure to contact origin must fail closed rather than looking like "tag absent".
  const ls = gitRun(root, ['ls-remote', '--tags', 'origin', `refs/tags/${tag}`, `refs/tags/${tag}^{}`]);
  let remoteTagCommitSha = null;
  let tagExistsOnRemote = false;
  for (const line of ls.out.split('\n')) {
    const m = line.match(/^([0-9a-f]{40})\s+(\S+)$/i);
    if (!m) continue;
    if (m[2] === `refs/tags/${tag}^{}`) {
      remoteTagCommitSha = m[1].toLowerCase();
      tagExistsOnRemote = true;
    } else if (m[2] === `refs/tags/${tag}` && !remoteTagCommitSha) {
      remoteTagCommitSha = m[1].toLowerCase();
      tagExistsOnRemote = true;
    }
  }

  const localTag = gitRun(root, ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}^{commit}`], true);
  const tagCommitSha = localTag.status === 0 && localTag.out ? localTag.out.toLowerCase() : null;

  const tagShaForAncestry = remoteTagCommitSha || tagCommitSha;
  if (tagShaForAncestry && localTag.status !== 0) {
    gitRun(root, ['fetch', '--quiet', 'origin', `refs/tags/${tag}`], true);
  }
  const tagIsOnMain = tagShaForAncestry
    ? gitRun(root, ['merge-base', '--is-ancestor', tagShaForAncestry, 'origin/main'], true).status === 0
    : false;

  return evaluateReleaseCommitPolicy({
    tag,
    pkgVersion: pkg.version,
    buildSha,
    headSha,
    tagCommitSha,
    remoteTagCommitSha,
    tagExistsOnRemote,
    isPushTagEvent: eventName === 'push',
    allowUnmergedDraft,
    publishPublic,
    tagIsOnMain,
  });
}

function run() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const info = verifyReleaseTagInDir(root, {
    tag: process.argv[2] || process.env.RELEASE_TAG || '',
  });
  if (info.draftWithoutTag) {
    console.log(`Draft-only release allowed without existing tag ${info.tag}: target commit ${info.commitSha} (package.json version ${info.version}, prerelease=${info.prerelease}).`);
  } else {
    console.log(`Tag ${info.tag} verified on exact built commit ${info.commitSha} (package.json version ${info.version}, prerelease=${info.prerelease}, ancestryOk).`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run();
}
