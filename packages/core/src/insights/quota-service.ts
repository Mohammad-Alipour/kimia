import type { QuotaWindow } from '@kimi-bot/protocol';
import { usdStringToNusd } from './pricing.js';

export interface LiveQuotaSyncResult {
  supported: boolean;
  providerId: string;
  balanceNusd: string | null;
  remainingCredits: number | null;
  currency: string;
  subscriptionPlan: string | null;
  windows: QuotaWindow[];
  note: string;
  error: string | null;
  httpStatus?: number;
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
  fetchFn?: typeof fetch;
}): Promise<LiveQuotaSyncResult> {
  const f = opts.fetchFn ?? fetch;
  const pid = opts.providerId;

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
