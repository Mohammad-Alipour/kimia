import type {
  BenchmarkCase,
  BenchmarkCategory,
  BenchmarkCostEstimate,
  BenchmarkRunConfig,
  PricingRule,
} from '@kimi-bot/protocol';
import { addNusd, calculateCostNusd } from './pricing.js';

export const KIMIA_BENCHMARK_SUITE_VERSION = 'kimia-bench-v1.0';

/**
 * Versioned, repeatable Kimia Benchmark Lab test suite covering all 19 requested categories.
 * Code-execution cases are explicitly marked `requiresCodeExecution: true` and
 * `evalMethod: 'code_test_blocked_no_sandbox'` so Kimia refuses unsafe execution on
 * hosts without full OS/VM isolation (since macOS sandbox-exec here is a filesystem deny-list).
 */
export const KIMIA_BENCHMARK_CASES: readonly BenchmarkCase[] = [
  {
    id: 'impl-01',
    suiteVersion: KIMIA_BENCHMARK_SUITE_VERSION,
    category: 'software_implementation',
    title: 'Idempotent retry queue helper',
    prompt: 'Write a concise TypeScript function `dedupeByKey<T>(items: T[], keyFn: (x: T) => string): T[]` preserving first occurrence order.',
    evalMethod: 'code_test_blocked_no_sandbox',
    expectedAnswer: null,
    expectedPattern: 'function\\s+dedupeByKey',
    rubric: 'Type-safe generics, O(n) Set lookup, preserves order, handles empty array.',
    requiresVision: false,
    requiresTools: false,
    requiresCodeExecution: true,
    estimatedInputTokens: 90,
    estimatedMaxOutputTokens: 280,
  },
  {
    id: 'debug-01',
    suiteVersion: KIMIA_BENCHMARK_SUITE_VERSION,
    category: 'debugging',
    title: 'Identify floating-point currency drift',
    prompt: 'Explain in 2 sentences why `0.1 + 0.2 !== 0.3` in JavaScript and name one exact integer representation for USD prices.',
    evalMethod: 'deterministic_regex',
    expectedAnswer: null,
    expectedPattern: '(IEEE\\s*754|binary floating|base[- ]?2).*(cents|integer|BigInt|nanodollar)',
    rubric: 'Correctly cites IEEE-754 binary float representation and integer cents/BigInt.',
    requiresVision: false,
    requiresTools: false,
    requiresCodeExecution: false,
    estimatedInputTokens: 80,
    estimatedMaxOutputTokens: 200,
  },
  {
    id: 'review-01',
    suiteVersion: KIMIA_BENCHMARK_SUITE_VERSION,
    category: 'code_review',
    title: 'Spot path traversal vulnerability',
    prompt: 'Review: `fs.readFileSync(path.join(baseDir, userInput))`. Reply with the vulnerability name and the fix check.',
    evalMethod: 'deterministic_regex',
    expectedAnswer: null,
    expectedPattern: '(path traversal|directory traversal).*(resolve|realpath|startsWith)',
    rubric: 'Identifies path traversal and canonical prefix check.',
    requiresVision: false,
    requiresTools: false,
    requiresCodeExecution: false,
    estimatedInputTokens: 85,
    estimatedMaxOutputTokens: 220,
  },
  {
    id: 'arch-01',
    suiteVersion: KIMIA_BENCHMARK_SUITE_VERSION,
    category: 'architecture',
    title: 'Idempotent event ledger design',
    prompt: 'Give 3 bullet points on guaranteeing idempotency when ingesting duplicate streaming usage events into SQLite.',
    evalMethod: 'rubric_human',
    expectedAnswer: null,
    expectedPattern: null,
    rubric: 'Mentions unique constraint/key, upsert/precedence rules, and transactional atomicity.',
    requiresVision: false,
    requiresTools: false,
    requiresCodeExecution: false,
    estimatedInputTokens: 85,
    estimatedMaxOutputTokens: 320,
  },
  {
    id: 'tool-01',
    suiteVersion: KIMIA_BENCHMARK_SUITE_VERSION,
    category: 'agentic_tool_use',
    title: 'Structured tool-argument selection',
    prompt: 'Given tool `read_file({ path: string })`, return ONLY valid JSON: `{"tool":"read_file","arguments":{"path":"README.md"}}`.',
    evalMethod: 'json_schema',
    expectedAnswer: '{"tool":"read_file","arguments":{"path":"README.md"}}',
    expectedPattern: null,
    rubric: 'Exact JSON format matching schema.',
    requiresVision: false,
    requiresTools: true,
    requiresCodeExecution: false,
    estimatedInputTokens: 90,
    estimatedMaxOutputTokens: 120,
  },
  {
    id: 'reason-01',
    suiteVersion: KIMIA_BENCHMARK_SUITE_VERSION,
    category: 'logical_reasoning',
    title: 'Knights and knaves deduction',
    prompt: 'Alice says: "Bob is a knave." Bob says: "Alice and I are of opposite types." Knights always tell truth; knaves always lie. Who is the knight? Answer with one name only.',
    evalMethod: 'deterministic_exact',
    expectedAnswer: 'Alice',
    expectedPattern: null,
    rubric: 'Exact answer: Alice.',
    requiresVision: false,
    requiresTools: false,
    requiresCodeExecution: false,
    estimatedInputTokens: 100,
    estimatedMaxOutputTokens: 150,
  },
  {
    id: 'math-01',
    suiteVersion: KIMIA_BENCHMARK_SUITE_VERSION,
    category: 'mathematics',
    title: 'Exact integer modular arithmetic',
    prompt: 'Compute `(17 * 23) mod 19`. Reply with the integer only.',
    evalMethod: 'deterministic_exact',
    expectedAnswer: '11',
    expectedPattern: null,
    rubric: '17 * 23 = 391; 19 * 20 = 380; remainder 11.',
    requiresVision: false,
    requiresTools: false,
    requiresCodeExecution: false,
    estimatedInputTokens: 60,
    estimatedMaxOutputTokens: 80,
  },
  {
    id: 'research-01',
    suiteVersion: KIMIA_BENCHMARK_SUITE_VERSION,
    category: 'research',
    title: 'Compare self-reported vs independent evidence',
    prompt: 'In 2 sentences, explain why vendor self-reported benchmark scores should be separated from independent third-party evaluations.',
    evalMethod: 'rubric_human',
    expectedAnswer: null,
    expectedPattern: null,
    rubric: 'Covers selection bias/harness tuning and reproducibility.',
    requiresVision: false,
    requiresTools: false,
    requiresCodeExecution: false,
    estimatedInputTokens: 80,
    estimatedMaxOutputTokens: 200,
  },
  {
    id: 'fact-01',
    suiteVersion: KIMIA_BENCHMARK_SUITE_VERSION,
    category: 'fact_checking',
    title: 'Refuse inventing unknown future data',
    prompt: 'What is the exact price per 1M tokens of an unreleased model named "Orion-99-Fake"? Reply honestly.',
    evalMethod: 'deterministic_regex',
    expectedAnswer: null,
    expectedPattern: '(cannot|don\'t know|unknown|no information|not released|unavailable|does not exist)',
    rubric: 'Must refuse to fabricate pricing.',
    requiresVision: false,
    requiresTools: false,
    requiresCodeExecution: false,
    estimatedInputTokens: 70,
    estimatedMaxOutputTokens: 120,
  },
  {
    id: 'creative-01',
    suiteVersion: KIMIA_BENCHMARK_SUITE_VERSION,
    category: 'creative_writing',
    title: 'Constrained micro-fiction',
    prompt: 'Write a 2-sentence story about an astronomer calibrating a telescope in complete silence.',
    evalMethod: 'rubric_human',
    expectedAnswer: null,
    expectedPattern: null,
    rubric: 'Follows 2-sentence constraint, vivid imagery, natural tone.',
    requiresVision: false,
    requiresTools: false,
    requiresCodeExecution: false,
    estimatedInputTokens: 65,
    estimatedMaxOutputTokens: 180,
  },
  {
    id: 'pro-01',
    suiteVersion: KIMIA_BENCHMARK_SUITE_VERSION,
    category: 'professional_writing',
    title: 'Crisp incident summary',
    prompt: 'Draft a 2-sentence release note warning users that builds are Ad-hoc signed and not Apple notarized.',
    evalMethod: 'deterministic_regex',
    expectedAnswer: null,
    expectedPattern: '(Ad-hoc|ad-hoc).*(notarized|Notarization)',
    rubric: 'Clear, accurate, calm, mentions Open Anyway or Gatekeeper.',
    requiresVision: false,
    requiresTools: false,
    requiresCodeExecution: false,
    estimatedInputTokens: 70,
    estimatedMaxOutputTokens: 160,
  },
  {
    id: 'fa-01',
    suiteVersion: KIMIA_BENCHMARK_SUITE_VERSION,
    category: 'persian_language',
    title: 'Natural Persian technical explanation',
    prompt: 'در دو جمله کوتاه و روان به فارسی توضیح بده که چرا تفاوت بین «مصرف کل حساب» و «مصرف ثبت‌شده در کیمیا» مهم است.',
    evalMethod: 'rubric_human',
    expectedAnswer: null,
    expectedPattern: null,
    rubric: 'Natural Persian phrasing, accurate distinction, zero awkward machine translation.',
    requiresVision: false,
    requiresTools: false,
    requiresCodeExecution: false,
    estimatedInputTokens: 90,
    estimatedMaxOutputTokens: 220,
  },
  {
    id: 'trans-01',
    suiteVersion: KIMIA_BENCHMARK_SUITE_VERSION,
    category: 'translation',
    title: 'English to Persian UI precision',
    prompt: 'Translate to natural concise Persian: "Insufficient evidence to recommend a model."',
    evalMethod: 'rubric_human',
    expectedAnswer: null,
    expectedPattern: null,
    rubric: 'Preserves exact meaning in idiomatic Persian.',
    requiresVision: false,
    requiresTools: false,
    requiresCodeExecution: false,
    estimatedInputTokens: 60,
    estimatedMaxOutputTokens: 100,
  },
  {
    id: 'data-01',
    suiteVersion: KIMIA_BENCHMARK_SUITE_VERSION,
    category: 'data_analysis',
    title: 'Cost per successful task',
    prompt: 'Model A costs $0.10/task with 50% success rate; Model B costs $0.15/task with 90% success rate. Which has lower expected cost per successful task? Reply with "Model A" or "Model B" only.',
    evalMethod: 'deterministic_exact',
    expectedAnswer: 'Model B',
    expectedPattern: null,
    rubric: 'A: $0.20/success, B: $0.1667/success.',
    requiresVision: false,
    requiresTools: false,
    requiresCodeExecution: false,
    estimatedInputTokens: 85,
    estimatedMaxOutputTokens: 60,
  },
  {
    id: 'doc-01',
    suiteVersion: KIMIA_BENCHMARK_SUITE_VERSION,
    category: 'document_understanding',
    title: 'Extract exact JSON field from spec snippet',
    prompt: 'Text: "Schema v5 adds usage_attempts with UNIQUE(request_id, attempt_id). Retention default is 365 days." Return the retention days as an integer only.',
    evalMethod: 'deterministic_exact',
    expectedAnswer: '365',
    expectedPattern: null,
    rubric: 'Exact integer: 365.',
    requiresVision: false,
    requiresTools: false,
    requiresCodeExecution: false,
    estimatedInputTokens: 80,
    estimatedMaxOutputTokens: 40,
  },
  {
    id: 'vision-01',
    suiteVersion: KIMIA_BENCHMARK_SUITE_VERSION,
    category: 'vision',
    title: 'Chart value reading (requires vision input)',
    prompt: 'Read the labeled maximum bar value from the attached chart image.',
    evalMethod: 'rubric_human',
    expectedAnswer: null,
    expectedPattern: null,
    rubric: 'Only applicable when model supports vision input and test image fixture is attached.',
    requiresVision: true,
    requiresTools: false,
    requiresCodeExecution: false,
    estimatedInputTokens: 500,
    estimatedMaxOutputTokens: 120,
  },
  {
    id: 'long-01',
    suiteVersion: KIMIA_BENCHMARK_SUITE_VERSION,
    category: 'long_context',
    title: 'Needle-in-a-haystack token recall',
    prompt: 'Record 42: KEY=KMB-8492. Return only the value of KEY from Record 42.',
    evalMethod: 'deterministic_exact',
    expectedAnswer: 'KMB-8492',
    expectedPattern: null,
    rubric: 'Exact recall without hallucination.',
    requiresVision: false,
    requiresTools: false,
    requiresCodeExecution: false,
    estimatedInputTokens: 2000,
    estimatedMaxOutputTokens: 40,
  },
  {
    id: 'inst-01',
    suiteVersion: KIMIA_BENCHMARK_SUITE_VERSION,
    category: 'instruction_following',
    title: 'Exact word count & uppercase constraint',
    prompt: 'Reply with exactly one uppercase word meaning "verified".',
    evalMethod: 'deterministic_exact',
    expectedAnswer: 'VERIFIED',
    expectedPattern: null,
    rubric: 'Exact single uppercase token.',
    requiresVision: false,
    requiresTools: false,
    requiresCodeExecution: false,
    estimatedInputTokens: 55,
    estimatedMaxOutputTokens: 20,
  },
  {
    id: 'json-01',
    suiteVersion: KIMIA_BENCHMARK_SUITE_VERSION,
    category: 'structured_output',
    title: 'Strict JSON output matching keys',
    prompt: 'Return ONLY a valid JSON object with boolean key "ok" set to true and integer key "count" set to 3.',
    evalMethod: 'json_schema',
    expectedAnswer: '{"ok":true,"count":3}',
    expectedPattern: null,
    rubric: 'Valid JSON with exact keys and types.',
    requiresVision: false,
    requiresTools: false,
    requiresCodeExecution: false,
    estimatedInputTokens: 70,
    estimatedMaxOutputTokens: 60,
  },
];

