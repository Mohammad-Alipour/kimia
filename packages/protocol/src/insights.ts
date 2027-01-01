import { z } from 'zod';

// ── Provenance & verification enums ───────────────────────────────────────────

export const UsageSourceSchema = z.enum([
  'provider_reported',
  'locally_measured',
  'estimated',
  'unavailable',
]);
export type UsageSource = z.infer<typeof UsageSourceSchema>;

export const UsageVerificationLevelSchema = z.enum([
  'verified',
  'partial',
  'estimated',
  'unverified',
  'unavailable',
]);
export type UsageVerificationLevel = z.infer<typeof UsageVerificationLevelSchema>;

export const UsageRequestStatusSchema = z.enum([
  'completed',
  'failed',
  'cancelled',
  'rate_limited',
  'timeout',
]);
export type UsageRequestStatus = z.infer<typeof UsageRequestStatusSchema>;

export const CostKindSchema = z.enum([
  'actual_billed',
  'provider_reported',
  'estimated_api',
  'subscription_included',
  'provider_credits',
  'local_unpriced',
  'unknown',
]);
export type CostKind = z.infer<typeof CostKindSchema>;

export const QuotaWindowKindSchema = z.enum([
  'five_hour',
  'daily',
  'weekly',
  'monthly',
  'rolling',
  'billing_period',
]);
export type QuotaWindowKind = z.infer<typeof QuotaWindowKindSchema>;

export const BillingModelSchema = z.enum([
  'pay_as_you_go',
  'subscription',
  'free_tier',
  'credits',
  'local',
  'unknown',
]);
export type BillingModel = z.infer<typeof BillingModelSchema>;

// ── Usage attempt (atomic ledger record) ──────────────────────────────────────

export const UsageAttemptRecordSchema = z.object({
  id: z.string().min(1),
  requestId: z.string().min(1),
  attemptId: z.string().min(1),
  turnId: z.string().nullable().default(null),
  sessionId: z.string().nullable().default(null),
  conversationId: z.string().nullable().default(null),
  projectId: z.string().nullable().default(null),
  agentId: z.string().nullable().default(null),
  providerId: z.string().min(1),
  connectionId: z.string().nullable().default(null),
  accountId: z.string().nullable().default(null),
  requestedModel: z.string().nullable().default(null),
  servedModel: z.string().nullable().default(null),
  timestamp: z.string().min(1),
  inputTokens: z.number().int().nonnegative().nullable().default(null),
  outputTokens: z.number().int().nonnegative().nullable().default(null),
  cachedInputTokens: z.number().int().nonnegative().nullable().default(null),
  cacheWriteTokens: z.number().int().nonnegative().nullable().default(null),
  reasoningTokens: z.number().int().nonnegative().nullable().default(null),
  totalTokens: z.number().int().nonnegative().nullable().default(null),
  toolCalls: z.number().int().nonnegative().default(0),
  durationMs: z.number().int().nonnegative().nullable().default(null),
  ttftMs: z.number().int().nonnegative().nullable().default(null),
  tokensPerSecond: z.number().nonnegative().nullable().default(null),
  status: UsageRequestStatusSchema,
  retryCount: z.number().int().nonnegative().default(0),
  actualReportedCostNusd: z.string().nullable().default(null),
  estimatedApiCostNusd: z.string().nullable().default(null),
  costKind: CostKindSchema.default('unknown'),
  currency: z.string().max(10).default('USD'),
  pricingVersion: z.string().nullable().default(null),
  usageSource: UsageSourceSchema,
  verificationLevel: UsageVerificationLevelSchema,
  isFinal: z.boolean().default(true),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});
export type UsageAttemptRecord = z.infer<typeof UsageAttemptRecordSchema>;

