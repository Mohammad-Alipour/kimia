import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AppDatabase } from '@kimi-bot/storage';
import { InsightsService } from '../../packages/core/src/insights/service.js';
import type { AnalyticsFilter, UsageAnalyticsSummary, UsageAttemptRecord, BreakdownRow } from '@kimi-bot/protocol';

const cleanups: Array<() => Promise<void> | void> = [];
function tmpDir(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-p10-test-'));
  cleanups.push(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
}
import { afterEach } from 'vitest';
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

function makeDb() {
  const appDb = new AppDatabase(':memory:');
  cleanups.push(() => appDb.close());
  return appDb;
}

function insertAttempt(db: AppDatabase['db'], row: {
  id: string; providerId?: string; model?: string | null; servedModel?: string | null;
  agentId?: string | null; projectId?: string | null; sessionId?: string | null; conversationId?: string | null;
  timestamp: string; status?: string; usageSource?: string;
  inputTokens?: number | null; outputTokens?: number | null; totalTokens?: number | null;
  actualCost?: string | null; estCost?: string | null; durationMs?: number | null; tps?: number | null;
}) {
  db.prepare(`INSERT INTO usage_attempts (
    id, request_id, attempt_id, provider_id, requested_model, served_model, agent_id, project_id,
    session_id, conversation_id, timestamp, status, usage_source, verification_level,
    input_tokens, output_tokens, total_tokens, actual_reported_cost_nusd, estimated_api_cost_nusd,
    duration_ms, tokens_per_second, created_at, updated_at
  ) VALUES (?, ?, '1', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'verified', ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    row.id, `req-${row.id}`, row.providerId ?? 'openai', row.model ?? 'm1', row.servedModel !== undefined ? row.servedModel : (row.model ?? 'm1'),
    row.agentId ?? null, row.projectId ?? null, row.sessionId ?? null, row.conversationId ?? null,
    row.timestamp, row.status ?? 'completed', row.usageSource ?? 'provider_reported',
    row.inputTokens === undefined ? 100 : row.inputTokens,
    row.outputTokens === undefined ? 20 : row.outputTokens,
    row.totalTokens === undefined ? 120 : row.totalTokens,
    row.actualCost ?? null, row.estCost ?? null, row.durationMs === undefined ? 100 : row.durationMs,
    row.tps === undefined ? 20 : row.tps, row.timestamp, row.timestamp,
  );
}

function sumNullable(vals: Array<number | null>): number | null {
  let any = false;
  let total = 0;
  for (const v of vals) if (v !== null && Number.isFinite(v)) { any = true; total += v; }
  return any ? total : null;
}
function avgNullable(vals: Array<number | null>): number | null {
  let count = 0;
  let total = 0;
  for (const v of vals) if (v !== null && Number.isFinite(v)) { count++; total += v; }
  return count > 0 ? Math.round((total / count) * 100) / 100 : null;
}
function sumNusdNullable(vals: Array<string | null>): string | null {
  let any = false;
  let total = 0n;
  for (const v of vals) if (v !== null && v !== '') { any = true; try { total += BigInt(v); } catch { /* skip */ } }
  return any ? total.toString() : null;
}

function referenceSummary(records: UsageAttemptRecord[], filter: AnalyticsFilter, fromIso: string, toIso: string, agentNames: Map<string, string>, projectNames: Map<string, string>): UsageAnalyticsSummary {
  const failedStatuses = ['failed', 'rate_limited', 'timeout'];
  const coverage = {
    totalRequests: records.length,
    withTokens: records.filter((r) => r.totalTokens !== null).length,
    withoutTokens: records.filter((r) => r.totalTokens === null).length,
    withActualCost: records.filter((r) => r.actualReportedCostNusd !== null).length,
    withEstimatedCost: records.filter((r) => r.estimatedApiCostNusd !== null).length,
    unpricedRequests: records.filter((r) => r.actualReportedCostNusd === null && r.estimatedApiCostNusd === null).length,
    providerReportedCount: records.filter((r) => r.usageSource === 'provider_reported').length,
    locallyMeasuredCount: records.filter((r) => r.usageSource === 'locally_measured').length,
    estimatedCount: records.filter((r) => r.usageSource === 'estimated').length,
    unavailableCount: records.filter((r) => r.usageSource === 'unavailable').length,
  };
  const timelineMap = new Map<string, UsageAnalyticsSummary['timeline'][number]>();
  for (const r of records) {
    const day = r.timestamp.slice(0, 10);
    const b = timelineMap.get(day) ?? { date: day, requests: 0, inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, reasoningTokens: 0, totalTokens: 0, actualCostNusd: '0', estimatedCostNusd: '0', failedRequests: 0 };
    b.requests++;
    if (failedStatuses.includes(r.status)) b.failedRequests++;
    b.inputTokens += r.inputTokens ?? 0;
    b.outputTokens += r.outputTokens ?? 0;
    b.cachedInputTokens += r.cachedInputTokens ?? 0;
    b.reasoningTokens += r.reasoningTokens ?? 0;
    b.totalTokens += r.totalTokens ?? 0;
    b.actualCostNusd = (BigInt(b.actualCostNusd) + BigInt(r.actualReportedCostNusd ?? '0')).toString();
    b.estimatedCostNusd = (BigInt(b.estimatedCostNusd) + BigInt(r.estimatedApiCostNusd ?? '0')).toString();
    timelineMap.set(day, b);
  }
  const groupBy = (keyFn: (r: UsageAttemptRecord) => string, labelFn: (key: string, s: UsageAttemptRecord) => { label: string; sublabel?: string }): BreakdownRow[] => {
    const m = new Map<string, UsageAttemptRecord[]>();
    for (const r of records) {
      const k = keyFn(r);
      const list = m.get(k) ?? [];
      list.push(r);
      m.set(k, list);
    }
    const out: BreakdownRow[] = [];
    for (const [k, list] of m) {
      const info = labelFn(k, list[0]!);
      const row: BreakdownRow = {
        key: k, label: info.label,
        requests: list.length,
        sessions: new Set(list.map((r) => r.sessionId).filter(Boolean)).size,
        successfulRequests: list.filter((r) => r.status === 'completed').length,
        failedRequests: list.filter((r) => failedStatuses.includes(r.status)).length,
        inputTokens: sumNullable(list.map((r) => r.inputTokens)),
        outputTokens: sumNullable(list.map((r) => r.outputTokens)),
        cachedInputTokens: sumNullable(list.map((r) => r.cachedInputTokens)),
        reasoningTokens: sumNullable(list.map((r) => r.reasoningTokens)),
        totalTokens: sumNullable(list.map((r) => r.totalTokens)),
        actualCostNusd: sumNusdNullable(list.map((r) => r.actualReportedCostNusd)),
        estimatedCostNusd: sumNusdNullable(list.map((r) => r.estimatedApiCostNusd)),
        avgDurationMs: avgNullable(list.map((r) => r.durationMs)),
        avgTtftMs: avgNullable(list.map((r) => r.ttftMs)),
        avgTokensPerSecond: avgNullable(list.map((r) => r.tokensPerSecond)),
        unpricedRequests: list.filter((r) => r.actualReportedCostNusd === null && r.estimatedApiCostNusd === null).length,
      };
      if (info.sublabel !== undefined) row.sublabel = info.sublabel;
      out.push(row);
    }
    out.sort((a, b) => (b.totalTokens ?? 0) - (a.totalTokens ?? 0) || b.requests - a.requests);
    return out;
  };
  return {
    filter, fromIso, toIso,
    totalRequests: records.length,
    totalSessions: new Set(records.map((r) => r.sessionId).filter(Boolean)).size,
    successfulRequests: records.filter((r) => r.status === 'completed').length,
    failedRequests: records.filter((r) => failedStatuses.includes(r.status)).length,
    cancelledRequests: records.filter((r) => r.status === 'cancelled').length,
    totalInputTokens: sumNullable(records.map((r) => r.inputTokens)),
    totalOutputTokens: sumNullable(records.map((r) => r.outputTokens)),
    totalCachedInputTokens: sumNullable(records.map((r) => r.cachedInputTokens)),
    totalCacheWriteTokens: sumNullable(records.map((r) => r.cacheWriteTokens)),
    totalReasoningTokens: sumNullable(records.map((r) => r.reasoningTokens)),
    totalTokens: sumNullable(records.map((r) => r.totalTokens)),
    actualReportedCostNusd: sumNusdNullable(records.map((r) => r.actualReportedCostNusd)),
    estimatedApiCostNusd: sumNusdNullable(records.map((r) => r.estimatedApiCostNusd)),
    avgDurationMs: avgNullable(records.map((r) => r.durationMs)),
    avgTtftMs: avgNullable(records.map((r) => r.ttftMs)),
    avgTokensPerSecond: avgNullable(records.map((r) => r.tokensPerSecond)),
    coverage,
    timeline: Array.from(timelineMap.values()).sort((a, b) => a.date.localeCompare(b.date)),
    byProvider: groupBy((r) => r.providerId, (k) => ({ label: k })),
    byModel: groupBy((r) => `${r.providerId}:${r.servedModel ?? r.requestedModel ?? 'unknown'}`, (_, s) => ({ label: s.servedModel ?? s.requestedModel ?? 'Unknown', sublabel: s.providerId })),
    byAgent: groupBy((r) => r.agentId ?? 'unassigned', (k) => ({ label: k === 'unassigned' ? 'Unassigned' : (agentNames.get(k) ?? k.slice(0, 8)) })),
    byProject: groupBy((r) => r.projectId ?? 'unassigned', (k) => ({ label: k === 'unassigned' ? 'Unassigned' : (projectNames.get(k) ?? k.slice(0, 8)) })),
    bySession: groupBy((r) => r.sessionId ?? r.conversationId ?? 'unknown', (k, s) => ({ label: k === 'unknown' ? 'Unknown' : k.slice(0, 12), sublabel: s.providerId })),
  };
}

describe('Phase 10 — Usage analytics and bounded export', () => {
  it('SQL analytics matches reference reducer exactly on mixed data with repeated timestamps, unknown vs zero, huge BigInt costs and unique sessions', () => {
    const appDb = makeDb();
    const svc = new InsightsService(appDb.db);
    const providers = ['openai', 'anthropic', 'ollama'];
    const statuses = ['completed', 'failed', 'timeout', 'rate_limited', 'cancelled'];
    const sources = ['provider_reported', 'locally_measured', 'estimated', 'unavailable'];
    const base = Date.parse('2026-12-20T00:00:00.000Z');
    for (let i = 0; i < 900; i++) {
      const p = providers[i % 3]!;
      insertAttempt(appDb.db, {
        id: `row-${String(i).padStart(4, '0')}`,
        providerId: p,
        model: `model-${i % 5}`,
        servedModel: i % 11 === 0 ? null : `model-${i % 5}`,
        agentId: i % 4 === 0 ? null : `ag${(i % 7) + 1}`,
        projectId: i % 5 === 0 ? null : 'p1',
        sessionId: i % 6 === 0 ? null : `${p}-sess-${i % 15}`,
        timestamp: new Date(base + Math.floor(i / 5) * 60_000).toISOString(), // repeated timestamps (5 rows share each timestamp)
        status: statuses[i % statuses.length],
        usageSource: sources[i % sources.length],
        inputTokens: i % 7 === 0 ? null : 100 + (i % 50),
        outputTokens: i % 9 === 0 ? null : 20 + (i % 10),
        totalTokens: i % 8 === 0 ? null : 120 + (i % 50),
        actualCost: i % 10 === 0 ? '0' : i % 10 === 1 ? null : String(9007199254740993n + BigInt(i)),
        estCost: i % 6 === 0 ? null : String(4000000000000000 + i * 1000),
        durationMs: i % 13 === 0 ? null : 50 + (i % 30),
        tps: i % 8 === 0 ? null : 25,
      });
    }
    const filters: AnalyticsFilter[] = [
      { preset: 'custom', fromIso: '2026-12-19T00:00:00.000Z', toIso: '2026-12-22T00:00:00.000Z' },
      { preset: 'custom', fromIso: '2026-12-19T00:00:00.000Z', toIso: '2026-12-22T00:00:00.000Z', providerId: 'openai', projectId: 'p1' },
    ];
    for (const f of filters) {
      const actual = svc.getUsageAnalytics(f);
      const mapped = (svc.listUsageAttempts(f, 1000).slice().reverse() as UsageAttemptRecord[]).sort((a, b) => a.timestamp.localeCompare(b.timestamp) || a.id.localeCompare(b.id));
      const agentNames = new Map<string, string>();
      const projectNames = new Map<string, string>();
      const expected = referenceSummary(mapped, f, f.fromIso!, f.toIso!, agentNames, projectNames);
      expect(actual).toEqual(expected);
    }

    // Verify no full-row materialization and bounded SQL statements independent of row count
    const spy = vi.spyOn(appDb.db, 'prepare');
    spy.mockClear();
    svc.getUsageAnalytics(filters[0]!);
    const sqls = spy.mock.calls.map((c) => String(c[0]));
    expect(sqls.some((s) => /SELECT \* FROM usage_attempts/i.test(s))).toBe(false);
    expect(sqls.length).toBeLessThanOrEqual(12);
    spy.mockRestore();
  });

  it('keyset export keeps deterministic order with repeated timestamps and ignores concurrent inserts mid-export', async () => {
    const appDb = makeDb();
    const svc = new InsightsService(appDb.db) as InsightsService & {
      exportUsageBatches?: (filter: AnalyticsFilter, format: 'csv' | 'json', opts?: { pageSize?: number; signal?: AbortSignal }) => AsyncGenerator<{ text: string; records: number; kind: string }>;
    };
    const stamp = '2026-12-25T12:00:00.000Z';
    for (let i = 0; i < 1500; i++) {
      insertAttempt(appDb.db, { id: `k-${String(i).padStart(6, '0')}`, timestamp: stamp, actualCost: String(i * 1000), estCost: '0' });
    }
    expect(typeof svc.exportUsageBatches).toBe('function');
    const gen = svc.exportUsageBatches!({ preset: 'custom', fromIso: '2026-12-25T00:00:00.000Z', toIso: '2026-12-26T00:00:00.000Z' }, 'json', { pageSize: 200 });
    const first = await gen.next();
    expect(first.done).toBe(false);

    // Insert 300 brand-new matching rows AFTER export started (must NOT leak into snapshot)
    for (let i = 0; i < 300; i++) {
      insertAttempt(appDb.db, { id: `new-${String(i).padStart(5, '0')}`, timestamp: stamp, actualCost: '999' });
    }
    const allText: string[] = [first.value!.text];
    let count = first.value!.records;
    while (true) {
      const next = await gen.next();
      if (next.done) break;
      allText.push(next.value.text);
      count += next.value.records;
    }
    const parsed = JSON.parse(allText.join('')) as { count: number; records: Array<{ id: string; timestamp: string }> };
    expect(parsed.count).toBe(1500);
    expect(count).toBe(1500);
    expect(parsed.records).toHaveLength(1500);
    const ids = parsed.records.map((r) => r.id);
    expect(new Set(ids).size).toBe(1500);
    expect(ids.some((id) => id.startsWith('new-'))).toBe(false);
    // Sorted by id DESC keyset order
    for (let i = 1; i < ids.length; i++) expect(ids[i - 1]! > ids[i]!).toBe(true);
  });

  it('CSV quoting escapes Unicode, commas, quotes and neutralizes spreadsheet formula prefixes', () => {
    const appDb = makeDb();
    const svc = new InsightsService(appDb.db);
    const stamp = '2026-12-25T12:00:00.000Z';
    for (const [i, model] of ['=1+2', '+SUM(1)', '@cmd', '-danger', 'سلام، "دنیا"\nخط دوم', 'normal-model'].entries()) {
      insertAttempt(appDb.db, { id: `csv-${i}`, model, timestamp: stamp });
    }
    const csv = svc.exportUsage({ preset: 'custom', fromIso: '2026-12-25T00:00:00.000Z', toIso: '2026-12-26T00:00:00.000Z' }, 'csv');
    expect(csv).toContain("'=1+2");
    expect(csv).toContain("'+SUM(1)");
    expect(csv).toContain("'@cmd");
    expect(csv).toContain("'-danger");
    expect(csv).toContain('"سلام، ""دنیا""\nخط دوم"');
    expect(csv).toContain('normal-model');
  });

  it('exportUsageToFile writes atomically via temp file with exact counts and leaves no partial files', async () => {
    const appDb = makeDb();
    const svc = new InsightsService(appDb.db);
    for (let i = 0; i < 1100; i++) insertAttempt(appDb.db, { id: `f-${i}`, timestamp: '2026-12-25T12:00:00.000Z' });
    const mod = await import('../../packages/core/src/insights/usage-export.js').catch(() => null);
    expect(mod, 'usage-export module must exist').toBeTruthy();
    const dir = tmpDir();
    const target = path.join(dir, 'out.json');
    const res = await mod!.exportUsageToFile(svc, { preset: 'custom', fromIso: '2026-12-25T00:00:00.000Z', toIso: '2026-12-26T00:00:00.000Z' }, 'json', target, { pageSize: 150 });
    expect(res.exported).toBe(true);
    expect(res.count).toBe(1100);
    const parsed = JSON.parse(fs.readFileSync(target, 'utf8')) as { count: number; records: unknown[] };
    expect(parsed.count).toBe(1100);
    expect(parsed.records).toHaveLength(1100);
    expect(fs.readdirSync(dir).filter((f) => f.includes('.partial'))).toEqual([]);
  });

  it('exportUsageToFile preserves existing target and removes temp file on cancellation and disk failure', async () => {
    const appDb = makeDb();
    const svc = new InsightsService(appDb.db);
    for (let i = 0; i < 500; i++) insertAttempt(appDb.db, { id: `c-${i}`, timestamp: '2026-12-25T12:00:00.000Z' });
    const mod = await import('../../packages/core/src/insights/usage-export.js').catch(() => null);
    expect(mod).toBeTruthy();
    const dir = tmpDir();
    const target = path.join(dir, 'existing.csv');
    fs.writeFileSync(target, 'ORIGINAL-KEEP-ME', 'utf8');
    const filter: AnalyticsFilter = { preset: 'custom', fromIso: '2026-12-25T00:00:00.000Z', toIso: '2026-12-26T00:00:00.000Z' };

    const ac = new AbortController();
    const cancellingIo = {
      open: async (p: string, flags: string) => {
        const fh = await fs.promises.open(p, flags);
        let writes = 0;
        return {
          writeFile: async (data: string, enc: 'utf8') => {
            await fh.writeFile(data, enc);
            writes++;
            if (writes >= 1) ac.abort(); // abort during first data write
          },
          close: () => fh.close(),
        };
      },
      rename: fs.promises.rename,
      rm: fs.promises.rm,
    };
    const cancelRes = await mod!.exportUsageToFile(svc, filter, 'csv', target, { signal: ac.signal, pageSize: 25, io: cancellingIo });
    expect(cancelRes.exported).toBe(false);
    expect(fs.readFileSync(target, 'utf8')).toBe('ORIGINAL-KEEP-ME');
    expect(fs.readdirSync(dir).filter((f) => f.includes('.partial'))).toEqual([]);

    let failAfter = 0;
    const failingIo = {
      open: async (p: string, flags: string) => {
        const fh = await fs.promises.open(p, flags);
        return {
          writeFile: async (data: string, enc: 'utf8') => {
            failAfter++;
            if (failAfter >= 2) throw new Error('ENOSPC: no space left on device');
            await fh.writeFile(data, enc);
          },
          close: () => fh.close(),
        };
      },
      rename: fs.promises.rename,
      rm: fs.promises.rm,
    };
    await expect(mod!.exportUsageToFile(svc, filter, 'csv', target, { pageSize: 20, io: failingIo })).rejects.toThrow(/ENOSPC/);
    expect(fs.readFileSync(target, 'utf8')).toBe('ORIGINAL-KEEP-ME');
    expect(fs.readdirSync(dir).filter((f) => f.includes('.partial'))).toEqual([]);
  });

  it('runUsageExportWithDialog asks destination first and executes ZERO export queries when cancelled', async () => {
    const appDb = makeDb();
    const svc = new InsightsService(appDb.db);
    for (let i = 0; i < 100; i++) insertAttempt(appDb.db, { id: `d-${i}`, timestamp: '2026-12-25T12:00:00.000Z' });
    const mod = await import('../../packages/core/src/insights/usage-export.js').catch(() => null);
    expect(mod).toBeTruthy();

    const spy = vi.spyOn(appDb.db, 'prepare');
    spy.mockClear();
    let dialogCalled = false;
    const res = await mod!.runUsageExportWithDialog(svc, {
      filter: { preset: 'custom', fromIso: '2026-12-25T00:00:00.000Z', toIso: '2026-12-26T00:00:00.000Z' },
      format: 'csv',
      defaultPath: path.join(tmpDir(), 'ignored.csv'),
      showSaveDialog: async () => { dialogCalled = true; return { canceled: true }; },
    });
    expect(dialogCalled).toBe(true);
    expect(res.exported).toBe(false);
    expect(res.count).toBe(0);
    const exportSqls = spy.mock.calls.map((c) => String(c[0])).filter((s) => /FROM usage_attempts/i.test(s));
    expect(exportSqls).toEqual([]);
    spy.mockRestore();

    const dir = tmpDir();
    const dest = path.join(dir, 'confirmed.csv');
    const okRes = await mod!.runUsageExportWithDialog(svc, {
      filter: { preset: 'custom', fromIso: '2026-12-25T00:00:00.000Z', toIso: '2026-12-26T00:00:00.000Z' },
      format: 'csv',
      defaultPath: dest,
      showSaveDialog: async () => ({ canceled: false, filePath: dest }),
    });
    expect(okRes.exported).toBe(true);
    expect(okRes.count).toBe(100);
    expect(fs.existsSync(dest)).toBe(true);
  });

  it('createInsightsDataLoader loads only active tab data, coalesces/reuses, drops stale and polls benchmarks narrowly', async () => {
    const mod = await import('../../apps/desktop/src/renderer/insights-data-loader.js').catch(() => null);
    expect(mod, 'insights-data-loader module must exist').toBeTruthy();

    const calls: Array<{ ch: string; payload: unknown }> = [];
    const deferreds = new Map<string, Array<{ resolve: (v: unknown) => void }>>();
    const manualKeys = new Set<string>();
    const fakeFetch = (ch: string, payload?: unknown): Promise<unknown> => {
      calls.push({ ch, payload });
      const key = `${ch}:${JSON.stringify(payload ?? {})}`;
      if (manualKeys.has(key)) {
        return new Promise((resolve) => {
          const arr = deferreds.get(key) ?? [];
          arr.push({ resolve });
          deferreds.set(key, arr);
        });
      }
      if (ch === 'insightsAccountsAndLimits') return Promise.resolve([{ connectionId: 'c1' }]);
      if (ch === 'insightsUsageAnalytics') return Promise.resolve({ scope: (payload as { providerId?: string })?.providerId ?? 'all' });
      return Promise.resolve([]);
    };
    const loader = mod!.createInsightsDataLoader(fakeFetch as never);

    // Accounts tab: only accounts, budgets and capabilities IPC calls
    calls.length = 0;
    await loader.loadTab('accounts', { force: true });
    const accChannels = calls.map((c) => c.ch).sort();
    expect(accChannels).toEqual(['insightsAccountsAndLimits', 'insightsBudgetsList', 'insightsCapabilityMatrix'].sort());

    // Coalesce concurrent identical usage refreshes and reuse matching summary on cache hit
    calls.length = 0;
    await Promise.all([
      loader.loadTab('usage', { providerFilter: 'openai' }),
      loader.loadTab('usage', { providerFilter: 'openai' }),
    ]);
    const usageCh1 = calls.filter((c) => c.ch === 'insightsUsageAnalytics');
    expect(usageCh1.length).toBe(1); // coalesced concurrent identical request
    calls.length = 0;
    await loader.loadTab('usage', { providerFilter: 'openai' });
    expect(calls.filter((c) => c.ch === 'insightsUsageAnalytics')).toHaveLength(0); // reused cached summary for identical filters/scope
    await loader.loadTab('usage', { providerFilter: 'openai', force: true });
    expect(calls.some((c) => c.ch === 'insightsUsageAnalytics')).toBe(true);

    // Stale response guard: slow A resolved after B never applies stale A
    manualKeys.add('insightsUsageAnalytics:{"preset":"last_30_days","providerId":"A"}');
    manualKeys.add('insightsUsageAnalytics:{"preset":"last_30_days","providerId":"B"}');
    const applied: string[] = [];
    const pA = loader.loadTab('usage', { providerFilter: 'A' }, (partial: { analytics?: { scope?: string } }) => {
      if (partial.analytics) applied.push(partial.analytics.scope ?? '');
    });
    const pB = loader.loadTab('usage', { providerFilter: 'B' }, (partial: { analytics?: { scope?: string } }) => {
      if (partial.analytics) applied.push(partial.analytics.scope ?? '');
    });
    const arrA = deferreds.get('insightsUsageAnalytics:{"preset":"last_30_days","providerId":"A"}')!;
    const arrB = deferreds.get('insightsUsageAnalytics:{"preset":"last_30_days","providerId":"B"}')!;
    arrB[0]!.resolve({ scope: 'B' });
    await pB;
    arrA[0]!.resolve({ scope: 'A' });
    await pA;
    expect(applied).toContain('B');
    expect(applied).not.toContain('A');

    // Benchmark-only polling issues ONLY narrow benchmark calls (no full analytics refresh)
    calls.length = 0;
    const poller = loader.createBenchmarkPoller();
    await poller.tick(() => {}, undefined);
    expect(calls.map((c) => c.ch)).toEqual(['insightsBenchmarkRunsList']);
    calls.length = 0;
    await poller.tick(() => {}, 'brun_123');
    expect(calls.map((c) => c.ch).sort()).toEqual(['insightsBenchmarkRunDetails', 'insightsBenchmarkRunsList']);
  });
});
