import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AppSettingsSchema,
  IPC_CONTRACT,
  KIMIA_LATEST_RELEASE_URL,
  evaluateInstallGuard,
  friendlyUpdateError,
  isAllowedLoopbackFeedUrl,
  isTrustedReleasePageUrl,
  resolveEffectiveIconMode,
  sanitizeReleaseNotes,
} from '@kimi-bot/protocol';
import { validateReleaseTag } from '../../scripts/verify-release-tag.mjs';
import { buildReleaseNotes } from '../../scripts/build-release-notes.mjs';
import { renderCask } from '../../scripts/update-homebrew-cask.mjs';
import { recordRelease, trackRelease } from '../../apps/desktop/src/main/whats-new.js';

describe('Post-update release notes', () => {
  function fixture() {
    const values = new Map<string, unknown>();
    return {
      getKv: <T>(key: string, fallback: T) => (values.get(key) ?? fallback) as T,
      setKv: (key: string, value: unknown) => { values.set(key, value); },
    };
  }

  it('shows only upgrades, retaining a pending release until dismissal', () => {
    const store = fixture();
    expect(trackRelease(store, '0.5.0', null)).toBe(false);
    expect(trackRelease(store, '0.6.0-beta.1', null)).toBe(true);
    expect(trackRelease(store, '0.6.0-beta.1', null)).toBe(true);
    recordRelease(store, '0.6.0-beta.1', false);
    expect(trackRelease(store, '0.6.0-beta.1', null)).toBe(false);
    expect(trackRelease(store, '0.6.0', null)).toBe(true);
    expect(trackRelease(store, '0.5.0', null)).toBe(false);
  });

  it('accepts a matching guided install on a legacy profile and ignores a late duplicate', () => {
    const store = fixture();
    const result = { version: '0.6.0', status: 'success', code: 'INSTALLED' } as const;
    expect(trackRelease(store, '0.6.0', result)).toBe(true);
    recordRelease(store, '0.6.0', false);
    expect(trackRelease(store, '0.6.0', result)).toBe(false);
    expect(trackRelease(fixture(), '0.5.0', result)).toBe(false);
  });

  it('suppresses failed installs and requires a version-only dismissal payload', () => {
    const store = fixture();
    trackRelease(store, '0.5.0', null);
    expect(trackRelease(store, '0.6.0', { version: '0.6.0', status: 'rollback_blocked', code: 'SCHEMA_NEWER' })).toBe(false);
    const request = IPC_CONTRACT.updatesDismissWhatsNew.req;
    expect(request.safeParse({ version: '0.6.0' }).success).toBe(true);
    expect(request.safeParse({}).success).toBe(false);
    expect(request.safeParse({ version: '0.6.0', pending: true }).success).toBe(false);
  });
});