export const UsageIngestionInputSchema = z.object({
  requestId: z.string().min(1),
  attemptId: z.string().min(1),
  turnId: z.string().nullable().optional(),
  sessionId: z.string().nullable().optional(),
  conversationId: z.string().nullable().optional(),
  projectId: z.string().nullable().optional(),
  agentId: z.string().nullable().optional(),
  providerId: z.string().min(1),
  connectionId: z.string().nullable().optional(),
  accountId: z.string().nullable().optional(),
  requestedModel: z.string().nullable().optional(),
  servedModel: z.string().nullable().optional(),
  timestamp: z.string().optional(),
  inputTokens: z.number().int().nonnegative().nullable().optional(),
  outputTokens: z.number().int().nonnegative().nullable().optional(),
  cachedInputTokens: z.number().int().nonnegative().nullable().optional(),
  cacheWriteTokens: z.number().int().nonnegative().nullable().optional(),
  reasoningTokens: z.number().int().nonnegative().nullable().optional(),
  totalTokens: z.number().int().nonnegative().nullable().optional(),
  toolCalls: z.number().int().nonnegative().optional(),
  durationMs: z.number().int().nonnegative().nullable().optional(),
  ttftMs: z.number().int().nonnegative().nullable().optional(),
  tokensPerSecond: z.number().nonnegative().nullable().optional(),
  status: UsageRequestStatusSchema,
  retryCount: z.number().int().nonnegative().optional(),
  actualReportedCostNusd: z.string().nullable().optional(),
  currency: z.string().max(10).optional(),
  usageSource: UsageSourceSchema,
  verificationLevel: UsageVerificationLevelSchema.optional(),
  isFinal: z.boolean().optional(),
  apiStyle: z.enum(['openai', 'anthropic', 'gemini', 'ollama', 'acp', 'cli']).optional(),
});
export type UsageIngestionInput = z.infer<typeof UsageIngestionInputSchema>;

// ── Provider capability matrix ────────────────────────────────────────────────

export const MetricSupportSchema = z.enum([
  'provider_reported',
  'locally_measured',
  'estimated',
  'unavailable',
]);
export type MetricSupport = z.infer<typeof MetricSupportSchema>;

export const ProviderUsageCapabilitySchema = z.object({
  id: z.string().min(1),
  providerId: z.string().min(1),
  method: z.string().min(1),
  label: z.string().min(1),
  transport: z.enum(['builtin-kimi', 'api', 'local', 'cli', 'acp']),
  tokenUsage: MetricSupportSchema,
  streamingUsage: MetricSupportSchema,
  cachedTokens: MetricSupportSchema,
  reasoningTokens: MetricSupportSchema,
  reportedCost: MetricSupportSchema,
  rateLimitHeaders: MetricSupportSchema,
  accountQuota: MetricSupportSchema,
  accountBalance: MetricSupportSchema,
  billingApi: MetricSupportSchema,
  resetWindow: MetricSupportSchema,
  modelPricingCatalog: MetricSupportSchema,
  officialSourceUrl: z.string().url().nullable(),
  lastVerified: z.string(),
  notes: z.string(),
});
export type ProviderUsageCapability = z.infer<typeof ProviderUsageCapabilitySchema>;

// ── Pricing Registry (integer nanodollars per 1M tokens) ──────────────────────

export const PricingRuleSchema = z.object({
  id: z.string().min(1),
  version: z.string().min(1),
  providerId: z.string().min(1),
  modelId: z.string().min(1),
  modelVersion: z.string().nullable().default(null),
  billingModel: BillingModelSchema,
  currency: z.string().default('USD'),
  inputNusdPer1M: z.string().nullable().default(null),
  outputNusdPer1M: z.string().nullable().default(null),
  cachedInputNusdPer1M: z.string().nullable().default(null),
  cacheWriteNusdPer1M: z.string().nullable().default(null),
  reasoningNusdPer1M: z.string().nullable().default(null),
  contextThresholdTokens: z.number().int().positive().nullable().default(null),
  longContextInputNusdPer1M: z.string().nullable().default(null),
  longContextOutputNusdPer1M: z.string().nullable().default(null),
  isFreeTier: z.boolean().default(false),
  effectiveFrom: z.string().min(1),
  source: z.string().min(1),
  sourceUrl: z.string().nullable().default(null),
  lastVerified: z.string().min(1),
});
export type PricingRule = z.infer<typeof PricingRuleSchema>;

