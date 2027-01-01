import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  RefreshCw,
  Download,
  ShieldAlert,
  ExternalLink,
  CheckCircle2,
  AlertTriangle,
  Sparkles,
  Trash2,
  Plus,
} from 'lucide-react';
import type {
  AccountQuotaSnapshot,
  BenchmarkCase,
  BenchmarkCostEstimate,
  BenchmarkRunSummary,
  BreakdownRow,
  BudgetEvaluation,
  DateRangePreset,
  ExternalBenchmarkResult,
  ExternalBenchmarkSource,
  InsightsOverview,
  ModelCatalogEntry,
  ProviderUsageCapability,
  RecommendationPriority,
  RecommendationResponse,
  TaskActivityType,
  UsageAnalyticsSummary,
  UsageAttemptRecord,
} from '@kimi-bot/protocol';
import { parseBudgetUsdInputToNusd } from '@kimi-bot/protocol';
import { api } from '../api.js';
import { useApp } from '../store.js';
import { AppSelect } from '../components/app-select.js';
import { createInsightsDataLoader } from '../insights-data-loader.js';
import { ProviderIcon } from '../components/provider-ui.js';

type InsightsTab = 'accounts' | 'usage' | 'benchmarks' | 'compare';

function fmtTokens(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return 'Not recorded';
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}K`;
  return String(v);
}

function fmtNusd(nusd: string | null | undefined, currency = 'USD'): string {
  if (!nusd) return 'Unknown';
  try {
    const val = Number(BigInt(nusd)) / 1e9;
    if (!Number.isFinite(val)) return 'Unknown';
    if (currency !== 'USD') return `${val.toFixed(4)} ${currency}`;
    if (val === 0) return '$0.00';
    if (Math.abs(val) < 0.0001) return `$${val.toFixed(6)}`;
    if (Math.abs(val) < 0.01) return `$${val.toFixed(4)}`;
    return `$${val.toFixed(2)}`;
  } catch {
    return 'Unknown';
  }
}

function fmtDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '—';
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)}s`;
  return `${Math.round(ms)}ms`;
}

function fmtCountdown(resetAt: string | null | undefined): string {
  if (!resetAt) return 'Unknown';
  const diff = new Date(resetAt).getTime() - Date.now();
  if (!Number.isFinite(diff)) return resetAt;
  if (diff <= 0) return 'Resetting now';
  const totalMins = Math.floor(diff / 60_000);
  const days = Math.floor(totalMins / 1440);
  const hrs = Math.floor((totalMins % 1440) / 60);
  const mins = totalMins % 60;
  if (days > 0) return `in ${days}d ${hrs}h ${mins}m`;
  if (hrs > 0) return `in ${hrs}h ${mins}m`;
  return `in ${Math.max(1, mins)}m`;
}

const DATE_PRESETS: Array<{ value: DateRangePreset; label: string }> = [
  { value: 'today', label: 'Today' },
  { value: 'last_7_days', label: 'Last 7 Days' },
  { value: 'last_30_days', label: 'Last 30 Days' },
  { value: 'this_week', label: 'This Week' },
  { value: 'this_month', label: 'This Month' },
];

const TASK_TYPES: Array<{ value: TaskActivityType; label: string }> = [
  { value: 'coding', label: 'Coding' },
  { value: 'complex_implementation', label: 'Complex Implementation' },
  { value: 'code_review', label: 'Code Review' },
  { value: 'research', label: 'Research' },
  { value: 'writing', label: 'Writing' },
  { value: 'translation', label: 'Translation' },
  { value: 'data_analysis', label: 'Data Analysis' },
  { value: 'reasoning', label: 'Reasoning' },
  { value: 'everyday_chat', label: 'Everyday Chat' },
  { value: 'creative_work', label: 'Creative Work' },
  { value: 'autonomous_agent_tasks', label: 'Autonomous Agent Tasks' },
];

const PRIORITIES: Array<{ value: RecommendationPriority; label: string }> = [
  { value: 'best_value', label: 'Best Value' },
  { value: 'best_quality', label: 'Best Quality' },
  { value: 'lowest_cost', label: 'Lowest Cost' },
  { value: 'fastest_response', label: 'Fastest Response' },
  { value: 'balanced', label: 'Balanced' },
  { value: 'free_or_subscription', label: 'Free / Included in Subscription' },
];

function MiniTrendChart({ trend }: { trend: Array<{ date: string; totalTokens: number; requests: number }> }): React.ReactElement {
  if (trend.length === 0) {
    return (
      <div className="ins-empty-inline">
        No recorded usage data in this period yet. Start chatting or run a local turn to populate the trend.
      </div>
    );
  }
  const maxVal = Math.max(1, ...trend.map((t) => t.totalTokens || t.requests));
  const useRequests = trend.every((t) => t.totalTokens === 0);
  const w = 640;
  const h = 132;
  const padX = 12;
  const padY = 14;
  const barW = Math.max(6, Math.min(36, (w - padX * 2) / Math.max(1, trend.length) - 4));
  return (
    <div className="ins-chart-wrap">
      <svg viewBox={`0 0 ${w} ${h}`} className="ins-chart-svg" role="img" aria-label="Usage trend chart">
        {trend.map((pt, idx) => {
          const raw = useRequests ? pt.requests : pt.totalTokens;
          const bh = Math.max(2, ((raw / maxVal) * (h - padY * 2 - 14)));
          const x = padX + idx * ((w - padX * 2) / Math.max(1, trend.length));
          const y = h - padY - 14 - bh;
          return (
            <g key={pt.date}>
              <rect x={x} y={y} width={barW} height={bh} rx={3} fill="var(--focus-ring)" opacity={0.85}>
                <title>{`${pt.date}: ${useRequests ? `${pt.requests} request(s)` : `${fmtTokens(pt.totalTokens)} tokens (${pt.requests} req)`}`}</title>
              </rect>
              {(trend.length <= 10 || idx === 0 || idx === trend.length - 1 || idx === Math.floor(trend.length / 2)) && (
                <text x={x + barW / 2} y={h - 4} fontSize="10" fill="var(--dim)" textAnchor="middle">{pt.date.slice(5)}</text>
              )}
            </g>
          );
        })}
      </svg>
      <div className="ins-chart-caption">
        {useRequests ? 'Showing request counts (token counts were not reported by active providers).' : 'Showing total recorded tokens per day (hover bars for details).'}
      </div>
    </div>
  );
}

