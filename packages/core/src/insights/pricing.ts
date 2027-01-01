import type { BillingModel, CostKind, PricingRule } from '@kimi-bot/protocol';

const ONE_MILLION = 1_000_000n;
const ONE_BILLION = 1_000_000_000n;

/**
 * Exact integer nanodollar (1 USD = 1e9 nUSD) parser from decimal USD string (e.g. "2.50" -> "2500000000").
 * Avoids IEEE-754 floating-point drift in financial calculations.
 */
export function usdStringToNusd(usd: string | number | null | undefined): string | null {
  if (usd === null || usd === undefined) return null;
  const raw = String(usd).trim();
  if (!raw || !/^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(raw)) return null;
  // Normalize scientific notation cleanly into fixed decimal string (up to 12 frac digits)
  let dec = raw;
  if (/e/i.test(raw)) {
    const n = Number(raw);
    if (!Number.isFinite(n)) return null;
    dec = n.toFixed(12);
  }
  const negative = dec.startsWith('-');
  if (negative) dec = dec.slice(1);
  const [intPart = '0', fracPart = ''] = dec.split('.');
  const fracPadded = (fracPart + '000000000').slice(0, 9);
  const extraDigit = fracPart.length > 9 ? Number(fracPart[9]) : 0;
  let nusd = BigInt(intPart || '0') * ONE_BILLION + BigInt(fracPadded || '0');
  if (extraDigit >= 5) nusd += 1n;
  return (negative && nusd > 0n ? -nusd : nusd).toString();
}

export function nusdToUsdNumber(nusd: string | null | undefined): number | null {
  if (!nusd) return null;
  try {
    return Number(BigInt(nusd)) / 1e9;
  } catch {
    return null;
  }
}

export function formatNusd(nusd: string | null | undefined, currency = 'USD'): string {
  if (nusd === null || nusd === undefined || nusd === '') return 'Unknown';
  const v = nusdToUsdNumber(nusd);
  if (v === null || !Number.isFinite(v)) return 'Unknown';
  if (currency !== 'USD') return `${v.toFixed(4)} ${currency}`;
  if (v === 0) return '$0.00';
  if (Math.abs(v) < 0.0001) return `$${v.toFixed(6)}`;
  if (Math.abs(v) < 0.01) return `$${v.toFixed(4)}`;
  return `$${v.toFixed(2)}`;
}

export function addNusd(a: string | null | undefined, b: string | null | undefined): string {
  const ba = a ? BigInt(a) : 0n;
  const bb = b ? BigInt(b) : 0n;
  return (ba + bb).toString();
}

export interface CostCalculationInput {
  inputTokens: number | null;
  outputTokens: number | null;
  cachedInputTokens?: number | null;
  cacheWriteTokens?: number | null;
  reasoningTokens?: number | null;
  billingModel?: BillingModel;
  apiStyle?: 'openai' | 'anthropic' | 'gemini' | 'ollama' | 'acp' | 'cli';
}

export interface CostCalculationResult {
  estimatedApiCostNusd: string | null;
  costKind: CostKind;
  pricingVersion: string | null;
  currency: string;
}

function mulTokensByPricePer1M(tokens: number, nusdPer1M: string | null | undefined): bigint {
  if (!tokens || tokens <= 0 || !nusdPer1M) return 0n;
  return (BigInt(tokens) * BigInt(nusdPer1M) + ONE_MILLION / 2n) / ONE_MILLION;
}

/**
 * Computes exact integer-nanodollar cost from a pinned PricingRule without double-counting
 * cached or reasoning tokens.
 */