// ── Account Quota & Limits ────────────────────────────────────────────────────

export const QuotaWindowSchema = z.object({
  kind: QuotaWindowKindSchema,
  label: z.string(),
  used: z.number().nonnegative().nullable().default(null),
  limit: z.number().nonnegative().nullable().default(null),
  remaining: z.number().nonnegative().nullable().default(null),
  unit: z.enum(['requests', 'tokens', 'usd', 'credits', 'percent']),
  resetAt: z.string().nullable().default(null),
  source: UsageSourceSchema,
});
export type QuotaWindow = z.infer<typeof QuotaWindowSchema>;

export const AccountQuotaSnapshotSchema = z.object({
  connectionId: z.string().min(1),
  providerId: z.string().min(1),
  accountLabel: z.string(),
  accountStatus: z.string(),
  subscriptionPlan: z.string().nullable().default(null),
  balanceNusd: z.string().nullable().default(null),
  remainingCredits: z.number().nullable().default(null),
  currency: z.string().default('USD'),
  billingPeriodStart: z.string().nullable().default(null),
  billingPeriodEnd: z.string().nullable().default(null),
  subscriptionExpiresAt: z.string().nullable().default(null),
  windows: z.array(QuotaWindowSchema).default([]),
  availableModelsCount: z.number().int().nonnegative().default(0),
  kimiaRecordedRequests: z.number().int().nonnegative().default(0),
  kimiaRecordedTokens: z.number().int().nonnegative().nullable().default(null),
  kimiaEstimatedCostNusd: z.string().nullable().default(null),
  providerTotalUsageNote: z.string(),
  quotaSupport: MetricSupportSchema,
  balanceSupport: MetricSupportSchema.optional(),
  canSync: z.boolean().optional(),
  stale: z.boolean().default(false),
  lastSyncedAt: z.string().nullable().default(null),
  lastError: z.string().nullable().default(null),
  accountId: z.string().nullable().optional(),
  lifetimeTokens: z.number().int().nonnegative().nullable().optional(),
  peakDailyTokens: z.number().int().nonnegative().nullable().optional(),
  currentStreakDays: z.number().int().nonnegative().nullable().optional(),
  longestStreakDays: z.number().int().nonnegative().nullable().optional(),
  dashboardUrl: z.string().nullable().optional(),
  syncMethod: z.string().nullable().optional(),
});
export type AccountQuotaSnapshot = z.infer<typeof AccountQuotaSnapshotSchema>;

// ── Budgets & Alerts ──────────────────────────────────────────────────────────

export const BudgetPeriodSchema = z.enum(['daily', 'weekly', 'monthly']);
export type BudgetPeriod = z.infer<typeof BudgetPeriodSchema>;

export const BudgetScopeTypeSchema = z.enum(['global', 'agent', 'project']);
export type BudgetScopeType = z.infer<typeof BudgetScopeTypeSchema>;

export const BudgetRuleSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(120),
  scopeType: BudgetScopeTypeSchema,
  scopeId: z.string().nullable().default(null),
  period: BudgetPeriodSchema,
  limitNusd: z.string().min(1),
  warningThresholdPct: z.number().int().min(1).max(100).default(80),
  hardLimit: z.boolean().default(false),
  enabled: z.boolean().default(true),
  currency: z.string().default('USD'),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type BudgetRule = z.infer<typeof BudgetRuleSchema>;

export const BudgetEvaluationSchema = z.object({
  rule: BudgetRuleSchema,
  spentNusd: z.string(),
  actualSpentNusd: z.string(),
  estimatedSpentNusd: z.string(),
  unpricedRequests: z.number().int().nonnegative(),
  percentUsed: z.number().nonnegative().nullable(),
  status: z.enum(['ok', 'warning', 'exceeded', 'indeterminate']),
  note: z.string(),
});
export type BudgetEvaluation = z.infer<typeof BudgetEvaluationSchema>;

// ── Analytics filters & summaries ─────────────────────────────────────────────

