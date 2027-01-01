import { describe, expect, it } from 'vitest';
import { AppDatabase } from '@kimi-bot/storage';
import {
  BENCHMARK_CATEGORY_LABELS,
  EXTERNAL_BENCHMARK_SOURCES,
  InsightsService,
  KIMIA_BENCHMARK_CASES,
  PROVIDER_USAGE_CAPABILITY_MATRIX,
  addNusd,
  calculateCostNusd,
  computeParetoFrontier,
  estimateBenchmarkRunCost,
  evaluateBenchmarkResponse,
  extractUsageFromRawPayload,
  normalizeUsageTokens,
  parseOpenRouterPricingCatalog,
  recommendModels,
  usdStringToNusd,
} from '@kimi-bot/core';
import type { PricingRule, ProviderConnectionPublic } from '@kimi-bot/protocol';

const sampleOpenAiRule: PricingRule = {
  id: 'openai:gpt-test:v1',
  version: 'v1',
  providerId: 'openai',
  modelId: 'gpt-test',
  modelVersion: 'gpt-test-2026',
  billingModel: 'pay_as_you_go',
  currency: 'USD',
  inputNusdPer1M: usdStringToNusd('1.00'),
  outputNusdPer1M: usdStringToNusd('4.00'),
  cachedInputNusdPer1M: usdStringToNusd('0.25'),
  cacheWriteNusdPer1M: null,
  reasoningNusdPer1M: null,
  contextThresholdTokens: null,
  longContextInputNusdPer1M: null,
  longContextOutputNusdPer1M: null,
  isFreeTier: false,
  effectiveFrom: '2026-01-01T00:00:00.000Z',
  source: 'Test fixture',
  sourceUrl: null,
  lastVerified: '2027-01-01T00:00:00.000Z',
};

const sampleConn: ProviderConnectionPublic = {
  id: 'conn-1',
  providerId: 'openai',
  label: 'OpenAI Test',
  accountLabel: 'Test Account',
  accountTypeLabel: 'API key',
  adapterKey: 'openai-api',
  engineId: 'openai',
  engineLabel: 'OpenAI',
  method: 'api-key',
  methodOptionId: 'openai-api-key',
  transportKind: 'api',
  apiStyle: 'openai',
  baseUrl: 'https://api.openai.com/v1',
  binaryPath: null,
  acpArgs: [],
  envKeyName: 'OPENAI_API_KEY',
  hasSecret: true,
  defaultModel: 'gpt-test',
  customModelsText: '',
  models: [{ id: 'gpt-test', label: 'GPT Test', supportsTools: true, contextLength: 128000 }],
  capabilities: { chat: true, streaming: true, toolCalling: true, agentLevel: 'full-agent', modelSelection: 'list' },
  executionMode: 'agent',
  verificationLevel: 'verified',
  lastVerifiedAt: '2027-01-01T00:00:00.000Z',
  status: 'connected',
  statusDetail: '',
  isBuiltin: false,
  createdAt: '2027-01-01T00:00:00.000Z',
  updatedAt: '2027-01-01T00:00:00.000Z',
  lastCheckedAt: '2027-01-01T00:00:00.000Z',
};

describe('AI Insights v0.6.0 — token accounting & precision pricing', () => {
  it('never double-counts OpenAI cached or reasoning tokens in totalTokens', () => {
    const norm = normalizeUsageTokens({
      apiStyle: 'openai',
      inputTokens: 1000,
      outputTokens: 500,
      cachedInputTokens: 400,
      reasoningTokens: 200,
      totalTokens: null,
    });
    expect(norm.totalTokens).toBe(1500);
  });

  it('adds Anthropic cache_read and cache_write tokens properly', () => {
    const norm = normalizeUsageTokens({
      apiStyle: 'anthropic',
      inputTokens: 100,
      outputTokens: 50,
      cachedInputTokens: 300,
      cacheWriteTokens: 200,
      totalTokens: null,
    });
    expect(norm.totalTokens).toBe(650);
  });

  it('extracts Gemini and GapCode payloads and keeps missing fields null', () => {
    const gemini = extractUsageFromRawPayload(
      { promptTokenCount: 120, candidatesTokenCount: 40, thoughtsTokenCount: 15, totalTokenCount: 175 },
      'gemini',
    );
    expect(gemini.inputTokens).toBe(120);
    expect(gemini.outputTokens).toBe(40);
    expect(gemini.reasoningTokens).toBe(15);
    expect(gemini.totalTokens).toBe(175);

    const missing = extractUsageFromRawPayload({}, 'openai');
    expect(missing.totalTokens).toBeNull();
    expect(missing.inputTokens).toBeNull();
  });

  it('computes exact integer nanodollar costs without floating-point drift', () => {
    expect(addNusd(usdStringToNusd('0.1'), usdStringToNusd('0.2'))).toBe('300000000');
    const c = calculateCostNusd(sampleOpenAiRule, {
      inputTokens: 1_000_000,
      outputTokens: 500_000,
      cachedInputTokens: 400_000,
      apiStyle: 'openai',
      billingModel: 'pay_as_you_go',
    });
    // 600k uncached * $1/1M = $0.60; 400k cached * $0.25/1M = $0.10; 500k out * $4/1M = $2.00 => $2.70
    expect(c.estimatedApiCostNusd).toBe('2700000000');
    expect(c.pricingVersion).toBe('v1');
  });

  it('returns local_unpriced for local models instead of fake $0 billing', () => {
    const c = calculateCostNusd(null, { inputTokens: 1000, outputTokens: 200, billingModel: 'local' });
    expect(c.costKind).toBe('local_unpriced');
    expect(c.estimatedApiCostNusd).toBeNull();
  });

  it('parses OpenRouter pricing catalog cleanly', () => {
    const rules = parseOpenRouterPricingCatalog({
      data: [
        { id: 'vendor/free-model:free', pricing: { prompt: '0', completion: '0' } },
        { id: 'vendor/paid-model', pricing: { prompt: '0.000002', completion: '0.000008' } },
        { id: '', pricing: { prompt: '1', completion: '1' } },
      ],
    }, '2027-01-01T00:00:00.000Z');
    expect(rules).toHaveLength(2);
    expect(rules[0]!.isFreeTier).toBe(true);
    expect(rules[1]!.inputNusdPer1M).toBe('2000000000');
    expect(rules[1]!.outputNusdPer1M).toBe('8000000000');
  });
});

