import type {
  ModelCatalogEntry,
  ModelRecommendation,
  RecommendationPriority,
  RecommendationRequest,
  RecommendationResponse,
  RecommendationWeights,
  TaskActivityType,
} from '@kimi-bot/protocol';
import { addNusd, nusdToUsdNumber } from './pricing.js';

export const TASK_ACTIVITY_LABELS: Record<TaskActivityType, string> = {
  coding: 'Coding',
  complex_implementation: 'Complex Implementation',
  code_review: 'Code Review',
  research: 'Research',
  writing: 'Writing',
  translation: 'Translation',
  data_analysis: 'Data Analysis',
  reasoning: 'Reasoning',
  everyday_chat: 'Everyday Chat',
  creative_work: 'Creative Work',
  autonomous_agent_tasks: 'Autonomous Agent Tasks',
};

export function defaultWeightsForPriority(priority: RecommendationPriority): RecommendationWeights {
  switch (priority) {
    case 'best_quality': return { quality: 8, speed: 1, cost: 0.5, reliability: 2 };
    case 'lowest_cost': return { quality: 2, speed: 1, cost: 8, reliability: 1 };
    case 'fastest_response': return { quality: 2, speed: 8, cost: 1, reliability: 2 };
    case 'free_or_subscription': return { quality: 4, speed: 2, cost: 8, reliability: 2 };
    case 'balanced': return { quality: 4, speed: 3, cost: 3, reliability: 2 };
    case 'best_value':
    default: return { quality: 5, speed: 2, cost: 4, reliability: 3 };
  }
}

export interface ModelEvidencePoint {
  entry: ModelCatalogEntry;
  qualityScore: number | null; // 0-100 from verified local benchmarks or external results
  successRate: number | null; // 0-1 from actual requests or benchmark lab
  avgTps: number | null;
  costPer1MNusd: string | null;
  evidenceSources: string[];
}

function blendedCostPer1M(entry: ModelCatalogEntry): string | null {
  if (!entry.pricing) return null;
  if (entry.pricing.isFreeTier) return '0';
  if (!entry.pricing.inputNusdPer1M && !entry.pricing.outputNusdPer1M) return null;
  // Blend 70% input + 30% output for comparability
  const inPart = BigInt(entry.pricing.inputNusdPer1M ?? '0') * 7n;
  const outPart = BigInt(entry.pricing.outputNusdPer1M ?? '0') * 3n;
  return ((inPart + outPart) / 10n).toString();
}

/**
 * Computes Pareto-optimal model IDs across (higher quality, higher speed, lower cost).
 * Models missing all three metrics are never placed on the frontier.
 */
export function computeParetoFrontier(points: Array<{ id: string; quality: number | null; speed: number | null; costUsd: number | null }>): Set<string> {
  const usable = points.filter((p) => p.quality !== null || p.speed !== null || p.costUsd !== null);
  const frontier = new Set<string>();
  for (const a of usable) {
    let dominated = false;
    for (const b of usable) {
      if (a.id === b.id) continue;
      const bq = b.quality ?? -Infinity;
      const aq = a.quality ?? -Infinity;
      const bs = b.speed ?? -Infinity;
      const as = a.speed ?? -Infinity;
      const bc = b.costUsd ?? Infinity;
      const ac = a.costUsd ?? Infinity;
      const atLeastAsGood = bq >= aq && bs >= as && bc <= ac;
      const strictlyBetter = bq > aq || bs > as || bc < ac;
      if (atLeastAsGood && strictlyBetter) {
        dominated = true;
        break;
      }
    }
    if (!dominated) frontier.add(a.id);
  }
  return frontier;
}

