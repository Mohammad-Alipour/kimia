import type {
  CostKind,
  UsageAttemptRecord,
  UsageIngestionInput,
  UsageSource,
  UsageVerificationLevel,
} from '@kimi-bot/protocol';
import { calculateCostNusd } from './pricing.js';
import type { PricingRule } from '@kimi-bot/protocol';

export interface NormalizedTokens {
  inputTokens: number | null;
  outputTokens: number | null;
  cachedInputTokens: number | null;
  cacheWriteTokens: number | null;
  reasoningTokens: number | null;
  totalTokens: number | null;
}

/**
 * Normalizes provider-specific token payloads without double-counting cached or reasoning tokens.
 */
export function normalizeUsageTokens(input: {
  apiStyle?: 'openai' | 'anthropic' | 'gemini' | 'ollama' | 'acp' | 'cli';
  inputTokens?: number | null;
  outputTokens?: number | null;
  cachedInputTokens?: number | null;
  cacheWriteTokens?: number | null;
  reasoningTokens?: number | null;
  totalTokens?: number | null;
}): NormalizedTokens {
  const numOrNull = (v: unknown): number | null => {
    if (v === null || v === undefined) return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : null;
  };
  const inTok = numOrNull(input.inputTokens);
  const outTok = numOrNull(input.outputTokens);
  const cachedIn = numOrNull(input.cachedInputTokens);
  const cacheWrite = numOrNull(input.cacheWriteTokens);
  const reasoning = numOrNull(input.reasoningTokens);
  let total = numOrNull(input.totalTokens);

  if (total === null && (inTok !== null || outTok !== null)) {
    if (input.apiStyle === 'anthropic') {
      // Anthropic: input_tokens excludes cache_read and cache_write.
      total = (inTok ?? 0) + (cachedIn ?? 0) + (cacheWrite ?? 0) + (outTok ?? 0);
    } else {
      // OpenAI / Gemini / OpenRouter / GapCode / Ollama: never double-add cached or reasoning tokens.
      total = (inTok ?? 0) + (outTok ?? 0);
    }
  }
  return {
    inputTokens: inTok,
    outputTokens: outTok,
    cachedInputTokens: cachedIn,
    cacheWriteTokens: cacheWrite,
    reasoningTokens: reasoning,
    totalTokens: total,
  };
}

/**
 * Extracts normalized token fields from heterogeneous provider usage payloads
 * (OpenAI, Anthropic, Gemini, Ollama, OpenRouter, GapCode CLI, ACP).
 */
export function extractUsageFromRawPayload(
  raw: Record<string, unknown> | null | undefined,
  apiStyle?: 'openai' | 'anthropic' | 'gemini' | 'ollama' | 'acp' | 'cli',
): NormalizedTokens & { actualReportedCostNusd: string | null } {
  if (!raw || typeof raw !== 'object') {
    return {
      inputTokens: null,
      outputTokens: null,
      cachedInputTokens: null,
      cacheWriteTokens: null,
      reasoningTokens: null,
      totalTokens: null,
      actualReportedCostNusd: null,
    };
  }
  const promptDetails = (raw.prompt_tokens_details && typeof raw.prompt_tokens_details === 'object')
    ? (raw.prompt_tokens_details as Record<string, unknown>)
    : (raw.input_tokens_details && typeof raw.input_tokens_details === 'object')
      ? (raw.input_tokens_details as Record<string, unknown>)
      : null;
  const completionDetails = (raw.completion_tokens_details && typeof raw.completion_tokens_details === 'object')
    ? (raw.completion_tokens_details as Record<string, unknown>)
    : (raw.output_tokens_details && typeof raw.output_tokens_details === 'object')
      ? (raw.output_tokens_details as Record<string, unknown>)
      : null;

  const inputTokens =
    raw.prompt_tokens ??
    raw.input_tokens ??
    raw.inputTokens ??
    raw.promptTokenCount ??
    raw.prompt_eval_count ??
    null;
  const outputTokens =
    raw.completion_tokens ??
    raw.output_tokens ??
    raw.outputTokens ??
    raw.candidatesTokenCount ??
    raw.eval_count ??
    null;
  const cachedInputTokens =
    promptDetails?.cached_tokens ??
    raw.cache_read_input_tokens ??
    raw.cached_input_tokens ??
    raw.cachedContentTokenCount ??
    null;
  const cacheWriteTokens =
    raw.cache_creation_input_tokens ??
    raw.cache_write_tokens ??
    null;
  const reasoningTokens =
    completionDetails?.reasoning_tokens ??
    raw.reasoning_output_tokens ??
    raw.reasoning_tokens ??
    raw.thoughtsTokenCount ??
    null;
  const totalTokens =
    raw.total_tokens ??
    raw.totalTokens ??
    raw.totalTokenCount ??
    null;

  let actualReportedCostNusd: string | null = null;
  const rawCost = raw.cost ?? raw.total_cost_usd ?? raw.totalCostUsd;
  if (rawCost !== undefined && rawCost !== null && rawCost !== '') {
    const num = Number(rawCost);
    if (Number.isFinite(num) && num >= 0) {
      actualReportedCostNusd = BigInt(Math.round(num * 1e9)).toString();
    }
  }

  return {
    ...normalizeUsageTokens({
      apiStyle,
      inputTokens: inputTokens as number | null,
      outputTokens: outputTokens as number | null,
      cachedInputTokens: cachedInputTokens as number | null,
      cacheWriteTokens: cacheWriteTokens as number | null,
      reasoningTokens: reasoningTokens as number | null,
      totalTokens: totalTokens as number | null,
    }),
    actualReportedCostNusd,
  };
}

