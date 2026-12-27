import type { z } from 'zod';
import type { AppIconModeSchema } from './schemas.js';

type IconMode = z.infer<typeof AppIconModeSchema>;

export const APP_ICON_MODES = ['dark', 'light', 'system'] as const;

export const KIMIA_RELEASES_URL = 'https://github.com/Mohammad-Alipour/kimia/releases';
export const KIMIA_LATEST_RELEASE_URL = 'https://github.com/Mohammad-Alipour/kimia/releases/latest';
export const KIMIA_GITHUB_RELEASES_API = 'https://api.github.com/repos/Mohammad-Alipour/kimia/releases/latest';
export const KIMIA_GITHUB_RELEASES_LIST_API = 'https://api.github.com/repos/Mohammad-Alipour/kimia/releases?per_page=30';
export const KIMIA_HOMEBREW_UPGRADE_CMD = 'brew upgrade --cask mohammad-alipour/tap/kimia';

export function resolveEffectiveIconMode(mode: IconMode, systemUsesDark: boolean): 'dark' | 'light' {
  if (mode === 'dark' || mode === 'light') return mode;
  return systemUsesDark ? 'dark' : 'light';
}

export function sanitizeReleaseNotes(raw: unknown, maxLength = 6000): string {
  let text = '';
  if (typeof raw === 'string') {
    text = raw;
  } else if (Array.isArray(raw)) {
    text = raw
      .map((item) => {
        if (!item || typeof item !== 'object') return '';
        const r = item as Record<string, unknown>;
        const note = typeof r.note === 'string' ? r.note : typeof r.notes === 'string' ? r.notes : '';
        const ver = typeof r.version === 'string' ? r.version : '';
        return [ver && `Version ${ver}`, note].filter(Boolean).join('\n');
      })
      .filter(Boolean)
      .join('\n\n');
  }
  text = text
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim();
  return text.length > maxLength ? `${text.slice(0, maxLength)}\n…` : text;
}

export function isAllowedLoopbackFeedUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' || u.username || u.password || u.hash) return false;
    return u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]';
  } catch {
    return false;
  }
}

export function isTrustedReleasePageUrl(raw: string | null | undefined): boolean {
  if (!raw) return false;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.hostname !== 'github.com' || u.username || u.password) return false;
    return u.pathname === '/Mohammad-Alipour/kimia/releases' || u.pathname.startsWith('/Mohammad-Alipour/kimia/releases/');
  } catch {
    return false;
  }
}

/** Manifest / API download URLs are pinned to official Kimia GitHub releases over HTTPS, or loopback in explicit test mode. */
export function isTrustedAssetDownloadUrl(raw: string, allowLoopbackTest: boolean): boolean {
  if (allowLoopbackTest) return isAllowedLoopbackFeedUrl(raw);
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.hostname !== 'github.com' || u.username || u.password || u.port || u.hash) return false;
    if (!u.pathname.startsWith('/Mohammad-Alipour/kimia/releases/download/')) return false;
    return !u.pathname.split('/').includes('..');
  } catch {
    return false;
  }
}

/** Redirect targets during download must stay on GitHub asset hosts (or loopback in test mode). */
export function isTrustedRedirectTarget(raw: string, allowLoopbackTest: boolean): boolean {
  if (allowLoopbackTest) return isAllowedLoopbackFeedUrl(raw);
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.username || u.password) return false;
    const h = u.hostname.toLowerCase();
    return h === 'github.com' || h.endsWith('.githubusercontent.com');
  } catch {
    return false;
  }
}

export interface InstallGuardInput {
  status: string;
  guidedInstallAllowed: boolean;
  activeRuns: number;
  queuedJobs: number;
  openingJobs: number;
  pendingApprovals: number;
  cuLeaseActive: boolean;
}

export interface InstallGuardResult {
  ok: boolean;
  code: 'OK' | 'UPDATE_NOT_DOWNLOADED' | 'UPDATE_WORK_ACTIVE' | 'GUIDED_INSTALL_UNAVAILABLE';
  reasons: string[];
}