describe('AI Insights v0.6.0 — SQLite migration v5, UsageLedger, Budgets & Export', () => {
  it('migrates to schema v5, deduplicates late events, preserves historical cost, and exports privacy-safe reports', () => {
    const appDb = new AppDatabase(':memory:');
    expect(appDb.schemaVersion).toBe(5);
    const svc = new InsightsService(appDb.db);
    svc.upsertPricingRule(sampleOpenAiRule);

    // Partial streaming event
    svc.recordAttempt({
      requestId: 'req-1',
      attemptId: '1',
      providerId: 'openai',
      connectionId: 'conn-1',
      requestedModel: 'gpt-test',
      servedModel: 'gpt-test',
      status: 'completed',
      usageSource: 'provider_reported',
      inputTokens: 1000,
      outputTokens: null,
      isFinal: false,
      apiStyle: 'openai',
    });

    // Late final event enriches without creating a duplicate row
    svc.recordAttempt({
      requestId: 'req-1',
      attemptId: '1',
      providerId: 'openai',
      connectionId: 'conn-1',
      requestedModel: 'gpt-test',
      servedModel: 'gpt-test',
      status: 'completed',
      usageSource: 'provider_reported',
      inputTokens: 1000,
      outputTokens: 500,
      durationMs: 2500,
      isFinal: true,
      apiStyle: 'openai',
    });

    // Duplicate weaker event must NOT downgrade final provider-reported record
    svc.recordAttempt({
      requestId: 'req-1',
      attemptId: '1',
      providerId: 'openai',
      connectionId: 'conn-1',
      status: 'failed',
      usageSource: 'unavailable',
      isFinal: false,
    });

    // Failed request that still consumed tokens MUST be recorded
    svc.recordAttempt({
      requestId: 'req-2',
      attemptId: '1',
      providerId: 'openai',
      connectionId: 'conn-1',
      requestedModel: 'gpt-test',
      servedModel: 'gpt-test',
      status: 'failed',
      usageSource: 'provider_reported',
      inputTokens: 500,
      outputTokens: 100,
      isFinal: true,
      apiStyle: 'openai',
    });

    const attempts = svc.listUsageAttempts({ preset: 'last_30_days' });
    expect(attempts).toHaveLength(2);
    const req1 = attempts.find((a) => a.requestId === 'req-1')!;
    expect(req1.outputTokens).toBe(500);
    expect(req1.totalTokens).toBe(1500);
    expect(req1.usageSource).toBe('provider_reported');
    expect(req1.pricingVersion).toBe('v1');
    const originalCost = req1.estimatedApiCostNusd;

    // Changing pricing later must NOT retroactively rewrite req-1
    svc.upsertPricingRule({
      ...sampleOpenAiRule,
      id: 'openai:gpt-test:v2',
      version: 'v2',
      inputNusdPer1M: usdStringToNusd('9.00'),
      effectiveFrom: '2027-01-02T00:00:00.000Z',
    });
    const afterAttempts = svc.listUsageAttempts({ preset: 'last_30_days' });
    expect(afterAttempts.find((a) => a.requestId === 'req-1')!.estimatedApiCostNusd).toBe(originalCost);

    // Budget evaluation
    svc.upsertBudget({
      name: 'Test Budget',
      scopeType: 'global',
      scopeId: null,
      period: 'monthly',
      limitNusd: usdStringToNusd('0.001')!,
      warningThresholdPct: 80,
      hardLimit: false,
      enabled: true,
      currency: 'USD',
    });
    const budgets = svc.evaluateBudgets();
    expect(budgets).toHaveLength(1);
    expect(budgets[0]!.status).toBe('exceeded');

    // Separate account vs Kimia usage
    const accs = svc.getAccountsAndLimits([sampleConn]);
    expect(accs).toHaveLength(1);
    expect(accs[0]!.balanceNusd).toBeNull();
    expect(accs[0]!.kimiaRecordedRequests).toBe(2);
    expect(accs[0]!.kimiaRecordedTokens).toBe(2100);

    // Privacy-safe CSV/JSON export
    const csv = svc.exportUsage({ preset: 'last_30_days' }, 'csv');
    expect(csv).not.toContain('prompt');
    expect(csv).toContain('gpt-test');
    expect(svc.deleteUsageData({}).deleted).toBe(2);
  });
});