const SOURCE_RANK: Record<UsageSource, number> = {
  provider_reported: 4,
  locally_measured: 3,
  estimated: 2,
  unavailable: 1,
};

export function inferVerificationLevel(
  source: UsageSource,
  tokens: NormalizedTokens,
): UsageVerificationLevel {
  if (source === 'unavailable') return 'unavailable';
  if (source === 'estimated') return 'estimated';
  if (tokens.inputTokens !== null && tokens.outputTokens !== null) return 'verified';
  if (tokens.totalTokens !== null || tokens.inputTokens !== null || tokens.outputTokens !== null) return 'partial';
  return 'unverified';
}

/**
 * Decides whether an incoming attempt record should overwrite/enrich an existing record
 * with the same (requestId, attemptId). Guarantees idempotency and accepts late final usage events.
 */
export function mergeAttemptRecords(
  existing: UsageAttemptRecord,
  incoming: UsageAttemptRecord,
): UsageAttemptRecord {
  const existingSourceRank = SOURCE_RANK[existing.usageSource] ?? 0;
  const incomingSourceRank = SOURCE_RANK[incoming.usageSource] ?? 0;

  // Never downgrade provider-reported final metrics with weaker/partial/duplicate events.
  const incomingBetterSource = incomingSourceRank > existingSourceRank;
  const incomingSameOrBetterFinal =
    incomingSourceRank >= existingSourceRank && (incoming.isFinal || !existing.isFinal);

  const pickNum = (inc: number | null, ex: number | null): number | null => {
    if (incomingBetterSource && inc !== null) return inc;
    if (incomingSameOrBetterFinal && inc !== null) return inc;
    return ex ?? inc;
  };
  const pickStr = (inc: string | null, ex: string | null): string | null => {
    if (incomingBetterSource && inc !== null) return inc;
    if (incomingSameOrBetterFinal && inc !== null) return inc;
    return ex ?? inc;
  };

  const mergedTokens: NormalizedTokens = {
    inputTokens: pickNum(incoming.inputTokens, existing.inputTokens),
    outputTokens: pickNum(incoming.outputTokens, existing.outputTokens),
    cachedInputTokens: pickNum(incoming.cachedInputTokens, existing.cachedInputTokens),
    cacheWriteTokens: pickNum(incoming.cacheWriteTokens, existing.cacheWriteTokens),
    reasoningTokens: pickNum(incoming.reasoningTokens, existing.reasoningTokens),
    totalTokens: pickNum(incoming.totalTokens, existing.totalTokens),
  };

  const usageSource = incomingSourceRank >= existingSourceRank ? incoming.usageSource : existing.usageSource;
  const actualCost = pickStr(incoming.actualReportedCostNusd, existing.actualReportedCostNusd);
  const estimatedCost = pickStr(incoming.estimatedApiCostNusd, existing.estimatedApiCostNusd);
  const costKind: CostKind = actualCost
    ? 'provider_reported'
    : (incoming.costKind !== 'unknown' && incomingSameOrBetterFinal ? incoming.costKind : existing.costKind);

  return {
    ...existing,
    servedModel: existing.servedModel ?? incoming.servedModel,
    ...mergedTokens,
    toolCalls: Math.max(existing.toolCalls, incoming.toolCalls),
    durationMs: incoming.durationMs ?? existing.durationMs,
    ttftMs: existing.ttftMs ?? incoming.ttftMs,
    tokensPerSecond: incoming.tokensPerSecond ?? existing.tokensPerSecond,
    status: incoming.isFinal ? incoming.status : existing.status,
    retryCount: Math.max(existing.retryCount, incoming.retryCount),
    actualReportedCostNusd: actualCost,
    estimatedApiCostNusd: estimatedCost,
    costKind,
    pricingVersion: incoming.pricingVersion ?? existing.pricingVersion,
    usageSource,
    verificationLevel: inferVerificationLevel(usageSource, mergedTokens),
    isFinal: existing.isFinal || incoming.isFinal,
    updatedAt: incoming.updatedAt,
  };
}

