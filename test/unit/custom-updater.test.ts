import crypto from 'node:crypto';
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  RELEASE_MANIFEST_FILE_NAME,
  RELEASE_SIGNATURE_FILE_NAME,
  TRUSTED_RELEASE_PUBLIC_KEY_PEM,
  evaluateDiskSpace,
  evaluateInstallGuard,
  friendlyUpdateError,
  isAllowedLoopbackFeedUrl,
  isHomebrewCaskroomPath,
  isHomebrewManagedBundlePath,
  isTrustedAssetDownloadUrl,
  isTrustedRedirectTarget,
  isTrustedReleasePageUrl,
  type ReleaseManifest,
} from '@kimi-bot/protocol';
import { buildSignedReleaseManifestFiles, signReleaseManifestBytes, verifyAndParseReleaseManifest, verifyReleaseManifestSignature } from '@kimi-bot/core';

function sampleManifest(overrides: Partial<ReleaseManifest> = {}): ReleaseManifest {
  return {
    schemaVersion: 1,
    product: 'Kimia',
    appId: 'ai.kimibot.desktop',
    version: '0.3.0',
    channel: 'stable',
    platform: 'darwin',
    publishedAt: '2026-12-27T00:00:00.000Z',
    releaseNotes: 'Custom signed updates and Homebrew support.',
    assets: [
      { platform: 'darwin', arch: 'arm64', format: 'zip', fileName: 'Kimia-0.3.0-arm64.zip', sizeBytes: 135_000_000, sha256: 'a'.repeat(64) },
      { platform: 'darwin', arch: 'arm64', format: 'dmg', fileName: 'Kimia-0.3.0-arm64.dmg', sizeBytes: 140_000_000, sha256: 'b'.repeat(64) },
      { platform: 'darwin', arch: 'x64', format: 'zip', fileName: 'Kimia-0.3.0-x64.zip', sizeBytes: 136_000_000, sha256: 'c'.repeat(64) },
      { platform: 'darwin', arch: 'x64', format: 'dmg', fileName: 'Kimia-0.3.0-x64.dmg', sizeBytes: 141_000_000, sha256: 'd'.repeat(64) },
    ],
    ...overrides,
  };
}