function BreakdownTable({
  rows,
  title,
  onSelectKey,
}: {
  rows: BreakdownRow[];
  title: string;
  onSelectKey?: (key: string) => void;
}): React.ReactElement {
  const [sortBy, setSortBy] = useState<'tokens' | 'requests' | 'cost' | 'duration'>('tokens');
  const sorted = useMemo(() => {
    const copy = [...rows];
    copy.sort((a, b) => {
      if (sortBy === 'requests') return b.requests - a.requests;
      if (sortBy === 'duration') return (b.avgDurationMs ?? -1) - (a.avgDurationMs ?? -1);
      if (sortBy === 'cost') {
        const bc = BigInt(b.actualCostNusd ?? '0') + BigInt(b.estimatedCostNusd ?? '0');
        const ac = BigInt(a.actualCostNusd ?? '0') + BigInt(a.estimatedCostNusd ?? '0');
        return bc > ac ? 1 : bc < ac ? -1 : 0;
      }
      return (b.totalTokens ?? -1) - (a.totalTokens ?? -1);
    });
    return copy;
  }, [rows, sortBy]);

  return (
    <section className="ins-card">
      <div className="ins-card-head">
        <h3>{title}</h3>
        <div className="ins-sort-row">
          <span className="ins-muted-sm">Sort:</span>
          {(['tokens', 'requests', 'cost', 'duration'] as const).map((k) => (
            <button key={k} className={`ins-chip ${sortBy === k ? 'active' : ''}`} onClick={() => setSortBy(k)}>
              {k[0]!.toUpperCase() + k.slice(1)}
            </button>
          ))}
        </div>
      </div>
      {sorted.length === 0 ? (
        <div className="ins-empty-inline">No records match the current filters.</div>
      ) : (
        <div className="ins-table-scroll">
          <table className="ins-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Requests</th>
                <th>Input</th>
                <th>Output</th>
                <th>Total Tokens</th>
                <th>Actual Cost</th>
                <th>Est. Cost</th>
                <th>Avg Latency</th>
                <th>Success</th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((r) => {
                const rate = r.requests > 0 ? Math.round((r.successfulRequests / r.requests) * 100) : 0;
                return (
                  <tr key={r.key} className={onSelectKey ? 'clickable' : ''} onClick={() => onSelectKey?.(r.key)}>
                    <td>
                      <div className="ins-primary-cell" dir="auto">{r.label}</div>
                      {r.sublabel && <div className="ins-sub-cell">{r.sublabel}</div>}
                    </td>
                    <td>{r.requests}</td>
                    <td>{fmtTokens(r.inputTokens)}</td>
                    <td>{fmtTokens(r.outputTokens)}</td>
                    <td>{fmtTokens(r.totalTokens)}</td>
                    <td>{fmtNusd(r.actualCostNusd)}</td>
                    <td>
                      {fmtNusd(r.estimatedCostNusd)}
                      {r.unpricedRequests > 0 && <span className="ins-flag" title={`${r.unpricedRequests} request(s) lack pricing`}> *</span>}
                    </td>
                    <td>{fmtDuration(r.avgDurationMs)}</td>
                    <td>{rate}%</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function InsightsView(): React.ReactElement {
  const { showToast, agents, conversations, activeConversationId } = useApp();
  const activeAgentId = useMemo(() => {
    const conv = conversations.find((c) => c.id === activeConversationId);
    return conv?.primaryAgentId ?? agents[0]?.id ?? null;
  }, [conversations, activeConversationId, agents]);
  const setToast = showToast;
  const openExternal = async (url: string) => {
    try { await api('openExternalUrl', { url }); } catch (err) { showToast(`Could not open URL: ${(err as Error).message}`); }
  };
  const [tab, setTab] = useState<InsightsTab>('accounts');
  const [loading, setLoading] = useState(false);

  const [overview, setOverview] = useState<InsightsOverview | null>(null);
  const [preset, setPreset] = useState<DateRangePreset>('last_30_days');
  const [providerFilter, setProviderFilter] = useState<string>('');
  const [agentFilter, setAgentFilter] = useState<string>('');
  const [analytics, setAnalytics] = useState<UsageAnalyticsSummary | null>(null);
  const [attempts, setAttempts] = useState<UsageAttemptRecord[]>([]);
  const [accounts, setAccounts] = useState<AccountQuotaSnapshot[]>([]);
  const [capabilities, setCapabilities] = useState<ProviderUsageCapability[]>([]);
  const [budgets, setBudgets] = useState<BudgetEvaluation[]>([]);
  const [catalog, setCatalog] = useState<ModelCatalogEntry[]>([]);
  const [extData, setExtData] = useState<{ sources: ExternalBenchmarkSource[]; results: ExternalBenchmarkResult[] }>({ sources: [], results: [] });
  const [labCases, setLabCases] = useState<{ suiteVersion: string; cases: BenchmarkCase[] }>({ suiteVersion: '', cases: [] });
  const [labRuns, setLabRuns] = useState<BenchmarkRunSummary[]>([]);
  const [labEstimate, setLabEstimate] = useState<BenchmarkCostEstimate | null>(null);
  const [labEstimateConfigKey, setLabEstimateConfigKey] = useState<string | null>(null);
  const labEstimateSeqRef = useRef(0);
  const [labConfirmedCost, setLabConfirmedCost] = useState(false);
  const [labRunning, setLabRunning] = useState(false);
  const [labSelectedModels, setLabSelectedModels] = useState<string[]>([]);
  const [labCategories, setLabCategories] = useState<string[]>(['debugging', 'logical_reasoning', 'mathematics', 'structured_output', 'software_implementation']);
  const [labTrials, setLabTrials] = useState(1);
  const [labMaxBudgetUsd, setLabMaxBudgetUsd] = useState('1.00');
  const [labMaxRequests, setLabMaxRequests] = useState(20);
  const [activeReviewRunId, setActiveReviewRunId] = useState<string | null>(null);
  const [activeReviewCases, setActiveReviewCases] = useState<Array<Record<string, unknown>>>([]);

  const [taskType, setTaskType] = useState<TaskActivityType>('coding');
  const [priority, setPriority] = useState<RecommendationPriority>('best_value');
  const [onlyConnected, setOnlyConnected] = useState(true);
  const [recResult, setRecResult] = useState<RecommendationResponse | null>(null);

  const [newBudgetName, setNewBudgetName] = useState('');
  const [newBudgetUsd, setNewBudgetUsd] = useState('10');
  const [newBudgetPeriod, setNewBudgetPeriod] = useState<'daily' | 'weekly' | 'monthly'>('monthly');
  const [selectedCompareIds, setSelectedCompareIds] = useState<string[]>([]);
  const [syncStatus, setSyncStatus] = useState<Record<string, 'syncing' | 'ok' | 'error'>>({});
  const autoSyncedRef = useRef(false);

  const loaderRef = useRef<ReturnType<typeof createInsightsDataLoader> | null>(null);
  if (!loaderRef.current) {
    loaderRef.current = createInsightsDataLoader((ch, payload) => api(ch as never, payload as never) as Promise<unknown>);
  }
  const pollerRef = useRef<ReturnType<ReturnType<typeof createInsightsDataLoader>['createBenchmarkPoller']> | null>(null);
  if (!pollerRef.current) pollerRef.current = loaderRef.current.createBenchmarkPoller();

  const applyTabPartial = useCallback((partial: Record<string, unknown>) => {
    if ('overview' in partial) setOverview(partial.overview as InsightsOverview | null);
    if ('analytics' in partial) setAnalytics(partial.analytics as UsageAnalyticsSummary);
    if ('attempts' in partial) setAttempts(partial.attempts as UsageAttemptRecord[]);
    if ('accounts' in partial) setAccounts(partial.accounts as AccountQuotaSnapshot[]);
    if ('capabilities' in partial) setCapabilities(partial.capabilities as ProviderUsageCapability[]);
    if ('budgets' in partial) setBudgets(partial.budgets as BudgetEvaluation[]);
    if ('catalog' in partial) setCatalog(partial.catalog as ModelCatalogEntry[]);
    if ('labCases' in partial) setLabCases(partial.labCases as { suiteVersion: string; cases: BenchmarkCase[] });
    if ('labRuns' in partial) setLabRuns(partial.labRuns as BenchmarkRunSummary[]);
    if ('extData' in partial) setExtData(partial.extData as { sources: ExternalBenchmarkSource[]; results: ExternalBenchmarkResult[] });
  }, []);

  const loadTabScoped = useCallback(async (force = false) => {
    setLoading(true);
    try {
      await loaderRef.current!.loadTab(tab, { preset, providerFilter, agentFilter, force }, applyTabPartial);
    } catch (err) {
      setToast(`Failed to load AI Insights: ${(err as Error).message}`);
    } finally {
      setLoading(false);
    }
  }, [tab, preset, providerFilter, agentFilter, applyTabPartial, setToast]);

  const loadAll = useCallback(async () => {
    await loadTabScoped(true);
  }, [loadTabScoped]);

  const refreshBenchmarkRunsNarrow = useCallback(async () => {
    try {
      const runs = (await api('insightsBenchmarkRunsList', {})) as BenchmarkRunSummary[];
      loaderRef.current?.invalidate('labRuns');
      setLabRuns(runs);
    } catch { /* status already surfaced */ }
  }, []);

  const refreshAccountsNarrow = useCallback(async () => {
    try {
      const ac = (await api('insightsAccountsAndLimits', {})) as AccountQuotaSnapshot[];
      loaderRef.current?.invalidate('accounts');
      setAccounts(ac);
    } catch { /* non-fatal */ }
  }, []);

  const loadRecommendations = useCallback(async () => {
    try {
      const res = (await api('insightsRecommendModels', {
        taskType,
        priority,
        onlyConnected,
        requireTools: taskType === 'autonomous_agent_tasks' || taskType === 'coding',
        requireVision: false,
      })) as RecommendationResponse;
      setRecResult(res);
    } catch (err) {
      setToast(`Recommendation failed: ${(err as Error).message}`);
    }
  }, [taskType, priority, onlyConnected, setToast]);

  useEffect(() => {
    void loadTabScoped(false);
  }, [loadTabScoped]);

  useEffect(() => {
    if (tab === 'compare') void loadRecommendations();
  }, [tab, loadRecommendations]);

  const handleExport = async (format: 'csv' | 'json') => {
    try {
      const res = (await api('insightsExportUsage', {
        preset,
        format,
        providerId: providerFilter || undefined,
        agentId: agentFilter || undefined,
      })) as { exported: boolean; path?: string };
      if (res.exported) setToast(`Exported usage report (${format.toUpperCase()})`);
    } catch (err) {
      setToast(`Export failed: ${(err as Error).message}`);
    }
  };

  const handleSyncPricing = async () => {
    try {
      const res = (await api('insightsSyncOpenRouterPricing', {})) as { synced: number; version: string };
      setToast(`Synced ${res.synced} OpenRouter model prices (${res.version})`);
      loaderRef.current?.invalidate('catalog');
      await loadTabScoped(true);
    } catch (err) {
      setToast(`Pricing sync failed: ${(err as Error).message}`);
    }
  };

  const handleAddBudget = async () => {
    const usd = Number(newBudgetUsd);
    if (!newBudgetName.trim() || !Number.isFinite(usd) || usd <= 0) {
      setToast('Enter a budget name and positive USD limit.');
      return;
    }
    try {
      const limitNusd = BigInt(Math.round(usd * 1e9)).toString();
      await api('insightsBudgetUpsert', {
        name: newBudgetName.trim(),
        scopeType: 'global',
        period: newBudgetPeriod,
        limitNusd,
        warningThresholdPct: 80,
        hardLimit: false,
        enabled: true,
        currency: 'USD',
      });
      setNewBudgetName('');
      loaderRef.current?.invalidate('budgets');
      const bs = (await api('insightsBudgetsList', {})) as BudgetEvaluation[];
      setBudgets(bs);
      setToast('Budget rule saved.');
    } catch (err) {
      setToast(`Failed to save budget: ${(err as Error).message}`);
    }
  };

  const handleDeleteBudget = async (id: string) => {
    try {
      await api('insightsBudgetDelete', { id });
      loaderRef.current?.invalidate('budgets');
      const bs = (await api('insightsBudgetsList', {})) as BudgetEvaluation[];
      setBudgets(bs);
    } catch (err) {
      setToast(`Failed to delete budget: ${(err as Error).message}`);
    }
  };

  const buildLabTargets = () =>
    catalog
      .filter((m) => labSelectedModels.includes(m.id) && m.connectedConnectionIds[0])
      .map((m) => ({ connectionId: m.connectedConnectionIds[0]!, providerId: m.providerId, modelId: m.modelId }));

  const buildLabConfig = (maxBudgetNusd: string | null) => ({
    targets: buildLabTargets(),
    categories: [...labCategories],
    trials: labTrials,
    maxBudgetNusd,
    maxRequests: labMaxRequests,
  });

  const currentBudgetParse = parseBudgetUsdInputToNusd(labMaxBudgetUsd);
  const currentLabConfig = buildLabConfig(currentBudgetParse.ok ? currentBudgetParse.nusd : null);
  // Cost confirmation is only valid for the exact configuration that produced labEstimate.
  const labEstimateMatchesCurrent = Boolean(labEstimate && labEstimateConfigKey === JSON.stringify(currentLabConfig) && currentBudgetParse.ok);
  const canRunBenchmark = Boolean(labConfirmedCost && labEstimateMatchesCurrent && currentBudgetParse.ok && !labRunning);

  const invalidateLabEstimate = () => {
    labEstimateSeqRef.current += 1;
    setLabConfirmedCost(false);
    setLabEstimate(null);
    setLabEstimateConfigKey(null);
  };

  const toggleLabModel = (id: string) => {
    invalidateLabEstimate();
    setLabSelectedModels((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleLabCategory = (cat: string) => {
    invalidateLabEstimate();
    setLabCategories((prev) => (prev.includes(cat) ? prev.filter((x) => x !== cat) : [...prev, cat]));
  };

  const handleEstimateLab = async () => {
    const budgetParse = parseBudgetUsdInputToNusd(labMaxBudgetUsd);
    if (!budgetParse.ok) {
      invalidateLabEstimate();
      setToast(budgetParse.error);
      return;
    }
    const targets = buildLabTargets();
    if (targets.length === 0 || labCategories.length === 0) {
      setToast('Select at least one connected model and one benchmark category.');
      return;
    }
    const cfg = buildLabConfig(budgetParse.nusd);
    const configKey = JSON.stringify(cfg);
    const seq = ++labEstimateSeqRef.current;
    try {
      const est = (await api('insightsBenchmarkEstimate', {
        ...cfg,
        confirmedCost: false,
      })) as BenchmarkCostEstimate;
      if (seq !== labEstimateSeqRef.current) return; // stale estimate for edited configuration
      setLabEstimate(est);
      setLabEstimateConfigKey(configKey);
      setLabConfirmedCost(false);
    } catch (err) {
      if (seq !== labEstimateSeqRef.current) return;
      setToast(`Estimate failed: ${(err as Error).message}`);
    }
  };

  const handleRunLab = async () => {
    const budgetParse = parseBudgetUsdInputToNusd(labMaxBudgetUsd);
    if (!budgetParse.ok) {
      setToast(budgetParse.error);
      return;
    }
    const targets = buildLabTargets();
    if (targets.length === 0 || labCategories.length === 0) {
      setToast('Select at least one connected model and one benchmark category.');
      return;
    }
    const cfg = buildLabConfig(budgetParse.nusd);
    if (!labConfirmedCost || !labEstimate || labEstimateConfigKey !== JSON.stringify(cfg)) {
      setToast('Configuration changed or is unestimated — estimate cost and confirm again before running.');
      return;
    }
    setLabRunning(true);
    try {
      const run = (await api('insightsBenchmarkStart', {
        ...cfg,
        confirmedCost: true,
      })) as BenchmarkRunSummary;
      setToast(`Benchmark run started (${run.id.slice(0, 10)}) in background.`);
      setActiveReviewRunId(run.id);
      await refreshBenchmarkRunsNarrow();
    } catch (err) {
      setToast(`Benchmark run failed: ${(err as Error).message}`);
    } finally {
      setLabRunning(false);
    }
  };

  const handleOpenRunDetails = async (runId: string) => {
    setActiveReviewRunId(runId);
    try {
      const det = (await api('insightsBenchmarkRunDetails', { runId })) as { cases: Array<Record<string, unknown>> };
      setActiveReviewCases(det.cases ?? []);
    } catch (err) {
      setToast(`Failed to load run details: ${(err as Error).message}`);
    }
  };

  const handleHumanReview = async (caseId: string, passed: boolean) => {
    try {
      await api('insightsBenchmarkHumanReview', {
        caseResultId: caseId,
        passed,
        score: passed ? 100 : 0,
        note: passed ? 'Approved via Human Review' : 'Rejected via Human Review',
      });
      if (activeReviewRunId) await handleOpenRunDetails(activeReviewRunId);
      await refreshBenchmarkRunsNarrow();
    } catch (err) {
      setToast(`Review failed: ${(err as Error).message}`);
    }
  };

  useEffect(() => {
    const hasRunning = labRuns.some((r) => r.status === 'running' || r.status === 'pending');
    if (!hasRunning) return;
    const timer = setInterval(() => {
      void pollerRef.current!.tick((runs, details) => {
        setLabRuns(runs as BenchmarkRunSummary[]);
        if (details) setActiveReviewCases((details as { cases: Array<Record<string, unknown>> }).cases ?? []);
      }, activeReviewRunId);
    }, 1500);
    return () => clearInterval(timer);
  }, [labRuns, activeReviewRunId]);

  const handleCancelLabRun = async (runId: string) => {
    try {
      await api('insightsBenchmarkRunCancel', { runId });
      setToast('Benchmark run cancelled.');
      await refreshBenchmarkRunsNarrow();
    } catch (err) {
      setToast(`Cancel failed: ${(err as Error).message}`);
    }
  };

  const handleRefreshQuota = async (connectionId: string) => {
    setSyncStatus((s) => ({ ...s, [connectionId]: 'syncing' }));
    try {
      const res = (await api('insightsRefreshAccountQuota', { connectionId })) as { supported: boolean; note: string; error: string | null };
      if (res.error) {
        setSyncStatus((s) => ({ ...s, [connectionId]: 'error' }));
        setToast(`Quota sync error: ${res.error}`);
      } else if (res.supported === false) {
        setSyncStatus((s) => {
          const next = { ...s };
          delete next[connectionId];
          return next;
        });
        setToast(res.note);
      } else {
        setSyncStatus((s) => ({ ...s, [connectionId]: 'ok' }));
        setToast(res.note);
      }
      await refreshAccountsNarrow();
    } catch (err) {
      setSyncStatus((s) => ({ ...s, [connectionId]: 'error' }));
      setToast(`Quota sync failed: ${(err as Error).message}`);
    }
  };

  const handleRefreshAllQuotas = useCallback(async (onlyStale = false) => {
    const canSyncAcc = (a: AccountQuotaSnapshot) => a.canSync ?? (a.quotaSupport !== 'unavailable');
    const targets = onlyStale
      ? accounts.filter((a) => canSyncAcc(a) && (!a.lastSyncedAt || a.stale))
      : accounts.filter(canSyncAcc);
    const skipped = accounts.length - targets.length;
    if (targets.length === 0) {
      if (!onlyStale) setToast('No connected accounts support automatic quota or balance sync.');
      return;
    }
    setLoading(true);
    let ok = 0;
    let failed = 0;
    let unsupported = skipped;
    try {
      for (const acc of targets) {
        setSyncStatus((s) => ({ ...s, [acc.connectionId]: 'syncing' }));
        try {
          const res = (await api('insightsRefreshAccountQuota', { connectionId: acc.connectionId })) as { supported?: boolean; error: string | null };
          if (res.error) {
            failed++;
            setSyncStatus((s) => ({ ...s, [acc.connectionId]: 'error' }));
          } else if (res.supported === false) {
            unsupported++;
            setSyncStatus((s) => {
              const next = { ...s };
              delete next[acc.connectionId];
              return next;
            });
          } else {
            ok++;
            setSyncStatus((s) => ({ ...s, [acc.connectionId]: 'ok' }));
          }
        } catch {
          failed++;
          setSyncStatus((s) => ({ ...s, [acc.connectionId]: 'error' }));
        }
      }
      await refreshAccountsNarrow();
      if (!onlyStale) {
        const parts = [`Synced ${ok} account(s)`];
        if (failed > 0) parts.push(`${failed} failed`);
        if (unsupported > 0) parts.push(`${unsupported} unsupported`);
        setToast(`${parts.join(', ')}.`);
      }
    } finally {
      setLoading(false);
    }
  }, [accounts, refreshAccountsNarrow, setToast]);

  // Auto-sync stale or never-synced accounts once when Usage opens, then every 5 min while open.
  useEffect(() => {
    if (autoSyncedRef.current || accounts.length === 0) return;
    const needsSync = accounts.some((a) => (a.canSync ?? (a.quotaSupport !== 'unavailable')) && (!a.lastSyncedAt || a.stale));
    autoSyncedRef.current = true;
    if (needsSync) void handleRefreshAllQuotas(true);
  }, [accounts, handleRefreshAllQuotas]);

  useEffect(() => {
    const timer = setInterval(() => {
      if (accounts.length > 0) void handleRefreshAllQuotas(true);
    }, 5 * 60_000);
    return () => clearInterval(timer);
  }, [accounts, handleRefreshAllQuotas]);

  const handleApplyRecommendation = async (connectionId: string | null, modelId: string) => {
    if (!connectionId || !activeAgentId) {
      setToast('Select an active agent in Chat and ensure the recommended model is connected.');
      return;
    }
    try {
      await api('agentsSetEngineAssignment', {
        agentId: activeAgentId,
        connectionId,
        model: modelId,
        contextConfirmed: false,
        contextMode: 'fresh',
      });
      setToast(`Assigned ${modelId} to active agent (fresh context).`);
    } catch (err) {
      const msg = (err as Error).message || '';
      if (msg.includes('CONTEXT_CONFIRMATION_REQUIRED')) {
        setToast('Switching provider requires explicit confirmation in Agent Profile → Provider.');
      } else {
        setToast(`Could not apply model: ${msg}`);
      }
    }
  };

  const comparedModels = useMemo(
    () => catalog.filter((m) => selectedCompareIds.includes(m.id)),
    [catalog, selectedCompareIds],
  );

  const toggleCompare = (id: string) => {
    setSelectedCompareIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id].slice(-4),
    );
  };

  const providerOptions = useMemo(() => {
    const ids = Array.from(new Set(accounts.map((a) => a.providerId))).sort();
    return [{ value: '', label: 'All providers' }, ...ids.map((id) => ({ value: id, label: id }))];
  }, [accounts]);

  const agentOptions = useMemo(
    () => [{ value: '', label: 'All agents' }, ...agents.map((a) => ({ value: a.id, label: a.name }))],
    [agents],
  );

  return (
    <div className="ins-page" data-testid="insights-page">
      <div className="ins-header">
        <div className="ins-title-group">
          <div className="ins-tabs" role="tablist" aria-label="Usage sections">
            {([
              ['accounts', 'Accounts'],
              ['usage', 'Activity'],
              ['benchmarks', 'Benchmarks'],
              ['compare', 'Compare Models'],
            ] as Array<[InsightsTab, string]>).map(([k, lbl]) => (
              <button
                key={k}
                role="tab"
                aria-selected={tab === k}
                data-testid={`insights-tab-${k}`}
                className={`ins-tab ${tab === k ? 'active' : ''}`}
                onClick={() => setTab(k)}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>
        <div className="ins-actions">
          {tab === 'accounts' && (
            <button className="btn btn-sm" onClick={() => void handleRefreshAllQuotas()} disabled={loading} data-testid="insights-refresh-all-btn">
              <RefreshCw size={13} className={loading ? 'spin' : ''} /> Refresh All
            </button>
          )}
          {tab !== 'accounts' && (
            <button className="btn btn-sm" onClick={() => void loadAll()} disabled={loading} data-testid="insights-refresh-btn">
              <RefreshCw size={13} className={loading ? 'spin' : ''} /> Refresh
            </button>
          )}
        </div>
      </div>

      <div className="ins-body">
        {tab === 'usage' && overview && (
          <div className="ins-stack" data-testid="insights-activity-kpis" style={{ marginBottom: 11 }}>
            <div className="ins-kpi-grid">
              <div className="ins-kpi">
                <span className="ins-kpi-label">Kimia Tokens (30d)</span>
                <span className="ins-kpi-value">{fmtTokens(overview.totalTokens)}</span>
                <span className="ins-kpi-sub">{overview.coverage.withTokens} / {overview.coverage.totalRequests} requests reported</span>
              </div>
              <div className="ins-kpi">
                <span className="ins-kpi-label">Kimia Requests</span>
                <span className="ins-kpi-value">{overview.totalRequests}</span>
                <span className="ins-kpi-sub">{overview.coverage.unavailableCount} without usage</span>
              </div>
              <div className="ins-kpi">
                <span className="ins-kpi-label">Actual Reported Cost</span>
                <span className="ins-kpi-value">{fmtNusd(overview.actualReportedCostNusd)}</span>
                <span className="ins-kpi-sub">{overview.coverage.withActualCost} billed/reported</span>
              </div>
              <div className="ins-kpi">
                <span className="ins-kpi-label">Estimated API Cost</span>
                <span className="ins-kpi-value">{fmtNusd(overview.estimatedCostNusd)}</span>
                <span className="ins-kpi-sub">{overview.coverage.unpricedRequests} unpriced</span>
              </div>
              <div className="ins-kpi">
                <span className="ins-kpi-label">Active Accounts</span>
                <span className="ins-kpi-value">{overview.activeAccounts}</span>
                <span className="ins-kpi-sub">{overview.accountsNearLimits} near limit</span>
              </div>
              <div className="ins-kpi">
                <span className="ins-kpi-label">Most Used Model</span>
                <span className="ins-kpi-value ins-kpi-sm">{overview.mostUsedModel?.model ?? 'None yet'}</span>
                <span className="ins-kpi-sub">{overview.mostActiveAgent ? `Top: ${overview.mostActiveAgent.name}` : 'No agent turns'}</span>
              </div>
            </div>
          </div>
        )}

        {tab === 'usage' && analytics && (
          <div className="ins-stack" data-testid="insights-usage">
            <div className="ins-filter-bar">
              <div className="ins-filter-item">
                <AppSelect value={preset} onChange={(v) => setPreset(v as DateRangePreset)} options={DATE_PRESETS} ariaLabel="Date range" />
              </div>
              <div className="ins-filter-item">
                <AppSelect value={providerFilter} onChange={setProviderFilter} options={providerOptions} ariaLabel="Filter by provider" />
              </div>
              <div className="ins-filter-item">
                <AppSelect value={agentFilter} onChange={setAgentFilter} options={agentOptions} ariaLabel="Filter by agent" />
              </div>
              <span className="fill" />
              <button className="btn btn-sm" onClick={() => void handleExport('csv')}><Download size={13} /> CSV</button>
              <button className="btn btn-sm" onClick={() => void handleExport('json')}><Download size={13} /> JSON</button>
            </div>

            <div className="ins-note-box">
              <span>
                Data coverage: <strong>{analytics.coverage.providerReportedCount}</strong> provider-reported,{' '}
                <strong>{analytics.coverage.locallyMeasuredCount}</strong> locally measured,{' '}
                <strong>{analytics.coverage.unavailableCount}</strong> unavailable.{' '}
                {analytics.coverage.unpricedRequests > 0 && `${analytics.coverage.unpricedRequests} request(s) lack pricing data and are excluded from cost totals.`}
              </span>
            </div>

            <MiniTrendChart trend={analytics.timeline} />
            <BreakdownTable title="By Model" rows={analytics.byModel} />
            <BreakdownTable title="By Agent" rows={analytics.byAgent} onSelectKey={(k) => { if (k !== 'unassigned') setAgentFilter(k); }} />
            <BreakdownTable title="By Provider" rows={analytics.byProvider} onSelectKey={(k) => setProviderFilter(k)} />
            <BreakdownTable title="By Project" rows={analytics.byProject} />

            <section className="ins-card">
              <div className="ins-card-head">
                <h3>Recent Request Attempts (Drill-down)</h3>
                <span className="ins-muted-sm">Showing up to 100 latest records (no prompt text stored)</span>
              </div>
              {attempts.length === 0 ? (
                <div className="ins-empty-inline">No request attempts recorded yet.</div>
              ) : (
                <div className="ins-table-scroll">
                  <table className="ins-table">
                    <thead>
                      <tr>
                        <th>Time</th>
                        <th>Provider</th>
                        <th>Model</th>
                        <th>Status</th>
                        <th>Tokens</th>
                        <th>Cost</th>
                        <th>Latency</th>
                        <th>Source</th>
                      </tr>
                    </thead>
                    <tbody>
                      {attempts.map((a) => (
                        <tr key={a.id}>
                          <td className="ins-mono">{a.timestamp.slice(5, 19).replace('T', ' ')}</td>
                          <td>{a.providerId}</td>
                          <td>{a.servedModel ?? a.requestedModel ?? 'Unknown'}</td>
                          <td>{a.status}</td>
                          <td>{fmtTokens(a.totalTokens)}</td>
                          <td>{fmtNusd(a.actualReportedCostNusd ?? a.estimatedApiCostNusd)}</td>
                          <td>{fmtDuration(a.durationMs)}</td>
                          <td>{a.usageSource.replace('_', ' ')}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>
        )}

        {tab === 'accounts' && (
          <div className="ins-stack" data-testid="insights-accounts">
            <div className="ins-card-grid">
              {accounts.map((acc) => {
                const st = syncStatus[acc.connectionId];
                const hasLiveQuota = acc.windows.length > 0 || acc.balanceNusd !== null || acc.remainingCredits !== null;
                return (
                  <section key={acc.connectionId} className="ins-card">
                    <div className="ins-card-head">
                      <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                        <ProviderIcon brandKey={acc.providerId} size={28} iconSize={16} />
                        <div>
                          <h3>{acc.accountLabel}</h3>
                          <div className="ins-sub-cell">
                            {acc.providerId}
                            {acc.subscriptionPlan ? ` · ${acc.subscriptionPlan.toUpperCase()}` : ''}
                            {` · ${acc.accountStatus}`}
                          </div>
                        </div>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0, whiteSpace: 'nowrap' }}>
                        {acc.stale && <span className="ins-badge warn">Stale</span>}
                        {!acc.stale && !hasLiveQuota && !acc.lastSyncedAt && !(acc.canSync ?? (acc.quotaSupport !== 'unavailable')) && (
                          <span className="ins-badge neutral">Unavailable</span>
                        )}
                        {!acc.stale && st === 'error' && (acc.canSync ?? (acc.quotaSupport !== 'unavailable')) && (
                          <span className="ins-badge warn">Error</span>
                        )}
                        <button
                          className="btn btn-sm"
                          onClick={() => void handleRefreshQuota(acc.connectionId)}
                          disabled={st === 'syncing'}
                          data-testid={`refresh-quota-${acc.connectionId}`}
                        >
                          <RefreshCw size={12} className={st === 'syncing' ? 'spin' : ''} /> Sync
                        </button>
                      </div>
                    </div>

                    {acc.windows.length > 0 && (
                      <div className="ins-windows">
                        {acc.windows.map((w, idx) => {
                          const pctRemaining = w.limit && w.remaining !== null && w.limit > 0
                            ? Math.max(0, Math.min(100, Math.round((w.remaining / w.limit) * 100)))
                            : null;
                          return (
                            <div key={idx} className="ins-window-block">
                              <div className="ins-window-row">
                                <span>{w.label}</span>
                                <span>
                                  {w.unit === 'percent' && pctRemaining !== null
                                    ? `${pctRemaining}% remaining`
                                    : `${w.remaining ?? '—'} / ${w.limit ?? '—'} ${w.unit}`}
                                  {w.resetAt ? ` · Resets ${fmtCountdown(w.resetAt)}` : ''}
                                </span>
                              </div>
                              {pctRemaining !== null && (
                                <div className="ins-progress-track">
                                  <div
                                    className={`ins-progress-fill ${pctRemaining <= 15 ? 'danger' : pctRemaining <= 30 ? 'warn' : ''}`}
                                    style={{ width: `${pctRemaining}%` }}
                                  />
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {(acc.balanceNusd !== null || acc.remainingCredits !== null || (typeof acc.lifetimeTokens === 'number' && acc.lifetimeTokens > 0)) && (
                      <div className="ins-kv-list">
                        {acc.balanceNusd !== null && (
                          <div className="ins-kv"><span>Balance</span><span>{fmtNusd(acc.balanceNusd, acc.currency)}</span></div>
                        )}
                        {acc.remainingCredits !== null && (
                          <div className="ins-kv"><span>Remaining credits</span><span>{acc.remainingCredits}</span></div>
                        )}
                        {typeof acc.lifetimeTokens === 'number' && acc.lifetimeTokens > 0 && (
                          <div className="ins-kv">
                            <span>Lifetime tokens</span>
                            <span>{fmtTokens(acc.lifetimeTokens)}{acc.currentStreakDays ? ` · ${acc.currentStreakDays}d streak` : ''}</span>
                          </div>
                        )}
                      </div>
                    )}

                    {!hasLiveQuota && (
                      <div className="ins-footnote" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                        <span>{acc.providerTotalUsageNote}</span>
                        {acc.dashboardUrl && (
                          <button
                            className="btn btn-sm"
                            style={{ flexShrink: 0 }}
                            onClick={() => void openExternal(acc.dashboardUrl!)}
                            data-testid={`open-usage-${acc.connectionId}`}
                          >
                            Open Usage <ExternalLink size={12} />
                          </button>
                        )}
                      </div>
                    )}

                    {acc.lastError && (
                      <div className="ins-footnote" style={{ color: 'var(--warn, #e5a93c)' }}>{acc.lastError}</div>
                    )}

                    <div className="ins-kv-list" style={{ marginTop: 6 }}>
                      <div className="ins-kv">
                        <span>Last synced</span>
                        <span>{acc.lastSyncedAt ? acc.lastSyncedAt.slice(0, 16).replace('T', ' ') : 'Never'}</span>
                      </div>
                    </div>
                  </section>
                );
              })}
            </div>

            <section className="ins-card" data-testid="insights-budgets">
              <div className="ins-card-head">
                <h3>Budgets &amp; Alerts</h3>
                <button className="btn btn-sm" onClick={() => void handleSyncPricing()}>Sync OpenRouter Pricing</button>
              </div>
              <div className="ins-budget-form">
                <input
                  type="text"
                  placeholder="Budget name (e.g. Monthly API)"
                  value={newBudgetName}
                  onChange={(e) => setNewBudgetName(e.target.value)}
                  className="input"
                />
                <input
                  type="number"
                  min="1"
                  step="1"
                  placeholder="USD limit"
                  value={newBudgetUsd}
                  onChange={(e) => setNewBudgetUsd(e.target.value)}
                  className="input ins-input-sm"
                />
                <div className="ins-filter-item">
                  <AppSelect
                    value={newBudgetPeriod}
                    onChange={(v) => setNewBudgetPeriod(v as 'daily' | 'weekly' | 'monthly')}
                    options={[
                      { value: 'daily', label: 'Daily' },
                      { value: 'weekly', label: 'Weekly' },
                      { value: 'monthly', label: 'Monthly' },
                    ]}
                    ariaLabel="Budget period"
                  />
                </div>
                <button className="btn btn-primary btn-sm" onClick={() => void handleAddBudget()}><Plus size={13} /> Add Budget</button>
              </div>
              {budgets.length === 0 ? (
                <div className="ins-empty-inline">No budgets configured yet.</div>
              ) : (
                <div className="ins-budget-list">
                  {budgets.map((b) => (
                    <div key={b.rule.id} className={`ins-budget-row ${b.status}`}>
                      <div>
                        <div className="ins-primary-cell">
                          {b.rule.name} · {b.rule.period} · {b.status.toUpperCase()}
                        </div>
                        <div className="ins-sub-cell">
                          Spent {fmtNusd(b.spentNusd)} / {fmtNusd(b.rule.limitNusd)} ({b.percentUsed ?? '—'}%) — {b.note}
                        </div>
                      </div>
                      <button className="kb-icon-btn" onClick={() => void handleDeleteBudget(b.rule.id)} aria-label="Delete budget">
                        <Trash2 size={14} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <details className="ins-card" data-testid="insights-advanced-details">
              <summary style={{ cursor: 'pointer', fontWeight: 600, fontSize: 13 }}>
                Advanced Details — Provider Usage Capability Matrix
              </summary>
              <div className="ins-table-scroll" style={{ marginTop: 10 }}>
                <table className="ins-table">
                  <thead>
                    <tr>
                      <th>Provider / Method</th>
                      <th>Tokens</th>
                      <th>Stream</th>
                      <th>Cache</th>
                      <th>Reasoning</th>
                      <th>Cost</th>
                      <th>Quota</th>
                      <th>Balance</th>
                      <th>Rate Limits</th>
                    </tr>
                  </thead>
                  <tbody>
                    {capabilities.map((c) => (
                      <tr key={c.id}>
                        <td>
                          <div className="ins-primary-cell">{c.label}</div>
                          <div className="ins-sub-cell">{c.transport}</div>
                        </td>
                        <td>{c.tokenUsage.replace('_', ' ')}</td>
                        <td>{c.streamingUsage.replace('_', ' ')}</td>
                        <td>{c.cachedTokens.replace('_', ' ')}</td>
                        <td>{c.reasoningTokens.replace('_', ' ')}</td>
                        <td>{c.reportedCost.replace('_', ' ')}</td>
                        <td>{c.accountQuota.replace('_', ' ')}</td>
                        <td>{c.accountBalance.replace('_', ' ')}</td>
                        <td>{c.rateLimitHeaders.replace('_', ' ')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          </div>
        )}

        {tab === 'benchmarks' && (
          <div className="ins-stack" data-testid="insights-benchmarks">
            <section className="ins-card">
              <div className="ins-card-head">
                <h3>Kimia Benchmark Lab ({labCases.suiteVersion})</h3>
                <button className="btn btn-sm" onClick={() => void handleEstimateLab()}>Estimate Cost</button>
              </div>
              <div className="ins-note-box">
                <ShieldAlert size={14} />
                <span>Arbitrary code execution cases are blocked because macOS <code>sandbox-exec</code> is a filesystem deny-list, not a full VM/container sandbox, and cannot be manually reviewed to pass. Automated targets support connected API/Local endpoints only (CLI/ACP/Kimi CLI targets are rejected). Budget, token and request limits are pre-dispatch estimates (input + max output reservation, conservative reservation on missing usage); actual provider billing may differ. Leave budget blank for no dollar cap.</span>
              </div>
              <div className="ins-stack" style={{ gap: 8 }}>
                <div className="ins-muted-sm">Select connected model(s) (automated lab currently supports API/Local endpoints):</div>
                <div className="ins-chip-grid">
                  {catalog.filter((m) => m.isConnected).slice(0, 20).map((m) => (
                    <button
                      key={m.id}
                      className={`ins-chip ${labSelectedModels.includes(m.id) ? 'active' : ''}`}
                      onClick={() => toggleLabModel(m.id)}
                    >
                      {m.displayName} ({m.providerId})
                    </button>
                  ))}
                  {catalog.filter((m) => m.isConnected).length === 0 && (
                    <span className="ins-muted-sm">No connected models discovered yet.</span>
                  )}
                </div>
                <div className="ins-filter-bar">
                  <label className="ins-check-label">
                    Trials:
                    <input type="number" min={1} max={3} value={labTrials} onChange={(e) => { invalidateLabEstimate(); setLabTrials(Math.max(1, Math.min(3, Number(e.target.value) || 1))); }} className="input ins-input-sm" />
                  </label>
                  <label className="ins-check-label" title="Pre-dispatch estimate using catalog pricing; final provider billing and usage can differ. Blank = no dollar cap.">
                    Estimated budget limit ($):
                    <input data-testid="insights-budget-input" type="number" min={0} step="0.5" placeholder="Blank = no $ cap" value={labMaxBudgetUsd} onChange={(e) => { invalidateLabEstimate(); setLabMaxBudgetUsd(e.target.value); }} className="input ins-input-sm" />
                  </label>
                  <label className="ins-check-label" style={{ whiteSpace: 'nowrap' }}>
                    Max Req:
                    <input type="number" min={1} max={500} value={labMaxRequests} onChange={(e) => { invalidateLabEstimate(); setLabMaxRequests(Math.max(1, Math.min(500, Number(e.target.value) || 20))); }} className="input ins-input-sm" />
                  </label>
                </div>
                <div className="ins-chip-grid">
                  {labCases.cases.map((c) => (
                    <button
                      key={c.category}
                      className={`ins-chip ${labCategories.includes(c.category) ? 'active' : ''}`}
                      onClick={() => toggleLabCategory(c.category)}
                    >
                      {c.category.replace(/_/g, ' ')}
                    </button>
                  ))}
                </div>
              </div>
              {labEstimate && (
                <div className="ins-estimate-box">
                  <div><strong>Models:</strong> {labEstimate.selectedModels} · <strong>Cases:</strong> {labEstimate.testCases} ({labEstimate.blockedCodeCases} blocked) · <strong>Requests:</strong> {labEstimate.totalRequests}</div>
                  <div><strong>Est. Tokens:</strong> {fmtTokens(labEstimate.estimatedInputTokens)} in / {fmtTokens(labEstimate.estimatedMaxOutputTokens)} out · <strong>Est. Max Cost:</strong> {labEstimate.hasUnknownCost ? 'Unknown / Partial' : fmtNusd(labEstimate.estimatedMaxCostNusd)}</div>
                  {labEstimate.warnings.map((w, i) => <div key={i} className="ins-sub-cell">⚠ {w}</div>)}
                  <div className="ins-filter-bar" style={{ marginTop: 6 }}>
                    <label className="ins-check-label">
                      <input data-testid="insights-confirm-cost" type="checkbox" checked={labConfirmedCost} disabled={!labEstimateMatchesCurrent} onChange={(e) => setLabConfirmedCost(e.target.checked)} />
                      I understand this sends real prompts and may incur provider cost
                    </label>
                    <button className="btn btn-primary btn-sm" disabled={!canRunBenchmark} onClick={() => void handleRunLab()} data-testid="insights-run-benchmark-btn">
                      {labRunning ? 'Running…' : 'Run Benchmark'}
                    </button>
                  </div>
                  {labEstimate && !labEstimateMatchesCurrent && (
                    <div className="ins-sub-cell" data-testid="insights-estimate-stale">Configuration changed — estimate cost and confirm again.</div>
                  )}
                </div>
              )}
              <div className="ins-table-scroll">
                <table className="ins-table">
                  <thead>
                    <tr>
                      <th>ID</th>
                      <th>Category</th>
                      <th>Title</th>
                      <th>Evaluation</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {labCases.cases.map((c) => (
                      <tr key={c.id}>
                        <td className="ins-mono">{c.id}</td>
                        <td>{c.category.replace(/_/g, ' ')}</td>
                        <td>{c.title}</td>
                        <td>{c.evalMethod.replace(/_/g, ' ')}</td>
                        <td>{c.requiresCodeExecution ? 'Blocked (no VM sandbox)' : 'Ready'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {labRuns.length > 0 && (
                <div className="ins-rec-list">
                  {labRuns.slice(0, 8).map((r) => (
                    <div key={r.id} className="ins-rec-row">
                      <div style={{ cursor: 'pointer' }} onClick={() => void handleOpenRunDetails(r.id)}>
                        <div className="ins-primary-cell">{r.name} · {r.status.toUpperCase()}</div>
                        <div className="ins-sub-cell">
                          {r.passedCases} passed / {r.failedCases} failed / {r.blockedCases} blocked · Tokens: {fmtTokens(r.totalTokens)} · Cost: {fmtNusd(r.totalCostNusd)}
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button className="btn btn-sm" onClick={() => void handleOpenRunDetails(r.id)}>Details</button>
                        {(r.status === 'running' || r.status === 'pending') && (
                          <button className="btn btn-sm" onClick={() => void handleCancelLabRun(r.id)}>Cancel</button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
              {activeReviewRunId && activeReviewCases.length > 0 && (
                <div className="ins-estimate-box" data-testid="insights-review-panel">
                  <div className="ins-card-head">
                    <strong>Run Details &amp; Human Review ({activeReviewRunId.slice(0, 12)})</strong>
                    <button className="ins-link-btn" onClick={() => { setActiveReviewRunId(null); setActiveReviewCases([]); }}>Close</button>
                  </div>
                  <div className="ins-table-scroll">
                    <table className="ins-table">
                      <thead><tr><th>Case</th><th>Model</th><th>Status</th><th>Score</th><th>Note</th><th>Review</th></tr></thead>
                      <tbody>
                        {activeReviewCases.map((cr) => {
                          const cid = String(cr.id);
                          const st = String(cr.status);
                          return (
                            <tr key={cid}>
                              <td className="ins-mono">{String(cr.case_id)}</td>
                              <td>{String(cr.model_id)}</td>
                              <td>{st}</td>
                              <td>{cr.quality_score !== null && cr.quality_score !== undefined ? String(cr.quality_score) : '—'}</td>
                              <td className="ins-sub-cell">
                                <div>{String(cr.eval_note ?? '')}</div>
                                {cr.rubric ? <div style={{ marginTop: 4 }}><strong>Rubric:</strong> {String(cr.rubric)}</div> : null}
                                {cr.response_text ? (
                                  <pre dir="auto" style={{ margin: '4px 0 0', padding: '6px 8px', background: 'var(--base)', border: '1px solid var(--line)', borderRadius: 6, maxHeight: 120, overflow: 'auto', whiteSpace: 'pre-wrap', fontSize: 11.5 }}>
                                    {String(cr.response_text)}
                                  </pre>
                                ) : null}
                              </td>
                              <td>
                                {st === 'blocked' ? (
                                  <span className="ins-muted-sm">Blocked</span>
                                ) : (
                                  <div style={{ display: 'flex', gap: 4 }}>
                                    <button className="btn btn-sm" onClick={() => void handleHumanReview(cid, true)}>Pass</button>
                                    <button className="btn btn-sm" onClick={() => void handleHumanReview(cid, false)}>Fail</button>
                                  </div>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </section>

            <section className="ins-card">
              <div className="ins-card-head">
                <h3>External Benchmark Sources</h3>
                <span className="ins-muted-sm">Link-only sources are never scraped</span>
              </div>
              <div className="ins-table-scroll">
                <table className="ins-table">
                  <thead>
                    <tr>
                      <th>Source</th>
                      <th>Category</th>
                      <th>Verification</th>
                      <th>Redistribution</th>
                      <th>Link</th>
                    </tr>
                  </thead>
                  <tbody>
                    {extData.sources.map((s) => (
                      <tr key={s.id}>
                        <td>
                          <div className="ins-primary-cell">{s.name}</div>
                          <div className="ins-sub-cell">{s.licenseNote}</div>
                        </td>
                        <td>{s.category}</td>
                        <td>{s.verificationStatus.replace(/_/g, ' ')}</td>
                        <td>{s.redistributionAllowed ? 'Allowed' : 'Link only'}</td>
                        <td>
                          <button className="ins-link-btn" onClick={() => void openExternal(s.url)}>
                            Open <ExternalLink size={12} />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {extData.results.length === 0 && (
                <div className="ins-footnote">No imported external scores stored yet. External results are separated from Kimia Benchmark Lab runs.</div>
              )}
            </section>
          </div>
        )}

        {tab === 'compare' && (
          <div className="ins-stack" data-testid="insights-compare">
            <section className="ins-card">
              <div className="ins-card-head">
                <h3><Sparkles size={14} /> Smart Model Recommendation</h3>
              </div>
              <div className="ins-filter-bar">
                <div className="ins-filter-item">
                  <AppSelect value={taskType} onChange={(v) => setTaskType(v as TaskActivityType)} options={TASK_TYPES} ariaLabel="Task type" />
                </div>
                <div className="ins-filter-item">
                  <AppSelect value={priority} onChange={(v) => setPriority(v as RecommendationPriority)} options={PRIORITIES} ariaLabel="Priority" />
                </div>
                <label className="ins-check-label">
                  <input type="checkbox" checked={onlyConnected} onChange={(e) => setOnlyConnected(e.target.checked)} />
                  Only connected accounts
                </label>
              </div>
              {recResult && (
                <>
                  <div className="ins-note-box">
                    {recResult.status === 'ok' ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />} {recResult.message}
                  </div>
                  <div className="ins-rec-list">
                    {recResult.recommendations.map((rec) => (
                      <div key={`${rec.providerId}:${rec.modelId}`} className="ins-rec-row">
                        <div>
                          <div className="ins-primary-cell">
                            {rec.confidence === 'insufficient_evidence' ? (
                              <>{rec.modelId} <span className="ins-badge warn">Not ranked</span></>
                            ) : (
                              <>#{rec.rank} {rec.modelId} {rec.paretoOptimal && <span className="ins-badge">Pareto optimal</span>}</>
                            )}
                          </div>
                          <div className="ins-sub-cell">
                            {rec.providerId} · {rec.confidence === 'insufficient_evidence' ? 'Insufficient evidence' : `Confidence: ${rec.confidence}`} · Blended cost/1M: {fmtNusd(rec.estimatedCostPer1MTokensNusd)}
                          </div>
                          {rec.strengths.length > 0 && <div className="ins-sub-cell">Strengths: {rec.strengths.join(' · ')}</div>}
                          {rec.limitations.length > 0 && <div className="ins-sub-cell">Limitations: {rec.limitations.join(' · ')}</div>}
                        </div>
                        <div className="ins-rec-right">
                          {rec.confidence !== 'insufficient_evidence' && <span className="ins-score">{rec.score}</span>}
                          {rec.isConnected && rec.connectionId && (
                            <button className="btn btn-sm" onClick={() => void handleApplyRecommendation(rec.connectionId, rec.modelId)}>
                              Apply to Agent
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </section>

            <section className="ins-card">
              <div className="ins-card-head">
                <h3>Compare Discovered Models (Select up to 4)</h3>
                <span className="ins-muted-sm">{catalog.length} discovered model(s)</span>
              </div>
              {catalog.length === 0 ? (
                <div className="ins-empty-inline">No models discovered yet. Connect a provider in Settings → Providers.</div>
              ) : (
                <>
                  <div className="ins-chip-grid">
                    {catalog.slice(0, 40).map((m) => (
                      <button
                        key={m.id}
                        className={`ins-chip ${selectedCompareIds.includes(m.id) ? 'active' : ''}`}
                        onClick={() => toggleCompare(m.id)}
                      >
                        {m.displayName} ({m.providerId})
                      </button>
                    ))}
                  </div>
                  {comparedModels.length > 0 && (
                    <div className="ins-table-scroll">
                      <table className="ins-table">
                        <thead>
                          <tr>
                            <th>Metric</th>
                            {comparedModels.map((m) => <th key={m.id}>{m.displayName}<div className="ins-sub-cell">{m.providerId}</div></th>)}
                          </tr>
                        </thead>
                        <tbody>
                          <tr><td>Status</td>{comparedModels.map((m) => <td key={m.id}>{m.isConnected ? 'Connected' : 'Not connected'}</td>)}</tr>
                          <tr><td>Context Window</td>{comparedModels.map((m) => <td key={m.id}>{m.contextWindow ? fmtTokens(m.contextWindow) : 'Unknown'}</td>)}</tr>
                          <tr><td>Tool Calling</td>{comparedModels.map((m) => <td key={m.id}>{m.toolCalling === null ? 'Unknown' : m.toolCalling ? 'Yes' : 'No'}</td>)}</tr>
                          <tr><td>Streaming</td>{comparedModels.map((m) => <td key={m.id}>{m.streaming === null ? 'Unknown' : m.streaming ? 'Yes' : 'No'}</td>)}</tr>
                          <tr><td>Input / 1M</td>{comparedModels.map((m) => <td key={m.id}>{fmtNusd(m.pricing?.inputNusdPer1M)}</td>)}</tr>
                          <tr><td>Output / 1M</td>{comparedModels.map((m) => <td key={m.id}>{fmtNusd(m.pricing?.outputNusdPer1M)}</td>)}</tr>
                          <tr><td>Avg Latency</td>{comparedModels.map((m) => <td key={m.id}>{fmtDuration(m.avgLatencyMs)}</td>)}</tr>
                          <tr><td>Avg Speed</td>{comparedModels.map((m) => <td key={m.id}>{m.avgTokensPerSecond !== null ? `${m.avgTokensPerSecond} tok/s` : 'Unknown'}</td>)}</tr>
                          <tr><td>Kimia Benchmarks</td>{comparedModels.map((m) => <td key={m.id}>{m.kimiaBenchmarksCount}</td>)}</tr>
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              )}
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
