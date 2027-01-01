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
  fetchOfficialAccountQuota,
  normalizeUsageTokens,
  parseOpenRouterPricingCatalog,
  recommendModels,
  usdStringToNusd,
} from '@kimi-bot/core';
import { parseBudgetUsdInputToNusd } from '@kimi-bot/protocol';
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
  defaultModelUnsupported: false,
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
    expect(appDb.schemaVersion).toBeGreaterThanOrEqual(6);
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

describe('AI Insights v0.6.0 — Phase 2 regression tests (budget, export, quota, benchmarks)', () => {
  it('never double-counts actual + estimated cost on the same request and marks incomplete budgets indeterminate', () => {
    const appDb = new AppDatabase(':memory:');
    const svc = new InsightsService(appDb.db);
    svc.upsertPricingRule(sampleOpenAiRule);

    // Request with BOTH actual reported cost ($0.50) AND estimated API cost
    svc.recordAttempt({
      requestId: 'req-both',
      attemptId: '1',
      providerId: 'openai',
      connectionId: 'conn-1',
      requestedModel: 'gpt-test',
      servedModel: 'gpt-test',
      status: 'completed',
      usageSource: 'provider_reported',
      inputTokens: 1_000_000,
      outputTokens: 0,
      actualReportedCostNusd: usdStringToNusd('0.50'),
      apiStyle: 'openai',
      isFinal: true,
    });

    // Local unpriced request MUST NOT affect billable API budget spend
    svc.recordAttempt({
      requestId: 'req-local',
      attemptId: '1',
      providerId: 'ollama',
      connectionId: 'ollama-1',
      requestedModel: 'llama3',
      servedModel: 'llama3',
      status: 'completed',
      usageSource: 'locally_measured',
      inputTokens: 1000,
      outputTokens: 500,
      apiStyle: 'ollama',
      isFinal: true,
    }, { billingModel: 'local' });

    svc.upsertBudget({
      name: 'API Budget',
      scopeType: 'global',
      scopeId: null,
      period: 'monthly',
      limitNusd: usdStringToNusd('2.00')!,
      warningThresholdPct: 80,
      hardLimit: false,
      enabled: true,
      currency: 'USD',
    });

    const [ev] = svc.evaluateBudgets();
    // Strictly $0.50 (NOT $0.50 + $1.00 = $1.50!)
    expect(ev!.spentNusd).toBe('500000000');
    expect(ev!.actualSpentNusd).toBe('500000000');
    expect(ev!.estimatedSpentNusd).toBe('0');
    expect(ev!.status).toBe('ok');

    // Add an unpriced API request -> budget must become 'indeterminate', never falsely 'ok'
    svc.recordAttempt({
      requestId: 'req-unpriced',
      attemptId: '1',
      providerId: 'openai',
      connectionId: 'conn-1',
      requestedModel: 'unknown-model',
      servedModel: 'unknown-model',
      status: 'completed',
      usageSource: 'provider_reported',
      inputTokens: 100,
      outputTokens: 100,
      apiStyle: 'openai',
      isFinal: true,
    });
    const [ev2] = svc.evaluateBudgets();
    expect(ev2!.status).toBe('indeterminate');
    expect(ev2!.unpricedRequests).toBe(1);
  });

  it('exports more than 1000 records cleanly via chunked pagination', () => {
    const appDb = new AppDatabase(':memory:');
    const svc = new InsightsService(appDb.db);
    for (let i = 0; i < 1050; i++) {
      svc.recordAttempt({
        requestId: `bulk-${i}`,
        attemptId: '1',
        providerId: 'openai',
        status: 'completed',
        usageSource: 'provider_reported',
        inputTokens: 10,
        outputTokens: 5,
        isFinal: true,
      });
    }
    const jsonOut = JSON.parse(svc.exportUsage({ preset: 'last_30_days' }, 'json')) as { count: number; records: unknown[] };
    expect(jsonOut.count).toBe(1050);
    expect(jsonOut.records).toHaveLength(1050);
    const csvLines = svc.exportUsage({ preset: 'last_30_days' }, 'csv').trim().split('\n');
    expect(csvLines.length).toBe(1051); // header + 1050 rows
  });

  it('syncs official OpenRouter, DeepSeek, and Moonshot balance APIs and handles 401 expiry gracefully', async () => {
    const orRes = await fetchOfficialAccountQuota({
      providerId: 'openrouter',
      apiKey: 'sk-test-or',
      fetchFn: async () => new Response(JSON.stringify({ data: { limit: 20, usage: 5, limit_remaining: 15, is_free_tier: false } }), { status: 200 }),
    });
    expect(orRes.supported).toBe(true);
    // API key spend limit MUST NOT be misrepresented as total account balance!
    expect(orRes.balanceNusd).toBeNull();
    expect(orRes.remainingCredits).toBe(15);
    expect(orRes.windows).toHaveLength(1);
    expect(orRes.windows[0]!.label).toBe('API key spend limit');

    const dsRes = await fetchOfficialAccountQuota({
      providerId: 'deepseek',
      apiKey: 'sk-test-ds',
      fetchFn: async () => new Response(JSON.stringify({ is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '12.34' }] }), { status: 200 }),
    });
    expect(dsRes.balanceNusd).toBe('12340000000');
    expect(dsRes.currency).toBe('CNY');

    const expRes = await fetchOfficialAccountQuota({
      providerId: 'moonshot',
      apiKey: 'sk-expired',
      fetchFn: async () => new Response('{}', { status: 401 }),
    });
    expect(expRes.error).toMatch(/401/);

    const unsupRes = await fetchOfficialAccountQuota({
      providerId: 'cursor',
      apiKey: 'unused',
    });
    expect(unsupRes.supported).toBe(false);
  });

  it('imports/deletes external benchmarks and recovers interrupted benchmark runs on restart', () => {
    const appDb = new AppDatabase(':memory:');
    const svc = new InsightsService(appDb.db);
    const imp = svc.importExternalBenchmarkResults([{
      id: 'swe-test-1',
      sourceId: 'swe-bench-verified',
      benchmarkName: 'SWE-bench Verified',
      benchmarkVersion: '2026',
      providerId: 'anthropic',
      modelVersion: 'claude-sonnet-4-5',
      score: 72.4,
      scoreUnit: '%',
      evaluationDate: '2026-11-01',
      evaluationConfig: 'Verified harness',
      sourceUrl: 'https://www.swebench.com',
      lastUpdated: '2027-01-01T00:00:00.000Z',
      verificationStatus: 'independent_verified',
    }]);
    expect(imp.imported).toBe(1);
    expect(svc.listExternalBenchmarkResults()).toHaveLength(1);
    expect(svc.deleteExternalBenchmarkResult('swe-test-1')).toBe(true);
    expect(svc.listExternalBenchmarkResults()).toHaveLength(0);

    const run = svc.createBenchmarkRunRecord({
      targets: [{ connectionId: 'conn-1', providerId: 'openai', modelId: 'gpt-test' }],
      categories: ['mathematics'],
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
      confirmedCost: true,
    });
    appDb.db.prepare("UPDATE benchmark_runs SET status = 'running' WHERE id = ?").run(run.id);
    expect(svc.recoverInterruptedBenchmarkRuns()).toBe(1);
    expect(svc.listBenchmarkRuns()[0]!.status).toBe('cancelled');
  });
});