export function evaluateInstallGuard(input: InstallGuardInput): InstallGuardResult {
  if (!input.guidedInstallAllowed) {
    return {
      ok: false,
      code: 'GUIDED_INSTALL_UNAVAILABLE',
      reasons: ['In-place guided install is unavailable for this installation (use Homebrew upgrade or the manual DMG installer).'],
    };
  }
  if (input.status !== 'downloaded') {
    return { ok: false, code: 'UPDATE_NOT_DOWNLOADED', reasons: ['The update package must be downloaded, hash-verified and staged before installing.'] };
  }
  const reasons: string[] = [];
  if (input.activeRuns > 0) reasons.push(`${input.activeRuns} agent run(s) currently active`);
  if (input.openingJobs > 0) reasons.push(`${input.openingJobs} agent session(s) starting`);
  if (input.queuedJobs > 0) reasons.push(`${input.queuedJobs} job(s) queued`);
  if (input.pendingApprovals > 0) reasons.push(`${input.pendingApprovals} approval request(s) awaiting your decision`);
  if (input.cuLeaseActive) reasons.push('A Computer Use lease is active');
  if (reasons.length > 0) {
    return { ok: false, code: 'UPDATE_WORK_ACTIVE', reasons };
  }
  return { ok: true, code: 'OK', reasons: [] };
}

export function evaluateDiskSpace(freeBytes: number, downloadSizeBytes: number): { ok: boolean; requiredBytes: number; freeBytes: number } {
  const requiredBytes = Math.ceil(downloadSizeBytes * 2 + 64 * 1024 * 1024);
  return { ok: Number.isFinite(freeBytes) && freeBytes >= requiredBytes, requiredBytes, freeBytes };
}

export function friendlyUpdateError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  if (/RELEASE_SIGNATURE_INVALID|signature|ed25519/i.test(raw)) {
    return 'The release signature could not be verified with Kimia’s trusted public key. Download rejected — do not install.';
  }
  if (/CHECKSUM_MISMATCH|sha-?256|checksum mismatch/i.test(raw)) {
    return 'Downloaded file failed checksum (SHA-256) verification and was deleted. Please retry the download.';
  }
  if (/INSUFFICIENT_DISK_SPACE|disk space|ENOSPC/i.test(raw)) {
    return 'Not enough free disk space to download and prepare the update. Free some space and press Retry.';
  }
  if (/ARCH_MISMATCH|CPU architecture|wrong architecture/i.test(raw)) {
    return 'Update package is for a different CPU architecture (Intel vs Apple Silicon) and was not installed.';
  }
  if (/ZIP_|path traversal|invalid zip|not a zip|ZIP_ENTRY/i.test(raw)) {
    return 'The downloaded update archive is invalid or contains unsafe entries and was rejected.';
  }
  if (/UPDATE_INSTALL_IN_PROGRESS|update install in progress/i.test(raw)) {
    return 'An update installation is being prepared. New tasks cannot start until it finishes or is cancelled.';
  }
  if (/cancel/i.test(raw)) {
    return 'Update download cancelled.';
  }
  if (/ENOTFOUND|ECONNREFUSED|socket hang up|ECONNABORTED|ETIMEDOUT|ECONNRESET|EAI_AGAIN|EPIPE|ERR_INTERNET_DISCONNECTED|net::ERR_|ERR_CONNECTION|ERR_NETWORK|ERR_EMPTY_RESPONSE|HttpError: 50[234]|HTTP 5\d\d|offline|timed out/i.test(raw)) {
    return 'Cannot reach the update server right now. Check your internet connection and press Retry.';
  }
  if (/404|HttpError: 404|Not Found|rate limit/i.test(raw)) {
    return 'The release feed is unavailable (HTTP 404 / private repository or rate limit). Public GitHub Releases are required for in-app updates.';
  }
  if (/release feed|private|prerelease/i.test(raw) && raw.length < 260) {
    return raw;
  }
  return raw.replace(/https?:\/\/\S+/g, '[url]').slice(0, 280) || 'Update check failed unexpectedly.';
}

export function isHomebrewCaskroomPath(realBundlePath: string): boolean {
  return realBundlePath.split(/[\\/]+/).includes('Caskroom');
}

export function isHomebrewManagedBundlePath(
  bundleRealPath: string,
  caskroomAppLinks: ReadonlyArray<{ linkPath: string; resolvedTarget: string }>,
): boolean {
  if (isHomebrewCaskroomPath(bundleRealPath)) return true;
  return caskroomAppLinks.some(
    (entry) => isHomebrewCaskroomPath(entry.linkPath) && pathEqualsNormalized(entry.resolvedTarget, bundleRealPath),
  );
}

function pathEqualsNormalized(a: string, b: string): boolean {
  const trimSlash = (p: string) => p.replace(/[\\/]+$/, '');
  return trimSlash(a) === trimSlash(b);
}