export const DateRangePresetSchema = z.enum([
  'today',
  'last_7_days',
  'last_30_days',
  'this_week',
  'this_month',
  'custom',
]);
export type DateRangePreset = z.infer<typeof DateRangePresetSchema>;

export const AnalyticsFilterSchema = z.object({
  preset: DateRangePresetSchema.default('last_30_days'),
  fromIso: z.string().optional(),
  toIso: z.string().optional(),
  providerId: z.string().optional(),
  connectionId: z.string().optional(),
  modelId: z.string().optional(),
  agentId: z.string().optional(),
  projectId: z.string().optional(),
  sessionId: z.string().optional(),
  conversationId: z.string().optional(),
});
export type AnalyticsFilter = z.infer<typeof AnalyticsFilterSchema>;

export interface DataCoverageSummary {
  totalRequests: number;
  withTokens: number;
  withoutTokens: number;
  withActualCost: number;
  withEstimatedCost: number;
  unpricedRequests: number;
  providerReportedCount: number;
  locallyMeasuredCount: number;
  estimatedCount: number;
  unavailableCount: number;
}

export interface TimelineBucket {
  date: string;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  actualCostNusd: string;
  estimatedCostNusd: string;
  failedRequests: number;
}

export interface BreakdownRow {
  key: string;
  label: string;
  sublabel?: string;
  requests: number;
  sessions: number;
  successfulRequests: number;
  failedRequests: number;
  inputTokens: number | null;
  outputTokens: number | null;
  cachedInputTokens: number | null;
  reasoningTokens: number | null;
  totalTokens: number | null;
  actualCostNusd: string | null;
  estimatedCostNusd: string | null;
  avgDurationMs: number | null;
  avgTtftMs: number | null;
  avgTokensPerSecond: number | null;
  unpricedRequests: number;
}

export interface UsageAnalyticsSummary {
  filter: AnalyticsFilter;
  fromIso: string;
  toIso: string;
  totalRequests: number;
  totalSessions: number;
  successfulRequests: number;
  failedRequests: number;
  cancelledRequests: number;
  totalInputTokens: number | null;
  totalOutputTokens: number | null;
  totalCachedInputTokens: number | null;
  totalCacheWriteTokens: number | null;
  totalReasoningTokens: number | null;
  totalTokens: number | null;
  actualReportedCostNusd: string | null;
  estimatedApiCostNusd: string | null;
  avgDurationMs: number | null;
  avgTtftMs: number | null;
  avgTokensPerSecond: number | null;
  coverage: DataCoverageSummary;
  timeline: TimelineBucket[];
  byProvider: BreakdownRow[];
  byModel: BreakdownRow[];
  byAgent: BreakdownRow[];
  byProject: BreakdownRow[];
  bySession: BreakdownRow[];
}

export interface InsightsOverview {
  totalTokens: number | null;
  totalRequests: number;
  actualReportedCostNusd: string | null;
  estimatedCostNusd: string | null;
  activeAccounts: number;
  accountsNearLimits: number;
  mostUsedModel: { model: string; providerId: string; requests: number; tokens: number | null } | null;
  mostActiveAgent: { agentId: string; name: string; requests: number; tokens: number | null } | null;
  trend: TimelineBucket[];
  coverage: DataCoverageSummary;
  budgetAlerts: BudgetEvaluation[];
  recommendations: ModelRecommendation[];
  preTrackingNote: string;
}

// ── Model Intelligence Catalog ────────────────────────────────────────────────