export function recommendModels(
  request: RecommendationRequest,
  evidencePoints: ModelEvidencePoint[],
): RecommendationResponse {
  const weights = request.weights ?? defaultWeightsForPriority(request.priority);
  const weightSum = Math.max(0.001, weights.quality + weights.speed + weights.cost + weights.reliability);

  const candidates = evidencePoints.filter((p) => {
    if (request.onlyConnected && !p.entry.isConnected) return false;
    if (request.requireTools && p.entry.toolCalling === false) return false;
    if (request.requireVision && p.entry.vision === false) return false;
    if (request.priority === 'free_or_subscription' && p.entry.isFree === false && p.entry.pricing?.billingModel !== 'subscription' && p.entry.pricing?.billingModel !== 'local') return false;
    return true;
  });

  if (candidates.length === 0) {
    return {
      request,
      status: 'insufficient_evidence',
      message: 'No connected models satisfy the selected filters and requirements.',
      recommendations: [],
      paretoFrontierIds: [],
    };
  }

  // Determine whether there is real evidence (not just a bare model ID with nulls).
  const withAnyEvidence = candidates.filter(
    (p) => p.qualityScore !== null || p.successRate !== null || p.avgTps !== null || p.costPer1MNusd !== null,
  );
  if (withAnyEvidence.length === 0) {
    return {
      request,
      status: 'insufficient_evidence',
      message: 'Insufficient evidence: no verified benchmark scores, latency measurements, or pricing data exist for the available models yet. Run a Kimia Benchmark Lab suite or sync pricing first.',
      recommendations: candidates.slice(0, 5).map((p, idx) => ({
        rank: idx + 1,
        providerId: p.entry.providerId,
        modelId: p.entry.modelId,
        connectionId: p.entry.connectedConnectionIds[0] ?? null,
        isConnected: p.entry.isConnected,
        score: 0,
        paretoOptimal: false,
        confidence: 'insufficient_evidence',
        reasons: ['Insufficient verified data to rank this model objectively.'],
        strengths: [],
        limitations: ['Missing benchmark scores, speed metrics, and pricing data.'],
        evidenceSources: [],
        estimatedCostPer1MTokensNusd: null,
        alternativeCheaper: null,
        alternativeFaster: null,
      })),
      paretoFrontierIds: [],
    };
  }

  const maxTps = Math.max(1, ...withAnyEvidence.map((p) => p.avgTps ?? 0));
  const costsUsd = withAnyEvidence.map((p) => nusdToUsdNumber(p.costPer1MNusd)).filter((c): c is number => c !== null);
  const maxCost = costsUsd.length ? Math.max(0.01, ...costsUsd) : 1;

  const paretoSet = computeParetoFrontier(
    withAnyEvidence.map((p) => ({
      id: p.entry.id,
      quality: p.qualityScore,
      speed: p.avgTps,
      costUsd: nusdToUsdNumber(p.costPer1MNusd ?? blendedCostPer1M(p.entry)),
    })),
  );

  const cheapest = [...withAnyEvidence]
    .filter((p) => p.costPer1MNusd !== null)
    .sort((a, b) => Number(BigInt(a.costPer1MNusd!) - BigInt(b.costPer1MNusd!)))[0] ?? null;
  const fastest = [...withAnyEvidence]
    .filter((p) => p.avgTps !== null)
    .sort((a, b) => (b.avgTps ?? 0) - (a.avgTps ?? 0))[0] ?? null;

  const scored = withAnyEvidence.map((p) => {
    const costNusd = p.costPer1MNusd ?? blendedCostPer1M(p.entry);
    const costUsd = nusdToUsdNumber(costNusd);
    // Cost per successful task adjusts value so unreliable cheap models don't dominate Best Value.
    const reliabilityFactor = p.successRate !== null ? Math.max(0.1, p.successRate) : 0.7;
    const qNorm = p.qualityScore !== null ? Math.min(1, Math.max(0, p.qualityScore / 100)) : 0;
    const sNorm = p.avgTps !== null ? Math.min(1, Math.max(0, p.avgTps / maxTps)) : 0;
    const cNorm = costUsd !== null ? Math.max(0, 1 - Math.min(1, (costUsd / reliabilityFactor) / maxCost)) : 0;
    const rNorm = p.successRate !== null ? Math.min(1, Math.max(0, p.successRate)) : 0;

    const total = ((qNorm * weights.quality + sNorm * weights.speed + cNorm * weights.cost + rNorm * weights.reliability) / weightSum) * 100;
    const metricsPresent = [p.qualityScore, p.successRate, p.avgTps, costNusd].filter((v) => v !== null).length;
    const confidence: ModelRecommendation['confidence'] =
      metricsPresent >= 4 ? 'high' : metricsPresent >= 2 ? 'medium' : 'low';

    const reasons: string[] = [];
    const strengths: string[] = [];
    const limitations: string[] = [];
    if (p.qualityScore !== null) strengths.push(`Verified quality score: ${p.qualityScore.toFixed(1)}/100`);
    else limitations.push('No benchmark quality score recorded yet.');
    if (p.avgTps !== null) strengths.push(`Measured speed: ${p.avgTps.toFixed(1)} tok/s`);
    else limitations.push('No measured throughput yet.');
    if (p.successRate !== null) strengths.push(`Success rate: ${(p.successRate * 100).toFixed(0)}%`);
    if (costNusd === '0') strengths.push('Free tier / $0 API cost.');
    else if (costNusd !== null) reasons.push(`Blended pricing available (${p.entry.pricing?.source ?? 'catalog'}).`);
    else limitations.push('Pricing unavailable for this model/provider.');
    if (paretoSet.has(p.entry.id)) reasons.push('Pareto-optimal trade-off among available evidence.');
    if (reasons.length === 0) reasons.push(`Ranked by ${request.priority.replace(/_/g, ' ')} weights for ${TASK_ACTIVITY_LABELS[request.taskType]}.`);

    return {
      providerId: p.entry.providerId,
      modelId: p.entry.modelId,
      connectionId: p.entry.connectedConnectionIds[0] ?? null,
      isConnected: p.entry.isConnected,
      score: Number(total.toFixed(1)),
      paretoOptimal: paretoSet.has(p.entry.id),
      confidence,
      reasons,
      strengths,
      limitations,
      evidenceSources: p.evidenceSources,
      estimatedCostPer1MTokensNusd: costNusd ? addNusd(costNusd, '0') : null,
      alternativeCheaper: cheapest && cheapest.entry.modelId !== p.entry.modelId ? `${cheapest.entry.providerId}:${cheapest.entry.modelId}` : null,
      alternativeFaster: fastest && fastest.entry.modelId !== p.entry.modelId ? `${fastest.entry.providerId}:${fastest.entry.modelId}` : null,
    };
  });

  scored.sort((a, b) => b.score - a.score);
  const recommendations: ModelRecommendation[] = scored.map((item, idx) => ({ rank: idx + 1, ...item }));

  return {
    request,
    status: 'ok',
    message: `Ranked ${recommendations.length} model(s) using real available evidence for ${TASK_ACTIVITY_LABELS[request.taskType]}.`,
    recommendations,
    paretoFrontierIds: Array.from(paretoSet),
  };
}