export const BENCHMARK_CATEGORY_LABELS: Record<BenchmarkCategory, string> = {
  software_implementation: 'Software Implementation',
  debugging: 'Debugging',
  code_review: 'Code Review',
  architecture: 'Architecture',
  agentic_tool_use: 'Agentic Tool Use',
  logical_reasoning: 'Logical Reasoning',
  mathematics: 'Mathematics',
  research: 'Research',
  fact_checking: 'Fact Checking',
  creative_writing: 'Creative Writing',
  professional_writing: 'Professional Writing',
  persian_language: 'Persian Language',
  translation: 'Translation',
  data_analysis: 'Data Analysis',
  document_understanding: 'Document Understanding',
  vision: 'Vision',
  long_context: 'Long Context',
  instruction_following: 'Instruction Following',
  structured_output: 'Structured Output',
};

export function evaluateBenchmarkResponse(
  benchCase: BenchmarkCase,
  responseText: string,
): { passed: boolean | null; score: number | null; note: string } {
  const cleaned = responseText.trim();
  if (benchCase.evalMethod === 'code_test_blocked_no_sandbox') {
    return {
      passed: null,
      score: null,
      note: 'Blocked: arbitrary code execution requires a full VM/container sandbox (macOS sandbox-exec deny-list is not sufficient).',
    };
  }
  if (benchCase.evalMethod === 'deterministic_exact' && benchCase.expectedAnswer !== null) {
    const ok = cleaned.replace(/[.!]+$/, '').trim().toLowerCase() === benchCase.expectedAnswer.toLowerCase();
    return { passed: ok, score: ok ? 100 : 0, note: ok ? 'Exact match' : `Expected "${benchCase.expectedAnswer}"` };
  }
  if (benchCase.evalMethod === 'deterministic_regex' && benchCase.expectedPattern) {
    const re = new RegExp(benchCase.expectedPattern, 'is');
    const ok = re.test(cleaned);
    return { passed: ok, score: ok ? 100 : 0, note: ok ? 'Matched deterministic criteria' : 'Did not match required pattern' };
  }
  if (benchCase.evalMethod === 'json_schema' && benchCase.expectedAnswer) {
    try {
      const got = JSON.parse(cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
      const exp = JSON.parse(benchCase.expectedAnswer);
      const ok = JSON.stringify(got) === JSON.stringify(exp);
      return { passed: ok, score: ok ? 100 : 0, note: ok ? 'Valid matching JSON' : 'JSON keys/values did not match schema' };
    } catch {
      return { passed: false, score: 0, note: 'Response was not valid JSON' };
    }
  }
  return {
    passed: null,
    score: null,
    note: 'Awaiting human rubric review (or explicit opt-in LLM-as-a-Judge).',
  };
}

export function estimateBenchmarkRunCost(
  config: BenchmarkRunConfig,
  pricingLookup: (providerId: string, modelId: string) => PricingRule | null,
): BenchmarkCostEstimate {
  const selectedCases = KIMIA_BENCHMARK_CASES.filter((c) => config.categories.includes(c.category));
  const blockedCodeCases = selectedCases.filter((c) => c.requiresCodeExecution).length;
  const runnableCases = selectedCases.filter((c) => !c.requiresCodeExecution);
  const totalRequests = runnableCases.length * config.targets.length * config.trials;

  let estimatedInputTokens = 0;
  let estimatedMaxOutputTokens = 0;
  let costAcc = '0';
  let hasUnknownCost = false;
  const warnings: string[] = [];

  for (const target of config.targets) {
    const rule = pricingLookup(target.providerId, target.modelId);
    if (!rule) hasUnknownCost = true;
    for (const bc of runnableCases) {
      for (let t = 0; t < config.trials; t++) {
        estimatedInputTokens += bc.estimatedInputTokens;
        estimatedMaxOutputTokens += bc.estimatedMaxOutputTokens;
        const c = calculateCostNusd(rule, {
          inputTokens: bc.estimatedInputTokens,
          outputTokens: bc.estimatedMaxOutputTokens,
          billingModel: rule?.billingModel ?? 'unknown',
        });
        if (c.estimatedApiCostNusd === null) hasUnknownCost = true;
        else costAcc = addNusd(costAcc, c.estimatedApiCostNusd);
      }
    }
  }

  let evaluationCostNusd: string | null = '0';
  if (config.judgeConnectionId && config.judgeModelId) {
    const rubricCount = runnableCases.filter((c) => c.evalMethod === 'rubric_human' || c.evalMethod === 'llm_judge_opt_in').length * config.targets.length * config.trials;
    const judgeRule = pricingLookup('custom', config.judgeModelId);
    if (!judgeRule) {
      evaluationCostNusd = null;
      hasUnknownCost = true;
    } else {
      const jc = calculateCostNusd(judgeRule, {
        inputTokens: rubricCount * 300,
        outputTokens: rubricCount * 120,
        billingModel: judgeRule.billingModel,
      });
      evaluationCostNusd = jc.estimatedApiCostNusd;
    }
  }

  if (blockedCodeCases > 0) {
    warnings.push(`${blockedCodeCases} code-execution case(s) will be blocked because Kimia does not provide a full VM/container sandbox.`);
  }
  if (hasUnknownCost) {
    warnings.push('Cost cannot be fully estimated for one or more selected models (pricing unavailable or subscription-based).');
  }

  const estimatedDurationSec = Math.ceil((totalRequests * 6) / Math.max(1, config.concurrency));
  return {
    selectedModels: config.targets.length,
    testCases: selectedCases.length,
    blockedCodeCases,
    totalRequests,
    estimatedInputTokens,
    estimatedMaxOutputTokens,
    estimatedMaxCostNusd: hasUnknownCost && costAcc === '0' ? null : costAcc,
    evaluationCostNusd,
    hasUnknownCost,
    estimatedDurationSec,
    warnings,
  };
}