export const ModelCatalogEntrySchema = z.object({
  id: z.string().min(1),
  providerId: z.string().min(1),
  modelId: z.string().min(1),
  displayName: z.string().min(1),
  exactVersion: z.string().nullable().default(null),
  aliases: z.array(z.string()).default([]),
  releaseDate: z.string().nullable().default(null),
  contextWindow: z.number().int().positive().nullable().default(null),
  maxOutputTokens: z.number().int().positive().nullable().default(null),
  reasoningSupport: z.boolean().nullable().default(null),
  toolCalling: z.boolean().nullable().default(null),
  structuredOutput: z.boolean().nullable().default(null),
  vision: z.boolean().nullable().default(null),
  audio: z.boolean().nullable().default(null),
  multilingualSupport: z.boolean().nullable().default(null),
  streaming: z.boolean().nullable().default(null),
  pricing: PricingRuleSchema.nullable().default(null),
  avgLatencyMs: z.number().nonnegative().nullable().default(null),
  avgTokensPerSecond: z.number().nonnegative().nullable().default(null),
  connectedConnectionIds: z.array(z.string()).default([]),
  isConnected: z.boolean().default(false),
  isFree: z.boolean().nullable().default(null),
  externalBenchmarksCount: z.number().int().nonnegative().default(0),
  kimiaBenchmarksCount: z.number().int().nonnegative().default(0),
  source: z.string(),
});
export type ModelCatalogEntry = z.infer<typeof ModelCatalogEntrySchema>;

// ── External Benchmarks ───────────────────────────────────────────────────────

export const BenchmarkVerificationStatusSchema = z.enum([
  'independent_verified',
  'self_reported',
  'community_leaderboard',
  'link_only',
  'stale',
]);
export type BenchmarkVerificationStatus = z.infer<typeof BenchmarkVerificationStatusSchema>;

export const ExternalBenchmarkSourceSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  category: z.string().min(1),
  url: z.string().url(),
  licenseNote: z.string(),
  redistributionAllowed: z.boolean(),
  autoFetchSupported: z.boolean(),
  verificationStatus: BenchmarkVerificationStatusSchema,
  description: z.string(),
  lastChecked: z.string(),
});
export type ExternalBenchmarkSource = z.infer<typeof ExternalBenchmarkSourceSchema>;

export const ExternalBenchmarkResultSchema = z.object({
  id: z.string().min(1),
  sourceId: z.string().min(1),
  benchmarkName: z.string().min(1),
  benchmarkVersion: z.string().nullable().default(null),
  providerId: z.string().nullable().default(null),
  modelVersion: z.string().min(1),
  score: z.number(),
  scoreUnit: z.string().default('%'),
  evaluationDate: z.string().nullable().default(null),
  evaluationConfig: z.string().nullable().default(null),
  sourceUrl: z.string().url(),
  lastUpdated: z.string().min(1),
  verificationStatus: BenchmarkVerificationStatusSchema,
});
export type ExternalBenchmarkResult = z.infer<typeof ExternalBenchmarkResultSchema>;

// ── Kimia Benchmark Lab ───────────────────────────────────────────────────────

export const BenchmarkCategorySchema = z.enum([
  'software_implementation',
  'debugging',
  'code_review',
  'architecture',
  'agentic_tool_use',
  'logical_reasoning',
  'mathematics',
  'research',
  'fact_checking',
  'creative_writing',
  'professional_writing',
  'persian_language',
  'translation',
  'data_analysis',
  'document_understanding',
  'vision',
  'long_context',
  'instruction_following',
  'structured_output',
]);
export type BenchmarkCategory = z.infer<typeof BenchmarkCategorySchema>;

export const BenchmarkEvalMethodSchema = z.enum([
  'deterministic_exact',
  'deterministic_regex',
  'json_schema',
  'code_test_blocked_no_sandbox',
  'rubric_human',
  'llm_judge_opt_in',
]);
export type BenchmarkEvalMethod = z.infer<typeof BenchmarkEvalMethodSchema>;

export const BenchmarkCaseSchema = z.object({
  id: z.string().min(1),
  suiteVersion: z.string().min(1),
  category: BenchmarkCategorySchema,
  title: z.string().min(1),
  prompt: z.string().min(1),
  evalMethod: BenchmarkEvalMethodSchema,
  expectedAnswer: z.string().nullable().default(null),
  expectedPattern: z.string().nullable().default(null),
  rubric: z.string().nullable().default(null),
  requiresVision: z.boolean().default(false),
  requiresTools: z.boolean().default(false),
  requiresCodeExecution: z.boolean().default(false),
  estimatedInputTokens: z.number().int().positive(),
  estimatedMaxOutputTokens: z.number().int().positive(),
});
export type BenchmarkCase = z.infer<typeof BenchmarkCaseSchema>;

