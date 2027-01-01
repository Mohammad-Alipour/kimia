import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type {
  AccountQuotaSnapshot,
  AnalyticsFilter,
  BenchmarkCase,
  BenchmarkCostEstimate,
  BenchmarkRunConfig,
  BenchmarkRunSummary,
  BreakdownRow,
  BudgetEvaluation,
  BudgetRule,
  DataCoverageSummary,
  ExternalBenchmarkResult,
  ExternalBenchmarkSource,
  InsightsOverview,
  ModelCatalogEntry,
  PricingRule,
  ProviderConnectionPublic,
  ProviderUsageCapability,
  QuotaWindow,
  RecommendationRequest,
  RecommendationResponse,
  TimelineBucket,
  UsageAnalyticsSummary,
  UsageAttemptRecord,
  UsageIngestionInput,
} from '@kimi-bot/protocol';
import { PROVIDER_USAGE_CAPABILITY_MATRIX, getProviderUsageCapability } from './capability-matrix.js';
import { EXTERNAL_BENCHMARK_SOURCES } from './external-benchmarks.js';
import {
  KIMIA_BENCHMARK_CASES,
  KIMIA_BENCHMARK_SUITE_VERSION,
  estimateBenchmarkRunCost,
  evaluateBenchmarkResponse,
} from './benchmark-lab.js';
import { BenchmarkCategorySchema, MAX_BUDGET_NUSD_RE } from '@kimi-bot/protocol';
import { calculateCostNusd, nusdToUsdNumber, parseOpenRouterPricingCatalog } from './pricing.js';
import { buildAttemptRecord, mergeAttemptRecords } from './usage-ledger.js';
import { recommendModels, type ModelEvidencePoint } from './recommendation-engine.js';
import { fetchOfficialAccountQuota, type LiveQuotaSyncResult } from './quota-service.js';