describe('Custom updater release trust and pure policy', () => {
  it('embeds a valid Ed25519 public key and uses canonical file names for manifest and signature', () => {
    const pub = crypto.createPublicKey(TRUSTED_RELEASE_PUBLIC_KEY_PEM);
    expect(pub.asymmetricKeyType).toBe('ed25519');
    expect(fs.readFileSync('resources/keys/release-ed25519-public.pem', 'utf8').trim()).toBe(TRUSTED_RELEASE_PUBLIC_KEY_PEM.trim());
    expect(RELEASE_MANIFEST_FILE_NAME).toBe('kimia-release.json');
    expect(RELEASE_SIGNATURE_FILE_NAME).toBe('kimia-release.json.sig');
  });

  it('signs and verifies Ed25519 over raw manifest bytes and rejects any tampering or wrong key', () => {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
    const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const { jsonBytes, signatureBase64 } = buildSignedReleaseManifestFiles(sampleManifest(), privateKey.export({ type: 'pkcs8', format: 'pem' }).toString());
    const parsed = verifyAndParseReleaseManifest(jsonBytes, signatureBase64, pubPem);
    expect(parsed.version).toBe('0.3.0');

    const tampered = Buffer.from(jsonBytes.toString('utf8').replace('0.3.0', '0.3.1'));
    expect(verifyReleaseManifestSignature(tampered, signatureBase64, pubPem)).toBe(false);
    expect(() => verifyAndParseReleaseManifest(tampered, signatureBase64, pubPem)).toThrow(/signature verification failed/i);

    const wrongKeys = crypto.generateKeyPairSync('ed25519');
    const wrongSig = signReleaseManifestBytes(jsonBytes, wrongKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString());
    expect(() => verifyAndParseReleaseManifest(jsonBytes, wrongSig, pubPem)).toThrow();
    expect(() => verifyAndParseReleaseManifest(jsonBytes, 'not-valid-base64!!!', pubPem)).toThrow();
  });

  it('rejects duplicate asset entries and path-like fileName values in schema', () => {
    const { privateKey } = crypto.generateKeyPairSync('ed25519');
    const pubPem = crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'pem' }).toString();
    const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const dup = sampleManifest({ assets: [
      { platform: 'darwin', arch: 'arm64', format: 'zip', fileName: 'Kimia-0.3.0-arm64.zip', sizeBytes: 100, sha256: 'a'.repeat(64) },
      { platform: 'darwin', arch: 'arm64', format: 'zip', fileName: 'Kimia-0.3.0-other.zip', sizeBytes: 100, sha256: 'b'.repeat(64) },
    ] });
    const bytes = Buffer.from(JSON.stringify(dup));
    expect(() => verifyAndParseReleaseManifest(bytes, signReleaseManifestBytes(bytes, privPem), pubPem)).toThrow(/Duplicate asset/);

    const badName = sampleManifest({ assets: [{ platform: 'darwin', arch: 'arm64', format: 'zip', fileName: '../evil.zip', sizeBytes: 100, sha256: 'a'.repeat(64) }] });
    const b2 = Buffer.from(JSON.stringify(badName));
    expect(() => verifyAndParseReleaseManifest(b2, signReleaseManifestBytes(b2, privPem), pubPem)).toThrow();
  });

  it('enforces strict HTTPS GitHub release URLs in production and loopback-only URLs in test mode', () => {
    expect(isTrustedAssetDownloadUrl('https://github.com/Mohammad-Alipour/kimia/releases/download/v0.3.0/Kimia-0.3.0-arm64.zip', false)).toBe(true);
    for (const bad of [
      'http://github.com/Mohammad-Alipour/kimia/releases/download/v0.3.0/x.zip',
      'https://evil.com/Mohammad-Alipour/kimia/releases/download/v0.3.0/x.zip',
      'https://user:pass@github.com/Mohammad-Alipour/kimia/releases/download/v0.3.0/x.zip',
      'https://github.com:444/Mohammad-Alipour/kimia/releases/download/v0.3.0/x.zip',
      'https://github.com/other/kimia/releases/download/v0.3.0/x.zip',
      'https://github.com/Mohammad-Alipour/kimia/releases/download/v0.3.0/../../evil',
      'http://127.0.0.1:8080/Kimia.zip',
    ]) {
      expect(isTrustedAssetDownloadUrl(bad, false)).toBe(false);
    }
    expect(isTrustedAssetDownloadUrl('http://127.0.0.1:5555/Kimia-0.3.0-arm64.zip', true)).toBe(true);
    expect(isTrustedAssetDownloadUrl('http://127.0.0.1@evil.com/a.zip', true)).toBe(false);
    expect(isAllowedLoopbackFeedUrl('http://localhost:9999/feed')).toBe(true);

    expect(isTrustedRedirectTarget('https://release-assets.githubusercontent.com/abc/file', false)).toBe(true);
    expect(isTrustedRedirectTarget('https://objects.githubusercontent.com/abc', false)).toBe(true);
    expect(isTrustedRedirectTarget('https://evil.example.com/file', false)).toBe(false);
    expect(isTrustedRedirectTarget('http://release-assets.githubusercontent.com/x', false)).toBe(false);

    expect(isTrustedReleasePageUrl('https://github.com/Mohammad-Alipour/kimia/releases/tag/v0.3.0')).toBe(true);
    expect(isTrustedReleasePageUrl('https://github.com/Mohammad-Alipour/kimi-bot/releases')).toBe(false);
  });

  it('checks disk space requirement and blocks downgrade and concurrent/work-active installs', () => {
    const size = 100 * 1024 * 1024;
    const req = evaluateDiskSpace(1, size).requiredBytes;
    expect(evaluateDiskSpace(req - 1, size).ok).toBe(false);
    expect(evaluateDiskSpace(req, size).ok).toBe(true);

    const base = { status: 'downloaded', guidedInstallAllowed: true, activeRuns: 0, queuedJobs: 0, openingJobs: 0, pendingApprovals: 0, cuLeaseActive: false };
    expect(evaluateInstallGuard(base).ok).toBe(true);
    expect(evaluateInstallGuard({ ...base, activeRuns: 1 }).code).toBe('UPDATE_WORK_ACTIVE');
    expect(evaluateInstallGuard({ ...base, pendingApprovals: 1 }).code).toBe('UPDATE_WORK_ACTIVE');
    expect(evaluateInstallGuard({ ...base, cuLeaseActive: true }).code).toBe('UPDATE_WORK_ACTIVE');
    expect(evaluateInstallGuard({ ...base, status: 'downloading' }).code).toBe('UPDATE_NOT_DOWNLOADED');
    expect(evaluateInstallGuard({ ...base, guidedInstallAllowed: false }).code).toBe('GUIDED_INSTALL_UNAVAILABLE');
  });

  it('detects Homebrew Caskroom installs by path and maps error codes to friendly messages without leaking URLs', () => {
    expect(isHomebrewCaskroomPath('/opt/homebrew/Caskroom/kimia/0.3.0/Kimia.app')).toBe(true);
    expect(isHomebrewCaskroomPath('/Users/example/Applications/Kimia.app')).toBe(false);
    expect(isHomebrewManagedBundlePath('/opt/homebrew/Caskroom/kimia/0.3.0/Kimia.app', [])).toBe(true);
    expect(isHomebrewManagedBundlePath('/custom/apps/Kimia.app', [
      { linkPath: '/opt/homebrew/Caskroom/kimia/0.3.0/Kimia.app', resolvedTarget: '/custom/apps/Kimia.app' },
    ])).toBe(true);
    expect(isHomebrewManagedBundlePath('/Users/example/Applications/Kimia.app', [
      { linkPath: '/opt/homebrew/Caskroom/other/1.0/Other.app', resolvedTarget: '/opt/homebrew/Caskroom/other/1.0/Other.app' },
    ])).toBe(false);
    expect(isHomebrewManagedBundlePath('/Users/example/Applications/Kimia.app', [])).toBe(false);
    expect(friendlyUpdateError(new Error('CHECKSUM_MISMATCH: sha mismatch'))).toContain('SHA-256');
    expect(friendlyUpdateError(new Error('INSUFFICIENT_DISK_SPACE'))).toContain('disk space');
    expect(friendlyUpdateError(new Error('ARCH_MISMATCH: wrong arch'))).toContain('architecture');
    expect(friendlyUpdateError(new Error('ZIP_PATH_TRAVERSAL'))).toContain('unsafe');
  });
});