export const MAX_BUDGET_NUSD_RE = /^[1-9]\d{0,29}$/;

export type BudgetUsdInputParse =
  | { ok: true; nusd: string | null }
  | { ok: false; error: string };

/**
 * Converts a user-entered USD budget string into exact integer nanodollars.
 * null / blank string means deliberately no dollar cap; invalid or non-positive input is rejected.
 */
export function parseBudgetUsdInputToNusd(input: string | null | undefined): BudgetUsdInputParse {
  if (input === null || input === undefined) return { ok: true, nusd: null };
  const raw = input.trim();
  if (raw === '') return { ok: true, nusd: null };
  if (!/^\d+(?:\.\d+)?$/.test(raw)) {
    return { ok: false, error: 'Budget limit must be a positive decimal USD number, or left blank for no dollar cap.' };
  }
  const [intPart = '0', fracPart = ''] = raw.split('.');
  if (fracPart.length > 9) {
    return { ok: false, error: 'Budget limit supports at most 9 decimal places (nanodollar precision).' };
  }
  const fracPadded = (fracPart + '000000000').slice(0, 9);
  const nusd = BigInt(intPart) * 1_000_000_000n + BigInt(fracPadded || '0');
  if (nusd <= 0n) {
    return { ok: false, error: 'Budget limit must be greater than $0, or left blank for no dollar cap.' };
  }
  const str = nusd.toString();
  if (!MAX_BUDGET_NUSD_RE.test(str)) {
    return { ok: false, error: 'Budget limit is too large.' };
  }
  return { ok: true, nusd: str };
}

export const BenchmarkRunConfigSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  targets: z.array(z.object({
    connectionId: z.string().min(1),
    providerId: z.string().min(1),
    modelId: z.string().min(1),
  })).min(1),
  categories: z.array(BenchmarkCategorySchema).min(1),
  trials: z.number().int().min(1).max(5).default(1),
  maxBudgetNusd: z.string().regex(MAX_BUDGET_NUSD_RE, 'maxBudgetNusd must be a positive integer nanodollar string or null').nullable().default(null),
  maxRequests: z.number().int().min(1).max(500).default(100),
  maxTotalTokens: z.number().int().min(100).max(5_000_000).default(500_000),
  timeoutMs: z.number().int().min(5_000).max(300_000).default(60_000),
  concurrency: z.number().int().min(1).max(4).default(1),
  temperature: z.number().min(0).max(2).nullable().default(0),
  reasoningEffort: z.string().nullable().default(null),
  judgeConnectionId: z.string().nullable().default(null),
  judgeModelId: z.string().nullable().default(null),
  confirmedCost: z.boolean().default(false),
});
export type BenchmarkRunConfig = z.infer<typeof BenchmarkRunConfigSchema>;

export const BenchmarkCostEstimateSchema = z.object({
  selectedModels: z.number().int().nonnegative(),
  testCases: z.number().int().nonnegative(),
  blockedCodeCases: z.number().int().nonnegative(),
  totalRequests: z.number().int().nonnegative(),
  estimatedInputTokens: z.number().int().nonnegative(),
  estimatedMaxOutputTokens: z.number().int().nonnegative(),
  estimatedMaxCostNusd: z.string().nullable(),
  evaluationCostNusd: z.string().nullable(),
  hasUnknownCost: z.boolean(),
  estimatedDurationSec: z.number().int().nonnegative(),
  warnings: z.array(z.string()),
});
export type BenchmarkCostEstimate = z.infer<typeof BenchmarkCostEstimateSchema>;

export const BenchmarkRunSummarySchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  suiteVersion: z.string(),
  status: z.enum(['pending', 'running', 'completed', 'cancelled', 'failed', 'budget_stopped']),
  configJson: z.string(),
  totalCases: z.number().int().nonnegative(),
  completedCases: z.number().int().nonnegative(),
  passedCases: z.number().int().nonnegative(),
  failedCases: z.number().int().nonnegative(),
  blockedCases: z.number().int().nonnegative(),
  totalTokens: z.number().int().nonnegative().nullable(),
  totalCostNusd: z.string().nullable(),
  environmentNote: z.string(),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  error: z.string().nullable(),
});
export type BenchmarkRunSummary = z.infer<typeof BenchmarkRunSummarySchema>;

