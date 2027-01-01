export type InsightsTabName = 'accounts' | 'usage' | 'benchmarks' | 'compare';

export type InsightsFetchFn = (channel: string, payload?: Record<string, unknown>) => Promise<unknown>;

export interface InsightsTabLoadFilters {
  preset?: string;
  providerFilter?: string;
  agentFilter?: string;
  force?: boolean;
}

interface ResourceSpec {
  part: string;
  cacheKey: string;
  channel: string;
  payload: Record<string, unknown>;
  alwaysFresh?: boolean;
}

export function createInsightsDataLoader(fetchFn: InsightsFetchFn) {
  const cache = new Map<string, unknown>();
  const inFlight = new Map<string, Promise<unknown>>();
  let gen = 0;

  function fetchResource(spec: ResourceSpec, force: boolean): Promise<unknown> {
    if (!force && !spec.alwaysFresh && cache.has(spec.cacheKey)) return Promise.resolve(cache.get(spec.cacheKey));
    const existing = inFlight.get(spec.cacheKey);
    if (existing) return existing; // coalesce duplicate concurrent requests for identical scope
    const p = fetchFn(spec.channel, spec.payload).then(
      (v) => { cache.set(spec.cacheKey, v); inFlight.delete(spec.cacheKey); return v; },
      (err) => { inFlight.delete(spec.cacheKey); throw err; },
    );
    inFlight.set(spec.cacheKey, p);
    return p;
  }

  function specsFor(tab: InsightsTabName, filters: InsightsTabLoadFilters): ResourceSpec[] {
    const filterPayload: Record<string, unknown> = {
      preset: filters.preset ?? 'last_30_days',
      ...(filters.providerFilter ? { providerId: filters.providerFilter } : {}),
      ...(filters.agentFilter ? { agentId: filters.agentFilter } : {}),
    };
    switch (tab) {
      case 'accounts':
        return [
          { part: 'accounts', cacheKey: 'accounts', channel: 'insightsAccountsAndLimits', payload: {} },
          { part: 'budgets', cacheKey: 'budgets', channel: 'insightsBudgetsList', payload: {} },
          { part: 'capabilities', cacheKey: 'capabilities', channel: 'insightsCapabilityMatrix', payload: {} },
        ];
      case 'usage':
        return [
          { part: 'overview', cacheKey: 'overview', channel: 'insightsOverview', payload: {} },
          { part: 'analytics', cacheKey: `analytics:${JSON.stringify(filterPayload)}`, channel: 'insightsUsageAnalytics', payload: filterPayload },
          { part: 'attempts', cacheKey: `attempts:${JSON.stringify(filterPayload)}`, channel: 'insightsUsageAttempts', payload: { ...filterPayload, limit: 100 } },
        ];
      case 'benchmarks':
        return [
          { part: 'catalog', cacheKey: 'catalog', channel: 'insightsModelCatalog', payload: {} },
          { part: 'labCases', cacheKey: 'labCases', channel: 'insightsBenchmarkLabCases', payload: {} },
          { part: 'labRuns', cacheKey: 'labRuns', channel: 'insightsBenchmarkRunsList', payload: {}, alwaysFresh: true },
          { part: 'extData', cacheKey: 'extData', channel: 'insightsExternalBenchmarks', payload: {} },
        ];
      case 'compare':
        return [
          { part: 'catalog', cacheKey: 'catalog', channel: 'insightsModelCatalog', payload: {} },
        ];
    }
  }

  return {
    loadTab<TPartial = Record<string, unknown>>(
      tab: InsightsTabName,
      filters: InsightsTabLoadFilters = {},
      apply?: (partial: TPartial) => void,
    ): Promise<void> {
      const myGen = ++gen;
      const force = Boolean(filters.force);
      const specs = specsFor(tab, filters);
      // Kick off every request synchronously so concurrent duplicate calls coalesce immediately.
      const promises = specs.map((spec) => fetchResource(spec, force).then((v) => ({ part: spec.part, value: v })));
      return Promise.all(promises).then((resolved) => {
        if (!apply || myGen !== gen) return; // drop stale response after newer tab/filter load started
        const partial: Record<string, unknown> = {};
        for (const r of resolved) partial[r.part] = r.value;
        apply(partial as TPartial);
      });
    },

    invalidate(prefix?: string): void {
      if (!prefix) { cache.clear(); return; }
      for (const k of [...cache.keys()]) if (k.startsWith(prefix)) cache.delete(k);
    },

    createBenchmarkPoller() {
      let pollSeq = 0;
      return {
        async tick(apply: (runs: unknown, details?: unknown) => void, activeReviewRunId?: string | null): Promise<void> {
          const mySeq = ++pollSeq;
          const runs = await fetchFn('insightsBenchmarkRunsList', {});
          let details: unknown;
          if (activeReviewRunId) {
            details = await fetchFn('insightsBenchmarkRunDetails', { runId: activeReviewRunId });
          }
          if (mySeq !== pollSeq) return;
          apply(runs, details);
        },
      };
    },
  };
}