export function buildAttemptRecord(
  input: UsageIngestionInput,
  pricingRule: PricingRule | null,
  opts?: { billingModel?: 'pay_as_you_go' | 'subscription' | 'free_tier' | 'credits' | 'local' | 'unknown'; nowIso?: string },
): UsageAttemptRecord {
  const now = opts?.nowIso ?? new Date().toISOString();
  const tokens = normalizeUsageTokens({
    apiStyle: input.apiStyle,
    inputTokens: input.inputTokens ?? null,
    outputTokens: input.outputTokens ?? null,
    cachedInputTokens: input.cachedInputTokens ?? null,
    cacheWriteTokens: input.cacheWriteTokens ?? null,
    reasoningTokens: input.reasoningTokens ?? null,
    totalTokens: input.totalTokens ?? null,
  });

  const cost = calculateCostNusd(pricingRule, {
    inputTokens: tokens.inputTokens,
    outputTokens: tokens.outputTokens,
    cachedInputTokens: tokens.cachedInputTokens,
    cacheWriteTokens: tokens.cacheWriteTokens,
    reasoningTokens: tokens.reasoningTokens,
    billingModel: opts?.billingModel,
    apiStyle: input.apiStyle,
  });

  const actualReportedCostNusd = input.actualReportedCostNusd ?? null;
  const costKind: CostKind = actualReportedCostNusd ? 'provider_reported' : cost.costKind;
  const durationMs = input.durationMs ?? null;
  const tokensPerSecond =
    input.tokensPerSecond ??
    (durationMs && durationMs > 0 && tokens.outputTokens !== null && tokens.outputTokens > 0
      ? Number(((tokens.outputTokens / durationMs) * 1000).toFixed(2))
      : null);

  return {
    id: `${input.requestId}:${input.attemptId}`,
    requestId: input.requestId,
    attemptId: input.attemptId,
    turnId: input.turnId ?? null,
    sessionId: input.sessionId ?? null,
    conversationId: input.conversationId ?? null,
    projectId: input.projectId ?? null,
    agentId: input.agentId ?? null,
    providerId: input.providerId,
    connectionId: input.connectionId ?? null,
    accountId: input.accountId ?? null,
    requestedModel: input.requestedModel ?? null,
    servedModel: input.servedModel ?? null,
    timestamp: input.timestamp ?? now,
    ...tokens,
    toolCalls: input.toolCalls ?? 0,
    durationMs,
    ttftMs: input.ttftMs ?? null,
    tokensPerSecond,
    status: input.status,
    retryCount: input.retryCount ?? 0,
    actualReportedCostNusd,
    estimatedApiCostNusd: cost.estimatedApiCostNusd,
    costKind,
    currency: input.currency ?? cost.currency ?? 'USD',
    pricingVersion: cost.pricingVersion,
    usageSource: input.usageSource,
    verificationLevel: input.verificationLevel ?? inferVerificationLevel(input.usageSource, tokens),
    isFinal: input.isFinal ?? true,
    createdAt: now,
    updatedAt: now,
  };
}