describe('AI Insights v0.6.0 — Capability Matrix, Benchmarks & Recommendations', () => {
  it('covers all providers, external benchmark sources, and all 19 Kimia Benchmark Lab categories', () => {
    expect(PROVIDER_USAGE_CAPABILITY_MATRIX.length).toBeGreaterThanOrEqual(20);
    const agy = PROVIDER_USAGE_CAPABILITY_MATRIX.find((c) => c.id === 'google-antigravity-acp');
    expect(agy?.tokenUsage).toBe('unavailable');

    expect(EXTERNAL_BENCHMARK_SOURCES.length).toBe(11);
    expect(EXTERNAL_BENCHMARK_SOURCES.find((s) => s.id === 'artificial-analysis')?.redistributionAllowed).toBe(false);

    expect(Object.keys(BENCHMARK_CATEGORY_LABELS)).toHaveLength(19);
    expect(KIMIA_BENCHMARK_CASES).toHaveLength(19);

    const codeCase = KIMIA_BENCHMARK_CASES.find((c) => c.requiresCodeExecution)!;
    const blockedEval = evaluateBenchmarkResponse(codeCase, 'function dedupeByKey() {}');
    expect(blockedEval.passed).toBeNull();
    expect(blockedEval.note).toMatch(/Blocked/i);

    const mathCase = KIMIA_BENCHMARK_CASES.find((c) => c.id === 'math-01')!;
    expect(evaluateBenchmarkResponse(mathCase, '11').passed).toBe(true);
    expect(evaluateBenchmarkResponse(mathCase, '12').passed).toBe(false);

    const est = estimateBenchmarkRunCost(
      {
        targets: [{ connectionId: 'conn-1', providerId: 'openai', modelId: 'gpt-test' }],
        categories: ['software_implementation', 'mathematics'],
        trials: 1,
        maxBudgetNusd: null,
        maxRequests: 10,
        maxTotalTokens: 10000,
        timeoutMs: 30000,
        concurrency: 1,
        temperature: 0,
        reasoningEffort: null,
        judgeConnectionId: null,
        judgeModelId: null,
        confirmedCost: false,
      },
      () => sampleOpenAiRule,
    );
    expect(est.blockedCodeCases).toBe(1);
    expect(est.totalRequests).toBe(1);
  });

  it('returns insufficient_evidence when no metrics exist and computes Pareto Frontier correctly', () => {
    const bareEntry = {
      id: 'openai:gpt-test',
      providerId: 'openai',
      modelId: 'gpt-test',
      displayName: 'GPT Test',
      exactVersion: null,
      aliases: [],
      releaseDate: null,
      contextWindow: null,
      maxOutputTokens: null,
      reasoningSupport: null,
      toolCalling: true,
      structuredOutput: null,
      vision: null,
      audio: null,
      multilingualSupport: null,
      streaming: true,
      pricing: null,
      avgLatencyMs: null,
      avgTokensPerSecond: null,
      connectedConnectionIds: ['conn-1'],
      isConnected: true,
      isFree: null,
      externalBenchmarksCount: 0,
      kimiaBenchmarksCount: 0,
      source: 'test',
    };
    const noEvidence = recommendModels(
      { taskType: 'coding', priority: 'best_value', onlyConnected: true, requireTools: false, requireVision: false },
      [{ entry: bareEntry, qualityScore: null, successRate: null, avgTps: null, costPer1MNusd: null, evidenceSources: [] }],
    );
    expect(noEvidence.status).toBe('insufficient_evidence');

    const frontier = computeParetoFrontier([
      { id: 'a', quality: 90, speed: 50, costUsd: 5 },
      { id: 'b', quality: 80, speed: 40, costUsd: 10 }, // dominated by a
      { id: 'c', quality: 75, speed: 120, costUsd: 0.5 }, // fast & cheap
    ]);
    expect(frontier.has('a')).toBe(true);
    expect(frontier.has('c')).toBe(true);
    expect(frontier.has('b')).toBe(false);
  });
});
