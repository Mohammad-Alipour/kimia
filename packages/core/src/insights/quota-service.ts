import { spawn } from 'node:child_process';
import type { QuotaWindow } from '@kimi-bot/protocol';
import { minimalChildEnv } from '@kimi-bot/kimi-adapter';
import { usdStringToNusd } from './pricing.js';

export interface LiveQuotaSyncResult {
  supported: boolean;
  providerId: string;
  balanceNusd: string | null;
  remainingCredits: number | null;
  currency: string;
  subscriptionPlan: string | null;
  windows: QuotaWindow[];
  dashboardUrl?: string | null;
  note: string;
  error: string | null;
  httpStatus?: number;
}

function windowMetaFromDuration(mins: number | null | undefined, idx: number): { kind: QuotaWindow['kind']; label: string } {
  if (mins === 300) return { kind: 'five_hour', label: '5-hour limit' };
  if (mins === 1440) return { kind: 'daily', label: 'Daily limit' };
  if (mins === 10080) return { kind: 'weekly', label: 'Weekly limit' };
  if (typeof mins === 'number' && mins > 0) {
    if (mins % 60 === 0) return { kind: 'rolling', label: `${mins / 60}-hour limit` };
    return { kind: 'rolling', label: `${mins}-min limit` };
  }
  return { kind: 'rolling', label: idx === 0 ? 'Primary limit' : 'Secondary limit' };
}

/**
 * Queries official Codex / GapCode stdio `app-server` for `account/rateLimits/read`.
 * Zero paid inference, zero cookie extraction — strictly official JSON-RPC protocol.
 */
export async function fetchAppServerRateLimits(opts: {
  providerId: string;
  binaryPath: string;
  extraEnv?: Record<string, string>;
  timeoutMs?: number;
}): Promise<LiveQuotaSyncResult> {
  const timeoutMs = opts.timeoutMs ?? 12_000;
  return new Promise<LiveQuotaSyncResult>((resolve) => {
    let settled = false;
    let buf = '';
    let stderr = '';
    let child: ReturnType<typeof spawn> | null = null;
    const finish = (res: LiveQuotaSyncResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { child?.kill('SIGTERM'); } catch { /* ignore */ }
      resolve(res);
    };
    const timer = setTimeout(() => {
      finish({
        supported: true,
        providerId: opts.providerId,
        balanceNusd: null,
        remainingCredits: null,
        currency: 'USD',
        subscriptionPlan: null,
        windows: [],
        dashboardUrl: opts.providerId === 'openai' ? 'https://chatgpt.com/codex/settings/usage' : null,
        note: `${opts.providerId} app-server did not respond within ${Math.round(timeoutMs / 1000)}s.`,
        error: 'Timed out waiting for app-server account/rateLimits/read.',
      });
    }, timeoutMs);

    try {
      const env = minimalChildEnv({ ...(opts.extraEnv ?? {}), PATH: process.env.PATH ?? '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin' });
      child = spawn(opts.binaryPath, ['app-server'], { stdio: ['pipe', 'pipe', 'pipe'], env });
    } catch (err) {
      finish({
        supported: true,
        providerId: opts.providerId,
        balanceNusd: null,
        remainingCredits: null,
        currency: 'USD',
        subscriptionPlan: null,
        windows: [],
        note: 'Failed to start app-server.',
        error: (err as Error).message,
      });
      return;
    }

    child.on('error', (err) => {
      finish({
        supported: true,
        providerId: opts.providerId,
        balanceNusd: null,
        remainingCredits: null,
        currency: 'USD',
        subscriptionPlan: null,
        windows: [],
        note: 'Could not launch CLI app-server.',
        error: err.message,
      });
    });

    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (c: string) => { stderr += c; });
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      buf += chunk;
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) continue;
        let msg: Record<string, unknown>;
        try { msg = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
        if (msg.id === 1) {
          child?.stdin?.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'account/rateLimits/read', params: {} }) + '\n');
        } else if (msg.id === 2) {
          if (msg.error) {
            finish({
              supported: true,
              providerId: opts.providerId,
              balanceNusd: null,
              remainingCredits: null,
              currency: 'USD',
              subscriptionPlan: null,
              windows: [],
              note: 'Official app-server returned an error.',
              error: JSON.stringify(msg.error).slice(0, 240),
            });
            return;
          }
          const result = (msg.result && typeof msg.result === 'object' ? msg.result : {}) as Record<string, unknown>;
          const rl = (result.rateLimits && typeof result.rateLimits === 'object' ? result.rateLimits : {}) as Record<string, unknown>;
          const planType = typeof rl.planType === 'string' && rl.planType ? rl.planType : null;
          const windows: QuotaWindow[] = [];
          const pushWin = (raw: unknown, idx: number) => {
            if (!raw || typeof raw !== 'object') return;
            const w = raw as Record<string, unknown>;
            if (typeof w.usedPercent !== 'number') return;
            const used = Math.max(0, Math.min(100, w.usedPercent));
            const remaining = Math.max(0, Math.min(100, 100 - used));
            const mins = typeof w.windowDurationMins === 'number' ? w.windowDurationMins : null;
            const resetAt = typeof w.resetsAt === 'number' && w.resetsAt > 0
              ? new Date(w.resetsAt * 1000).toISOString()
              : null;
            const meta = windowMetaFromDuration(mins, idx);
            windows.push({
              kind: meta.kind,
              label: meta.label,
              used,
              limit: 100,
              remaining,
              unit: 'percent',
              resetAt,
              source: 'provider_reported',
            });
          };
          pushWin(rl.primary, 0);
          pushWin(rl.secondary, 1);

          const credits = (rl.credits && typeof rl.credits === 'object' ? rl.credits : null) as Record<string, unknown> | null;
          const hasCredits = credits?.hasCredits === true && credits?.unlimited !== true;
          const balNum = hasCredits && credits?.balance !== undefined ? Number(credits.balance) : NaN;
          finish({
            supported: true,
            providerId: opts.providerId,
            balanceNusd: null,
            remainingCredits: Number.isFinite(balNum) ? balNum : null,
            currency: 'USD',
            subscriptionPlan: planType,
            windows,
            dashboardUrl: opts.providerId === 'openai' ? 'https://chatgpt.com/codex/settings/usage' : null,
            note: `Synced from official ${opts.providerId} app-server account/rateLimits/read.`,
            error: null,
          });
        }
      }
    });

    child.stdin?.write(JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { clientInfo: { name: 'kimia', version: '0.6.0' } },
    }) + '\n');
    void stderr;
  });
}

