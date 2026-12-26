import type { z } from 'zod';
import type { AppIconModeSchema } from './schemas.js';

type IconMode = z.infer<typeof AppIconModeSchema>;

export const APP_ICON_MODES = ['dark', 'light', 'system'] as const;

export const KIMIA_RELEASES_URL = 'https://github.com/Mohammad-Alipour/kimi-bot/releases';
export const KIMIA_LATEST_RELEASE_URL = 'https://github.com/Mohammad-Alipour/kimi-bot/releases/latest';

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
    if (u.protocol !== 'http:' || u.username || u.password || u.hash || u.search) return false;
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
    return u.pathname === '/Mohammad-Alipour/kimi-bot/releases' || u.pathname.startsWith('/Mohammad-Alipour/kimi-bot/releases/');
  } catch {
    return false;
  }
}

export interface InstallGuardInput {
  status: string;
  canAutoInstall: boolean;
  squirrelReady: boolean;
  activeRuns: number;
  queuedJobs: number;
  openingJobs: number;
  pendingApprovals: number;
  cuLeaseActive: boolean;
}

export interface InstallGuardResult {
  ok: boolean;
  code: 'OK' | 'UPDATE_NOT_DOWNLOADED' | 'UPDATE_WORK_ACTIVE' | 'UPDATE_UNSIGNED_BUILD' | 'UPDATE_SQUIRREL_NOT_READY';
  reasons: string[];
}

export function evaluateInstallGuard(input: InstallGuardInput): InstallGuardResult {
  if (input.status !== 'downloaded') {
    return { ok: false, code: 'UPDATE_NOT_DOWNLOADED', reasons: ['An update must be fully downloaded before installing.'] };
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
  if (!input.canAutoInstall) {
    return {
      ok: false,
      code: 'UPDATE_UNSIGNED_BUILD',
      reasons: ['Automatic macOS update installation requires an Apple Developer ID signed and notarized build. Use Download from GitHub Releases to install the DMG manually.'],
    };
  }
  if (!input.squirrelReady) {
    return {
      ok: false,
      code: 'UPDATE_SQUIRREL_NOT_READY',
      reasons: ['macOS is still verifying the downloaded update package. Try again in a moment.'],
    };
  }
  return { ok: true, code: 'OK', reasons: [] };
}

export function friendlyUpdateError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|ECONNRESET|EAI_AGAIN|EPIPE|ERR_INTERNET_DISCONNECTED|net::ERR_|ERR_CONNECTION|ERR_NETWORK|ERR_EMPTY_RESPONSE|HttpError: 50[234]|offline/i.test(raw)) {
    return 'Cannot reach the update server right now. Check your internet connection and press Retry.';
  }
  if (/404|HttpError: 404|Not Found/i.test(raw)) {
    return 'No published release feed is available at the update source yet (or the repository is still private). Once a public GitHub Release is published, updates will appear here.';
  }
  if (/sha512|checksum|hash mismatch|ERR_CHECKSUM/i.test(raw)) {
    return 'Downloaded update failed checksum verification and was not installed. Retry the download or use the manual DMG from GitHub Releases.';
  }
  if (/signature|ERR_UPDATER_INVALID_SIGNATURE|Code signature/i.test(raw)) {
    return 'macOS rejected the update package signature. Only signed and notarized updates can be installed automatically.';
  }
  if (/YAMLParseError|yaml|unexpected end of|ERR_UPDATER_INVALID_UPDATE_INFO|Cannot parse/i.test(raw)) {
    return 'The update metadata file is invalid or corrupted. The update was not installed.';
  }
  if (/cancel/i.test(raw)) {
    return 'Update download cancelled.';
  }
  return raw.replace(/https?:\/\/\S+/g, '[url]').slice(0, 280) || 'Update check failed unexpectedly.';
}