describe('Kimia rebrand, App Icon and Auto Update pure policy', () => {
  it('Homebrew Cask template emits brew style-clean stanza order and aligned sha256 block', () => {
    const arm = '36fd0c16f684296476a24dc0e11e3864709630889c0467507e0354fda89d093a';
    const x64 = '432807239ac7409bdb3fc0a56bf85029cdb8069204b6eaee8859961bf6d1c614';
    const ruby = renderCask({ version: 'v0.3.1', arm64Sha: arm, x64Sha: x64 });
    const expectedHeader = [
      'cask "kimia" do',
      '  arch arm: "arm64", intel: "x64"',
      '',
      '  version "0.3.1"',
      `  sha256 arm:   "${arm}",`,
      `         intel: "${x64}"`,
      '',
      '  url "https://github.com/Mohammad-Alipour/kimia/releases/download/v#{version}/Kimia-#{version}-#{arch}.dmg"',
      '',
    ].join('\n');
    expect(ruby.startsWith(expectedHeader)).toBe(true);
    expect(ruby).toContain('Never disable Gatekeeper');
    expect(ruby).not.toContain('spctl --master-disable');
    expect(ruby).not.toContain('sudo ');
  });

  it('AppIcon defaults to dark independently of UI theme and never accepts arbitrary file paths or non-enums', () => {
    const def = AppSettingsSchema.parse({});
    expect(def.appIcon).toBe('dark');
    expect(def.theme).toBe('dark');
    expect(def.autoCheckUpdates).toBe(true);
    expect(def.autoDownloadUpdates).toBe(false);
    expect(def.betaUpdates).toBe(false);

    const withLightIconDarkUi = AppSettingsSchema.parse({ ...def, theme: 'dark', appIcon: 'light' });
    expect(withLightIconDarkUi.appIcon).toBe('light');
    expect(withLightIconDarkUi.theme).toBe('dark');

    for (const bad of ['/etc/passwd', '../../evil.icns', 'https://example.com/icon.png', 'DARK', 42]) {
      expect(() => AppSettingsSchema.parse({ appIcon: bad })).toThrow();
      expect(IPC_CONTRACT.appIconSet.req.safeParse({ mode: bad }).success).toBe(false);
    }
    expect(IPC_CONTRACT.appIconSet.req.safeParse({ mode: 'system' }).success).toBe(true);
  });

  it('resolves System icon from OS appearance only and keeps Dark/Light explicit', () => {
    expect(resolveEffectiveIconMode('dark', false)).toBe('dark');
    expect(resolveEffectiveIconMode('dark', true)).toBe('dark');
    expect(resolveEffectiveIconMode('light', true)).toBe('light');
    expect(resolveEffectiveIconMode('system', true)).toBe('dark');
    expect(resolveEffectiveIconMode('system', false)).toBe('light');
  });

  it('feed URL override accepts only credential-free loopback HTTP and release links stay on official repo HTTPS', () => {
    expect(isAllowedLoopbackFeedUrl('http://127.0.0.1:54321/feed')).toBe(true);
    expect(isAllowedLoopbackFeedUrl('http://localhost:8080')).toBe(true);
    for (const bad of [
      'https://127.0.0.1/feed',
      'http://example.com/feed',
      'http://127.0.0.1@evil.com/feed',
      'http://user:pass@127.0.0.1:8080/feed',
      'https://github.com/Mohammad-Alipour/kimia/releases',
      'file:///tmp/feed',
      'not a url',
    ]) {
      expect(isAllowedLoopbackFeedUrl(bad)).toBe(false);
    }
    expect(isTrustedReleasePageUrl('https://github.com/Mohammad-Alipour/kimia/releases/tag/v0.2.0')).toBe(true);
    expect(isTrustedReleasePageUrl('https://github.com/other/repo/releases')).toBe(false);
    expect(isTrustedReleasePageUrl('http://github.com/Mohammad-Alipour/kimia/releases')).toBe(false);
    expect(KIMIA_LATEST_RELEASE_URL).toBe('https://github.com/Mohammad-Alipour/kimia/releases/latest');
  });

  it('release notes are stripped of scripts/HTML/control chars and capped without executing anything', () => {
    const notes = sanitizeReleaseNotes('<script>fetch("https://evil")</script><h2>Title</h2><p>Fix &amp; polish</p>\u0000' + 'x'.repeat(7000));
    expect(notes).not.toContain('<script');
    expect(notes).not.toContain('<h2>');
    expect(notes).not.toContain('fetch(');
    expect(notes).toContain('Title');
    expect(notes).toContain('Fix & polish');
    expect(notes.length).toBeLessThanOrEqual(6010);
    const arr = sanitizeReleaseNotes([{ version: '0.2.1', note: 'New icon' }]);
    expect(arr).toContain('Version 0.2.1');
    expect(arr).toContain('New icon');
  });

  it('install guard blocks non-downloaded, active runs, opening/queued jobs, pending approvals, CU lease, unsigned and unverified builds', () => {
    const base = { status: 'downloaded', guidedInstallAllowed: true, activeRuns: 0, queuedJobs: 0, openingJobs: 0, pendingApprovals: 0, cuLeaseActive: false };
    expect(evaluateInstallGuard(base).ok).toBe(true);
    for (const over of [
      { activeRuns: 1 },
      { openingJobs: 1 },
      { queuedJobs: 2 },
      { pendingApprovals: 1 },
      { cuLeaseActive: true },
    ]) {
      const r = evaluateInstallGuard({ ...base, ...over });
      expect(r.ok).toBe(false);
      expect(r.code).toBe('UPDATE_WORK_ACTIVE');
    }
    expect(evaluateInstallGuard({ ...base, guidedInstallAllowed: false }).code).toBe('GUIDED_INSTALL_UNAVAILABLE');
    expect(evaluateInstallGuard({ ...base, status: 'downloading' }).code).toBe('UPDATE_NOT_DOWNLOADED');
  });

  it('updater error messages are user-friendly, redact URLs and never leak raw tokens in URLs', () => {
    expect(friendlyUpdateError(new Error('connect ENOTFOUND api.github.com'))).toContain('internet connection');
    expect(friendlyUpdateError(new Error('HttpError: 404 Not Found'))).toContain('release feed');
    expect(friendlyUpdateError(new Error('sha512 checksum mismatch'))).toContain('checksum');
    expect(friendlyUpdateError(new Error('RELEASE_SIGNATURE_INVALID'))).toContain('signature');
    const generic = friendlyUpdateError(new Error('Failed at https://token123:secret@example.com/feed?api_key=abc'));
    expect(generic).not.toContain('token123');
    expect(generic).not.toContain('secret');
  });

  it('release tag validation enforces exact SemVer and exact package.json version match', () => {
    expect(validateReleaseTag('v0.2.0', '0.2.0')).toMatchObject({ tag: 'v0.2.0', version: '0.2.0', prerelease: false });
    expect(validateReleaseTag('v0.3.0-beta.1', '0.3.0-beta.1').prerelease).toBe(true);
    for (const bad of ['v0.2.1', '0.2.0', 'v01.2.0', 'v0.2', 'latest']) {
      expect(() => validateReleaseTag(bad, '0.2.0')).toThrow();
    }
  });

  it('release notes builder extracts the matching CHANGELOG section and includes FA summary and real artifact names', () => {
    const md = '# Changelog\n\n## [0.3.0] - 2026-12-30\n- Other\n\n## [0.2.0] - 2026-12-26\n- Added Kimia brand and updater.\n- Added icon picker.\n\n## [0.1.0]\n- Old\n';
    const notes = buildReleaseNotes('0.2.0', md);
    expect(notes).toContain('Added Kimia brand and updater.');
    expect(notes).not.toContain('- Other');
    expect(notes).toContain('Added icon picker');
    expect(notes).not.toContain('## [0.1.0]');
    expect(notes).toContain('خلاصه فارسی');
    expect(notes).toContain('Kimia-0.2.0-arm64.dmg');
    expect(notes).toContain('kimia-release.json');
    expect(notes).toContain('Installation on macOS (without an Apple Developer ID)');
    expect(notes).toContain('Open Anyway');
    expect(notes).toContain('brew install --cask mohammad-alipour/tap/kimia');
    expect(notes).not.toContain('spctl --master-disable');
  });

  it('Release notes generator includes clean installation guide and changelog section for 0.3.1', () => {
    const changelog = fs.readFileSync(path.resolve(__dirname, '../../CHANGELOG.md'), 'utf8');
    const notes = buildReleaseNotes('0.3.1', changelog);
    expect(notes).toContain('# Kimia 0.3.1');
    expect(notes).toContain('Homebrew Cask generator formatting');
    expect(notes).toContain('Installation on macOS (without an Apple Developer ID)');
    expect(notes).toContain('brew install --cask mohammad-alipour/tap/kimia');
    expect(notes).not.toContain('UNLICENSED');
  });
});
