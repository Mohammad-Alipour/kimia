import path from 'node:path';

export const BOOTSTRAP_STEP_IDS = Object.freeze(['01', '02', '03']);

export function stepNumberOf(stepName) {
  const m = String(stepName).match(/^(\d+)\s/);
  return m ? m[1] : null;
}

export function parseScenarioSelectors(raw) {
  return [...new Set(String(raw || '').split(',').map((s) => s.trim()).filter(Boolean))];
}

export function findMatchingSelectors(stepName, selectors) {
  const name = String(stepName);
  const stepId = stepNumberOf(name);
  return selectors.filter((s) => {
    if (/^\d+$/.test(s)) return stepId !== null && Number(stepId) === Number(s);
    return name === s || name.toLowerCase().includes(s.toLowerCase());
  });
}

export function isBootstrapStep(stepName) {
  const id = stepNumberOf(stepName);
  return id !== null && BOOTSTRAP_STEP_IDS.includes(id);
}

export function listCatalogStepNames(sourceText) {
  const names = [];
  const re = /await step\(\s*'([^']+)'/g;
  let m;
  while ((m = re.exec(String(sourceText))) !== null) {
    if (!names.includes(m[1])) names.push(m[1]);
  }
  return names;
}

export function resolveEvidencePaths({ root, reviewedEvidence = false, outputDir = null, tempDir = null }) {
  if (reviewedEvidence) {
    return {
      mode: 'reviewed',
      rootDir: root,
      evidenceDir: path.join(root, 'docs/validation/evidence'),
      usageDir: path.join(root, 'docs/validation/v0.6-ai-insights'),
      universalPluginsDir: path.join(root, 'docs/validation/v0.7-universal-plugins'),
      resultsPath: path.join(root, 'docs/validation/e2e-fixture-results.json'),
      perfPath: path.join(root, 'docs/validation/perf-baseline.json'),
    };
  }
  const chosen = outputDir ? path.resolve(outputDir) : tempDir ? path.resolve(tempDir) : null;
  if (!chosen) throw new Error('tempDir or outputDir is required for isolated evidence output');
  return {
    mode: outputDir ? 'explicit' : 'temp',
    rootDir: chosen,
    evidenceDir: path.join(chosen, 'evidence'),
    usageDir: path.join(chosen, 'usage'),
    universalPluginsDir: path.join(chosen, 'universal-plugins'),
    resultsPath: path.join(chosen, 'e2e-fixture-results.json'),
    perfPath: path.join(chosen, 'perf-baseline.json'),
  };
}

export function percentileNearestRank(sortedAscending, p) {
  if (!Array.isArray(sortedAscending) || sortedAscending.length === 0) return null;
  const idx = Math.min(sortedAscending.length - 1, Math.max(0, Math.ceil(p * sortedAscending.length) - 1));
  return sortedAscending[idx];
}

export const PERCENTILE_METHOD = 'nearest-rank: sorted_ascending[ceil(p * n) - 1]';

export function summarizeLatencySamples(samplesMs, expectedCount) {
  const copy = [...samplesMs];
  const completed = copy.length;
  if (completed === 0 || completed !== expectedCount) {
    return {
      ok: false,
      expectedCount,
      completedCount: completed,
      p50Ms: null,
      p95Ms: null,
      minMs: null,
      maxMs: null,
      samplesMs: copy,
      percentileMethod: PERCENTILE_METHOD,
    };
  }
  copy.sort((a, b) => a - b);
  return {
    ok: true,
    expectedCount,
    completedCount: completed,
    p50Ms: Math.round(percentileNearestRank(copy, 0.5) * 10) / 10,
    p95Ms: Math.round(percentileNearestRank(copy, 0.95) * 10) / 10,
    minMs: Math.round(copy[0] * 10) / 10,
    maxMs: Math.round(copy[copy.length - 1] * 10) / 10,
    samplesMs: copy.map((n) => Math.round(n * 10) / 10),
    percentileMethod: PERCENTILE_METHOD,
  };
}
