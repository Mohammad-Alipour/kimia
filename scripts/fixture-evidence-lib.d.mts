export const BOOTSTRAP_STEP_IDS: readonly string[];
export function stepNumberOf(stepName: string): string | null;
export function parseScenarioSelectors(raw: string): string[];
export function findMatchingSelectors(stepName: string, selectors: string[]): string[];
export function isBootstrapStep(stepName: string): boolean;
export function listCatalogStepNames(sourceText: string): string[];
export function resolveEvidencePaths(opts: {
  root: string;
  reviewedEvidence?: boolean;
  outputDir?: string | null;
  tempDir?: string | null;
}): {
  mode: 'reviewed' | 'explicit' | 'temp';
  rootDir: string;
  evidenceDir: string;
  usageDir: string;
  universalPluginsDir: string;
  resultsPath: string;
  perfPath: string;
};
export function percentileNearestRank(sortedAscending: number[], p: number): number | null;
export const PERCENTILE_METHOD: string;
export function summarizeLatencySamples(samplesMs: number[], expectedCount: number): {
  ok: boolean;
  expectedCount: number;
  completedCount: number;
  p50Ms: number | null;
  p95Ms: number | null;
  minMs: number | null;
  maxMs: number | null;
  samplesMs: number[];
  percentileMethod: string;
};
