import { spawn } from 'node:child_process';
import type { QuotaWindow } from '@kimi-bot/protocol';
import { minimalChildEnv } from '@kimi-bot/kimi-adapter';
import { usdStringToNusd } from './pricing.js';

export interface LiveQuotaSyncResult {
  supported: boolean;
  providerId: string;
  accountId?: string | null;
  balanceNusd: string | null;
  remainingCredits: number | null;
  currency: string;
  subscriptionPlan: string | null;
  windows: QuotaWindow[];
  lifetimeTokens?: number | null;
  peakDailyTokens?: number | null;
  currentStreakDays?: number | null;
  longestStreakDays?: number | null;
  dashboardUrl?: string | null;
  syncMethod?: string | null;
  note: string;
  error: string | null;
  httpStatus?: number;
  stale?: boolean;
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
 * Queries official Codex / GapCode stdio `app-server` using the full JSON-RPC handshake:
 * `initialize` -> response -> `initialized` notification -> `account/read`, `account/rateLimits/read`
 * (and `account/usage/read` for Codex only — GapCode backend returns 404 HTML for that method).
 * Zero paid inference, zero cookie extraction — strictly official JSON-RPC protocol.
 */
export async function fetchAppServerRateLimits(opts: {
  providerId: string;
  cliKind?: string | null;
  binaryPath: string;
  extraEnv?: Record<string, string>;
  expectedAccountId?: string | null;
  timeoutMs?: number;
}): Promise<LiveQuotaSyncResult> {
  const isGapCode = opts.cliKind === 'gapcode' || opts.providerId === 'gapcode';
  const defaultDashboard = isGapCode
    ? 'https://gapgpt.ir/platform-v2/tokens'
    : 'https://chatgpt.com/codex/settings/usage';
  const timeoutMs = opts.timeoutMs ?? 15_000;
  return new Promise<LiveQuotaSyncResult>((resolve) => {
    let settled = false;
    let buf = '';
    let stderr = '';
    let sentFollowUps = false;
    let child: ReturnType<typeof spawn> | null = null;
    let accountId: string | null = null;
    let rateLimitsResp: Record<string, unknown> | null = null;
    let rateLimitsErr: string | null = null;
    let usageResp: Record<string, unknown> | null = null;
    const expectedIds = isGapCode ? [2, 3] : [2, 3, 4];
    const receivedIds = new Set<number>();

    const finish = (res: LiveQuotaSyncResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { child?.kill('SIGTERM'); } catch { /* ignore */ }
      resolve(res);
    };

    const finalizeIfReady = () => {
      if (!expectedIds.every((id) => receivedIds.has(id))) return;
      if (rateLimitsErr && !rateLimitsResp) {
        finish({
          supported: true,
          providerId: opts.providerId,
          accountId,
          balanceNusd: null,
          remainingCredits: null,
          currency: 'USD',
          subscriptionPlan: null,
          windows: [],
          dashboardUrl: defaultDashboard,
          syncMethod: 'app-server',
          note: 'Official app-server returned an error.',
          error: rateLimitsErr,
        });
        return;
      }

      const rlPayload = rateLimitsResp ?? {};
      const reportedAccountId = typeof rlPayload.accountId === 'string' && rlPayload.accountId
        ? rlPayload.accountId
        : accountId;

      if (opts.expectedAccountId && (!reportedAccountId || reportedAccountId !== opts.expectedAccountId)) {
        finish({
          supported: true,
          providerId: opts.providerId,
          accountId: reportedAccountId,
          balanceNusd: null,
          remainingCredits: null,
          currency: 'USD',
          subscriptionPlan: null,
          windows: [],
          dashboardUrl: defaultDashboard,
          syncMethod: 'app-server',
          note: !reportedAccountId
            ? 'CLI did not return an account identity to verify this connection; previous snapshot was preserved.'
            : 'CLI signed-in account does not match this connection; quota was not applied.',
          error: !reportedAccountId
            ? `Account identity missing (expected ${opts.expectedAccountId}); refusing to overwrite previous snapshot.`
            : `Account mismatch (expected ${opts.expectedAccountId}, CLI reported ${reportedAccountId}).`,
        });
        return;
      }

      // Collect buckets from rateLimitsByLimitId (preferred per official docs) or fallback to rateLimits.
      const buckets: Array<{ id: string; obj: Record<string, unknown> }> = [];
      const byId = rlPayload.rateLimitsByLimitId;
      if (byId && typeof byId === 'object') {
        for (const [key, val] of Object.entries(byId as Record<string, unknown>)) {
          if (val && typeof val === 'object') buckets.push({ id: key, obj: val as Record<string, unknown> });
        }
      }
      if (buckets.length === 0 && rlPayload.rateLimits && typeof rlPayload.rateLimits === 'object') {
        const rl = rlPayload.rateLimits as Record<string, unknown>;
        buckets.push({ id: typeof rl.limitId === 'string' ? rl.limitId : 'default', obj: rl });
      }

      const primaryBucket = buckets[0]?.obj ?? {};
      const planType = typeof primaryBucket.planType === 'string' && primaryBucket.planType ? primaryBucket.planType : null;
      const windows: QuotaWindow[] = [];
      const multiBucket = buckets.length > 1;
      for (const bucket of buckets) {
        const bName = typeof bucket.obj.limitName === 'string' && bucket.obj.limitName
          ? bucket.obj.limitName
          : (typeof bucket.obj.normalModelSlug === 'string' && bucket.obj.normalModelSlug ? bucket.obj.normalModelSlug : bucket.id);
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
            label: multiBucket ? `${meta.label} (${bName})` : meta.label,
            used,
            limit: 100,
            remaining,
            unit: 'percent',
            resetAt,
            source: 'provider_reported',
          });
        };
        pushWin(bucket.obj.primary, 0);
        pushWin(bucket.obj.secondary, 1);
      }

      const credits = (primaryBucket.credits && typeof primaryBucket.credits === 'object' ? primaryBucket.credits : null) as Record<string, unknown> | null;
      const hasCredits = credits?.hasCredits === true && credits?.unlimited !== true;
      const balStr = typeof credits?.balance === 'string' ? credits.balance.replace(/[^0-9.-]/g, '') : String(credits?.balance ?? '');
      const balNum = hasCredits && balStr !== '' ? Number(balStr) : NaN;

      const summary = (usageResp?.summary && typeof usageResp.summary === 'object' ? usageResp.summary : null) as Record<string, unknown> | null;

      finish({
        supported: true,
        providerId: opts.providerId,
        accountId: reportedAccountId,
        balanceNusd: null,
        remainingCredits: Number.isFinite(balNum) ? balNum : null,
        currency: 'USD',
        subscriptionPlan: planType,
        windows,
        lifetimeTokens: typeof summary?.lifetimeTokens === 'number' ? Math.round(summary.lifetimeTokens) : null,
        peakDailyTokens: typeof summary?.peakDailyTokens === 'number' ? Math.round(summary.peakDailyTokens) : null,
        currentStreakDays: typeof summary?.currentStreakDays === 'number' ? Math.round(summary.currentStreakDays) : null,
        longestStreakDays: typeof summary?.longestStreakDays === 'number' ? Math.round(summary.longestStreakDays) : null,
        dashboardUrl: defaultDashboard,
        syncMethod: 'app-server',
        note: `Synced via official ${isGapCode ? 'GapCode' : 'Codex'} app-server.`,
        error: null,
      });
    };