export function calculateCostNusd(rule: PricingRule | null, input: CostCalculationInput): CostCalculationResult {
  if (input.billingModel === 'local') {
    return { estimatedApiCostNusd: null, costKind: 'local_unpriced', pricingVersion: rule?.version ?? null, currency: rule?.currency ?? 'USD' };
  }
  if (!rule) {
    return {
      estimatedApiCostNusd: null,
      costKind: input.billingModel === 'subscription' ? 'subscription_included' : 'unknown',
      pricingVersion: null,
      currency: 'USD',
    };
  }
  if (rule.isFreeTier) {
    return { estimatedApiCostNusd: '0', costKind: 'estimated_api', pricingVersion: rule.version, currency: rule.currency };
  }
  if (input.inputTokens === null && input.outputTokens === null) {
    return {
      estimatedApiCostNusd: null,
      costKind: input.billingModel === 'subscription' ? 'subscription_included' : 'unknown',
      pricingVersion: rule.version,
      currency: rule.currency,
    };
  }

  const totalPrompt = (input.inputTokens ?? 0) + (input.apiStyle === 'anthropic' ? (input.cachedInputTokens ?? 0) + (input.cacheWriteTokens ?? 0) : 0);
  const useLongContext = Boolean(rule.contextThresholdTokens && totalPrompt > rule.contextThresholdTokens);
  const inPrice = (useLongContext && rule.longContextInputNusdPer1M) ? rule.longContextInputNusdPer1M : rule.inputNusdPer1M;
  const outPrice = (useLongContext && rule.longContextOutputNusdPer1M) ? rule.longContextOutputNusdPer1M : rule.outputNusdPer1M;

  if (!inPrice && !outPrice) {
    return { estimatedApiCostNusd: null, costKind: 'unknown', pricingVersion: rule.version, currency: rule.currency };
  }

  let total = 0n;
  const cachedIn = input.cachedInputTokens ?? 0;
  const cacheWrite = input.cacheWriteTokens ?? 0;
  const rawIn = input.inputTokens ?? 0;
  const rawOut = input.outputTokens ?? 0;

  if (input.apiStyle === 'anthropic') {
    // Anthropic input_tokens excludes cache_read and cache_write.
    total += mulTokensByPricePer1M(rawIn, inPrice);
    total += mulTokensByPricePer1M(cachedIn, rule.cachedInputNusdPer1M ?? inPrice);
    total += mulTokensByPricePer1M(cacheWrite, rule.cacheWriteNusdPer1M ?? inPrice);
    total += mulTokensByPricePer1M(rawOut, outPrice);
  } else {
    // OpenAI / OpenRouter / Gemini style: input_tokens includes cached_tokens; output_tokens includes reasoning_tokens.
    const uncachedIn = Math.max(0, rawIn - cachedIn);
    total += mulTokensByPricePer1M(uncachedIn, inPrice);
    total += mulTokensByPricePer1M(cachedIn, rule.cachedInputNusdPer1M ?? inPrice);
    total += mulTokensByPricePer1M(cacheWrite, rule.cacheWriteNusdPer1M ?? inPrice);
    if (rule.reasoningNusdPer1M && input.reasoningTokens && input.reasoningTokens > 0) {
      const nonReasoningOut = Math.max(0, rawOut - input.reasoningTokens);
      total += mulTokensByPricePer1M(nonReasoningOut, outPrice);
      total += mulTokensByPricePer1M(input.reasoningTokens, rule.reasoningNusdPer1M);
    } else {
      total += mulTokensByPricePer1M(rawOut, outPrice);
    }
  }

  return {
    estimatedApiCostNusd: total.toString(),
    costKind: input.billingModel === 'subscription' ? 'subscription_included' : 'estimated_api',
    pricingVersion: rule.version,
    currency: rule.currency,
  };
}

/**
 * Parses OpenRouter's official public /api/v1/models pricing entries into versioned PricingRule objects.
 * Never fabricates missing prices.
 */
export function parseOpenRouterPricingCatalog(json: unknown, fetchedAt = new Date().toISOString()): PricingRule[] {
  const arr = (json && typeof json === 'object' && Array.isArray((json as { data?: unknown[] }).data))
    ? (json as { data: Array<Record<string, unknown>> }).data
    : [];
  const version = `openrouter-${fetchedAt.slice(0, 10)}`;
  const out: PricingRule[] = [];
  for (const m of arr) {
    const modelId = typeof m.id === 'string' ? m.id.trim() : '';
    if (!modelId) continue;
    const pricing = (m.pricing && typeof m.pricing === 'object') ? (m.pricing as Record<string, unknown>) : null;
    if (!pricing) continue;
    const promptPerToken = Number(pricing.prompt);
    const completionPerToken = Number(pricing.completion);
    if (!Number.isFinite(promptPerToken) || !Number.isFinite(completionPerToken) || promptPerToken < 0 || completionPerToken < 0) continue;
    const inNusd = usdStringToNusd(promptPerToken * 1_000_000);
    const outNusd = usdStringToNusd(completionPerToken * 1_000_000);
    const isFree = promptPerToken === 0 && completionPerToken === 0;
    const cacheReadNum = pricing.input_cache_read !== undefined ? Number(pricing.input_cache_read) : NaN;
    const cacheWriteNum = pricing.input_cache_write !== undefined ? Number(pricing.input_cache_write) : NaN;
    out.push({
      id: `openrouter:${modelId}:${version}`,
      version,
      providerId: 'openrouter',
      modelId,
      modelVersion: null,
      billingModel: isFree ? 'free_tier' : 'pay_as_you_go',
      currency: 'USD',
      inputNusdPer1M: inNusd,
      outputNusdPer1M: outNusd,
      cachedInputNusdPer1M: Number.isFinite(cacheReadNum) && cacheReadNum >= 0 ? usdStringToNusd(cacheReadNum * 1_000_000) : null,
      cacheWriteNusdPer1M: Number.isFinite(cacheWriteNum) && cacheWriteNum >= 0 ? usdStringToNusd(cacheWriteNum * 1_000_000) : null,
      reasoningNusdPer1M: null,
      contextThresholdTokens: null,
      longContextInputNusdPer1M: null,
      longContextOutputNusdPer1M: null,
      isFreeTier: isFree,
      effectiveFrom: fetchedAt,
      source: 'OpenRouter public /api/v1/models',
      sourceUrl: 'https://openrouter.ai/api/v1/models',
      lastVerified: fetchedAt,
    });
  }
  return out;
}

/**
 * Curated minimal fallback pricing table ONLY for verified local/free entries; cloud API prices
 * must come from live catalog sync (OpenRouter) or explicit user-entered pricing versions.
 * Unknown models return null (never guessed).
 */
export const DEFAULT_LOCAL_PRICING_VERSION = 'kimia-local-v1';