/**
 * Fetches official account balance / credit metadata WITHOUT running inference or scraping cookies.
 * Supports:
 * - OpenRouter: GET https://openrouter.ai/api/v1/auth/key
 * - DeepSeek:   GET https://api.deepseek.com/user/balance
 * - Moonshot:   GET https://api.moonshot.ai/v1/users/me/balance
 */
export async function fetchOfficialAccountQuota(opts: {
  providerId: string;
  apiKey: string | null;
  baseUrl?: string | null;
  binaryPath?: string | null;
  cliKind?: string | null;
  extraEnv?: Record<string, string>;
  fetchFn?: typeof fetch;
}): Promise<LiveQuotaSyncResult> {
  const f = opts.fetchFn ?? fetch;
  const pid = opts.providerId;

  // Official Codex / GapCode stdio app-server quota sync (zero paid inference!)
  if ((opts.cliKind === 'codex' || opts.cliKind === 'gapcode') && opts.binaryPath) {
    return fetchAppServerRateLimits({
      providerId: pid,
      binaryPath: opts.binaryPath,
      extraEnv: opts.extraEnv,
    });
  }

  if (!opts.apiKey) {
    return {
      supported: pid === 'openrouter' || pid === 'deepseek' || pid === 'moonshot',
      providerId: pid,
      balanceNusd: null,
      remainingCredits: null,
      currency: 'USD',
      subscriptionPlan: null,
      windows: [],
      note: 'API key missing for this connection.',
      error: 'Authentication required to query official balance endpoint.',
    };
  }

  try {
    if (pid === 'openrouter') {
      const res = await f('https://openrouter.ai/api/v1/auth/key', {
        headers: { Authorization: `Bearer ${opts.apiKey}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        return {
          supported: true, providerId: pid, balanceNusd: null, remainingCredits: null,
          currency: 'USD', subscriptionPlan: null, windows: [],
          note: res.status === 401 || res.status === 403 ? 'Authentication expired or rejected.' : `HTTP ${res.status}`,
          error: `OpenRouter /auth/key returned HTTP ${res.status}`,
          httpStatus: res.status,
        };
      }
      const json = (await res.json()) as { data?: Record<string, unknown> };
      const d = json?.data ?? {};
      const limit = typeof d.limit === 'number' ? d.limit : null;
      const remaining = typeof d.limit_remaining === 'number' ? d.limit_remaining : null;
      const usage = typeof d.usage === 'number' ? d.usage : null;
      const isFree = d.is_free_tier === true;
      const windows: QuotaWindow[] = [];
      if (limit !== null || remaining !== null || usage !== null) {
        windows.push({
          kind: 'billing_period',
          label: 'API key spend limit',
          used: usage,
          limit,
          remaining,
          unit: 'usd',
          resetAt: null,
          source: 'provider_reported',
        });
      }
      return {
        supported: true,
        providerId: pid,
        // OpenRouter /auth/key returns API key spend limit, NOT necessarily total account balance.
        balanceNusd: null,
        remainingCredits: remaining,
        currency: 'USD',
        subscriptionPlan: isFree ? 'Free tier (API key)' : 'Pay-as-you-go (API key limit)',
        windows,
        note: 'Synced API key spend limits from official OpenRouter GET /api/v1/auth/key (not total account balance).',
        error: null,
      };
    }

    if (pid === 'deepseek') {
      const res = await f('https://api.deepseek.com/user/balance', {
        headers: { Authorization: `Bearer ${opts.apiKey}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        return {
          supported: true, providerId: pid, balanceNusd: null, remainingCredits: null,
          currency: 'USD', subscriptionPlan: null, windows: [],
          note: res.status === 401 || res.status === 403 ? 'Authentication expired or rejected.' : `HTTP ${res.status}`,
          error: `DeepSeek /user/balance returned HTTP ${res.status}`,
          httpStatus: res.status,
        };
      }
      const json = (await res.json()) as { is_available?: boolean; balance_infos?: Array<{ currency?: string; total_balance?: string }> };
      const info = Array.isArray(json.balance_infos) && json.balance_infos.length > 0 ? json.balance_infos[0]! : null;
      const currency = info?.currency ? String(info.currency).toUpperCase() : 'UNKNOWN';
      const balanceNusd = info?.total_balance ? usdStringToNusd(info.total_balance) : null;
      return {
        supported: true,
        providerId: pid,
        balanceNusd,
        remainingCredits: null,
        currency,
        subscriptionPlan: json.is_available ? 'API balance active' : 'Balance unavailable',
        windows: [],
        note: `Synced from official DeepSeek GET /user/balance (reported currency: ${currency}; not converted to USD).`,
        error: null,
      };
    }

    if (pid === 'moonshot') {
      const base = (opts.baseUrl && opts.baseUrl.startsWith('https://'))
        ? opts.baseUrl.replace(/\/+$/, '')
        : 'https://api.moonshot.ai/v1';
      const res = await f(`${base}/users/me/balance`, {
        headers: { Authorization: `Bearer ${opts.apiKey}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        return {
          supported: true, providerId: pid, balanceNusd: null, remainingCredits: null,
          currency: 'USD', subscriptionPlan: null, windows: [],
          note: res.status === 401 || res.status === 403 ? 'Authentication expired or rejected.' : `HTTP ${res.status}`,
          error: `Moonshot /users/me/balance returned HTTP ${res.status}`,
          httpStatus: res.status,
        };
      }
      const json = (await res.json()) as { data?: { available_balance?: number } };
      const avail = typeof json?.data?.available_balance === 'number' ? json.data.available_balance : null;
      return {
        supported: true,
        providerId: pid,
        balanceNusd: avail !== null ? usdStringToNusd(avail) : null,
        remainingCredits: avail,
        currency: 'USD',
        subscriptionPlan: 'Moonshot API',
        windows: [],
        note: 'Synced from official Moonshot GET /v1/users/me/balance.',
        error: null,
      };
    }

    return {
      supported: false,
      providerId: pid,
      balanceNusd: null,
      remainingCredits: null,
      currency: 'USD',
      subscriptionPlan: null,
      windows: [],
      note: 'This provider does not expose an official account balance/quota API.',
      error: null,
    };
  } catch (err) {
    return {
      supported: pid === 'openrouter' || pid === 'deepseek' || pid === 'moonshot',
      providerId: pid,
      balanceNusd: null,
      remainingCredits: null,
      currency: 'USD',
      subscriptionPlan: null,
      windows: [],
      note: 'Network error while contacting official balance endpoint.',
      error: (err as Error).message.slice(0, 300),
    };
  }
}