    const timer = setTimeout(() => {
      // Only skip optional account/usage/read (id:4) if BOTH account/read (id:2) and
      // account/rateLimits/read (id:3) already returned valid responses.
      // Never fabricate account/read so fail-closed expectedAccountId verification stays intact.
      if (rateLimitsResp && receivedIds.has(2) && !isGapCode && !receivedIds.has(4)) {
        receivedIds.add(4);
        finalizeIfReady();
        return;
      }
      finish({
        supported: true,
        providerId: opts.providerId,
        accountId,
        balanceNusd: null,
        remainingCredits: null,
        currency: 'USD',
        subscriptionPlan: null,
        windows: [],
        dashboardUrl: defaultDashboard,
        syncMethod: 'app-server',
        note: `${isGapCode ? 'GapCode' : 'Codex'} app-server timed out after ${Math.round(timeoutMs / 1000)}s.`,
        error: 'Timed out waiting for app-server account/rateLimits/read.',
      });
    }, timeoutMs);

    try {
      const basePath = process.env.PATH ?? '';
      const pathParts = [basePath, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'].filter(Boolean);
      const env = minimalChildEnv({
        ...(opts.extraEnv ?? {}),
        PATH: pathParts.join(':'),
      });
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
        dashboardUrl: defaultDashboard,
        syncMethod: 'app-server',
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
        dashboardUrl: defaultDashboard,
        syncMethod: 'app-server',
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
        if (msg.id === 1 && !sentFollowUps) {
          sentFollowUps = true;
          // Required JSON-RPC lifecycle notification before any app-server RPC method.
          child?.stdin?.write(JSON.stringify({ jsonrpc: '2.0', method: 'initialized', params: {} }) + '\n');
          child?.stdin?.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'account/read', params: {} }) + '\n');
          child?.stdin?.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'account/rateLimits/read', params: {} }) + '\n');
          if (!isGapCode) {
            child?.stdin?.write(JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'account/usage/read', params: {} }) + '\n');
          }
        } else if (msg.id === 2) {
          receivedIds.add(2);
          const r = (msg.result && typeof msg.result === 'object' ? msg.result : null) as Record<string, unknown> | null;
          if (typeof r?.userId === 'string' && r.userId) accountId = r.userId;
          finalizeIfReady();
        } else if (msg.id === 3) {
          receivedIds.add(3);
          if (msg.error) {
            rateLimitsErr = JSON.stringify(msg.error).slice(0, 240);
          } else {
            rateLimitsResp = (msg.result && typeof msg.result === 'object' ? msg.result : {}) as Record<string, unknown>;
          }
          finalizeIfReady();
        } else if (msg.id === 4) {
          receivedIds.add(4);
          if (!msg.error && msg.result && typeof msg.result === 'object') {
            usageResp = msg.result as Record<string, unknown>;
          }
          finalizeIfReady();
        }
      }
    });

    child.stdin?.write(JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { clientInfo: { name: 'kimia', version: '0.6.0' }, capabilities: { experimentalApi: true } },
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
  expectedAccountId?: string | null;
  fetchFn?: typeof fetch;
}): Promise<LiveQuotaSyncResult> {
  const f = opts.fetchFn ?? fetch;
  const pid = opts.providerId;

  // Official Codex / GapCode stdio app-server quota sync (zero paid inference!)
  if ((opts.cliKind === 'codex' || opts.cliKind === 'gapcode') && opts.binaryPath) {
    return fetchAppServerRateLimits({
      providerId: pid,
      cliKind: opts.cliKind,
      binaryPath: opts.binaryPath,
      extraEnv: opts.extraEnv,
      expectedAccountId: opts.expectedAccountId ?? null,
    });
  }

  const apiBalanceSupported = pid === 'openrouter' || pid === 'deepseek' || pid === 'moonshot';
  if (!apiBalanceSupported) {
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
  }

  if (!opts.apiKey) {
    return {
      supported: true,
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
