import type { ProviderConnectionState, CliKind } from '@kimi-bot/protocol';

export interface ParsedAuthStatus {
  status: ProviderConnectionState;
  authenticated: boolean;
  detail: string;
}

/**
 * Strict authentication status parsing shared by Discovery and Connection testing.
 * Never guesses authentication from an email-like string or ambiguous text output.
 */
export function parseCliAuthStatus(kind: CliKind, exitCode: number | null, stdout: string, stderr: string): ParsedAuthStatus {
  const out = String(stdout || '').trim();
  const combined = `${out}\n${String(stderr || '')}`;

  if (kind === 'codex') {
    if (/not logged in/i.test(combined)) {
      return { status: 'auth_required', authenticated: false, detail: 'Codex reports not signed in (official login status).' };
    }
    if (exitCode === 0 && /\blogged in\b/i.test(combined)) {
      const viaChatGpt = /chatgpt/i.test(combined);
      return { status: 'connected', authenticated: true, detail: viaChatGpt ? 'Signed in with ChatGPT account (Codex login status)' : 'Signed in with API credentials (Codex login status)' };
    }
    if (exitCode === null) {
      return { status: 'unavailable', authenticated: false, detail: 'Codex login status timed out.' };
    }
    return { status: 'unavailable', authenticated: false, detail: `Codex login status failed (exit ${exitCode}).` };
  }

  if (kind === 'gapcode') {
    // GapCode `login status` may print a partially masked key (e.g. "API key configured - sk-xxx***yyy").
    // Never place raw stdout (or any key fragment) in detail; emit fixed, secret-free status strings only.
    if (/not logged in/i.test(combined)) {
      return { status: 'auth_required', authenticated: false, detail: 'GapCode reports not signed in (official gapcode login status).' };
    }
    if (exitCode === null) {
      return { status: 'unavailable', authenticated: false, detail: 'GapCode login status timed out.' };
    }
    if (exitCode === 0 && /(api key configured|logged in|authenticated|gapgpt)/i.test(combined)) {
      const viaSubscription = /logged in via|subscription/i.test(combined);
      return {
        status: 'connected',
        authenticated: true,
        detail: viaSubscription ? 'Signed in with GapGPT account (official GapCode login status)' : 'GapCode API key configured (official login status; verified on connection test)',
      };
    }
    return { status: 'not_connected', authenticated: false, detail: `GapCode login status did not confirm sign-in (exit ${exitCode}).` };
  }

  if (kind === 'claude') {
    try {
      const parsed = JSON.parse(out) as { loggedIn?: unknown; authMethod?: unknown };
      if (parsed && typeof parsed === 'object' && typeof parsed.loggedIn === 'boolean') {
        if (parsed.loggedIn) {
          return { status: 'connected', authenticated: true, detail: `Signed in to Claude Code (auth method: ${typeof parsed.authMethod === 'string' ? parsed.authMethod : 'account'}).` };
        }
        return { status: 'auth_required', authenticated: false, detail: 'Claude Code reports loggedIn=false. Sign in required.' };
      }
    } catch {
      // Fall through to strict non-ready state below.
    }
    if (exitCode !== 0) return { status: 'unavailable', authenticated: false, detail: `Claude auth status failed (exit ${exitCode}).` };
    return { status: 'not_connected', authenticated: false, detail: 'Claude auth status output did not confirm login state.' };
  }

  if (kind === 'cursor') {
    try {
      const parsed = JSON.parse(out) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object') {
        const flag = typeof parsed.isAuthenticated === 'boolean' ? parsed.isAuthenticated : typeof parsed.authenticated === 'boolean' ? parsed.authenticated : null;
        const statusStr = typeof parsed.status === 'string' ? parsed.status.toLowerCase() : '';
        if (flag === true || statusStr === 'authenticated') {
          return { status: 'connected', authenticated: true, detail: 'Cursor Agent authenticated (verified via cursor-agent status).' };
        }
        if (flag === false || statusStr === 'unauthenticated') {
          return { status: 'auth_required', authenticated: false, detail: 'Cursor Agent is not signed in (verified via cursor-agent status).' };
        }
      }
    } catch {
      // Strict: non-JSON status output is never treated as authenticated.
    }
    if (exitCode !== 0) return { status: 'unavailable', authenticated: false, detail: `Cursor status check failed (exit ${exitCode}).` };
    return { status: 'not_connected', authenticated: false, detail: 'Cursor Agent status output did not confirm authentication.' };
  }

  return { status: 'not_connected', authenticated: false, detail: 'Authentication state not verified.' };
}

export function isTokenExpiredMessage(message: string): boolean {
  return /token.*expired|expired.*token|session.*expired|authentication.*expired|invalid token|stored authentication is invalid/i.test(message);
}