function rowToAttempt(r: Record<string, unknown>): UsageAttemptRecord {
  return {
    id: String(r.id),
    requestId: String(r.request_id),
    attemptId: String(r.attempt_id),
    turnId: r.turn_id ? String(r.turn_id) : null,
    sessionId: r.session_id ? String(r.session_id) : null,
    conversationId: r.conversation_id ? String(r.conversation_id) : null,
    projectId: r.project_id ? String(r.project_id) : null,
    agentId: r.agent_id ? String(r.agent_id) : null,
    providerId: String(r.provider_id),
    connectionId: r.connection_id ? String(r.connection_id) : null,
    accountId: r.account_id ? String(r.account_id) : null,
    requestedModel: r.requested_model ? String(r.requested_model) : null,
    servedModel: r.served_model ? String(r.served_model) : null,
    timestamp: String(r.timestamp),
    inputTokens: r.input_tokens === null || r.input_tokens === undefined ? null : Number(r.input_tokens),
    outputTokens: r.output_tokens === null || r.output_tokens === undefined ? null : Number(r.output_tokens),
    cachedInputTokens: r.cached_input_tokens === null || r.cached_input_tokens === undefined ? null : Number(r.cached_input_tokens),
    cacheWriteTokens: r.cache_write_tokens === null || r.cache_write_tokens === undefined ? null : Number(r.cache_write_tokens),
    reasoningTokens: r.reasoning_tokens === null || r.reasoning_tokens === undefined ? null : Number(r.reasoning_tokens),
    totalTokens: r.total_tokens === null || r.total_tokens === undefined ? null : Number(r.total_tokens),
    toolCalls: Number(r.tool_calls ?? 0),
    durationMs: r.duration_ms === null || r.duration_ms === undefined ? null : Number(r.duration_ms),
    ttftMs: r.ttft_ms === null || r.ttft_ms === undefined ? null : Number(r.ttft_ms),
    tokensPerSecond: r.tokens_per_second === null || r.tokens_per_second === undefined ? null : Number(r.tokens_per_second),
    status: String(r.status) as UsageAttemptRecord['status'],
    retryCount: Number(r.retry_count ?? 0),
    actualReportedCostNusd: r.actual_reported_cost_nusd ? String(r.actual_reported_cost_nusd) : null,
    estimatedApiCostNusd: r.estimated_api_cost_nusd ? String(r.estimated_api_cost_nusd) : null,
    costKind: String(r.cost_kind || 'unknown') as UsageAttemptRecord['costKind'],
    currency: String(r.currency || 'USD'),
    pricingVersion: r.pricing_version ? String(r.pricing_version) : null,
    usageSource: String(r.usage_source || 'unavailable') as UsageAttemptRecord['usageSource'],
    verificationLevel: String(r.verification_level || 'unavailable') as UsageAttemptRecord['verificationLevel'],
    isFinal: Number(r.is_final ?? 1) === 1,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

function localDayKey(iso: string, timeZone?: string): string {
  try {
    const tz = timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    const d = new Date(iso);
    const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
    return fmt.format(d);
  } catch {
    return iso.slice(0, 10);
  }
}

function resolveDateBounds(filter: AnalyticsFilter, now = new Date(), timeZone?: string): { fromIso: string; toIso: string } {
  const end = filter.toIso ? new Date(filter.toIso) : now;
  const tz = timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const todayStr = localDayKey(now.toISOString(), tz);
  const startOfLocalToday = new Date(`${todayStr}T00:00:00.000Z`);
  let start: Date;
  switch (filter.preset) {
    case 'today':
      start = startOfLocalToday;
      break;
    case 'last_7_days':
      start = new Date(end.getTime() - 7 * 86_400_000);
      break;
    case 'this_week': {
      const s = new Date(startOfLocalToday.getTime());
      const day = s.getUTCDay() || 7;
      s.setUTCDate(s.getUTCDate() - (day - 1));
      start = s;
      break;
    }
    case 'this_month': {
      const [y, m] = todayStr.split('-').map(Number);
      start = new Date(Date.UTC(y || now.getUTCFullYear(), (m || now.getUTCMonth() + 1) - 1, 1));
      break;
    }
    case 'custom':
      start = filter.fromIso ? new Date(filter.fromIso) : new Date(end.getTime() - 30 * 86_400_000);
      break;
    case 'last_30_days':
    default:
      start = new Date(end.getTime() - 30 * 86_400_000);
      break;
  }
  return { fromIso: start.toISOString(), toIso: end.toISOString() };
}

function buildWhereClause(filter: AnalyticsFilter, fromIso: string, toIso: string): { sql: string; params: Array<string | number> } {
  const clauses: string[] = ['timestamp >= ?', 'timestamp <= ?'];
  const params: Array<string | number> = [fromIso, toIso];
  if (filter.providerId) { clauses.push('provider_id = ?'); params.push(filter.providerId); }
  if (filter.connectionId) { clauses.push('connection_id = ?'); params.push(filter.connectionId); }
  if (filter.modelId) { clauses.push('(served_model = ? OR requested_model = ?)'); params.push(filter.modelId, filter.modelId); }
  if (filter.agentId) { clauses.push('agent_id = ?'); params.push(filter.agentId); }
  if (filter.projectId) { clauses.push('project_id = ?'); params.push(filter.projectId); }
  if (filter.sessionId) { clauses.push('session_id = ?'); params.push(filter.sessionId); }
  if (filter.conversationId) { clauses.push('conversation_id = ?'); params.push(filter.conversationId); }
  return { sql: clauses.join(' AND '), params };
}

function sumNusdNullable(values: Array<string | null>): string | null {
  let any = false;
  let total = 0n;
  for (const v of values) {
    if (v !== null && v !== '') {
      any = true;
      try { total += BigInt(v); } catch { /* ignore malformed */ }
    }
  }
  return any ? total.toString() : null;
}

function csvEscape(v: unknown): string {
  let s = v === null || v === undefined ? '' : String(v);
  // Spreadsheet-safe CSV: neutralize formula-leading text before RFC-4180 quoting.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

const USAGE_EXPORT_HEADERS = [
  'timestamp', 'providerId', 'connectionId', 'requestedModel', 'servedModel',
  'agentId', 'projectId', 'sessionId', 'turnId', 'requestId', 'attemptId',
  'status', 'inputTokens', 'outputTokens', 'cachedInputTokens', 'reasoningTokens',
  'totalTokens', 'toolCalls', 'durationMs', 'ttftMs', 'tokensPerSecond',
  'actualReportedCostNusd', 'estimatedApiCostNusd', 'costKind', 'pricingVersion',
  'usageSource', 'verificationLevel',
] as const;

export type BenchmarkApiStyle = 'openai' | 'anthropic' | 'gemini' | 'ollama';

export interface BenchmarkTargetConnectionInfo {
  id: string;
  providerId: string;
  transportKind: string;
  apiStyle?: string;
  models?: Array<{ id: string }>;
  defaultModel?: string | null;
  customModelsText?: string;
}

export interface InsightsServiceOptions {
  getConnection?: (connectionId: string) => BenchmarkTargetConnectionInfo | null;
}

interface ResolvedBenchmarkTarget {
  apiStyle: BenchmarkApiStyle;
  transportKind: string;
}

interface BenchmarkPreflight {
  budgetLimit: bigint | null;
  resolvedTargets: Map<string, ResolvedBenchmarkTarget>;
}

type ExecuteBenchmarkCaseFn = (
  target: { connectionId: string; providerId: string; modelId: string },
  prompt: string,
  signal: AbortSignal,
  maxOutputTokens?: number,
) => Promise<{ text: string; usage: Record<string, unknown> | null; durationMs: number }>;

class BenchmarkCaseAbortError extends Error {
  constructor(readonly reason: 'timeout' | 'cancelled') {
    super(reason === 'timeout' ? 'Benchmark case timed out' : 'Benchmark case cancelled');
  }
}

const BENCHMARK_API_STYLES: readonly BenchmarkApiStyle[] = ['openai', 'anthropic', 'gemini', 'ollama'];

export class InsightsService {
  private readonly activeBenchmarkAborts = new Map<string, AbortController>();
  private readonly quotaSyncGenerations = new Map<string, number>();

  constructor(private readonly db: DatabaseSync, private readonly options?: InsightsServiceOptions) {}

  getCapabilityMatrix(): readonly ProviderUsageCapability[] {
    return PROVIDER_USAGE_CAPABILITY_MATRIX;
  }

  getExternalSources(): readonly ExternalBenchmarkSource[] {
    return EXTERNAL_BENCHMARK_SOURCES;
  }

  getBenchmarkLabCases(): readonly BenchmarkCase[] {
    return KIMIA_BENCHMARK_CASES;
  }

  getBenchmarkSuiteVersion(): string {
    return KIMIA_BENCHMARK_SUITE_VERSION;
  }

  lookupPricingRule(providerId: string, modelId: string | null | undefined, atIso?: string): PricingRule | null {
    if (!modelId) return null;
    const targetIso = atIso ?? new Date().toISOString();
    const row = this.db.prepare(
      `SELECT rule_json FROM pricing_versions
       WHERE provider_id = ? AND model_id = ? AND effective_from <= ?
       ORDER BY effective_from DESC LIMIT 1`,
    ).get(providerId, modelId, targetIso) as { rule_json?: string } | undefined;
    if (!row?.rule_json) return null;
    try {
      return JSON.parse(row.rule_json) as PricingRule;
    } catch {
      return null;
    }
  }

  upsertPricingRule(rule: PricingRule): void {
    this.db.prepare(
      `INSERT INTO pricing_versions (id, version, provider_id, model_id, rule_json, effective_from, last_verified)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(provider_id, model_id, version) DO UPDATE SET
         rule_json = excluded.rule_json,
         effective_from = excluded.effective_from,
         last_verified = excluded.last_verified`,
    ).run(rule.id, rule.version, rule.providerId, rule.modelId, JSON.stringify(rule), rule.effectiveFrom, rule.lastVerified);
  }

  listPricingRules(providerId?: string): PricingRule[] {
    const rows = providerId
      ? (this.db.prepare('SELECT rule_json FROM pricing_versions WHERE provider_id = ? ORDER BY effective_from DESC LIMIT 500').all(providerId) as Array<{ rule_json: string }>)
      : (this.db.prepare('SELECT rule_json FROM pricing_versions ORDER BY effective_from DESC LIMIT 500').all() as Array<{ rule_json: string }>);
    const out: PricingRule[] = [];
    for (const r of rows) {
      try { out.push(JSON.parse(r.rule_json) as PricingRule); } catch { /* ignore */ }
    }
    return out;
  }

  async syncOpenRouterPricing(fetchFn: typeof fetch = fetch): Promise<{ synced: number; version: string }> {
    const res = await fetchFn('https://openrouter.ai/api/v1/models', {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`OpenRouter pricing catalog HTTP ${res.status}`);
    const json = await res.json();
    const now = new Date().toISOString();
    const rules = parseOpenRouterPricingCatalog(json, now);
    for (const rule of rules) this.upsertPricingRule(rule);
    return { synced: rules.length, version: `openrouter-${now.slice(0, 10)}` };
  }

  recordAttempt(
    input: UsageIngestionInput,
    opts?: { billingModel?: 'pay_as_you_go' | 'subscription' | 'free_tier' | 'credits' | 'local' | 'unknown' },
  ): UsageAttemptRecord {
    const modelForPricing = input.servedModel ?? input.requestedModel ?? null;
    const rule = this.lookupPricingRule(input.providerId, modelForPricing, input.timestamp);
    const incoming = buildAttemptRecord(input, rule, { billingModel: opts?.billingModel });

    const existingRow = this.db.prepare(
      'SELECT * FROM usage_attempts WHERE request_id = ? AND attempt_id = ?',
    ).get(incoming.requestId, incoming.attemptId) as Record<string, unknown> | undefined;

    const finalRecord = existingRow
      ? mergeAttemptRecords(rowToAttempt(existingRow), incoming)
      : incoming;

    this.db.prepare(
      `INSERT INTO usage_attempts (
        id, request_id, attempt_id, turn_id, session_id, conversation_id, project_id, agent_id,
        provider_id, connection_id, account_id, requested_model, served_model, timestamp,
        input_tokens, output_tokens, cached_input_tokens, cache_write_tokens, reasoning_tokens, total_tokens,
        tool_calls, duration_ms, ttft_ms, tokens_per_second, status, retry_count,
        actual_reported_cost_nusd, estimated_api_cost_nusd, cost_kind, currency, pricing_version,
        usage_source, verification_level, is_final, created_at, updated_at
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?
      )
      ON CONFLICT(request_id, attempt_id) DO UPDATE SET
        served_model = excluded.served_model,
        input_tokens = excluded.input_tokens,
        output_tokens = excluded.output_tokens,
        cached_input_tokens = excluded.cached_input_tokens,
        cache_write_tokens = excluded.cache_write_tokens,
        reasoning_tokens = excluded.reasoning_tokens,
        total_tokens = excluded.total_tokens,
        tool_calls = excluded.tool_calls,
        duration_ms = excluded.duration_ms,
        ttft_ms = excluded.ttft_ms,
        tokens_per_second = excluded.tokens_per_second,
        status = excluded.status,
        retry_count = excluded.retry_count,
        actual_reported_cost_nusd = excluded.actual_reported_cost_nusd,
        estimated_api_cost_nusd = excluded.estimated_api_cost_nusd,
        cost_kind = excluded.cost_kind,
        pricing_version = excluded.pricing_version,
        usage_source = excluded.usage_source,
        verification_level = excluded.verification_level,
        is_final = excluded.is_final,
        updated_at = excluded.updated_at`,
    ).run(
      finalRecord.id,
      finalRecord.requestId,
      finalRecord.attemptId,
      finalRecord.turnId,
      finalRecord.sessionId,
      finalRecord.conversationId,
      finalRecord.projectId,
      finalRecord.agentId,
      finalRecord.providerId,
      finalRecord.connectionId,
      finalRecord.accountId,
      finalRecord.requestedModel,
      finalRecord.servedModel,
      finalRecord.timestamp,
      finalRecord.inputTokens,
      finalRecord.outputTokens,
      finalRecord.cachedInputTokens,
      finalRecord.cacheWriteTokens,
      finalRecord.reasoningTokens,
      finalRecord.totalTokens,
      finalRecord.toolCalls,
      finalRecord.durationMs,
      finalRecord.ttftMs,
      finalRecord.tokensPerSecond,
      finalRecord.status,
      finalRecord.retryCount,
      finalRecord.actualReportedCostNusd,
      finalRecord.estimatedApiCostNusd,
      finalRecord.costKind,
      finalRecord.currency,
      finalRecord.pricingVersion,
      finalRecord.usageSource,
      finalRecord.verificationLevel,
      finalRecord.isFinal ? 1 : 0,
      finalRecord.createdAt,
      finalRecord.updatedAt,
    );
    return finalRecord;
  }

  /**
   * Captures official rate-limit headers from live HTTP responses without any probing call.
   */
  recordRateLimitHeaders(connectionId: string, providerId: string, headers: Headers): void {
    const parseIntOrNull = (v: string | null): number | null => {
      if (!v) return null;
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : null;
    };
    const remReq = parseIntOrNull(headers.get('x-ratelimit-remaining-requests') ?? headers.get('anthropic-ratelimit-requests-remaining'));
    const limReq = parseIntOrNull(headers.get('x-ratelimit-limit-requests') ?? headers.get('anthropic-ratelimit-requests-limit'));
    const resetReq = headers.get('x-ratelimit-reset-requests') ?? headers.get('anthropic-ratelimit-requests-reset');
    const remTok = parseIntOrNull(headers.get('x-ratelimit-remaining-tokens') ?? headers.get('anthropic-ratelimit-tokens-remaining'));
    const limTok = parseIntOrNull(headers.get('x-ratelimit-limit-tokens') ?? headers.get('anthropic-ratelimit-tokens-limit'));
    const resetTok = headers.get('x-ratelimit-reset-tokens') ?? headers.get('anthropic-ratelimit-tokens-reset');

    const windows: QuotaWindow[] = [];
    if (remReq !== null || limReq !== null) {
      windows.push({
        kind: 'rolling',
        label: 'Request limit',
        used: limReq !== null && remReq !== null ? Math.max(0, limReq - remReq) : null,
        limit: limReq,
        remaining: remReq,
        unit: 'requests',
        resetAt: resetReq || null,
        source: 'provider_reported',
      });
    }
    if (remTok !== null || limTok !== null) {
      windows.push({
        kind: 'rolling',
        label: 'Token limit',
        used: limTok !== null && remTok !== null ? Math.max(0, limTok - remTok) : null,
        limit: limTok,
        remaining: remTok,
        unit: 'tokens',
        resetAt: resetTok || null,
        source: 'provider_reported',
      });
    }
    if (windows.length === 0) return;

    const now = new Date().toISOString();
    this.db.prepare(
      `INSERT INTO account_quota_snapshots (connection_id, provider_id, snapshot_json, last_synced_at, last_error, updated_at)
       VALUES (?, ?, ?, ?, NULL, ?)
       ON CONFLICT(connection_id) DO UPDATE SET
         snapshot_json = excluded.snapshot_json,
         last_synced_at = excluded.last_synced_at,
         last_error = NULL,
         updated_at = excluded.updated_at`,
    ).run(connectionId, providerId, JSON.stringify({ windows }), now, now);
  }

  listUsageAttempts(filter: AnalyticsFilter, limit = 200): UsageAttemptRecord[] {
    const { fromIso, toIso } = resolveDateBounds(filter);
    const { sql, params } = buildWhereClause(filter, fromIso, toIso);
    const rows = this.db.prepare(
      `SELECT * FROM usage_attempts WHERE ${sql} ORDER BY timestamp DESC LIMIT ?`,
    ).all(...params, Math.max(1, Math.min(1000, limit))) as Array<Record<string, unknown>>;
    return rows.map(rowToAttempt);
  }

  private computeAnalyticsSummary(filter: AnalyticsFilter, dims: Array<'provider' | 'model' | 'agent' | 'project' | 'session'>): UsageAnalyticsSummary {
    const { fromIso, toIso } = resolveDateBounds(filter);
    const { sql, params } = buildWhereClause(filter, fromIso, toIso);
    // One bounded SQL query over compact columns, reduced in a single pass (no per-group arrays,
    // no full row objects, exact BigInt nanodollar sums, Set-based session uniqueness).
    const rows = this.db.prepare(`
      SELECT timestamp, status, provider_id, served_model, requested_model, agent_id, project_id,
        session_id, conversation_id, usage_source, input_tokens, output_tokens, cached_input_tokens,
        cache_write_tokens, reasoning_tokens, total_tokens, actual_reported_cost_nusd,
        estimated_api_cost_nusd, duration_ms, ttft_ms, tokens_per_second
      FROM usage_attempts WHERE ${sql} ORDER BY timestamp ASC
    `).all(...params) as Array<Record<string, unknown>>;

    interface MetricAcc { sum: number; count: number }
    interface BucketAcc {
      requests: number;
      sessions: Set<string>;
      successfulRequests: number;
      failedRequests: number;
      inTok: MetricAcc; outTok: MetricAcc; cachedTok: MetricAcc; cacheWriteTok: MetricAcc;
      reasoningTok: MetricAcc; totalTok: MetricAcc;
      actualCost: { sum: bigint; any: boolean }; estCost: { sum: bigint; any: boolean };
      dur: MetricAcc; ttft: MetricAcc; tps: MetricAcc;
      unpriced: number;
      label: string; sublabel?: string;
    }
    const mkAcc = (label = '', sublabel?: string): BucketAcc => ({
      requests: 0, sessions: new Set(), successfulRequests: 0, failedRequests: 0,
      inTok: { sum: 0, count: 0 }, outTok: { sum: 0, count: 0 }, cachedTok: { sum: 0, count: 0 },
      cacheWriteTok: { sum: 0, count: 0 }, reasoningTok: { sum: 0, count: 0 }, totalTok: { sum: 0, count: 0 },
      actualCost: { sum: 0n, any: false }, estCost: { sum: 0n, any: false },
      dur: { sum: 0, count: 0 }, ttft: { sum: 0, count: 0 }, tps: { sum: 0, count: 0 },
      unpriced: 0, label, sublabel,
    });
    const addNum = (m: MetricAcc, raw: unknown) => {
      if (raw !== null && raw !== undefined) {
        const n = Number(raw);
        if (Number.isFinite(n)) { m.sum += n; m.count++; }
      }
    };
    const addRowToAcc = (a: BucketAcc, r: Record<string, unknown>, sess: string | null) => {
      a.requests++;
      if (sess) a.sessions.add(sess);
      const st = r.status as string;
      if (st === 'completed') a.successfulRequests++;
      else if (st === 'failed' || st === 'rate_limited' || st === 'timeout') a.failedRequests++;
      addNum(a.inTok, r.input_tokens);
      addNum(a.outTok, r.output_tokens);
      addNum(a.cachedTok, r.cached_input_tokens);
      addNum(a.cacheWriteTok, r.cache_write_tokens);
      addNum(a.reasoningTok, r.reasoning_tokens);
      addNum(a.totalTok, r.total_tokens);
      addNum(a.dur, r.duration_ms);
      addNum(a.ttft, r.ttft_ms);
      addNum(a.tps, r.tokens_per_second);
      const ac = r.actual_reported_cost_nusd ? String(r.actual_reported_cost_nusd) : null;
      const ec = r.estimated_api_cost_nusd ? String(r.estimated_api_cost_nusd) : null;
      if (ac !== null) { a.actualCost.any = true; try { a.actualCost.sum += BigInt(ac); } catch { /* ignore malformed */ } }
      if (ec !== null) { a.estCost.any = true; try { a.estCost.sum += BigInt(ec); } catch { /* ignore malformed */ } }
      if (ac === null && ec === null) a.unpriced++;
    };
    const sumOf = (m: MetricAcc) => (m.count > 0 ? m.sum : null);
    const avgOf = (m: MetricAcc) => (m.count > 0 ? Math.round((m.sum / m.count) * 100) / 100 : null);
    const toBreakdown = (key: string, a: BucketAcc): BreakdownRow => {
      const out: BreakdownRow = {
        key, label: a.label,
        requests: a.requests, sessions: a.sessions.size,
        successfulRequests: a.successfulRequests, failedRequests: a.failedRequests,
        inputTokens: sumOf(a.inTok), outputTokens: sumOf(a.outTok), cachedInputTokens: sumOf(a.cachedTok),
        reasoningTokens: sumOf(a.reasoningTok), totalTokens: sumOf(a.totalTok),
        actualCostNusd: a.actualCost.any ? a.actualCost.sum.toString() : null,
        estimatedCostNusd: a.estCost.any ? a.estCost.sum.toString() : null,
        avgDurationMs: avgOf(a.dur), avgTtftMs: avgOf(a.ttft), avgTokensPerSecond: avgOf(a.tps),
        unpricedRequests: a.unpriced,
      };
      if (a.sublabel !== undefined) out.sublabel = a.sublabel;
      return out;
    };

    const wantAgent = dims.includes('agent');
    const wantProject = dims.includes('project');
    const agentNames = new Map<string, string>();
    const projectNames = new Map<string, string>();
    if (wantAgent) for (const r of this.db.prepare('SELECT id, name FROM agents').all() as Array<{ id: string; name: string }>) agentNames.set(r.id, r.name);
    if (wantProject) for (const r of this.db.prepare('SELECT id, name FROM projects').all() as Array<{ id: string; name: string }>) projectNames.set(r.id, r.name);

    const total = mkAcc();
    const timelineMap = new Map<string, { date: string; requests: number; failedRequests: number; inT: number; outT: number; cT: number; rT: number; tT: number; actual: bigint; est: bigint }>();
    const mProv = dims.includes('provider') ? new Map<string, BucketAcc>() : null;
    const mModel = dims.includes('model') ? new Map<string, BucketAcc>() : null;
    const mAgent = wantAgent ? new Map<string, BucketAcc>() : null;
    const mProj = wantProject ? new Map<string, BucketAcc>() : null;
    const mSess = dims.includes('session') ? new Map<string, BucketAcc>() : null;

    let withActual = 0;
    let withEstimated = 0;
    let providerReported = 0;
    let locallyMeasured = 0;
    let estimatedSrc = 0;
    let unavailableSrc = 0;
    let cancelled = 0;

    for (const r of rows) {
      const sess = r.session_id ? String(r.session_id) : null;
      const conv = r.conversation_id ? String(r.conversation_id) : null;
      const prov = String(r.provider_id);
      addRowToAcc(total, r, sess);
      const st = r.status as string;
      if (st === 'cancelled') cancelled++;
      const hasAc = r.actual_reported_cost_nusd !== null && r.actual_reported_cost_nusd !== undefined && r.actual_reported_cost_nusd !== '';
      const hasEc = r.estimated_api_cost_nusd !== null && r.estimated_api_cost_nusd !== undefined && r.estimated_api_cost_nusd !== '';
      if (hasAc) withActual++;
      if (hasEc) withEstimated++;
      const us = String(r.usage_source || 'unavailable');
      if (us === 'provider_reported') providerReported++;
      else if (us === 'locally_measured') locallyMeasured++;
      else if (us === 'estimated') estimatedSrc++;
      else if (us === 'unavailable') unavailableSrc++;

      const day = String(r.timestamp).slice(0, 10);
      let tb = timelineMap.get(day);
      if (!tb) {
        tb = { date: day, requests: 0, failedRequests: 0, inT: 0, outT: 0, cT: 0, rT: 0, tT: 0, actual: 0n, est: 0n };
        timelineMap.set(day, tb);
      }
      tb.requests++;
      if (st === 'failed' || st === 'rate_limited' || st === 'timeout') tb.failedRequests++;
      tb.inT += Number(r.input_tokens ?? 0);
      tb.outT += Number(r.output_tokens ?? 0);
      tb.cT += Number(r.cached_input_tokens ?? 0);
      tb.rT += Number(r.reasoning_tokens ?? 0);
      tb.tT += Number(r.total_tokens ?? 0);
      if (r.actual_reported_cost_nusd) { try { tb.actual += BigInt(String(r.actual_reported_cost_nusd)); } catch { /* skip */ } }
      if (r.estimated_api_cost_nusd) { try { tb.est += BigInt(String(r.estimated_api_cost_nusd)); } catch { /* skip */ } }

      if (mProv) {
        let a = mProv.get(prov);
        if (!a) { a = mkAcc(prov); mProv.set(prov, a); }
        addRowToAcc(a, r, sess);
      }
      if (mModel) {
        const sm = r.served_model ? String(r.served_model) : null;
        const rm = r.requested_model ? String(r.requested_model) : null;
        const key = `${prov}:${sm ?? rm ?? 'unknown'}`;
        let a = mModel.get(key);
        if (!a) { a = mkAcc(sm ?? rm ?? 'Unknown', prov); mModel.set(key, a); }
        addRowToAcc(a, r, sess);
      }
      if (mAgent) {
        const ag = r.agent_id ? String(r.agent_id) : null;
        const key = ag ?? 'unassigned';
        let a = mAgent.get(key);
        if (!a) { a = mkAcc(key === 'unassigned' ? 'Unassigned' : (agentNames.get(key) ?? key.slice(0, 8))); mAgent.set(key, a); }
        addRowToAcc(a, r, sess);
      }
      if (mProj) {
        const pj = r.project_id ? String(r.project_id) : null;
        const key = pj ?? 'unassigned';
        let a = mProj.get(key);
        if (!a) { a = mkAcc(key === 'unassigned' ? 'Unassigned' : (projectNames.get(key) ?? key.slice(0, 8))); mProj.set(key, a); }
        addRowToAcc(a, r, sess);
      }
      if (mSess) {
        const key = sess ?? conv ?? 'unknown';
        let a = mSess.get(key);
        if (!a) { a = mkAcc(key === 'unknown' ? 'Unknown' : key.slice(0, 12), prov); mSess.set(key, a); }
        addRowToAcc(a, r, sess);
      }
    }

    const finishGroup = (m: Map<string, BucketAcc> | null) => {
      if (!m) return [];
      const out: BreakdownRow[] = [];
      for (const [k, a] of m) out.push(toBreakdown(k, a));
      out.sort((a, b) => (b.totalTokens ?? 0) - (a.totalTokens ?? 0) || b.requests - a.requests);
      return out;
    };
    const timeline: TimelineBucket[] = Array.from(timelineMap.values())
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((t) => ({
        date: t.date, requests: t.requests, inputTokens: t.inT, outputTokens: t.outT,
        cachedInputTokens: t.cT, reasoningTokens: t.rT, totalTokens: t.tT,
        actualCostNusd: t.actual.toString(), estimatedCostNusd: t.est.toString(), failedRequests: t.failedRequests,
      }));

    return {
      filter, fromIso, toIso,
      totalRequests: total.requests,
      totalSessions: total.sessions.size,
      successfulRequests: total.successfulRequests,
      failedRequests: total.failedRequests,
      cancelledRequests: cancelled,
      totalInputTokens: sumOf(total.inTok),
      totalOutputTokens: sumOf(total.outTok),
      totalCachedInputTokens: sumOf(total.cachedTok),
      totalCacheWriteTokens: sumOf(total.cacheWriteTok),
      totalReasoningTokens: sumOf(total.reasoningTok),
      totalTokens: sumOf(total.totalTok),
      actualReportedCostNusd: total.actualCost.any ? total.actualCost.sum.toString() : null,
      estimatedApiCostNusd: total.estCost.any ? total.estCost.sum.toString() : null,
      avgDurationMs: avgOf(total.dur),
      avgTtftMs: avgOf(total.ttft),
      avgTokensPerSecond: avgOf(total.tps),
      coverage: ({
        totalRequests: total.requests,
        withTokens: total.totalTok.count,
        withoutTokens: total.requests - total.totalTok.count,
        withActualCost: withActual,
        withEstimatedCost: withEstimated,
        unpricedRequests: total.unpriced,
        providerReportedCount: providerReported,
        locallyMeasuredCount: locallyMeasured,
        estimatedCount: estimatedSrc,
        unavailableCount: unavailableSrc,
      }) as DataCoverageSummary,
      timeline,
      byProvider: finishGroup(mProv),
      byModel: finishGroup(mModel),
      byAgent: finishGroup(mAgent),
      byProject: finishGroup(mProj),
      bySession: finishGroup(mSess),
    };
  }

  getUsageAnalytics(filter: AnalyticsFilter): UsageAnalyticsSummary {
    return this.computeAnalyticsSummary(filter, ['provider', 'model', 'agent', 'project', 'session']);
  }

  private fetchExportPage(whereSql: string, params: Array<string | number>, watermark: number, lastId: string | null, limit: number): Array<Record<string, unknown>> {
    // Unary '+' on timestamp bounds keeps SQLite from picking idx_usage_time (which forced a temp B-tree
    // sort per page); keyset seeks directly on the unique PRIMARY KEY index of id.
    const exportWhere = whereSql.replace(/\btimestamp (>=|<=) \?/g, '+timestamp $1 ?');
    const keysetSql = lastId !== null ? ' AND id < ?' : '';
    const pageParams: Array<string | number> = lastId !== null
      ? [...params, watermark, lastId, limit]
      : [...params, watermark, limit];
    return this.db.prepare(
      `SELECT * FROM usage_attempts WHERE ${exportWhere} AND rowid <= ?${keysetSql} ORDER BY id DESC LIMIT ?`,
    ).all(...pageParams) as Array<Record<string, unknown>>;
  }

  async *exportUsageBatches(
    filter: AnalyticsFilter,
    format: 'csv' | 'json',
    opts?: { pageSize?: number; signal?: AbortSignal },
  ): AsyncGenerator<{ text: string; records: number; kind: 'header' | 'data' | 'meta' }> {
    const { fromIso, toIso } = resolveDateBounds(filter);
    const { sql, params } = buildWhereClause(filter, fromIso, toIso);
    const pageSize = Math.max(1, Math.min(2000, Math.floor(opts?.pageSize ?? 500)));
    const watermark = Number((this.db.prepare('SELECT COALESCE(MAX(rowid), 0) AS m FROM usage_attempts').get() as { m?: number }).m ?? 0);
    let lastId: string | null = null;
    let totalCount = 0;

    if (format === 'csv') {
      yield { kind: 'header', text: USAGE_EXPORT_HEADERS.join(',') + '\n', records: 0 };
      while (!opts?.signal?.aborted) {
        const rows = this.fetchExportPage(sql, params, watermark, lastId, pageSize);
        if (rows.length === 0) break;
        const text = rows.map((row) => {
          const r = rowToAttempt(row);
          return USAGE_EXPORT_HEADERS.map((h) => csvEscape((r as unknown as Record<string, unknown>)[h])).join(',');
        }).join('\n') + '\n';
        totalCount += rows.length;
        lastId = String(rows[rows.length - 1]!.id);
        yield { kind: 'data', text, records: rows.length };
        if (rows.length < pageSize) break;
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      return;
    }

    yield {
      kind: 'meta',
      text: `{"exportedAt":${JSON.stringify(new Date().toISOString())},"filter":${JSON.stringify(filter)},"records":[`,
      records: 0,
    };
    let firstBatch = true;
    while (!opts?.signal?.aborted) {
      const rows = this.fetchExportPage(sql, params, watermark, lastId, pageSize);
      if (rows.length === 0) break;
      const jsonBatch = rows.map((row) => JSON.stringify(rowToAttempt(row))).join(',');
      totalCount += rows.length;
      lastId = String(rows[rows.length - 1]!.id);
      yield { kind: 'data', text: (firstBatch ? '' : ',') + jsonBatch, records: rows.length };
      firstBatch = false;
      if (rows.length < pageSize) break;
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    if (!opts?.signal?.aborted) {
      yield { kind: 'meta', text: `],"count":${totalCount}}`, records: 0 };
    }
  }

  exportUsage(filter: AnalyticsFilter, format: 'csv' | 'json'): string {
    const { fromIso, toIso } = resolveDateBounds(filter);
    const { sql, params } = buildWhereClause(filter, fromIso, toIso);
    const pageSize = 500;
    const watermark = Number((this.db.prepare('SELECT COALESCE(MAX(rowid), 0) AS m FROM usage_attempts').get() as { m?: number }).m ?? 0);
    let lastId: string | null = null;
    if (format === 'json') {
      const all: UsageAttemptRecord[] = [];
      while (true) {
        const rows = this.fetchExportPage(sql, params, watermark, lastId, pageSize);
        if (rows.length === 0) break;
        for (const r of rows) all.push(rowToAttempt(r));
        lastId = String(rows[rows.length - 1]!.id);
        if (rows.length < pageSize) break;
      }
      return JSON.stringify({ exportedAt: new Date().toISOString(), filter, count: all.length, records: all }, null, 2);
    }
    const lines: string[] = [USAGE_EXPORT_HEADERS.join(',')];
    while (true) {
      const rows = this.fetchExportPage(sql, params, watermark, lastId, pageSize);
      if (rows.length === 0) break;
      for (const row of rows) {
        const r = rowToAttempt(row);
        lines.push(USAGE_EXPORT_HEADERS.map((h) => csvEscape((r as unknown as Record<string, unknown>)[h])).join(','));
      }
      lastId = String(rows[rows.length - 1]!.id);
      if (rows.length < pageSize) break;
    }
    return lines.join('\n') + '\n';
  }

  async refreshAccountQuota(opts: {
    connectionId: string;
    providerId: string;
    apiKey: string | null;
    baseUrl?: string | null;
    binaryPath?: string | null;
    cliKind?: string | null;
    extraEnv?: Record<string, string>;
    expectedAccountId?: string | null;
    fetchFn?: typeof fetch;
    isCurrent?: () => boolean;
  }): Promise<LiveQuotaSyncResult> {
    const gen = (this.quotaSyncGenerations.get(opts.connectionId) ?? 0) + 1;
    this.quotaSyncGenerations.set(opts.connectionId, gen);
    let expectedAccountId = opts.expectedAccountId ?? null;
    if (!expectedAccountId) {
      const prevRow = this.db.prepare(
        'SELECT snapshot_json FROM account_quota_snapshots WHERE connection_id = ?',
      ).get(opts.connectionId) as { snapshot_json?: string } | undefined;
      if (prevRow?.snapshot_json) {
        try {
          const prev = JSON.parse(prevRow.snapshot_json) as { accountId?: string | null };
          if (typeof prev.accountId === 'string' && prev.accountId) expectedAccountId = prev.accountId;
        } catch { /* ignore */ }
      }
    }
    const { isCurrent, ...fetchOpts } = opts;
    const res = await fetchOfficialAccountQuota({ ...fetchOpts, expectedAccountId });
    let stillCurrent = this.quotaSyncGenerations.get(opts.connectionId) === gen;
    if (stillCurrent && isCurrent) {
      try { stillCurrent = isCurrent(); } catch { stillCurrent = false; }
    }
    if (!stillCurrent) {
      // Superseded by a newer sync or connection deleted/credentials rotated: never overwrite current snapshot.
      return { ...res, stale: true };
    }
    const now = new Date().toISOString();
    if (res.error) {
      // Preserve last valid snapshot on transient failure; record last_error so UI shows Stale.
      this.db.prepare(
        `INSERT INTO account_quota_snapshots (connection_id, provider_id, snapshot_json, last_synced_at, last_error, updated_at)
         VALUES (?, ?, '{}', NULL, ?, ?)
         ON CONFLICT(connection_id) DO UPDATE SET
           last_error = excluded.last_error,
           updated_at = excluded.updated_at`,
      ).run(opts.connectionId, opts.providerId, res.error, now);
      return res;
    }
    this.db.prepare(
      `INSERT INTO account_quota_snapshots (connection_id, provider_id, snapshot_json, last_synced_at, last_error, updated_at)
       VALUES (?, ?, ?, ?, NULL, ?)
       ON CONFLICT(connection_id) DO UPDATE SET
         snapshot_json = excluded.snapshot_json,
         last_synced_at = excluded.last_synced_at,
         last_error = NULL,
         updated_at = excluded.updated_at`,
    ).run(
      opts.connectionId,
      opts.providerId,
      JSON.stringify({
        accountId: res.accountId ?? null,
        balanceNusd: res.balanceNusd,
        remainingCredits: res.remainingCredits,
        currency: res.currency,
        subscriptionPlan: res.subscriptionPlan,
        windows: res.windows,
        lifetimeTokens: res.lifetimeTokens ?? null,
        peakDailyTokens: res.peakDailyTokens ?? null,
        currentStreakDays: res.currentStreakDays ?? null,
        longestStreakDays: res.longestStreakDays ?? null,
        dashboardUrl: res.dashboardUrl ?? null,
        syncMethod: res.syncMethod ?? (res.supported ? 'api' : 'unavailable'),
      }),
      now,
      now,
    );
    return res;
  }

  importExternalBenchmarkResults(results: ExternalBenchmarkResult[]): { imported: number } {
    const stmt = this.db.prepare(
      `INSERT INTO benchmark_results_external (
        id, source_id, benchmark_name, benchmark_version, provider_id, model_version,
        score, score_unit, evaluation_date, evaluation_config, source_url, last_updated, verification_status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        score = excluded.score,
        evaluation_date = excluded.evaluation_date,
        evaluation_config = excluded.evaluation_config,
        last_updated = excluded.last_updated,
        verification_status = excluded.verification_status`,
    );
    let count = 0;
    for (const r of results) {
      stmt.run(
        r.id, r.sourceId, r.benchmarkName, r.benchmarkVersion ?? null, r.providerId ?? null,
        r.modelVersion, r.score, r.scoreUnit ?? '%', r.evaluationDate ?? null,
        r.evaluationConfig ?? null, r.sourceUrl, r.lastUpdated, r.verificationStatus,
      );
      count++;
    }
    return { imported: count };
  }

  deleteExternalBenchmarkResult(id: string): boolean {
    const info = this.db.prepare('DELETE FROM benchmark_results_external WHERE id = ?').run(id);
    return Number(info.changes ?? 0) > 0;
  }

  deleteUsageData(opts?: { beforeIso?: string }): { deleted: number } {
    if (opts?.beforeIso) {
      const info = this.db.prepare('DELETE FROM usage_attempts WHERE timestamp < ?').run(opts.beforeIso);
      return { deleted: Number(info.changes ?? 0) };
    }
    const info = this.db.prepare('DELETE FROM usage_attempts').run();
    return { deleted: Number(info.changes ?? 0) };
  }

  getAccountsAndLimits(connections: ProviderConnectionPublic[]): AccountQuotaSnapshot[] {
    const now = Date.now();
    return connections.map((conn) => {
      const cap = getProviderUsageCapability(conn.providerId, conn.method);
      const snapRow = this.db.prepare(
        'SELECT snapshot_json, last_synced_at, last_error FROM account_quota_snapshots WHERE connection_id = ?',
      ).get(conn.id) as { snapshot_json?: string; last_synced_at?: string | null; last_error?: string | null } | undefined;
      let parsed: Partial<AccountQuotaSnapshot> = {};
      if (snapRow?.snapshot_json) {
        try { parsed = JSON.parse(snapRow.snapshot_json) as Partial<AccountQuotaSnapshot>; } catch { /* ignore */ }
      }
      const usageRows = this.db.prepare(
        `SELECT COUNT(*) AS cnt, SUM(total_tokens) AS toks,
                GROUP_CONCAT(estimated_api_cost_nusd) AS est_costs
         FROM usage_attempts WHERE connection_id = ?`,
      ).get(conn.id) as { cnt?: number; toks?: number | null; est_costs?: string | null } | undefined;
      let estCost: string | null = null;
      if (usageRows?.est_costs) {
        const parts = usageRows.est_costs.split(',').filter(Boolean);
        if (parts.length > 0) estCost = sumNusdNullable(parts);
      }
      const lastSyncedAt = snapRow?.last_synced_at ?? null;
      const lastError = snapRow?.last_error ?? null;
      const stale = Boolean(lastError && lastSyncedAt) || (lastSyncedAt ? now - new Date(lastSyncedAt).getTime() > 30 * 60_000 : false);
      const totalUsageNote =
        cap.accountQuota === 'provider_reported' || cap.accountBalance === 'provider_reported' || parsed.syncMethod === 'app-server'
          ? 'Synced via official provider interface. Kimia activity is shown in the Activity tab.'
          : (conn.providerId === 'moonshot' && !conn.hasSecret
            ? 'Kimi Code CLI runs /usage only in its fullscreen TUI; no non-interactive quota API.'
            : conn.providerId === 'anthropic'
              ? 'Claude Code requires folder trust before /usage; no non-interactive quota flag.'
              : 'No official non-interactive quota API exposed by this provider.');
      const defaultDashboardUrl =
        conn.providerId === 'openai' ? 'https://chatgpt.com/codex/settings/usage'
          : conn.providerId === 'gapcode' ? 'https://gapgpt.ir/platform-v2/tokens'
            : conn.providerId === 'moonshot' ? 'https://platform.kimi.ai'
              : conn.providerId === 'anthropic' ? 'https://claude.ai/settings/usage'
                : conn.providerId === 'cursor' ? 'https://www.cursor.com/settings'
                  : null;
      const canSync =
        ((conn.cliKind === 'codex' || conn.cliKind === 'gapcode') && Boolean(conn.binaryPath))
        || (conn.hasSecret && (conn.providerId === 'openrouter' || conn.providerId === 'deepseek' || conn.providerId === 'moonshot'));
      return {
        connectionId: conn.id,
        providerId: conn.providerId,
        accountLabel: conn.accountLabel || conn.label,
        accountStatus: conn.status,
        subscriptionPlan: parsed.subscriptionPlan ?? null,
        balanceNusd: parsed.balanceNusd ?? null,
        remainingCredits: parsed.remainingCredits ?? null,
        currency: parsed.currency ?? 'USD',
        billingPeriodStart: parsed.billingPeriodStart ?? null,
        billingPeriodEnd: parsed.billingPeriodEnd ?? null,
        subscriptionExpiresAt: parsed.subscriptionExpiresAt ?? null,
        windows: Array.isArray(parsed.windows) ? parsed.windows : [],
        availableModelsCount: conn.models.length,
        kimiaRecordedRequests: Number(usageRows?.cnt ?? 0),
        kimiaRecordedTokens: usageRows?.toks === null || usageRows?.toks === undefined ? null : Number(usageRows.toks),
        kimiaEstimatedCostNusd: estCost,
        providerTotalUsageNote: totalUsageNote,
        quotaSupport: cap.accountQuota,
        balanceSupport: cap.accountBalance,
        canSync,
        stale,
        lastSyncedAt,
        lastError,
        accountId: parsed.accountId ?? null,
        lifetimeTokens: typeof parsed.lifetimeTokens === 'number' ? parsed.lifetimeTokens : null,
        peakDailyTokens: typeof parsed.peakDailyTokens === 'number' ? parsed.peakDailyTokens : null,
        currentStreakDays: typeof parsed.currentStreakDays === 'number' ? parsed.currentStreakDays : null,
        longestStreakDays: typeof parsed.longestStreakDays === 'number' ? parsed.longestStreakDays : null,
        dashboardUrl: parsed.dashboardUrl ?? defaultDashboardUrl,
        syncMethod: parsed.syncMethod ?? null,
      };
    });
  }

  listBudgets(): BudgetRule[] {
    const rows = this.db.prepare('SELECT * FROM insights_budgets ORDER BY created_at DESC').all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      scopeType: String(r.scope_type) as BudgetRule['scopeType'],
      scopeId: r.scope_id ? String(r.scope_id) : null,
      period: String(r.period) as BudgetRule['period'],
      limitNusd: String(r.limit_nusd),
      warningThresholdPct: Number(r.warning_threshold_pct ?? 80),
      hardLimit: Number(r.hard_limit ?? 0) === 1,
      enabled: Number(r.enabled ?? 1) === 1,
      currency: String(r.currency || 'USD'),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }));
  }

  upsertBudget(input: Omit<BudgetRule, 'id' | 'createdAt' | 'updatedAt'> & { id?: string }): BudgetRule {
    const now = new Date().toISOString();
    const id = input.id || `bgt_${crypto.randomUUID().slice(0, 12)}`;
    const existing = this.db.prepare('SELECT created_at FROM insights_budgets WHERE id = ?').get(id) as { created_at?: string } | undefined;
    const createdAt = existing?.created_at ?? now;
    this.db.prepare(
      `INSERT INTO insights_budgets (id, name, scope_type, scope_id, period, limit_nusd, warning_threshold_pct, hard_limit, enabled, currency, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name, scope_type = excluded.scope_type, scope_id = excluded.scope_id,
         period = excluded.period, limit_nusd = excluded.limit_nusd, warning_threshold_pct = excluded.warning_threshold_pct,
         hard_limit = excluded.hard_limit, enabled = excluded.enabled, currency = excluded.currency, updated_at = excluded.updated_at`,
    ).run(id, input.name, input.scopeType, input.scopeId ?? null, input.period, input.limitNusd, input.warningThresholdPct, input.hardLimit ? 1 : 0, input.enabled ? 1 : 0, input.currency, createdAt, now);
    return { ...input, id, scopeId: input.scopeId ?? null, createdAt, updatedAt: now };
  }

  deleteBudget(id: string): boolean {
    const info = this.db.prepare('DELETE FROM insights_budgets WHERE id = ?').run(id);
    return Number(info.changes ?? 0) > 0;
  }

  evaluateBudgets(): BudgetEvaluation[] {
    const rules = this.listBudgets().filter((r) => r.enabled);
    return rules.map((rule) => {
      const preset = rule.period === 'daily' ? 'today' : rule.period === 'weekly' ? 'this_week' : 'this_month';
      const filter: AnalyticsFilter = {
        preset,
        agentId: rule.scopeType === 'agent' && rule.scopeId ? rule.scopeId : undefined,
        projectId: rule.scopeType === 'project' && rule.scopeId ? rule.scopeId : undefined,
      };
      const { fromIso, toIso } = resolveDateBounds(filter);
      const { sql, params } = buildWhereClause(filter, fromIso, toIso);
      const rows = this.db.prepare(
        `SELECT actual_reported_cost_nusd, estimated_api_cost_nusd, cost_kind
         FROM usage_attempts WHERE ${sql}`,
      ).all(...params) as Array<{ actual_reported_cost_nusd: string | null; estimated_api_cost_nusd: string | null; cost_kind: string }>;

      // Effective per-request spend: actual_reported takes strict precedence over estimated_api.
      // NEVER add both values from the same request (prevents double counting).
      // Subscription and local_unpriced rows are excluded from billable API budget spend.
      let actualAcc = 0n;
      let estimatedOnlyAcc = 0n;
      let effectiveAcc = 0n;
      let unpricedRequests = 0;

      for (const r of rows) {
        if (r.cost_kind === 'subscription_included' || r.cost_kind === 'local_unpriced') continue;
        if (r.actual_reported_cost_nusd !== null && r.actual_reported_cost_nusd !== '') {
          try {
            const v = BigInt(r.actual_reported_cost_nusd);
            actualAcc += v;
            effectiveAcc += v;
          } catch {
            unpricedRequests++;
          }
        } else if (r.estimated_api_cost_nusd !== null && r.estimated_api_cost_nusd !== '') {
          try {
            const v = BigInt(r.estimated_api_cost_nusd);
            estimatedOnlyAcc += v;
            effectiveAcc += v;
          } catch {
            unpricedRequests++;
          }
        } else {
          unpricedRequests++;
        }
      }

      const spent = effectiveAcc.toString();
      const actual = actualAcc.toString();
      const est = estimatedOnlyAcc.toString();
      const limitNum = nusdToUsdNumber(rule.limitNusd) ?? 0;
      const spentNum = nusdToUsdNumber(spent) ?? 0;
      const pct = limitNum > 0 ? Math.round((spentNum / limitNum) * 1000) / 10 : null;
      let status: BudgetEvaluation['status'] = 'ok';
      let note = rule.hardLimit ? 'Advisory pre-check active (actual spend depends on provider billing).' : 'Advisory budget warning only.';
      if (pct !== null && pct >= 100) {
        status = 'exceeded';
      } else if (pct !== null && pct >= rule.warningThresholdPct) {
        status = 'warning';
      } else if (unpricedRequests > 0) {
        // Never declare a budget definitively OK when some requests have unknown cost.
        status = 'indeterminate';
        note = `Incomplete cost data: ${unpricedRequests} request(s) lack pricing data, so budget compliance cannot be guaranteed.`;
      }
      return {
        rule,
        spentNusd: spent,
        actualSpentNusd: actual,
        estimatedSpentNusd: est,
        unpricedRequests,
        percentUsed: pct,
        status,
        note,
      };
    });
  }

  getModelCatalog(connections: ProviderConnectionPublic[]): ModelCatalogEntry[] {
    const map = new Map<string, ModelCatalogEntry>();
    for (const conn of connections) {
      for (const m of conn.models) {
        const key = `${conn.providerId}:${m.id}`;
        const existing = map.get(key);
        if (existing) {
          if (!existing.connectedConnectionIds.includes(conn.id)) existing.connectedConnectionIds.push(conn.id);
          existing.isConnected = true;
          continue;
        }
        const pricing = this.lookupPricingRule(conn.providerId, m.id);
        const perf = this.db.prepare(
          `SELECT AVG(duration_ms) AS dur, AVG(tokens_per_second) AS tps
           FROM usage_attempts WHERE provider_id = ? AND (served_model = ? OR requested_model = ?)`,
        ).get(conn.providerId, m.id, m.id) as { dur?: number | null; tps?: number | null } | undefined;
        const extCount = this.db.prepare(
          'SELECT COUNT(*) AS c FROM benchmark_results_external WHERE model_version = ?',
        ).get(m.id) as { c?: number } | undefined;
        const labCount = this.db.prepare(
          'SELECT COUNT(*) AS c FROM benchmark_case_results WHERE provider_id = ? AND model_id = ?',
        ).get(conn.providerId, m.id) as { c?: number } | undefined;

        map.set(key, {
          id: key,
          providerId: conn.providerId,
          modelId: m.id,
          displayName: m.label || m.id,
          exactVersion: null,
          aliases: [],
          releaseDate: null,
          contextWindow: m.contextLength ?? null,
          maxOutputTokens: null,
          reasoningSupport: null,
          toolCalling: typeof m.supportsTools === 'boolean' ? m.supportsTools : null,
          structuredOutput: null,
          vision: null,
          audio: null,
          multilingualSupport: null,
          streaming: conn.capabilities.streaming,
          pricing,
          avgLatencyMs: perf?.dur === null || perf?.dur === undefined ? null : Math.round(Number(perf.dur)),
          avgTokensPerSecond: perf?.tps === null || perf?.tps === undefined ? null : Number(Number(perf.tps).toFixed(2)),
          connectedConnectionIds: [conn.id],
          isConnected: conn.status === 'connected' || conn.status === 'ready',
          isFree: typeof m.free === 'boolean' ? m.free : (pricing?.isFreeTier ?? null),
          externalBenchmarksCount: Number(extCount?.c ?? 0),
          kimiaBenchmarksCount: Number(labCount?.c ?? 0),
          source: 'Connected account discovery',
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => a.providerId.localeCompare(b.providerId) || a.modelId.localeCompare(b.modelId));
  }

  listExternalBenchmarkResults(): ExternalBenchmarkResult[] {
    const rows = this.db.prepare('SELECT * FROM benchmark_results_external ORDER BY benchmark_name, score DESC').all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      sourceId: String(r.source_id),
      benchmarkName: String(r.benchmark_name),
      benchmarkVersion: r.benchmark_version ? String(r.benchmark_version) : null,
      providerId: r.provider_id ? String(r.provider_id) : null,
      modelVersion: String(r.model_version),
      score: Number(r.score),
      scoreUnit: String(r.score_unit || '%'),
      evaluationDate: r.evaluation_date ? String(r.evaluation_date) : null,
      evaluationConfig: r.evaluation_config ? String(r.evaluation_config) : null,
      sourceUrl: String(r.source_url),
      lastUpdated: String(r.last_updated),
      verificationStatus: String(r.verification_status) as ExternalBenchmarkResult['verificationStatus'],
    }));
  }

  estimateBenchmarkRun(config: BenchmarkRunConfig): BenchmarkCostEstimate {
    return estimateBenchmarkRunCost(config, (p, m) => this.lookupPricingRule(p, m));
  }

  listBenchmarkRuns(): BenchmarkRunSummary[] {
    const rows = this.db.prepare('SELECT * FROM benchmark_runs ORDER BY started_at DESC LIMIT 100').all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      suiteVersion: String(r.suite_version),
      status: String(r.status) as BenchmarkRunSummary['status'],
      configJson: String(r.config_json),
      totalCases: Number(r.total_cases ?? 0),
      completedCases: Number(r.completed_cases ?? 0),
      passedCases: Number(r.passed_cases ?? 0),
      failedCases: Number(r.failed_cases ?? 0),
      blockedCases: Number(r.blocked_cases ?? 0),
      totalTokens: r.total_tokens === null || r.total_tokens === undefined ? null : Number(r.total_tokens),
      totalCostNusd: r.total_cost_nusd ? String(r.total_cost_nusd) : null,
      environmentNote: String(r.environment_note || ''),
      startedAt: String(r.started_at),
      finishedAt: r.finished_at ? String(r.finished_at) : null,
      error: r.error ? String(r.error) : null,
    }));
  }

  cancelBenchmarkRun(runId: string): boolean {
    const ac = this.activeBenchmarkAborts.get(runId);
    if (ac) {
      ac.abort();
      this.activeBenchmarkAborts.delete(runId);
    }
    const info = this.db.prepare(
      `UPDATE benchmark_runs SET status = 'cancelled', finished_at = ? WHERE id = ? AND status IN ('pending', 'running')`,
    ).run(new Date().toISOString(), runId);
    return Number(info.changes ?? 0) > 0;
  }

  getBenchmarkRunDetails(runId: string): { run: BenchmarkRunSummary | null; cases: Array<Record<string, unknown>> } {
    const run = this.listBenchmarkRuns().find((r) => r.id === runId) ?? null;
    const rows = this.db.prepare(
      'SELECT * FROM benchmark_case_results WHERE run_id = ? ORDER BY created_at ASC',
    ).all(runId) as Array<Record<string, unknown>>;
    return { run, cases: rows };
  }

  reviewBenchmarkCase(caseResultId: string, review: { passed: boolean; score: number; note?: string }): boolean {
    const row = this.db.prepare('SELECT run_id, status FROM benchmark_case_results WHERE id = ?').get(caseResultId) as { run_id?: string; status?: string } | undefined;
    if (!row?.run_id) return false;
    // NEVER allow flipping a blocked (unsafe code-execution) case to passed/failed via human review!
    if (row.status === 'blocked') return false;
    const clampedScore = Math.max(0, Math.min(100, review.score));
    const status = review.passed ? 'passed' : 'failed';
    const info = this.db.prepare(
      `UPDATE benchmark_case_results SET status = ?, passed = ?, quality_score = ?, eval_note = ? WHERE id = ?`,
    ).run(status, review.passed ? 1 : 0, clampedScore, review.note ?? 'Human rubric review', caseResultId);
    if (Number(info.changes ?? 0) > 0) {
      const counts = this.db.prepare(
        `SELECT
           SUM(CASE WHEN status = 'passed' THEN 1 ELSE 0 END) AS p,
           SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS f,
           SUM(CASE WHEN status = 'blocked' THEN 1 ELSE 0 END) AS b
         FROM benchmark_case_results WHERE run_id = ?`,
      ).get(row.run_id) as { p?: number; f?: number; b?: number };
      this.db.prepare(
        `UPDATE benchmark_runs SET passed_cases = ?, failed_cases = ?, blocked_cases = ? WHERE id = ?`,
      ).run(Number(counts.p ?? 0), Number(counts.f ?? 0), Number(counts.b ?? 0), row.run_id);
      return true;
    }
    return false;
  }

  private preflightBenchmarkConfig(config: BenchmarkRunConfig): BenchmarkPreflight {
    if (!config.confirmedCost) {
      throw new Error('Benchmark execution requires explicit cost confirmation (confirmedCost: true).');
    }
    let budgetLimit: bigint | null = null;
    if (config.maxBudgetNusd !== null && config.maxBudgetNusd !== undefined) {
      if (typeof config.maxBudgetNusd !== 'string' || !MAX_BUDGET_NUSD_RE.test(config.maxBudgetNusd)) {
        throw new Error('maxBudgetNusd must be a positive integer nanodollar string (or null for deliberately no dollar budget cap).');
      }
      budgetLimit = BigInt(config.maxBudgetNusd);
    }
    if (!Array.isArray(config.categories) || config.categories.length === 0) {
      throw new Error('At least one benchmark category is required.');
    }
    for (const cat of config.categories) {
      if (!BenchmarkCategorySchema.safeParse(cat).success) {
        throw new Error(`Invalid benchmark category: ${String(cat)}`);
      }
    }
    if (new Set(config.categories).size !== config.categories.length) {
      throw new Error('Duplicate benchmark categories are not allowed.');
    }
    if (!Array.isArray(config.targets) || config.targets.length === 0) {
      throw new Error('At least one benchmark target is required.');
    }
    if (!Number.isInteger(config.trials) || config.trials < 1 || config.trials > 5) {
      throw new Error('trials must be an integer between 1 and 5.');
    }
    if (!Number.isInteger(config.maxRequests) || config.maxRequests < 1 || config.maxRequests > 500) {
      throw new Error('maxRequests must be an integer between 1 and 500.');
    }
    if (!Number.isInteger(config.maxTotalTokens) || config.maxTotalTokens < 100 || config.maxTotalTokens > 5_000_000) {
      throw new Error('maxTotalTokens must be an integer between 100 and 5000000.');
    }
    if (!Number.isInteger(config.timeoutMs) || config.timeoutMs < 10) {
      throw new Error('timeoutMs must be an integer >= 10.');
    }

    const seen = new Set<string>();
    const resolvedTargets = new Map<string, ResolvedBenchmarkTarget>();
    for (const t of config.targets) {
      const connectionId = typeof t.connectionId === 'string' ? t.connectionId.trim() : '';
      const providerId = typeof t.providerId === 'string' ? t.providerId.trim() : '';
      const modelId = typeof t.modelId === 'string' ? t.modelId.trim() : '';
      if (!connectionId || !providerId || !modelId) {
        throw new Error('Every benchmark target requires non-empty connectionId, providerId and modelId.');
      }
      const key = `${connectionId}::${modelId}`;
      if (seen.has(key)) {
        throw new Error(`Duplicate benchmark target: ${connectionId} / ${modelId}`);
      }
      seen.add(key);

      let transportKind = 'api';
      let apiStyle: BenchmarkApiStyle = 'openai';
      if (this.options?.getConnection) {
        const conn = this.options.getConnection(connectionId);
        if (!conn) throw new Error(`Connection not found: ${connectionId}`);
        if (conn.providerId !== providerId) {
          throw new Error(`Target providerId ${providerId} does not match connection ${connectionId} provider ${conn.providerId}.`);
        }
        if (conn.transportKind !== 'api' && conn.transportKind !== 'local') {
          throw new Error(`Unsupported transport "${conn.transportKind}" for benchmark target ${connectionId}: automated execution supports API and Local connections only.`);
        }
        transportKind = conn.transportKind;
        const resolvedStyle = (conn.apiStyle ?? (conn.transportKind === 'local' ? 'ollama' : 'openai')) as BenchmarkApiStyle;
        if (!BENCHMARK_API_STYLES.includes(resolvedStyle)) {
          throw new Error(`Unsupported output-token limiting / API style "${String(conn.apiStyle)}" for connection ${connectionId}.`);
        }
        apiStyle = resolvedStyle;
        const allowedModels = new Set<string>((conn.models ?? []).map((m) => m.id).filter(Boolean));
        if (conn.defaultModel) allowedModels.add(conn.defaultModel);
        for (const m of (conn.customModelsText ?? '').split(/[\s,]+/)) if (m) allowedModels.add(m);
        if (allowedModels.size > 0 && !allowedModels.has(modelId)) {
          throw new Error(`Requested model ${modelId} is not available on connection ${connectionId}.`);
        }
      }
      resolvedTargets.set(key, { apiStyle, transportKind });
    }
    return { budgetLimit, resolvedTargets };
  }

  private estimateCaseReservation(
    target: { providerId: string; modelId: string },
    benchCase: BenchmarkCase,
    transportKind: string,
    apiStyle: BenchmarkApiStyle,
  ): { ok: boolean; reserveCostNusd: bigint; reason?: string } {
    if (transportKind === 'local') return { ok: true, reserveCostNusd: 0n };
    const rule = this.lookupPricingRule(target.providerId, target.modelId);
    if (!rule) {
      return {
        ok: false,
        reserveCostNusd: 0n,
        reason: `Cannot guarantee maxBudgetNusd: pricing is unavailable for ${target.providerId}:${target.modelId}. Remove budget cap or sync pricing first.`,
      };
    }
    if (rule.isFreeTier) return { ok: true, reserveCostNusd: 0n };
    if (rule.billingModel === 'local') return { ok: true, reserveCostNusd: 0n };
    if (rule.billingModel === 'subscription') {
      return {
        ok: false,
        reserveCostNusd: 0n,
        reason: `Cannot guarantee maxBudgetNusd: subscription billing has no known per-token marginal pricing for ${target.providerId}:${target.modelId}.`,
      };
    }
    const priceOk = (v: string | null) => typeof v === 'string' && /^\d+$/.test(v);
    if (!priceOk(rule.outputNusdPer1M)) {
      return {
        ok: false,
        reserveCostNusd: 0n,
        reason: `Cannot guarantee maxBudgetNusd: incomplete pricing (missing output price) for ${target.providerId}:${target.modelId}.`,
      };
    }
    if (!priceOk(rule.inputNusdPer1M)) {
      return {
        ok: false,
        reserveCostNusd: 0n,
        reason: `Cannot guarantee maxBudgetNusd: incomplete pricing (missing input price) for ${target.providerId}:${target.modelId}.`,
      };
    }
    const est = calculateCostNusd(rule, {
      inputTokens: benchCase.estimatedInputTokens,
      outputTokens: benchCase.estimatedMaxOutputTokens,
      billingModel: rule.billingModel,
      apiStyle,
    });
    if (est.estimatedApiCostNusd === null) {
      return {
        ok: false,
        reserveCostNusd: 0n,
        reason: `Cannot guarantee maxBudgetNusd: cost could not be computed from pricing for ${target.providerId}:${target.modelId}.`,
      };
    }
    return { ok: true, reserveCostNusd: BigInt(est.estimatedApiCostNusd) };
  }

  /**
   * Non-blocking launcher: validates before creating the run record, starts execution in the background,
   * and returns immediately with the runId so the UI can show live progress and Cancel right away.
   */
  startBenchmarkRunAsync(
    config: BenchmarkRunConfig,
    executeCaseFn: ExecuteBenchmarkCaseFn,
  ): BenchmarkRunSummary {
    const preflight = this.preflightBenchmarkConfig(config);
    const run = this.createBenchmarkRunRecord(config);
    const ac = new AbortController();
    this.activeBenchmarkAborts.set(run.id, ac);
    this.db.prepare(`UPDATE benchmark_runs SET status = 'running' WHERE id = ?`).run(run.id);
    void this.runBenchmarkLoop(run.id, config, ac, executeCaseFn, preflight).catch((err) => {
      this.activeBenchmarkAborts.delete(run.id);
      this.db.prepare(`UPDATE benchmark_runs SET status = 'failed', finished_at = ?, error = ? WHERE id = ? AND status IN ('pending', 'running')`)
        .run(new Date().toISOString(), (err as Error).message.slice(0, 300), run.id);
    });
    return { ...run, status: 'running' };
  }

  async createAndRunBenchmark(
    config: BenchmarkRunConfig,
    executeCaseFn: ExecuteBenchmarkCaseFn,
  ): Promise<BenchmarkRunSummary> {
    const preflight = this.preflightBenchmarkConfig(config);
    const run = this.createBenchmarkRunRecord(config);
    const ac = new AbortController();
    this.activeBenchmarkAborts.set(run.id, ac);
    this.db.prepare(`UPDATE benchmark_runs SET status = 'running' WHERE id = ?`).run(run.id);
    return this.runBenchmarkLoop(run.id, config, ac, executeCaseFn, preflight);
  }

  private async runBenchmarkLoop(
    runId: string,
    config: BenchmarkRunConfig,
    ac: AbortController,
    executeCaseFn: ExecuteBenchmarkCaseFn,
    preflight: BenchmarkPreflight,
  ): Promise<BenchmarkRunSummary> {
    const cases = KIMIA_BENCHMARK_CASES.filter((c) => config.categories.includes(c.category));
    let completed = 0;
    let passed = 0;
    let failed = 0;
    let blocked = 0;
    let totalTokensAcc = 0;
    let anyTokens = false;
    let budgetTokensAcc = 0;
    let totalCostAcc = 0n;
    let budgetCostAcc = 0n;
    let requestsSent = 0;
    let terminalStatus: BenchmarkRunSummary['status'] = 'completed';
    let runError: string | null = null;
    const budgetLimit = preflight.budgetLimit;

    const accountForAttempt = (
      attempt: UsageAttemptRecord,
      tokenReserve: number,
      costReserve: bigint,
    ): string | null => {
      const completeUsage = attempt.inputTokens !== null && attempt.outputTokens !== null;
      if (attempt.totalTokens !== null) {
        totalTokensAcc += attempt.totalTokens;
        anyTokens = true;
      }
      const knownTokens = attempt.totalTokens ?? 0;
      budgetTokensAcc += completeUsage ? knownTokens : Math.max(tokenReserve, knownTokens);

      const cost = attempt.actualReportedCostNusd ?? attempt.estimatedApiCostNusd;
      const knownCost = BigInt(cost ?? '0');
      totalCostAcc += knownCost;
      // Partial usage can produce a price for just one side of the request.
      // Keep the reservation unless the provider reported a higher cost.
      budgetCostAcc += (!completeUsage || cost === null) && costReserve > knownCost
        ? costReserve
        : knownCost;
      return cost;
    };

    const syncRunCounters = () => {
      this.db.prepare(
        `UPDATE benchmark_runs SET completed_cases = ?, passed_cases = ?, failed_cases = ?, blocked_cases = ?, total_tokens = ?, total_cost_nusd = ? WHERE id = ?`,
      ).run(completed, passed, failed, blocked, anyTokens ? totalTokensAcc : null, totalCostAcc > 0n ? totalCostAcc.toString() : null, runId);
    };

    try {
      for (const target of config.targets) {
        const resolved = preflight.resolvedTargets.get(`${target.connectionId}::${target.modelId}`) ?? { apiStyle: 'openai' as BenchmarkApiStyle, transportKind: 'api' };
        for (const benchCase of cases) {
          for (let trial = 0; trial < config.trials; trial++) {
            if (ac.signal.aborted) { terminalStatus = 'cancelled'; break; }

            if (benchCase.requiresCodeExecution) {
              this.recordBenchmarkCaseOutcome({
                runId,
                benchCase,
                providerId: target.providerId,
                connectionId: target.connectionId,
                modelId: target.modelId,
                trialIndex: trial,
                responseText: '',
                inputTokens: null,
                outputTokens: null,
                reasoningTokens: null,
                costNusd: null,
                durationMs: 0,
                ttftMs: null,
                tokensPerSecond: null,
              });
              blocked++;
              completed++;
              syncRunCounters();
              continue;
            }

            if (requestsSent >= config.maxRequests) {
              terminalStatus = 'budget_stopped';
              runError = 'Reached maxRequests limit.';
              break;
            }
            const tokenReserve = benchCase.estimatedInputTokens + benchCase.estimatedMaxOutputTokens;
            if (budgetTokensAcc + tokenReserve > config.maxTotalTokens) {
              terminalStatus = 'budget_stopped';
              runError = `Next case (input + max output token reservation of ${tokenReserve}) would exceed maxTotalTokens limit.`;
              break;
            }

            let caseReserveCost = 0n;
            if (budgetLimit !== null) {
              const priceCheck = this.estimateCaseReservation(target, benchCase, resolved.transportKind, resolved.apiStyle);
              if (!priceCheck.ok) {
                terminalStatus = 'budget_stopped';
                runError = priceCheck.reason ?? 'Cannot guarantee maxBudgetNusd.';
                break;
              }
              caseReserveCost = priceCheck.reserveCostNusd;
              if (budgetCostAcc + caseReserveCost > budgetLimit) {
                terminalStatus = 'budget_stopped';
                runError = 'Next case (input + max output cost reservation) would exceed maxBudgetNusd limit.';
                break;
              }
            }

            requestsSent++;
            const caseController = new AbortController();
            let timedOut = false;
            let onCaseAbort!: () => void;
            const abortPromise = new Promise<never>((_, reject) => {
              onCaseAbort = () => reject(new BenchmarkCaseAbortError(timedOut ? 'timeout' : 'cancelled'));
              if (caseController.signal.aborted) onCaseAbort();
              else caseController.signal.addEventListener('abort', onCaseAbort, { once: true });
            });
            const onParentAbort = () => caseController.abort();
            ac.signal.addEventListener('abort', onParentAbort, { once: true });
            const timer = setTimeout(() => {
              timedOut = true;
              caseController.abort();
            }, config.timeoutMs);
            const startedAt = Date.now();

            try {
              const res = await Promise.race([
                executeCaseFn(target, benchCase.prompt, caseController.signal, benchCase.estimatedMaxOutputTokens),
                abortPromise,
              ]);
              if (ac.signal.aborted) throw new BenchmarkCaseAbortError('cancelled');
              if (caseController.signal.aborted) throw new BenchmarkCaseAbortError(timedOut ? 'timeout' : 'cancelled');

              const u = res.usage ?? {};
              const inTok = typeof u.prompt_tokens === 'number' ? u.prompt_tokens : typeof u.input_tokens === 'number' ? u.input_tokens : typeof u.prompt_eval_count === 'number' ? u.prompt_eval_count : null;
              const outTok = typeof u.completion_tokens === 'number' ? u.completion_tokens : typeof u.output_tokens === 'number' ? u.output_tokens : typeof u.eval_count === 'number' ? u.eval_count : null;
              const reasTok = typeof u.reasoning_output_tokens === 'number' ? u.reasoning_output_tokens : null;
              const rule = this.lookupPricingRule(target.providerId, target.modelId);
              const rec = this.recordAttempt({
                requestId: `${runId}:${benchCase.id}:${target.connectionId}:${target.modelId}:${trial}`,
                attemptId: '1',
                turnId: runId,
                providerId: target.providerId,
                connectionId: target.connectionId,
                requestedModel: target.modelId,
                servedModel: target.modelId,
                apiStyle: resolved.apiStyle,
                status: 'completed',
                usageSource: inTok !== null || outTok !== null ? 'provider_reported' : 'unavailable',
                inputTokens: inTok,
                outputTokens: outTok,
                reasoningTokens: reasTok,
                durationMs: res.durationMs,
                isFinal: true,
              }, { billingModel: rule?.billingModel });
              const costStr = accountForAttempt(rec, tokenReserve, caseReserveCost);
              const tps = res.durationMs > 0 && outTok !== null && outTok > 0 ? Number(((outTok / res.durationMs) * 1000).toFixed(2)) : null;

              this.recordBenchmarkCaseOutcome({
                runId,
                benchCase,
                providerId: target.providerId,
                connectionId: target.connectionId,
                modelId: target.modelId,
                trialIndex: trial,
                responseText: res.text,
                inputTokens: inTok,
                outputTokens: outTok,
                reasoningTokens: reasTok,
                costNusd: costStr,
                durationMs: res.durationMs,
                ttftMs: null,
                tokensPerSecond: tps,
              });
              completed++;
              const evalRes = evaluateBenchmarkResponse(benchCase, res.text);
              if (evalRes.passed === true) passed++;
              else if (evalRes.passed === false) failed++;
            } catch (err) {
              const isCancel = ac.signal.aborted || (err instanceof BenchmarkCaseAbortError && err.reason === 'cancelled') || (caseController.signal.aborted && !timedOut);
              const isTimeout = !isCancel && (timedOut || (err instanceof BenchmarkCaseAbortError && err.reason === 'timeout'));
              const partialUsage = ((err as { usage?: Record<string, unknown> | null } | null)?.usage) ?? {};
              const pIn = typeof partialUsage.prompt_tokens === 'number' ? partialUsage.prompt_tokens : typeof partialUsage.input_tokens === 'number' ? partialUsage.input_tokens : null;
              const pOut = typeof partialUsage.completion_tokens === 'number' ? partialUsage.completion_tokens : typeof partialUsage.output_tokens === 'number' ? partialUsage.output_tokens : null;
              const msg = isCancel ? 'Cancelled before completion' : isTimeout ? `Timed out after ${config.timeoutMs} ms; late callback result ignored` : (err as Error).message.slice(0, 300);
              const rule = this.lookupPricingRule(target.providerId, target.modelId);
              const rec = this.recordAttempt({
                requestId: `${runId}:${benchCase.id}:${target.connectionId}:${target.modelId}:${trial}`,
                attemptId: '1',
                turnId: runId,
                providerId: target.providerId,
                connectionId: target.connectionId,
                requestedModel: target.modelId,
                servedModel: target.modelId,
                apiStyle: resolved.apiStyle,
                status: isCancel ? 'cancelled' : isTimeout ? 'timeout' : 'failed',
                usageSource: pIn !== null || pOut !== null ? 'provider_reported' : 'unavailable',
                inputTokens: pIn,
                outputTokens: pOut,
                durationMs: Date.now() - startedAt,
                isFinal: true,
              }, { billingModel: rule?.billingModel });
              const costStr = accountForAttempt(rec, tokenReserve, caseReserveCost);

              completed++;
              if (isCancel) {
                this.recordBenchmarkCaseOutcome({
                  runId, benchCase, providerId: target.providerId, connectionId: target.connectionId, modelId: target.modelId, trialIndex: trial,
                  responseText: '', inputTokens: pIn, outputTokens: pOut, reasoningTokens: null, costNusd: costStr,
                  durationMs: Date.now() - startedAt, ttftMs: null, tokensPerSecond: null,
                  statusOverride: 'cancelled', passedOverride: null, failureReason: msg,
                });
                terminalStatus = 'cancelled';
                syncRunCounters();
                break;
              }
              failed++;
              this.recordBenchmarkCaseOutcome({
                runId, benchCase, providerId: target.providerId, connectionId: target.connectionId, modelId: target.modelId, trialIndex: trial,
                responseText: '', inputTokens: pIn, outputTokens: pOut, reasoningTokens: null, costNusd: costStr,
                durationMs: Date.now() - startedAt, ttftMs: null, tokensPerSecond: null,
                statusOverride: 'failed', passedOverride: false, failureReason: msg,
              });
              runError = msg;
            } finally {
              clearTimeout(timer);
              caseController.signal.removeEventListener('abort', onCaseAbort);
              ac.signal.removeEventListener('abort', onParentAbort);
              syncRunCounters();
            }
          }
          if (terminalStatus !== 'completed') break;
        }
        if (terminalStatus !== 'completed') break;
      }
    } finally {
      this.activeBenchmarkAborts.delete(runId);
      // NEVER overwrite a cancelled status back to completed!
      const cur = this.db.prepare('SELECT status FROM benchmark_runs WHERE id = ?').get(runId) as { status?: string } | undefined;
      if (cur?.status !== 'cancelled') {
        const finalStatus = ac.signal.aborted ? 'cancelled' : terminalStatus;
        this.db.prepare(
          `UPDATE benchmark_runs SET status = ?, finished_at = ?, error = ? WHERE id = ?`,
        ).run(finalStatus, new Date().toISOString(), runError, runId);
      }
    }
    return this.listBenchmarkRuns().find((r) => r.id === runId)!;
  }

  recoverInterruptedBenchmarkRuns(): number {
    const info = this.db.prepare(
      `UPDATE benchmark_runs SET status = 'cancelled', finished_at = ?, error = 'Interrupted by application restart' WHERE status = 'running'`,
    ).run(new Date().toISOString());
    return Number(info.changes ?? 0);
  }

  createBenchmarkRunRecord(config: BenchmarkRunConfig): BenchmarkRunSummary {
    const now = new Date().toISOString();
    const id = `brun_${crypto.randomUUID().slice(0, 12)}`;
    const cases = KIMIA_BENCHMARK_CASES.filter((c) => config.categories.includes(c.category));
    const blockedCount = cases.filter((c) => c.requiresCodeExecution).length * config.targets.length * config.trials;
    const totalCount = cases.length * config.targets.length * config.trials;
    const name = config.name || `Benchmark Run (${config.targets.length} model(s), ${cases.length} case(s))`;
    const envNote = 'Isolated temp workspace. Arbitrary code execution cases are blocked (macOS sandbox-exec deny-list is not a full VM/container sandbox).';
    this.db.prepare(
      `INSERT INTO benchmark_runs (id, name, suite_version, status, config_json, total_cases, completed_cases, passed_cases, failed_cases, blocked_cases, environment_note, started_at)
       VALUES (?, ?, ?, 'pending', ?, ?, 0, 0, 0, ?, ?, ?)`,
    ).run(id, name, KIMIA_BENCHMARK_SUITE_VERSION, JSON.stringify(config), totalCount, blockedCount, envNote, now);
    return {
      id, name, suiteVersion: KIMIA_BENCHMARK_SUITE_VERSION, status: 'pending',
      configJson: JSON.stringify(config), totalCases: totalCount, completedCases: 0,
      passedCases: 0, failedCases: 0, blockedCases: blockedCount, totalTokens: null,
      totalCostNusd: null, environmentNote: envNote, startedAt: now, finishedAt: null, error: null,
    };
  }

  recordBenchmarkCaseOutcome(opts: {
    runId: string;
    benchCase: BenchmarkCase;
    providerId: string;
    connectionId: string;
    modelId: string;
    trialIndex: number;
    responseText: string;
    inputTokens: number | null;
    outputTokens: number | null;
    reasoningTokens: number | null;
    costNusd: string | null;
    durationMs: number | null;
    ttftMs: number | null;
    tokensPerSecond: number | null;
    statusOverride?: 'passed' | 'failed' | 'blocked' | 'awaiting_review' | 'cancelled';
    passedOverride?: boolean | null;
    failureReason?: string | null;
  }): void {
    const evalRes = evaluateBenchmarkResponse(opts.benchCase, opts.responseText);
    const status = opts.benchCase.requiresCodeExecution ? 'blocked' : (opts.statusOverride ?? (evalRes.passed === true ? 'passed' : evalRes.passed === false ? 'failed' : 'awaiting_review'));
    const storedResponse = opts.benchCase.requiresCodeExecution ? null : (opts.responseText || '').slice(0, 4000);
    const passedBit = opts.passedOverride !== undefined
      ? (opts.passedOverride === null ? null : opts.passedOverride ? 1 : 0)
      : (evalRes.passed === null ? null : (evalRes.passed ? 1 : 0));
    const failureReason = opts.failureReason ?? (evalRes.passed === false ? evalRes.note : null);
    const score = opts.statusOverride === 'failed' || opts.statusOverride === 'cancelled' ? (opts.statusOverride === 'failed' ? 0 : null) : evalRes.score;
    this.db.prepare(
      `INSERT INTO benchmark_case_results (
        id, run_id, case_id, category, provider_id, connection_id, model_id, trial_index,
        status, passed, quality_score, input_tokens, output_tokens, reasoning_tokens,
        cost_nusd, duration_ms, ttft_ms, tokens_per_second, failure_reason, eval_method, eval_note, response_text, rubric, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      `bcr_${crypto.randomUUID().slice(0, 12)}`,
      opts.runId,
      opts.benchCase.id,
      opts.benchCase.category,
      opts.providerId,
      opts.connectionId,
      opts.modelId,
      opts.trialIndex,
      status,
      passedBit,
      score,
      opts.inputTokens,
      opts.outputTokens,
      opts.reasoningTokens,
      opts.costNusd,
      opts.durationMs,
      opts.ttftMs,
      opts.tokensPerSecond,
      failureReason,
      opts.benchCase.evalMethod,
      evalRes.note,
      storedResponse,
      opts.benchCase.rubric ?? null,
      new Date().toISOString(),
    );
  }

  getRecommendations(request: RecommendationRequest, connections: ProviderConnectionPublic[]): RecommendationResponse {
    const TASK_CATEGORY_MAP: Record<RecommendationRequest['taskType'], string[]> = {
      coding: ['software_implementation', 'debugging', 'code_review'],
      complex_implementation: ['software_implementation', 'architecture', 'debugging'],
      code_review: ['code_review', 'debugging'],
      research: ['research', 'fact_checking', 'document_understanding'],
      writing: ['professional_writing', 'creative_writing'],
      translation: ['translation', 'persian_language'],
      data_analysis: ['data_analysis', 'mathematics'],
      reasoning: ['logical_reasoning', 'mathematics'],
      everyday_chat: ['instruction_following', 'persian_language'],
      creative_work: ['creative_writing'],
      autonomous_agent_tasks: ['agentic_tool_use', 'structured_output', 'instruction_following'],
    };
    const EXTERNAL_SOURCE_MAP: Record<RecommendationRequest['taskType'], string[]> = {
      coding: ['swe-bench-verified', 'livecodebench', 'terminal-bench'],
      complex_implementation: ['swe-bench-verified', 'terminal-bench', 'livecodebench'],
      code_review: ['swe-bench-verified', 'livecodebench'],
      research: ['gpqa-diamond', 'gaia', 'mmlu-pro'],
      writing: ['lmarena'],
      translation: ['lmarena'],
      data_analysis: ['aime', 'mmlu-pro', 'gpqa-diamond'],
      reasoning: ['gpqa-diamond', 'mmlu-pro', 'aime'],
      everyday_chat: ['lmarena'],
      creative_work: ['lmarena'],
      autonomous_agent_tasks: ['bfcl', 'terminal-bench', 'gaia'],
    };
    const matchingCats = TASK_CATEGORY_MAP[request.taskType] ?? [];
    const matchingExtSources = EXTERNAL_SOURCE_MAP[request.taskType] ?? [];
    const catPlaceholders = matchingCats.map(() => '?').join(',');
    const extPlaceholders = matchingExtSources.map(() => '?').join(',');

    const catalog = this.getModelCatalog(connections);
    const points: ModelEvidencePoint[] = catalog.map((entry) => {
      // Only average benchmarks from MATCHING task categories (never mix writing + math + coding!)
      const labAgg = matchingCats.length > 0
        ? (this.db.prepare(
            `SELECT AVG(quality_score) AS q, AVG(passed) AS sr, AVG(tokens_per_second) AS tps
             FROM benchmark_case_results
             WHERE provider_id = ? AND model_id = ? AND category IN (${catPlaceholders}) AND quality_score IS NOT NULL`,
          ).get(entry.providerId, entry.modelId, ...matchingCats) as { q?: number | null; sr?: number | null; tps?: number | null } | undefined)
        : undefined;

      const usageAgg = this.db.prepare(
        `SELECT AVG(tokens_per_second) AS tps
         FROM usage_attempts WHERE provider_id = ? AND (served_model = ? OR requested_model = ?)`,
      ).get(entry.providerId, entry.modelId, entry.modelId) as { tps?: number | null } | undefined;

      const sources: string[] = [];
      let qualityScore = labAgg?.q !== null && labAgg?.q !== undefined ? Number(labAgg.q) : null;
      if (qualityScore !== null) {
        sources.push(`Kimia Benchmark Lab (${request.taskType.replace(/_/g, ' ')})`);
      } else if (matchingExtSources.length > 0) {
        // Use only verified external benchmarks relevant to this task type & comparable '%' scale
        const extAgg = this.db.prepare(
          `SELECT AVG(score) AS q, GROUP_CONCAT(DISTINCT source_id) AS srcs
           FROM benchmark_results_external
           WHERE model_version = ? AND score_unit = '%' AND source_id IN (${extPlaceholders})
             AND verification_status IN ('independent_verified', 'community_leaderboard')`,
        ).get(entry.modelId, ...matchingExtSources) as { q?: number | null; srcs?: string | null } | undefined;
        if (extAgg?.q !== null && extAgg?.q !== undefined) {
          qualityScore = Number(extAgg.q);
          sources.push(`External: ${extAgg.srcs || 'verified benchmark'}`);
        }
      }

      // NEVER treat technical HTTP 200 completion rate as task-solving success rate!
      const successRate: number | null = labAgg?.sr !== null && labAgg?.sr !== undefined ? Number(labAgg.sr) : null;
      const avgTps = usageAgg?.tps !== null && usageAgg?.tps !== undefined
        ? Number(usageAgg.tps)
        : (labAgg?.tps !== null && labAgg?.tps !== undefined ? Number(labAgg.tps) : null);
      if (avgTps !== null) sources.push('Measured throughput');
      let costPer1MNusd: string | null = null;
      if (entry.pricing) {
        if (entry.pricing.isFreeTier) costPer1MNusd = '0';
        else if (entry.pricing.inputNusdPer1M || entry.pricing.outputNusdPer1M) {
          costPer1MNusd = (((BigInt(entry.pricing.inputNusdPer1M ?? '0') * 7n) + (BigInt(entry.pricing.outputNusdPer1M ?? '0') * 3n)) / 10n).toString();
          sources.push(entry.pricing.source);
        }
      }
      return { entry, qualityScore, successRate, avgTps, costPer1MNusd, evidenceSources: sources };
    });
    return recommendModels(request, points);
  }

  getOverview(connections: ProviderConnectionPublic[]): InsightsOverview {
    const summary = this.computeAnalyticsSummary({ preset: 'last_30_days' }, ['model', 'agent']);
    const accounts = this.getAccountsAndLimits(connections);
    const activeAccounts = accounts.filter((a) => a.accountStatus === 'connected' || a.accountStatus === 'ready').length;
    const accountsNearLimits = accounts.filter((a) =>
      a.windows.some((w) => w.limit && w.remaining !== null && w.limit > 0 && w.remaining / w.limit <= 0.2),
    ).length;
    const topModel = summary.byModel[0]
      ? { model: summary.byModel[0].label, providerId: summary.byModel[0].sublabel ?? '', requests: summary.byModel[0].requests, tokens: summary.byModel[0].totalTokens }
      : null;
    const topAgentRow = summary.byAgent.find((a) => a.key !== 'unassigned');
    const topAgent = topAgentRow
      ? { agentId: topAgentRow.key, name: topAgentRow.label, requests: topAgentRow.requests, tokens: topAgentRow.totalTokens }
      : null;
    const rec = this.getRecommendations({ taskType: 'coding', priority: 'best_value', onlyConnected: true, requireTools: false, requireVision: false }, connections);

    return {
      totalTokens: summary.totalTokens,
      totalRequests: summary.totalRequests,
      actualReportedCostNusd: summary.actualReportedCostNusd,
      estimatedCostNusd: summary.estimatedApiCostNusd,
      activeAccounts,
      accountsNearLimits,
      mostUsedModel: topModel,
      mostActiveAgent: topAgent,
      trend: summary.timeline,
      coverage: summary.coverage,
      budgetAlerts: this.evaluateBudgets(),
      recommendations: rec.recommendations.slice(0, 3),
      preTrackingNote: 'Messages created before Kimia v0.6.0 do not include token usage and are reported as "Not recorded" (never backfilled).',
    };
  }
}
