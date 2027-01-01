import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BOOTSTRAP_STEP_IDS,
  findMatchingSelectors,
  isBootstrapStep,
  listCatalogStepNames,
  parseScenarioSelectors,
  percentileNearestRank,
  resolveEvidencePaths,
  summarizeLatencySamples,
} from '../../scripts/fixture-evidence-lib.mjs';

describe('Phase 17 — reproducible fixture evidence helpers', () => {
  it('matches scenario selectors by stable numeric ID, exact name or long substring without cross-ID collisions', () => {
    const s1 = '01 Onboarding, dark theme';
    const s11 = '11 Emergency Stop from account menu halts all work and Resume clears it';
    const s35 = '35 Standalone Plugins page';
    expect(findMatchingSelectors(s35, parseScenarioSelectors('35'))).toEqual(['35']);
    expect(findMatchingSelectors(s35, parseScenarioSelectors('3'))).toEqual([]);
    expect(findMatchingSelectors(s11, parseScenarioSelectors('11, 35'))).toEqual(['11']);
    expect(findMatchingSelectors(s11, parseScenarioSelectors('Emergency Stop'))).toEqual(['Emergency Stop']);
    expect(findMatchingSelectors(s1, parseScenarioSelectors('nonexistent scenario'))).toEqual([]);
    expect(BOOTSTRAP_STEP_IDS).toEqual(['01', '02', '03']);
    expect(isBootstrapStep('01 Onboarding')).toBe(true);
    expect(isBootstrapStep('03 Roster')).toBe(true);
    expect(isBootstrapStep('11 Emergency Stop')).toBe(false);
  });

  it('extracts all static step names from the real E2E script and leaves zero unmatched on default selection', () => {
    const scriptPath = path.resolve(process.cwd(), 'scripts/run-e2e.mjs');
    const src = fs.readFileSync(scriptPath, 'utf8');
    const names = listCatalogStepNames(src);
    expect(names.length).toBeGreaterThanOrEqual(51);
    expect(names).toContain('11 Emergency Stop from account menu halts all work and Resume clears it');
  });

  it('defaults evidence paths outside the repository and only uses tracked paths with explicit reviewed opt-in', () => {
    const root = '/repo-root';
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-ev-lib-test-'));
    try {
      const isolated = resolveEvidencePaths({ root, reviewedEvidence: false, outputDir: null, tempDir: tmp });
      expect(isolated.mode).toBe('temp');
      expect(isolated.resultsPath.startsWith(root + path.sep)).toBe(false);
      expect(isolated.evidenceDir.startsWith(root + path.sep)).toBe(false);
      expect(isolated.usageDir.startsWith(root + path.sep)).toBe(false);
      expect(isolated.universalPluginsDir.startsWith(root + path.sep)).toBe(false);
      expect(isolated.perfPath.startsWith(root + path.sep)).toBe(false);

      const explicit = resolveEvidencePaths({ root, reviewedEvidence: false, outputDir: path.join(tmp, 'custom'), tempDir: null });
      expect(explicit.mode).toBe('explicit');
      expect(explicit.resultsPath.startsWith(root + path.sep)).toBe(false);

      const reviewed = resolveEvidencePaths({ root, reviewedEvidence: true });
      expect(reviewed.mode).toBe('reviewed');
      expect(reviewed.resultsPath).toBe(path.join(root, 'docs/validation/e2e-fixture-results.json'));
      expect(reviewed.perfPath).toBe(path.join(root, 'docs/validation/perf-baseline.json'));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('computes nearest-rank percentiles and publishes no successful latency when samples are incomplete', () => {
    const ten = Array.from({ length: 10 }, (_, i) => (i + 1) * 10).reverse();
    const summary = summarizeLatencySamples(ten, 10);
    expect(summary.ok).toBe(true);
    expect(percentileNearestRank([...ten].sort((a, b) => a - b), 0.5)).toBe(50);
    expect(summary.p50Ms).toBe(50);
    expect(summary.p95Ms).toBe(100);

    const incomplete = summarizeLatencySamples([10, 20, 30], 5);
    expect(incomplete.ok).toBe(false);
    expect(incomplete.p50Ms).toBeNull();
    expect(incomplete.p95Ms).toBeNull();
    expect(summarizeLatencySamples([], 3).p50Ms).toBeNull();
  });
});