describe('AI Insights v0.6.0 — Phase 4 regression tests (live BenchmarkRunner, rate-limit headers, category recs)', () => {
  it('captures live rate-limit headers into account_quota_snapshots', () => {
    const appDb = new AppDatabase(':memory:');
    const svc = new InsightsService(appDb.db);
    const headers = new Headers({
      'x-ratelimit-limit-requests': '100',
      'x-ratelimit-remaining-requests': '15',
      'x-ratelimit-reset-requests': '2027-01-01T12:00:00.000Z',
    });
    svc.recordRateLimitHeaders('conn-1', 'openai', headers);
    const accs = svc.getAccountsAndLimits([sampleConn]);
    expect(accs[0]!.windows).toHaveLength(1);
    expect(accs[0]!.windows[0]!.remaining).toBe(15);
    expect(accs[0]!.windows[0]!.limit).toBe(100);
    expect(accs[0]!.windows[0]!.resetAt).toBe('2027-01-01T12:00:00.000Z');
  });

  it('enforces confirmedCost gate, blocks code-execution cases, evaluates deterministic cases, supports human review and links Usage Ledger', async () => {
    const appDb = new AppDatabase(':memory:');
    const svc = new InsightsService(appDb.db);
    svc.upsertPricingRule(sampleOpenAiRule);

    await expect(
      svc.createAndRunBenchmark(
        {
          targets: [{ connectionId: 'conn-1', providerId: 'openai', modelId: 'gpt-test' }],
          categories: ['mathematics', 'software_implementation'],
          trials: 1,
          maxBudgetNusd: null,
          maxRequests: 10,
          maxTotalTokens: 10000,
          timeoutMs: 10000,
          concurrency: 1,
          temperature: 0,
          reasoningEffort: null,
          judgeConnectionId: null,
          judgeModelId: null,
          confirmedCost: false,
        },
        async () => ({ text: '11', usage: { prompt_tokens: 50, completion_tokens: 5 }, durationMs: 200 }),
      ),
    ).rejects.toThrow(/confirmedCost/i);

    const run = await svc.createAndRunBenchmark(
      {
        targets: [{ connectionId: 'conn-1', providerId: 'openai', modelId: 'gpt-test' }],
        categories: ['mathematics', 'software_implementation'],
        trials: 1,
        maxBudgetNusd: null,
        maxRequests: 10,
        maxTotalTokens: 10000,
        timeoutMs: 10000,
        concurrency: 1,
        temperature: 0,
        reasoningEffort: null,
        judgeConnectionId: null,
        judgeModelId: null,
        confirmedCost: true,
      },
      async () => ({ text: '11', usage: { prompt_tokens: 50, completion_tokens: 5 }, durationMs: 200 }),
    );

    expect(run.status).toBe('completed');
    expect(run.passedCases).toBe(1);
    expect(run.blockedCases).toBe(1);
    expect(run.totalTokens).toBe(55);

    const details = svc.getBenchmarkRunDetails(run.id);
    expect(details.cases).toHaveLength(2);
    const mathCase = details.cases.find((c) => c.category === 'mathematics')!;
    expect(mathCase.status).toBe('passed');
    expect(svc.reviewBenchmarkCase(String(mathCase.id), { passed: true, score: 95, note: 'Verified' })).toBe(true);
    expect(svc.getBenchmarkRunDetails(run.id).cases.find((c) => c.id === mathCase.id)?.quality_score).toBe(95);

    // Usage Ledger captured the runnable call (NOT the blocked code-execution case)
    const usage = svc.listUsageAttempts({ preset: 'last_30_days' });
    expect(usage).toHaveLength(1);
    expect(usage[0]!.turnId).toBe(run.id);
    expect(usage[0]!.totalTokens).toBe(55);
  });

  it('uses category-matched external benchmarks and does NOT conflate HTTP 200 completion rate with task success rate', () => {
    const appDb = new AppDatabase(':memory:');
    const svc = new InsightsService(appDb.db);

    // Record technical HTTP success in usage_attempts (must NOT count as task-solving success!)
    svc.recordAttempt({
      requestId: 'tech-only-1',
      attemptId: '1',
      providerId: 'openai',
      connectionId: 'conn-1',
      requestedModel: 'gpt-test',
      servedModel: 'gpt-test',
      status: 'completed',
      usageSource: 'provider_reported',
      inputTokens: 100,
      outputTokens: 20,
      isFinal: true,
    });

    // Coding request with NO coding benchmarks => MUST return insufficient_evidence (not 100% success from HTTP 200!)
    const codingNoBench = svc.getRecommendations(
      { taskType: 'coding', priority: 'best_value', onlyConnected: true, requireTools: false, requireVision: false },
      [sampleConn],
    );
    expect(codingNoBench.status).toBe('insufficient_evidence');
    expect(codingNoBench.recommendations[0]!.limitations.some((l) => /benchmark score/i.test(l))).toBe(true);

    // Import SWE-bench Verified (coding) and confirm it surfaces for coding, NOT for translation
    svc.importExternalBenchmarkResults([{
      id: 'ext-swe-gpt-test',
      sourceId: 'swe-bench-verified',
      benchmarkName: 'SWE-bench Verified',
      benchmarkVersion: '2026',
      providerId: 'openai',
      modelVersion: 'gpt-test',
      score: 74.2,
      scoreUnit: '%',
      evaluationDate: '2026-12-01',
      evaluationConfig: 'Verified',
      sourceUrl: 'https://www.swebench.com',
      lastUpdated: '2027-01-01T00:00:00.000Z',
      verificationStatus: 'independent_verified',
    }]);

    const codingWithBench = svc.getRecommendations(
      { taskType: 'coding', priority: 'best_value', onlyConnected: true, requireTools: false, requireVision: false },
      [sampleConn],
    );
    expect(codingWithBench.status).toBe('ok');
    expect(codingWithBench.recommendations[0]!.evidenceSources.some((s) => s.includes('swe-bench-verified'))).toBe(true);

    const translationWithCodingBench = svc.getRecommendations(
      { taskType: 'translation', priority: 'best_value', onlyConnected: true, requireTools: false, requireVision: false },
      [sampleConn],
    );
    expect(translationWithCodingBench.recommendations[0]!.evidenceSources.some((s) => s.includes('swe-bench-verified'))).toBe(false);
  });
});