export const BenchmarkModelAggregateSchema = z.object({
  runId: z.string(),
  providerId: z.string(),
  connectionId: z.string(),
  modelId: z.string(),
  category: BenchmarkCategorySchema,
  sampleSize: z.number().int().nonnegative(),
  passedCount: z.number().int().nonnegative(),
  qualityScore: z.number().nullable(),
  taskSuccessRate: z.number().nullable(),
  scoreStdDev: z.number().nullable(),
  inputTokens: z.number().int().nonnegative().nullable(),
  outputTokens: z.number().int().nonnegative().nullable(),
  reasoningTokens: z.number().int().nonnegative().nullable(),
  totalCostNusd: z.string().nullable(),
  costPerSuccessfulTaskNusd: z.string().nullable(),
  avgDurationMs: z.number().nonnegative().nullable(),
  avgTtftMs: z.number().nonnegative().nullable(),
  avgTokensPerSecond: z.number().nonnegative().nullable(),
  failureRate: z.number().nullable(),
});
export type BenchmarkModelAggregate = z.infer<typeof BenchmarkModelAggregateSchema>;

// ── Smart Model Recommendation ────────────────────────────────────────────────

export const TaskActivityTypeSchema = z.enum([
  'coding',
  'complex_implementation',
  'code_review',
  'research',
  'writing',
  'translation',
  'data_analysis',
  'reasoning',
  'everyday_chat',
  'creative_work',
  'autonomous_agent_tasks',
]);
export type TaskActivityType = z.infer<typeof TaskActivityTypeSchema>;

export const RecommendationPrioritySchema = z.enum([
  'best_quality',
  'lowest_cost',
  'fastest_response',
  'best_value',
  'balanced',
  'free_or_subscription',
]);
export type RecommendationPriority = z.infer<typeof RecommendationPrioritySchema>;

export const RecommendationWeightsSchema = z.object({
  quality: z.number().min(0).max(10).default(4),
  speed: z.number().min(0).max(10).default(2),
  cost: z.number().min(0).max(10).default(3),
  reliability: z.number().min(0).max(10).default(1),
});
export type RecommendationWeights = z.infer<typeof RecommendationWeightsSchema>;

export const RecommendationRequestSchema = z.object({
  taskType: TaskActivityTypeSchema,
  priority: RecommendationPrioritySchema.default('best_value'),
  weights: RecommendationWeightsSchema.optional(),
  onlyConnected: z.boolean().default(true),
  requireTools: z.boolean().default(false),
  requireVision: z.boolean().default(false),
});
export type RecommendationRequest = z.infer<typeof RecommendationRequestSchema>;

export const ModelRecommendationSchema = z.object({
  rank: z.number().int().positive(),
  providerId: z.string(),
  modelId: z.string(),
  connectionId: z.string().nullable(),
  isConnected: z.boolean(),
  score: z.number(),
  paretoOptimal: z.boolean(),
  confidence: z.enum(['high', 'medium', 'low', 'insufficient_evidence']),
  reasons: z.array(z.string()),
  strengths: z.array(z.string()),
  limitations: z.array(z.string()),
  evidenceSources: z.array(z.string()),
  estimatedCostPer1MTokensNusd: z.string().nullable(),
  alternativeCheaper: z.string().nullable(),
  alternativeFaster: z.string().nullable(),
});
export type ModelRecommendation = z.infer<typeof ModelRecommendationSchema>;

export const RecommendationResponseSchema = z.object({
  request: RecommendationRequestSchema,
  status: z.enum(['ok', 'insufficient_evidence']),
  message: z.string(),
  recommendations: z.array(ModelRecommendationSchema),
  paretoFrontierIds: z.array(z.string()),
});
export type RecommendationResponse = z.infer<typeof RecommendationResponseSchema>;