describe('AI Insights v0.6.0 — Release Hardening (pre-request budget, blocked review guard, cancel permanence)', () => {
  it('stops BEFORE sending the next case when estimated cost would exceed maxBudgetNusd', async () => {
    const appDb = new AppDatabase(':memory:');
    const svc = new InsightsService(appDb.db);
    svc.upsertPricingRule(sampleOpenAiRule); // $1/1M in, $4/1M out
    let calls = 0;
    const run = await svc.createAndRunBenchmark(
      {
        targets: [{ connectionId: 'conn-1', providerId: 'openai', modelId: 'gpt-test' }],
        categories: ['mathematics'],
        trials: 1,
        // Tiny budget: 1 nUSD — strictly smaller than next estimated case cost
        maxBudgetNusd: '1',
        maxRequests: 10,
        maxTotalTokens: 10000,
        timeoutMs: 10000,
        concurrency: 1,
        temperature: 0,
        reasoningEffort: null,
        judgeConnectionId: null,
        judgeModelId: null,
        confirmedCost: true,
      },
      async () => {
        calls++;
        return { text: '11', usage: { prompt_tokens: 50, completion_tokens: 5 }, durationMs: 100 };
      },
    );
    expect(calls).toBe(0);
    expect(run.status).toBe('budget_stopped');

    // Unknown pricing MUST also stop when maxBudgetNusd is set (never assume $0!)
    let unpricedCalls = 0;
    const runUnpriced = await svc.createAndRunBenchmark(
      {
        targets: [{ connectionId: 'conn-1', providerId: 'openai', modelId: 'unpriced-model' }],
        categories: ['mathematics'],
        trials: 1,
        maxBudgetNusd: '1000000000',
        maxRequests: 10,
        maxTotalTokens: 10000,
        timeoutMs: 10000,
        concurrency: 1,
        temperature: 0,
        reasoningEffort: null,
        judgeConnectionId: null,
        judgeModelId: null,
        confirmedCost: true,
      },
      async () => {
        unpricedCalls++;
        return { text: '11', usage: null, durationMs: 10 };
      },
    );
    expect(unpricedCalls).toBe(0);
    expect(runUnpriced.status).toBe('budget_stopped');
    expect(runUnpriced.error).toMatch(/pricing is unavailable/i);
  });

  it('refuses flipping a blocked code-execution case via human review and preserves cancelled terminal status', async () => {
    const appDb = new AppDatabase(':memory:');
    const svc = new InsightsService(appDb.db);
    const run = await svc.createAndRunBenchmark(
      {
        targets: [{ connectionId: 'conn-1', providerId: 'openai', modelId: 'gpt-test' }],
        categories: ['software_implementation'],
        trials: 1,
        maxBudgetNusd: null,
        maxRequests: 10,
        maxTotalTokens: 10000,
        timeoutMs: 10000,
        concurrency: 1,
        temperature: 0,
        reasoningEffort: null,
        judgeConnectionId: null,
        judgeModelId: null,
        confirmedCost: true,
      },
      async () => ({ text: 'function x() {}', usage: null, durationMs: 10 }),
    );
    const blockedCase = svc.getBenchmarkRunDetails(run.id).cases[0]!;
    expect(blockedCase.status).toBe('blocked');
    expect(svc.reviewBenchmarkCase(String(blockedCase.id), { passed: true, score: 100 })).toBe(false);
    expect(svc.getBenchmarkRunDetails(run.id).cases[0]!.status).toBe('blocked');

    // Cancellation permanence: once cancelled, run status never flips back to completed
    let resolveInFlight!: (v: { text: string; usage: null; durationMs: number }) => void;
    const started = svc.startBenchmarkRunAsync(
      {
        targets: [{ connectionId: 'conn-1', providerId: 'openai', modelId: 'gpt-test' }],
        categories: ['mathematics'],
        trials: 1,
        maxBudgetNusd: null,
        maxRequests: 10,
        maxTotalTokens: 10000,
        timeoutMs: 10000,
        concurrency: 1,
        temperature: 0,
        reasoningEffort: null,
        judgeConnectionId: null,
        judgeModelId: null,
        confirmedCost: true,
      },
      () => new Promise((resolve) => { resolveInFlight = resolve; }),
    );
    expect(started.status).toBe('running');
    expect(svc.cancelBenchmarkRun(started.id)).toBe(true);
    resolveInFlight({ text: '11', usage: null, durationMs: 50 });
    await new Promise((r) => setTimeout(r, 30));
    expect(svc.listBenchmarkRuns().find((r) => r.id === started.id)?.status).toBe('cancelled');
  });

  it('syncs official app-server 5-hour and weekly rate limits with full initialized handshake, rateLimitsByLimitId, usage summary, and stale retention', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-app-srv-'));
    const bin = path.join(dir, 'fake-codex.cjs');
    fs.writeFileSync(
      bin,
      `#!/usr/bin/env node
const readline = require('readline');
let sawInitialized = false;
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') {
    process.stdout.write(JSON.stringify({ id: m.id, result: { ok: true } }) + '\\n');
  } else if (m.method === 'initialized') {
    sawInitialized = true;
  } else if (m.method === 'account/read') {
    process.stdout.write(JSON.stringify({ id: m.id, result: { account: null, userId: 'acct-123' } }) + '\\n');
  } else if (m.method === 'account/rateLimits/read') {
    if (!sawInitialized) {
      process.stdout.write(JSON.stringify({ id: m.id, error: { message: 'missing initialized' } }) + '\\n');
      return;
    }
    process.stdout.write(JSON.stringify({
      id: m.id,
      result: {
        accountId: 'acct-123',
        rateLimitsByLimitId: {
          codex: {
            limitId: 'codex',
            planType: 'plus',
            primary: { usedPercent: 26, windowDurationMins: 300, resetsAt: 1798792029 },
            secondary: { usedPercent: 4, windowDurationMins: 10080, resetsAt: 1799378829 },
            credits: { hasCredits: false, unlimited: false, balance: '0' },
          },
        },
      },
    }) + '\\n');
  } else if (m.method === 'account/usage/read') {
    process.stdout.write(JSON.stringify({
      id: m.id,
      result: {
        summary: { lifetimeTokens: 749411058, peakDailyTokens: 224301630, currentStreakDays: 9, longestStreakDays: 9 },
      },
    }) + '\\n');
  }
});
`,
      { mode: 0o755 },
    );
    try {
      const appDb = new AppDatabase(':memory:');
      const svc = new InsightsService(appDb.db);
      const res = await svc.refreshAccountQuota({
        connectionId: 'conn-codex',
        providerId: 'openai',
        apiKey: null,
        cliKind: 'codex',
        binaryPath: bin,
      });
      expect(res.supported).toBe(true);
      expect(res.error).toBeNull();
      expect(res.accountId).toBe('acct-123');
      expect(res.subscriptionPlan).toBe('plus');
      expect(res.lifetimeTokens).toBe(749411058);
      expect(res.currentStreakDays).toBe(9);
      expect(res.windows).toHaveLength(2);
      expect(res.windows[0]).toMatchObject({ kind: 'five_hour', label: '5-hour limit', used: 26, remaining: 74, unit: 'percent' });
      expect(res.windows[1]).toMatchObject({ kind: 'weekly', label: 'Weekly limit', used: 4, remaining: 96, unit: 'percent' });
      expect(res.remainingCredits).toBeNull();

      // Transient failure on subsequent sync MUST retain prior valid windows & mark stale.
      const errRes = await svc.refreshAccountQuota({
        connectionId: 'conn-codex',
        providerId: 'openai',
        apiKey: null,
        cliKind: 'codex',
        binaryPath: path.join(dir, 'does-not-exist'),
      });
      expect(errRes.error).toBeTruthy();
      const [snap] = svc.getAccountsAndLimits([{
        id: 'conn-codex',
        providerId: 'openai',
        method: 'codex-oauth',
        label: 'Codex',
        accountLabel: 'Codex',
        status: 'ready',
        verificationLevel: 'authenticated',
        hasSecret: false,
        models: [],
        capabilities: 'full-agent',
        isDefault: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      } as unknown as ProviderConnectionPublic]);
      expect(snap!.stale).toBe(true);
      expect(snap!.windows).toHaveLength(2);
      expect(snap!.lifetimeTokens).toBe(749411058);
      expect(snap!.lastError).toBeTruthy();

      // Account switch mismatch protection: CLI reporting acct-999 MUST NOT overwrite acct-123's quota.
      const binOther = path.join(dir, 'fake-codex-other.cjs');
      fs.writeFileSync(
        binOther,
        `#!/usr/bin/env node
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') process.stdout.write(JSON.stringify({ id: m.id, result: { ok: true } }) + '\\n');
  else if (m.method === 'account/read') process.stdout.write(JSON.stringify({ id: m.id, result: { userId: 'acct-999' } }) + '\\n');
  else if (m.method === 'account/rateLimits/read') process.stdout.write(JSON.stringify({
    id: m.id,
    result: {
      accountId: 'acct-999',
      rateLimitsByLimitId: { codex: { planType: 'enterprise', primary: { usedPercent: 99, windowDurationMins: 300 } } },
    },
  }) + '\\n');
  else if (m.method === 'account/usage/read') process.stdout.write(JSON.stringify({ id: m.id, result: { summary: { lifetimeTokens: 1 } } }) + '\\n');
});
`,
        { mode: 0o755 },
      );
      const mismatchRes = await svc.refreshAccountQuota({
        connectionId: 'conn-codex',
        providerId: 'openai',
        apiKey: null,
        cliKind: 'codex',
        binaryPath: binOther,
      });
      expect(mismatchRes.error).toMatch(/Account mismatch/i);
      const [afterMismatch] = svc.getAccountsAndLimits([{
        id: 'conn-codex',
        providerId: 'openai',
        method: 'codex-oauth',
        label: 'Codex',
        accountLabel: 'Codex',
        status: 'ready',
        verificationLevel: 'authenticated',
        hasSecret: false,
        models: [],
        capabilities: 'full-agent',
        isDefault: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      } as unknown as ProviderConnectionPublic]);
      expect(afterMismatch!.accountId).toBe('acct-123');
      expect(afterMismatch!.subscriptionPlan).toBe('plus');
      expect(afterMismatch!.windows[0]!.remaining).toBe(74);
      expect(afterMismatch!.stale).toBe(true);

      // Missing accountId when expectedAccountId is set MUST NOT overwrite acct-123's snapshot.
      const binNoId = path.join(dir, 'fake-codex-noid.cjs');
      fs.writeFileSync(
        binNoId,
        `#!/usr/bin/env node
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') process.stdout.write(JSON.stringify({ id: m.id, result: { ok: true } }) + '\\n');
  else if (m.method === 'account/read') process.stdout.write(JSON.stringify({ id: m.id, result: { account: null, userId: null } }) + '\\n');
  else if (m.method === 'account/rateLimits/read') process.stdout.write(JSON.stringify({
    id: m.id,
    result: {
      accountId: null,
      rateLimitsByLimitId: { codex: { planType: 'free', primary: { usedPercent: 80, windowDurationMins: 300 } } },
    },
  }) + '\\n');
  else if (m.method === 'account/usage/read') process.stdout.write(JSON.stringify({ id: m.id, result: { summary: { lifetimeTokens: 0 } } }) + '\\n');
});
`,
        { mode: 0o755 },
      );
      const missingIdRes = await svc.refreshAccountQuota({
        connectionId: 'conn-codex',
        providerId: 'openai',
        apiKey: null,
        cliKind: 'codex',
        binaryPath: binNoId,
      });
      expect(missingIdRes.error).toMatch(/Account identity missing/i);
      const [afterMissing] = svc.getAccountsAndLimits([{
        id: 'conn-codex',
        providerId: 'openai',
        method: 'codex-oauth',
        label: 'Codex',
        accountLabel: 'Codex',
        status: 'ready',
        verificationLevel: 'authenticated',
        hasSecret: false,
        models: [],
        capabilities: 'full-agent',
        isDefault: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      } as unknown as ProviderConnectionPublic]);
      expect(afterMissing!.accountId).toBe('acct-123');
      expect(afterMissing!.subscriptionPlan).toBe('plus');
      expect(afterMissing!.windows[0]!.remaining).toBe(74);
      expect(afterMissing!.stale).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('returns unsupported without auth error for non-balance providers (e.g. opencode)', async () => {
    const res = await fetchOfficialAccountQuota({
      providerId: 'opencode',
      apiKey: null,
    });
    expect(res.supported).toBe(false);
    expect(res.error).toBeNull();
  });

  it('returns valid rateLimits if optional account/usage/read stalls past timeout', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const { fetchAppServerRateLimits } = await import('@kimi-bot/core');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-app-srv-slow-'));
    const bin = path.join(dir, 'slow-usage-codex.cjs');
    fs.writeFileSync(
      bin,
      `#!/usr/bin/env node
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') process.stdout.write(JSON.stringify({ id: m.id, result: { ok: true } }) + '\\n');
  else if (m.method === 'account/read') process.stdout.write(JSON.stringify({ id: m.id, result: { userId: 'acct-slow' } }) + '\\n');
  else if (m.method === 'account/rateLimits/read') process.stdout.write(JSON.stringify({
    id: m.id,
    result: {
      accountId: 'acct-slow',
      rateLimitsByLimitId: { codex: { planType: 'plus', primary: { usedPercent: 20, windowDurationMins: 300 } } },
    },
  }) + '\\n');
  // Deliberately never respond to account/usage/read!
});
`,
      { mode: 0o755 },
    );
    try {
      const res = await fetchAppServerRateLimits({
        providerId: 'openai',
        cliKind: 'codex',
        binaryPath: bin,
        timeoutMs: 1500,
      });
      expect(res.error).toBeNull();
      expect(res.subscriptionPlan).toBe('plus');
      expect(res.windows[0]!.remaining).toBe(80);

      // Must NOT fabricate account/read (id:2) when id:2 stalls — fail-closed identity check preserved!
      const binNoRead = path.join(dir, 'no-account-read.cjs');
      fs.writeFileSync(
        binNoRead,
        `#!/usr/bin/env node
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') process.stdout.write(JSON.stringify({ id: m.id, result: { ok: true } }) + '\\n');
  else if (m.method === 'account/rateLimits/read') process.stdout.write(JSON.stringify({
    id: m.id,
    result: {
      accountId: null,
      rateLimitsByLimitId: { codex: { planType: 'plus', primary: { usedPercent: 20, windowDurationMins: 300 } } },
    },
  }) + '\\n');
  // Deliberately never respond to account/read (id:2) or account/usage/read (id:4)!
});
`,
        { mode: 0o755 },
      );
      const failRes = await fetchAppServerRateLimits({
        providerId: 'openai',
        cliKind: 'codex',
        binaryPath: binNoRead,
        expectedAccountId: 'acct-expected',
        timeoutMs: 500,
      });
      expect(failRes.error).toMatch(/Timed out/i);
      expect(failRes.windows).toHaveLength(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('computes canSync accurately for balance-only APIs (Moonshot API / DeepSeek) vs unsupported CLIs', () => {
    const appDb = new AppDatabase(':memory:');
    const svc = new InsightsService(appDb.db);
    const base = {
      method: 'api-key',
      status: 'ready',
      verificationLevel: 'configured',
      models: [],
      capabilities: 'full-agent',
      isDefault: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const snaps = svc.getAccountsAndLimits([
      { ...base, id: 'ms-api', providerId: 'moonshot', label: 'Moonshot API', accountLabel: 'Moonshot API', hasSecret: true } as unknown as ProviderConnectionPublic,
      { ...base, id: 'ds-api', providerId: 'deepseek', label: 'DeepSeek API', accountLabel: 'DeepSeek API', hasSecret: true } as unknown as ProviderConnectionPublic,
      { ...base, id: 'kimi-cli', providerId: 'moonshot', method: 'builtin-kimi', label: 'Kimi Code', accountLabel: 'Kimi Code', hasSecret: false } as unknown as ProviderConnectionPublic,
      { ...base, id: 'oc-acp', providerId: 'opencode', method: 'acp', label: 'OpenCode', accountLabel: 'OpenCode', hasSecret: false } as unknown as ProviderConnectionPublic,
      { ...base, id: 'codex-ok', providerId: 'openai', method: 'oauth-cli', cliKind: 'codex', binaryPath: '/opt/homebrew/bin/codex', label: 'Codex', accountLabel: 'Codex', hasSecret: false } as unknown as ProviderConnectionPublic,
      { ...base, id: 'codex-nobin', providerId: 'openai', method: 'oauth-cli', cliKind: 'codex', binaryPath: null, label: 'Codex', accountLabel: 'Codex', hasSecret: false } as unknown as ProviderConnectionPublic,
    ]);
    const byId = Object.fromEntries(snaps.map((s) => [s.connectionId, s]));
    expect(byId['ms-api']!.canSync).toBe(true);
    expect(byId['ds-api']!.canSync).toBe(true);
    expect(byId['kimi-cli']!.canSync).toBe(false);
    expect(byId['oc-acp']!.canSync).toBe(false);
    expect(byId['codex-ok']!.canSync).toBe(true);
    expect(byId['codex-nobin']!.canSync).toBe(false);
  });

  it('clears syncStatus when res.supported === false so Sync button never stays stuck loading', async () => {
    const fs = await import('node:fs');
    const { fileURLToPath } = await import('node:url');
    const src = fs.readFileSync(
      fileURLToPath(new URL('../../apps/desktop/src/renderer/views/InsightsView.tsx', import.meta.url)),
      'utf8',
    );
    const matches = src.match(/else if \(res\.supported === false\) \{[\s\S]*?delete next\[/g) ?? [];
    expect(matches.length).toBeGreaterThanOrEqual(2);
  });
});

describe('Phase 04 — benchmark budget and dispatch guards', () => {
  const openaiRule: PricingRule = { ...sampleOpenAiRule };

  function connFixture(overrides: Record<string, unknown> = {}) {
    return {
      id: 'conn-openai',
      providerId: 'openai',
      transportKind: 'api',
      apiStyle: 'openai',
      models: [{ id: 'gpt-test' }],
      defaultModel: 'gpt-test',
      customModelsText: '',
      ...overrides,
    };
  }

  function makeService(conns: Record<string, ReturnType<typeof connFixture>>, rules: PricingRule[] = [openaiRule]) {
    const appDb = new AppDatabase(':memory:');
    const svc = new InsightsService(appDb.db, { getConnection: (id: string) => conns[id] ?? null });
    for (const r of rules) svc.upsertPricingRule(r);
    return { appDb, svc };
  }

  function cfg(overrides: Record<string, unknown> = {}) {
    return {
      targets: [{ connectionId: 'conn-openai', providerId: 'openai', modelId: 'gpt-test' }],
      categories: ['mathematics'],
      trials: 1,
      maxBudgetNusd: null,
      maxRequests: 10,
      maxTotalTokens: 10000,
      timeoutMs: 10000,
      concurrency: 1,
      temperature: 0,
      reasoningEffort: null,
      judgeConnectionId: null,
      judgeModelId: null,
      confirmedCost: true,
      ...overrides,
    } as Parameters<InsightsService['createAndRunBenchmark']>[0];
  }

  it('distinguishes deliberately empty budget from invalid input with exact integer nanodollars', () => {
    expect(parseBudgetUsdInputToNusd(null)).toEqual({ ok: true, nusd: null });
    expect(parseBudgetUsdInputToNusd('')).toEqual({ ok: true, nusd: null });
    expect(parseBudgetUsdInputToNusd('   ')).toEqual({ ok: true, nusd: null });
    expect(parseBudgetUsdInputToNusd('0.25')).toEqual({ ok: true, nusd: '250000000' });
    expect(parseBudgetUsdInputToNusd('0.000000001')).toEqual({ ok: true, nusd: '1' });
    for (const bad of ['0', '0.00', '-1', 'abc', 'NaN', 'Infinity', '1.1234567895', '-0.5']) {
      const res = parseBudgetUsdInputToNusd(bad);
      expect(res.ok, `expected ${bad} to be rejected`).toBe(false);
    }
  });

  it('rejects invalid/zero/malformed budgets, duplicate targets, duplicate/unknown categories, mismatched provider/connection, missing connection, unsupported transport and unknown model before creating a record', async () => {
    const conns = {
      'conn-openai': connFixture(),
      'conn-cli': connFixture({ id: 'conn-cli', transportKind: 'cli' }),
      'conn-ollama': connFixture({ id: 'conn-ollama', providerId: 'ollama', transportKind: 'local', apiStyle: 'ollama', models: [{ id: 'llama3.2' }], defaultModel: 'llama3.2' }),
    };
    const { appDb, svc } = makeService(conns);
    const countRuns = () => Number((appDb.db.prepare('SELECT COUNT(*) AS c FROM benchmark_runs').get() as { c: number }).c);
    let calls = 0;
    const spy = async () => { calls++; return { text: '11', usage: null, durationMs: 1 }; };

    for (const bad of ['0', '-100', '', '   ', 'abc', '1.5', '1e9']) {
      await expect(svc.createAndRunBenchmark(cfg({ maxBudgetNusd: bad }), spy)).rejects.toThrow(/maxBudgetNusd|budget/i);
      await expect(svc.startBenchmarkRunAsync ? Promise.resolve().then(() => svc.startBenchmarkRunAsync(cfg({ maxBudgetNusd: bad }), spy)) : null).rejects.toThrow();
    }
    await expect(svc.createAndRunBenchmark(cfg({ categories: ['mathematics', 'mathematics'] }), spy)).rejects.toThrow(/duplicate/i);
    await expect(svc.createAndRunBenchmark(cfg({ categories: ['not_a_category'] }), spy)).rejects.toThrow(/category/i);
    await expect(svc.createAndRunBenchmark(cfg({
      targets: [
        { connectionId: 'conn-openai', providerId: 'openai', modelId: 'gpt-test' },
        { connectionId: 'conn-openai', providerId: 'openai', modelId: 'gpt-test' },
      ],
    }), spy)).rejects.toThrow(/duplicate/i);
    await expect(svc.createAndRunBenchmark(cfg({
      targets: [{ connectionId: 'conn-openai', providerId: 'anthropic', modelId: 'gpt-test' }],
    }), spy)).rejects.toThrow(/does not match|mismatch/i);
    await expect(svc.createAndRunBenchmark(cfg({
      targets: [{ connectionId: 'missing-conn', providerId: 'openai', modelId: 'gpt-test' }],
    }), spy)).rejects.toThrow(/not found/i);
    await expect(svc.createAndRunBenchmark(cfg({
      targets: [{ connectionId: 'conn-cli', providerId: 'openai', modelId: 'gpt-test' }],
    }), spy)).rejects.toThrow(/transport/i);
    await expect(svc.createAndRunBenchmark(cfg({
      targets: [{ connectionId: 'conn-openai', providerId: 'openai', modelId: 'unknown-model' }],
    }), spy)).rejects.toThrow(/model/i);

    expect(countRuns()).toBe(0);
    expect(calls).toBe(0);
  });

  it('blocks capped paid run on missing output pricing or subscription billing, allows explicitly free model, and never counts unknown actual cost as zero', async () => {
    const partialRule: PricingRule = { ...openaiRule, id: 'openai:partial-model:v1', modelId: 'partial-model', inputNusdPer1M: '1000000000', outputNusdPer1M: null };
    const freeRule: PricingRule = {
      ...openaiRule, id: 'freeprov:free-model:v1', providerId: 'freeprov', modelId: 'free-model', billingModel: 'free_tier', isFreeTier: true,
      inputNusdPer1M: null, outputNusdPer1M: null,
    };
    const subRule: PricingRule = { ...openaiRule, id: 'subprov:sub-model:v1', providerId: 'subprov', modelId: 'sub-model', billingModel: 'subscription', inputNusdPer1M: null, outputNusdPer1M: null };
    const conns = {
      'conn-openai': connFixture({ models: [{ id: 'gpt-test' }, { id: 'partial-model' }] }),
      'conn-free': connFixture({ id: 'conn-free', providerId: 'freeprov', models: [{ id: 'free-model' }], defaultModel: 'free-model' }),
      'conn-sub': connFixture({ id: 'conn-sub', providerId: 'subprov', models: [{ id: 'sub-model' }], defaultModel: 'sub-model' }),
    };
    const { svc } = makeService(conns, [openaiRule, partialRule, freeRule, subRule]);
    let calls = 0;
    const spy = async () => { calls++; return { text: '11', usage: { prompt_tokens: 60, completion_tokens: 10 }, durationMs: 10 }; };

    const partialRun = await svc.createAndRunBenchmark(cfg({
      targets: [{ connectionId: 'conn-openai', providerId: 'openai', modelId: 'partial-model' }],
      maxBudgetNusd: '1000000000',
    }), spy);
    expect(partialRun.status).toBe('budget_stopped');
    expect(partialRun.error).toMatch(/output|incomplete|pricing/i);

    const subRun = await svc.createAndRunBenchmark(cfg({
      targets: [{ connectionId: 'conn-sub', providerId: 'subprov', modelId: 'sub-model' }],
      maxBudgetNusd: '1000000000',
    }), spy);
    expect(subRun.status).toBe('budget_stopped');
    expect(subRun.error).toMatch(/subscription|pricing|cost/i);

    const freeRun = await svc.createAndRunBenchmark(cfg({
      targets: [{ connectionId: 'conn-free', providerId: 'freeprov', modelId: 'free-model' }],
      maxBudgetNusd: '1',
    }), spy);
    expect(freeRun.status).toBe('completed');
    expect(freeRun.passedCases).toBe(1);
    expect(calls).toBe(1);

    // Missing actual usage under a dollar cap uses the conservative reservation (never $0), so trial 2 cannot run.
    let unknownCostCalls = 0;
    const unknownCostRun = await svc.createAndRunBenchmark(cfg({
      categories: ['mathematics'],
      trials: 2,
      maxBudgetNusd: '380000', // math-01 reserve = 60k in + 320k out = 380,000 nUSD (exact fit for 1 case only)
      maxTotalTokens: 10000,
    }), async () => { unknownCostCalls++; return { text: '11', usage: null, durationMs: 10 }; });
    expect(unknownCostCalls).toBe(1);
    expect(unknownCostRun.status).toBe('budget_stopped');
  });

  it.each(['completed', 'failed'])('keeps the full cost reservation for partial usage on a %s attempt', async (status) => {
    const { svc } = makeService({ 'conn-openai': connFixture() });
    let calls = 0;
    const run = await svc.createAndRunBenchmark(cfg({ trials: 2, maxBudgetNusd: '440000' }), async () => {
      calls++;
      const usage = { prompt_tokens: 60 };
      if (status === 'failed') throw Object.assign(new Error('Interrupted'), { usage });
      return { text: '11', usage, durationMs: 10 };
    });
    expect(calls).toBe(1);
    expect(run.status).toBe('budget_stopped');
  });

  it('enforces token reserve on the FIRST case and conservative reservation after unknown usage, with exact-fit allowed', async () => {
    const { svc } = makeService({ 'conn-openai': connFixture() });
    let calls1 = 0;
    const firstOver = await svc.createAndRunBenchmark(
      cfg({ categories: ['debugging'], maxTotalTokens: 200 }), // debug-01 reserve = 80 + 200 = 280 > 200
      async () => { calls1++; return { text: 'binary floating cents', usage: { prompt_tokens: 80, completion_tokens: 20 }, durationMs: 10 }; },
    );
    expect(firstOver.status).toBe('budget_stopped');
    expect(calls1).toBe(0);

    let calls2 = 0;
    const unknownUsage = await svc.createAndRunBenchmark(
      cfg({ categories: ['debugging', 'mathematics'], maxTotalTokens: 400 }),
      // debug-01 runs first (reserve 280), returns NO usage; math-01 needs reserve 140 -> 280+140=420 > 400
      async () => { calls2++; return { text: '11', usage: null, durationMs: 10 }; },
    );
    expect(unknownUsage.status).toBe('budget_stopped');
    expect(calls2).toBe(1);

    let exactCalls = 0;
    const exactFit = await svc.createAndRunBenchmark(
      cfg({ categories: ['debugging'], maxTotalTokens: 280, maxBudgetNusd: '880000' }), // 80*1e9/1e6 + 200*4e9/1e6 = 80,000 + 800,000 = 880,000
      async () => { exactCalls++; return { text: 'IEEE 754 binary floating point with integer cents', usage: { prompt_tokens: 80, completion_tokens: 200 }, durationMs: 10 }; },
    );
    expect(exactFit.status).toBe('completed');
    expect(exactCalls).toBe(1);
  });

  it('never counts timed-out or late callbacks as success and stops hung cancelled callbacks with precise records', async () => {
    const { svc } = makeService({ 'conn-openai': connFixture() });
    let resolveLate!: (v: { text: string; usage: Record<string, number>; durationMs: number }) => void;
    const lateRun = await svc.createAndRunBenchmark(
      cfg({ timeoutMs: 40 }),
      () => new Promise((resolve) => { resolveLate = resolve; }),
    );
    expect(lateRun.passedCases).toBe(0);
    expect(lateRun.failedCases).toBe(1);
    const caseAfterTimeout = svc.getBenchmarkRunDetails(lateRun.id).cases[0]!;
    expect(caseAfterTimeout.status).toBe('failed');
    expect(String(caseAfterTimeout.failure_reason || caseAfterTimeout.eval_note || '')).toMatch(/timed out|timeout/i);
    resolveLate({ text: '11', usage: { prompt_tokens: 60, completion_tokens: 5 }, durationMs: 90 });
    await new Promise((r) => setTimeout(r, 120));
    const finalAfterLate = svc.getBenchmarkRunDetails(lateRun.id);
    expect(finalAfterLate.run?.passedCases).toBe(0);
    expect(finalAfterLate.cases[0]?.status).toBe('failed');

    let cancelledCalls = 0;
    const started = svc.startBenchmarkRunAsync(cfg(), () => {
      cancelledCalls++;
      return new Promise(() => { /* hangs forever, ignores signal */ });
    });
    expect(cancelledCalls).toBe(1);
    await new Promise((r) => setTimeout(r, 20));
    expect(svc.cancelBenchmarkRun(started.id)).toBe(true);
    await new Promise((r) => setTimeout(r, 100));
    const cancelledDetails = svc.getBenchmarkRunDetails(started.id);
    expect(cancelledDetails.run?.status).toBe('cancelled');
    expect(cancelledDetails.cases.every((c) => c.status !== 'passed')).toBe(true);
  });

  it('UI keeps budget validation, binds confirmation to config key and invalidates on config edits', async () => {
    const fs = await import('node:fs');
    const { fileURLToPath } = await import('node:url');
    const src = fs.readFileSync(
      fileURLToPath(new URL('../../apps/desktop/src/renderer/views/InsightsView.tsx', import.meta.url)),
      'utf8',
    );
    expect(src).toContain('parseBudgetUsdInputToNusd');
    expect(src).toContain('labEstimateConfigKey');
    expect(src).not.toContain('budgetNum > 0 ?');
    const mainIpc = fs.readFileSync(
      fileURLToPath(new URL('../../apps/desktop/src/main/ipc.ts', import.meta.url)),
      'utf8',
    );
    expect(mainIpc).toMatch(/streamOllamaChat\(\{[^}]*maxTokens: maxOutputTokens[^}]*\}\)/);
  });
});
