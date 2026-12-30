import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Monitor, TerminalSquare, Cpu, RefreshCw, Search, KeyRound, Trash2, Pencil, Plug, Eye, EyeOff, Download, CheckCircle2, AlertTriangle, ExternalLink,
} from 'lucide-react';
import {
  DEFAULT_KIMI_CONNECTION_ID,
  MCP_SECRET_MASK,
  providerConnectionStateLabel,
  type Agent,
  type ConnectionMethodOption,
  type DetectedTool,
  type ProviderCatalogEntry,
  type ProviderConnectionPublic,
  type ProviderConnectionState,
  type ProviderGroup,
  type ProviderMethod,
  type ProviderModelInfo,
} from '@kimi-bot/protocol';
import { api } from '../api.js';
import { useApp } from '../store.js';
import { Badge, ConfirmModal, Modal } from './common.js';

function CardGroup({ title, subtitle, footer, children }: { title?: string; subtitle?: string; footer?: React.ReactNode; children: React.ReactNode }): React.ReactElement {
  return (
    <div className="kb-set-group">
      {title && <div className="kb-set-group-title">{title}</div>}
      {subtitle && <div className="kb-set-group-foot" style={{ marginBottom: 8, marginTop: -2 }}>{subtitle}</div>}
      <div className="kb-set-card">{children}</div>
      {footer && <div className="kb-set-group-foot">{footer}</div>}
    </div>
  );
}

export function ProviderStateBadge({ state }: { state: ProviderConnectionState }): React.ReactElement {
  return (
    <span className={`kb-prov-state kb-prov-state-${state}`} data-testid={`prov-state-${state}`}>
      {providerConnectionStateLabel(state)}
    </span>
  );
}

const BRAND_COLORS: Record<string, { bg: string; fg: string; letter: string }> = {
  openai: { bg: '#10a37f22', fg: '#10a37f', letter: 'O' },
  anthropic: { bg: '#d977571f', fg: '#e08a68', letter: 'A' },
  kimi: { bg: '#3b82f622', fg: '#60a5fa', letter: 'K' },
  gemini: { bg: '#4f8cff22', fg: '#6ea8ff', letter: 'G' },
  antigravity: { bg: '#7c5cff22', fg: '#a48cff', letter: 'AG' },
  cursor: { bg: '#ffffff1c', fg: '#e5e7eb', letter: 'C' },
  opencode: { bg: '#34d39922', fg: '#34d399', letter: 'OC' },
  openrouter: { bg: '#8b5cf622', fg: '#a78bfa', letter: 'OR' },
  deepseek: { bg: '#2563eb22', fg: '#60a5fa', letter: 'DS' },
  moonshot: { bg: '#6366f122', fg: '#818cf8', letter: 'M' },
  groq: { bg: '#f9731622', fg: '#fb923c', letter: 'G' },
  mistral: { bg: '#f59e0b22', fg: '#fbbf24', letter: 'M' },
  ollama: { bg: '#e5e7eb1c', fg: '#e5e7eb', letter: 'OL' },
  'lm-studio': { bg: '#06b6d422', fg: '#22d3ee', letter: 'LM' },
  custom: { bg: '#9ca3af22', fg: '#d1d5db', letter: 'API' },
};

export function ProviderBrandIcon({ brandKey, size = 34 }: { brandKey: string; size?: number }): React.ReactElement {
  const spec = BRAND_COLORS[brandKey] || BRAND_COLORS.custom;
  return (
    <span
      className="kb-prov-brand-icon"
      style={{ width: size, height: size, borderRadius: Math.round(size * 0.28), background: spec.bg, color: spec.fg, borderColor: spec.fg }}
      aria-hidden="true"
    >
      <span style={{ fontSize: Math.max(10, Math.round(size * (spec.letter.length > 1 ? 0.34 : 0.46))) }}>{spec.letter}</span>
    </span>
  );
}

function kindIcon(kind: DetectedTool['kind']): React.ReactElement {
  if (kind === 'desktop') return <Monitor size={17} />;
  if (kind === 'cli') return <TerminalSquare size={17} />;
  return <Cpu size={17} />;
}

function kindLabel(kind: DetectedTool['kind']): string {
  if (kind === 'desktop') return 'Desktop app';
  if (kind === 'cli') return 'CLI';
  return 'Local server';
}

function groupLabel(g: ProviderGroup): string {
  const map: Record<ProviderGroup, string> = {
    platforms: 'AI Platforms & Agents',
    api: 'API Providers',
    local: 'Local Models',
    custom: 'Custom Endpoints',
  };
  return map[g];
}

interface SetupTarget {
  providerId: string;
  initialMethod?: ProviderMethod;
  initialBaseUrl?: string;
  initialBinaryPath?: string;
  initialModel?: string;
}

export function UniversalProvidersPanel(): React.ReactElement {
  const { showToast, startProviderLoginFlow, refreshEngine } = useApp();
  const [connections, setConnections] = useState<ProviderConnectionPublic[]>([]);
  const [catalog, setCatalog] = useState<ProviderCatalogEntry[]>([]);
  const [detected, setDetected] = useState<DetectedTool[]>([]);
  const [scanning, setScanning] = useState(false);
  const [lastScanAt, setLastScanAt] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [setupTarget, setSetupTarget] = useState<SetupTarget | null>(null);
  const [editing, setEditing] = useState<ProviderConnectionPublic | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ProviderConnectionPublic | null>(null);
  const [filterGroup, setFilterGroup] = useState<'all' | ProviderGroup>('all');
  const [freeOpen, setFreeOpen] = useState(false);
  const [freeModels, setFreeModels] = useState<ProviderModelInfo[]>([]);
  const [freeNote, setFreeNote] = useState('');
  const [loadingFree, setLoadingFree] = useState(false);

  const refreshConnections = useCallback(async () => {
    const list = await api('providersListConnections');
    setConnections(list as ProviderConnectionPublic[]);
    await refreshEngine().catch(() => undefined);
  }, [refreshEngine]);

  const runScan = useCallback(async (quiet = false) => {
    if (!quiet) setScanning(true);
    else setScanning(true);
    try {
      const res = await api('providersScanLocal', { force: true });
      setDetected(res as DetectedTool[]);
      setLastScanAt(new Date().toISOString());
    } catch (err) {
      showToast(`Local AI scan failed: ${(err as Error).message}`);
    } finally {
      setScanning(false);
    }
  }, [showToast]);

  useEffect(() => {
    void api('providersCatalog').then((c) => setCatalog(c as ProviderCatalogEntry[])).catch(() => undefined);
    void refreshConnections().catch(() => undefined);
    void runScan(true);
    const onRefresh = () => { void refreshConnections(); void refreshEngine(); };
    window.addEventListener('kb:providers-refresh', onRefresh);
    const unsub = window.kimiBot.onStream((ev) => {
      if (ev.kind === 'run_event') {
        const d = ev.data as { type?: string };
        if (d?.type === 'providers_changed') void refreshConnections();
      }
    });
    return () => {
      window.removeEventListener('kb:providers-refresh', onRefresh);
      unsub();
    };
  }, [refreshConnections, refreshEngine, runScan]);

  const catalogById = useMemo(() => {
    const m = new Map<string, ProviderCatalogEntry>();
    for (const c of catalog) m.set(c.id, c);
    return m;
  }, [catalog]);

  const filteredCatalog = useMemo(() => {
    const sorted = [...catalog].sort((a, b) => {
      const order: ProviderGroup[] = ['platforms', 'api', 'local', 'custom'];
      return order.indexOf(a.group) - order.indexOf(b.group);
    });
    return filterGroup === 'all' ? sorted : sorted.filter((c) => c.group === filterGroup);
  }, [catalog, filterGroup]);

  const openConnectForDetected = (tool: DetectedTool) => {
    const entry = catalogById.get(tool.providerId);
    if (!entry) {
      showToast('No catalog entry for this detected item');
      return;
    }
    let method = tool.suggestedMethods[0] || entry.methods[0].method;
    if (tool.status === 'auth_required') {
      const oauthMethod = entry.methods.find((m) => m.method === 'oauth-cli');
      if (oauthMethod) method = oauthMethod.method;
    }
    const opt = entry.methods.find((m) => m.method === method) || entry.methods[0];
    setSetupTarget({
      providerId: entry.id,
      initialMethod: opt.method,
      initialBaseUrl: tool.kind === 'local-server' && tool.path ? tool.path : undefined,
      initialBinaryPath: tool.kind === 'cli' && (opt.transportKind === 'cli' || opt.transportKind === 'acp') ? tool.path || undefined : undefined,
    });
  };

  const runConnectionAction = async (key: string, fn: () => Promise<unknown>) => {
    setBusyKey(key);
    try { await fn(); } catch (err) { showToast((err as Error).message); } finally { setBusyKey(null); }
  };

  const handleTest = (c: ProviderConnectionPublic) => {
    void runConnectionAction(`test:${c.id}`, async () => {
      const res = await api('providersTestConnection', { connectionId: c.id }) as ProviderConnectionPublic;
      await refreshConnections();
      showToast(`${res.label}: ${providerConnectionStateLabel(res.status)} — ${res.statusDetail}`);
    });
  };

  const handleFetchModels = (c: ProviderConnectionPublic) => {
    void runConnectionAction(`models:${c.id}`, async () => {
      const res = await api('providersFetchModels', { connectionId: c.id }) as { models: ProviderModelInfo[]; note: string };
      await refreshConnections();
      showToast(`Loaded ${res.models.length} models. ${res.note}`);
    });
  };

  const handleSignIn = (c: ProviderConnectionPublic) => {
    void runConnectionAction(`login:${c.id}`, async () => {
      if (c.transportKind === 'acp') {
        // Try CLI terminal login if this ACP provider offers an official terminal login command (OpenCode, Antigravity).
        const opt = catalogById.get(c.providerId)?.methods.find((m) => m.method === c.method);
        if (opt?.loginCommand?.length) {
          const r = await api('providersStartLogin', { connectionId: c.id }) as { flow: { connectionId: string; label: string; instructions: string } };
          startProviderLoginFlow(r.flow);
          return;
        }
        showToast(`Starting ACP authentication flow for ${c.label}. Complete sign-in in your browser if opened.`);
        const r = await api('providersAcpAuthenticate', { connectionId: c.id }) as { ok: boolean; detail: string };
        await refreshConnections();
        showToast(r.detail);
        return;
      }
      const r = await api('providersStartLogin', { connectionId: c.id }) as { flow: { connectionId: string; label: string; instructions: string } };
      startProviderLoginFlow(r.flow);
    });
  };

  const handleQuickLocal = (providerId: 'ollama' | 'lm-studio') => {
    void runConnectionAction(`quick:${providerId}`, async () => {
      const conn = await api('providersCreateConnection', { providerId, method: 'local-endpoint' }) as ProviderConnectionPublic;
      await refreshConnections();
      await runScan(true);
      showToast(`${conn.label}: ${providerConnectionStateLabel(conn.status)} — ${conn.statusDetail}`);
    });
  };

  const handleBrowseFree = () => {
    setLoadingFree(true);
    setFreeOpen(true);
    void api('providersOpenRouterFreeModels')
      .then((r) => {
        const res = r as { models: ProviderModelInfo[]; note: string };
        setFreeModels(res.models);
        setFreeNote(res.note);
      })
      .catch((err) => {
        setFreeModels([]);
        setFreeNote(`Could not fetch live OpenRouter catalog right now: ${(err as Error).message}`);
      })
      .finally(() => setLoadingFree(false));
  };

  const methodShortLabel = (c: ProviderConnectionPublic): string => {
    const entry = catalogById.get(c.providerId);
    return entry?.methods.find((m) => m.method === c.method)?.label || c.method;
  };

  return (
    <div className="kb-providers-hub" data-testid="universal-providers-hub">
      <CardGroup
        title="Detected on this Mac"
        subtitle="Automatic read-only discovery of desktop apps (Info.plist metadata only), CLI tools and local model servers. Detection of an app never extracts its tokens or personal files and does not mean it is authenticated."
      >
        <div className="kb-set-row-block">
          <div className="row space-between row-wrap">
            <div className="small muted">
              {scanning ? 'Scanning installed AI tools…' : lastScanAt ? `${detected.length} item(s) found · scanned ${new Date(lastScanAt).toLocaleTimeString()}` : `${detected.length} item(s) found`}
            </div>
            <button className="btn btn-sm" onClick={() => void runScan(false)} disabled={scanning} data-testid="scan-local-ai-btn">
              <RefreshCw size={12} className={scanning ? 'spin' : undefined} /> {scanning ? 'Scanning…' : 'Scan again'}
            </button>
          </div>
          <div className="kb-detected-list mt-8" data-testid="detected-tools-list">
            {detected.length === 0 && !scanning && (
              <div className="small muted kb-prov-empty" data-testid="detected-empty-state">No supported AI apps, CLIs or local servers detected automatically. You can still connect any provider below using an API key or local endpoint.</div>
            )}
            {detected.map((t, idx) => (
              <div key={t.id} className="kb-detected-row" data-testid={`detected-row-${idx}`} data-provider-id={t.providerId} data-kind={t.kind}>
                <div className="kb-detected-icon">{kindIcon(t.kind)}</div>
                <div className="kb-prov-row-main">
                  <div className="kb-prov-row-title">
                    <b>{t.name}</b>
                    <span className="kb-prov-kind-tag">{kindLabel(t.kind)}</span>
                    {t.version && <span className="kb-prov-ver mono" dir="ltr">{t.version}</span>}
                  </div>
                  <div className="kb-prov-row-sub small muted" dir="auto">{t.detail}</div>
                </div>
                <div className="kb-prov-row-right">
                  <ProviderStateBadge state={t.status} />
                  <button className="btn btn-sm btn-soft" onClick={() => openConnectForDetected(t)} data-testid={`detected-connect-${idx}`} data-provider-id={t.providerId}>
                    <Plug size={12} /> Connect
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      </CardGroup>

      <CardGroup
        title="Your Connections & Active Accounts"
        subtitle="Multiple providers and multiple accounts can stay active at the same time. Assign any of them to individual agents in Agent Profile → Overview or right here."
      >
        <div className="kb-connections-list" data-testid="provider-connections-list">
          {connections.map((c) => {
            const entry = catalogById.get(c.providerId);
            const canTerminalLogin = c.method === 'oauth-cli' || (c.transportKind === 'acp' && (entry?.methods.find((m) => m.method === c.method)?.loginCommand.length ?? 0) > 0);
            const showLoginBtn = !c.isBuiltin && (canTerminalLogin || c.transportKind === 'acp' || c.status === 'auth_required');
            return (
              <div key={c.id} className="kb-connection-row" data-testid="provider-connection-row" data-connection-id={c.id}>
                <div className="row space-between row-wrap">
                  <div className="row">
                    <ProviderBrandIcon brandKey={entry?.brandKey || 'custom'} size={30} />
                    <div>
                      <div className="kb-prov-row-title"><b>{c.label}</b> {c.isBuiltin && <Badge tone="info">Built-in</Badge>}</div>
                      <div className="small dim">{methodShortLabel(c)}</div>
                    </div>
                  </div>
                  <ProviderStateBadge state={c.status} />
                </div>
                <div className="kb-prov-row-sub small muted mt-4" dir="auto" data-testid="connection-status-detail">{c.statusDetail}</div>
                <div className="row-wrap mt-8">
                  <span className="small dim">Models: <span dir="ltr">{c.models.length || 'custom/default'}</span></span>
                  {!c.isBuiltin && c.models.length > 0 && (
                    <select
                      className="select select-sm"
                      value={c.defaultModel || ''}
                      onChange={(e) => void runConnectionAction(`model:${c.id}`, async () => { await api('providersUpdateConnection', { connectionId: c.id, patch: { defaultModel: e.target.value || null } }); await refreshConnections(); })}
                      aria-label={`Default model for ${c.label}`}
                    >
                      <option value="">Default model</option>
                      {c.models.slice(0, 80).map((m) => <option key={m.id} value={m.id}>{m.label || m.id}{m.free === true ? ' ($0 free tier)' : ''}</option>)}
                      {c.defaultModel && !c.models.some((m) => m.id === c.defaultModel) && <option value={c.defaultModel}>{c.defaultModel}</option>}
                    </select>
                  )}
                </div>
                <div className="row-wrap mt-8">
                  <button className="btn btn-sm" disabled={busyKey === `test:${c.id}`} onClick={() => handleTest(c)}>
                    {busyKey === `test:${c.id}` ? 'Testing…' : 'Test'}
                  </button>
                  {!c.isBuiltin && (
                    <button className="btn btn-sm" disabled={busyKey === `models:${c.id}`} onClick={() => handleFetchModels(c)}>
                      <Download size={12} /> Fetch models
                    </button>
                  )}
                  {showLoginBtn && (
                    <button className="btn btn-sm" disabled={busyKey === `login:${c.id}`} onClick={() => handleSignIn(c)}>
                      <KeyRound size={12} /> {busyKey === `login:${c.id}` ? 'Starting…' : (c.transportKind === 'acp' && !canTerminalLogin ? 'ACP Sign in' : 'Sign in')}
                    </button>
                  )}
                  {!c.isBuiltin && (
                    <>
                      <button className="btn btn-sm" onClick={() => setEditing(c)}><Pencil size={12} /> Edit</button>
                      <button className="btn btn-sm btn-ghost" onClick={() => setDeleteTarget(c)}><Trash2 size={12} /> Remove</button>
                    </>
                  )}
                </div>
                {!c.isBuiltin && (
                  <div className="row-wrap mt-8">
                    <span className="small dim">Assign to agent:</span>
                    <AgentAssignInline connection={c} onAssigned={() => void refreshConnections()} />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </CardGroup>

      <CardGroup
        title="Free & Local Models"
        subtitle="Use models running on this Mac without an account, or inspect OpenRouter's live $0-priced catalog. Paid usage and rate-limit conditions are always stated explicitly."
      >
        <div className="kb-set-row-block">
          <div className="row-wrap">
            <button className="btn btn-sm" disabled={busyKey === 'quick:ollama'} onClick={() => handleQuickLocal('ollama')} data-testid="quick-connect-ollama-btn">
              <Cpu size={13} /> Connect local Ollama (no account)
            </button>
            <button className="btn btn-sm" disabled={busyKey === 'quick:lm-studio'} onClick={() => handleQuickLocal('lm-studio')} data-testid="quick-connect-lmstudio-btn">
              <Cpu size={13} /> Connect local LM Studio (no account)
            </button>
            <button className="btn btn-sm" onClick={handleBrowseFree} data-testid="browse-openrouter-free-btn">
              <Search size={13} /> OpenRouter live $0 free models
            </button>
          </div>
          <p className="small muted mt-8">
            Local models run on your Mac hardware (RAM/GPU and model licenses apply). OpenRouter $0 models are real entries priced at $0 in OpenRouter's live catalog, but inference on OpenRouter requires an OpenRouter API key and free-tier rate limits apply.
          </p>
        </div>
      </CardGroup>

      <CardGroup
        title="Connect a Provider"
        subtitle="Every entry below uses official APIs, OAuth sign-in or ACP. Nothing here is a demo card or a placeholder."
      >
        <div className="kb-set-row-block">
          <div className="row-wrap kb-prov-filter-pills" data-testid="provider-group-filters">
            {(['all', 'platforms', 'api', 'local', 'custom'] as const).map((g) => (
              <button
                key={g}
                type="button"
                className={`btn btn-sm ${filterGroup === g ? 'btn-primary' : 'btn-ghost'}`}
                onClick={() => setFilterGroup(g)}
                data-testid={`provider-filter-${g}`}
              >
                {g === 'all' ? 'All' : groupLabel(g)}
              </button>
            ))}
          </div>
          <div className="kb-provider-catalog-grid mt-12" data-testid="provider-catalog-grid">
            {filteredCatalog.map((entry) => {
              const count = connections.filter((c) => !c.isBuiltin && c.providerId === entry.id).length;
              return (
                <div key={entry.id} className="kb-provider-catalog-card" data-testid={`catalog-card-${entry.id}`}>
                  <div className="row space-between">
                    <ProviderBrandIcon brandKey={entry.brandKey} size={36} />
                    {count > 0 && <Badge tone="ok">{count} connected</Badge>}
                  </div>
                  <div className="kb-provider-catalog-title mt-8">{entry.name}</div>
                  <div className="kb-provider-catalog-summary small muted">{entry.summary}</div>
                  <div className="kb-provider-catalog-actions mt-12">
                    <button className="btn btn-sm btn-primary" onClick={() => setSetupTarget({ providerId: entry.id })} data-testid={`connect-${entry.id}`}>
                      <Plug size={13} /> Connect
                    </button>
                    <button className="btn btn-sm btn-ghost" onClick={() => void api('openExternalUrl', { url: entry.officialDocsUrl })} title="Official documentation">
                      <ExternalLink size={12} /> Docs
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </CardGroup>

      {setupTarget && (
        <ProviderSetupModal
          target={setupTarget}
          catalogEntry={catalogById.get(setupTarget.providerId)}
          onClose={() => setSetupTarget(null)}
          onConnected={async (c) => {
            await refreshConnections();
            window.dispatchEvent(new CustomEvent('kb:providers-refresh'));
            showToast(`${c.label}: ${providerConnectionStateLabel(c.status)} — ${c.statusDetail}`);
          }}
        />
      )}

      {editing && (
        <EditConnectionModal
          connection={editing}
          catalogEntry={catalogById.get(editing.providerId)}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            await refreshConnections();
            setEditing(null);
            showToast('Connection updated and re-verified.');
          }}
        />
      )}

      {deleteTarget && (
        <ConfirmModal
          title={`Remove connection "${deleteTarget.label}"?`}
          body={<div>Any saved encrypted API key for this connection is removed from Keychain storage. Agents assigned to it will switch back to the built-in Kimi engine.</div>}
          confirmLabel="Remove connection"
          danger
          onCancel={() => setDeleteTarget(null)}
          onConfirm={() => {
            void runConnectionAction(`del:${deleteTarget.id}`, async () => {
              await api('providersDeleteConnection', { connectionId: deleteTarget.id, confirmed: true });
              setDeleteTarget(null);
              await refreshConnections();
              showToast('Connection removed.');
            });
          }}
        />
      )}

      {freeOpen && (
        <Modal
          title="OpenRouter Live $0 Models"
          onClose={() => setFreeOpen(false)}
          wide
          testId="openrouter-free-modal"
          footer={<button className="btn" onClick={() => setFreeOpen(false)}>Close</button>}
        >
          <div className="banner accent mb-8 small" dir="auto">{loadingFree ? 'Fetching live OpenRouter catalog…' : freeNote}</div>
          <div className="kb-free-models-list">
            {freeModels.slice(0, 120).map((m) => (
              <div key={m.id} className="kb-free-model-row">
                <div className="kb-prov-row-main">
                  <div className="mono small" dir="ltr">{m.id}</div>
                  <div className="small dim">{m.pricingNote || 'Listed at $0 on OpenRouter'}</div>
                </div>
                <button
                  className="btn btn-sm"
                  onClick={() => { setFreeOpen(false); setSetupTarget({ providerId: 'openrouter', initialModel: m.id }); }}
                  data-testid="use-free-openrouter-model"
                >
                  Use with OpenRouter key
                </button>
              </div>
            ))}
          </div>
        </Modal>
      )}
    </div>
  );
}

function AgentAssignInline({ connection, onAssigned }: { connection: ProviderConnectionPublic; onAssigned: () => void }): React.ReactElement {
  const { agents, showToast } = useApp();
  const [agentId, setAgentId] = useState('');
  return (
    <span className="row" style={{ gap: 6 }}>
      <select className="select select-sm" value={agentId} onChange={(e) => setAgentId(e.target.value)} data-testid={`assign-agent-select-${connection.id}`}>
        <option value="">Choose an agent…</option>
        {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
      </select>
      <button
        className="btn btn-xs"
        disabled={!agentId}
        data-testid={`assign-agent-btn-${connection.id}`}
        onClick={() => {
          void api('agentsSetEngineAssignment', { agentId, connectionId: connection.id }).then(() => {
            showToast('Agent engine updated. New turns use this connection.');
            onAssigned();
          }).catch((err) => showToast((err as Error).message));
        }}
      >
        Assign
      </button>
    </span>
  );
}

function ProviderSetupModal({
  target,
  catalogEntry,
  onClose,
  onConnected,
}: {
  target: SetupTarget;
  catalogEntry?: ProviderCatalogEntry;
  onClose: () => void;
  onConnected: (c: ProviderConnectionPublic) => Promise<void>;
}): React.ReactElement {
  const [entry, setEntry] = useState<ProviderCatalogEntry | undefined>(catalogEntry);
  useEffect(() => {
    if (!entry) {
      void api('providersCatalog').then((c) => {
        const found = (c as ProviderCatalogEntry[]).find((x) => x.id === target.providerId);
        if (found) setEntry(found);
      });
    }
  }, [entry, target.providerId]);

  const methods: ConnectionMethodOption[] = useMemo(() => entry?.methods.filter((m) => m.method !== 'builtin-kimi') || [], [entry]);
  const [method, setMethod] = useState<ConnectionMethodOption | null>(null);

  useEffect(() => {
    if (!methods.length) return;
    const wanted = target.initialMethod && methods.find((m) => m.method === target.initialMethod);
    setMethod(wanted || methods[0]);
  }, [methods, target.initialMethod]);

  const [label, setLabel] = useState('');
  const [baseUrl, setBaseUrl] = useState(target.initialBaseUrl ?? '');
  const [binaryPath, setBinaryPath] = useState(target.initialBinaryPath ?? '');
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [defaultModel, setDefaultModel] = useState(target.initialModel ?? '');
  const [customModelsText, setCustomModelsText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  useEffect(() => {
    if (!method) return;
    setBaseUrl(target.initialBaseUrl ?? method.defaultBaseUrl ?? '');
    if (method.transportKind === 'cli' || method.transportKind === 'acp') {
      setBinaryPath(target.initialBinaryPath ?? '');
    } else {
      setBinaryPath('');
    }
    setErrorText(null);
  }, [method, target.initialBaseUrl, target.initialBinaryPath]);

  if (!entry || !method) {
    return (
      <Modal title="Connect AI Provider" onClose={onClose} testId="provider-setup-modal" footer={<button className="btn" onClick={onClose}>Cancel</button>}>
        <div className="small muted">Loading provider setup…</div>
      </Modal>
    );
  }

  const showBaseUrl = method.transportKind === 'api' || method.transportKind === 'local';
  const showBinary = method.transportKind === 'cli' || method.transportKind === 'acp';
  const showApiKey = method.transportKind === 'api' || method.transportKind === 'local' || Boolean(method.envKeyName) || method.method === 'oauth-cli' || method.method === 'cli-session';
  const apiKeyRequired = method.requiresKey && !method.keyOptional;

  const submit = async () => {
    setSubmitting(true);
    setErrorText(null);
    try {
      const created = await api('providersCreateConnection', {
        providerId: entry.id,
        method: method.method,
        ...(label.trim() ? { label: label.trim() } : {}),
        ...(showBaseUrl && baseUrl.trim() ? { baseUrl: baseUrl.trim() } : {}),
        ...(showBinary && binaryPath.trim() ? { binaryPath: binaryPath.trim() } : {}),
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        ...(defaultModel.trim() ? { defaultModel: defaultModel.trim() } : {}),
        ...(customModelsText.trim() ? { customModelsText: customModelsText.trim() } : {}),
      }) as ProviderConnectionPublic;
      onClose();
      await onConnected(created);
    } catch (err) {
      setErrorText((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      title={`Connect ${entry.name}`}
      onClose={onClose}
      wide
      testId="provider-setup-modal"
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={submitting}>Cancel</button>
          <button className="btn btn-primary" onClick={() => void submit()} disabled={submitting} data-testid="submit-provider-setup-btn">
            {submitting ? 'Connecting & verifying…' : 'Connect & verify'}
          </button>
        </>
      }
    >
      {methods.length > 1 && (
        <div className="mb-12">
          <div className="kb-field-label">Connection method (official)</div>
          <div className="kb-setup-methods" role="radiogroup" aria-label="Connection method">
            {methods.map((m) => (
              <button
                key={m.method}
                type="button"
                role="radio"
                aria-checked={method.method === m.method}
                className={`kb-setup-method-card ${method.method === m.method ? 'active' : ''}`}
                onClick={() => setMethod(m)}
                data-testid={`setup-method-${m.method}`}
              >
                <div className="kb-prov-row-title"><b>{m.label}</b></div>
                <div className="small muted mt-4">{m.description}</div>
              </button>
            ))}
          </div>
        </div>
      )}

      {methods.length === 1 && (
        <div className="banner mb-12 small">
          <b>{method.label}</b> — {method.description}
        </div>
      )}

      {errorText && <div className="kb-prov-error-box" role="alert" data-testid="setup-error-box">{errorText}</div>}

      <div className="kb-setup-form">
        <label className="kb-field">
          <span className="kb-field-label">Connection name (optional)</span>
          <input className="input" value={label} onChange={(e) => setLabel(e.target.value)} placeholder={`${entry.name} account`} maxLength={120} data-testid="setup-label" />
        </label>

        {showBaseUrl && (
          <label className="kb-field">
            <span className="kb-field-label">Base URL</span>
            <input className="input mono" dir="ltr" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder={method.defaultBaseUrl || 'https://...'} data-testid="setup-base-url" />
          </label>
        )}

        {showBinary && (
          <label className="kb-field">
            <span className="kb-field-label">CLI binary path (optional override)</span>
            <input className="input mono" dir="ltr" value={binaryPath} onChange={(e) => setBinaryPath(e.target.value)} placeholder="Auto-detect official CLI from PATH" data-testid="setup-binary-path" />
          </label>
        )}

        {showApiKey && (
          <label className="kb-field">
            <span className="kb-field-label">
              API key {apiKeyRequired ? '(required)' : '(optional — uses existing authorized session if blank)'}
            </span>
            <div className="row" style={{ gap: 6 }}>
              <input
                className="input mono grow"
                dir="ltr"
                type={showKey ? 'text' : 'password'}
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder={apiKeyRequired ? 'Paste API key…' : 'Leave blank to use local session'}
                autoComplete="off"
                spellCheck={false}
                data-testid="setup-api-key"
              />
              <button type="button" className="btn btn-sm" onClick={() => setShowKey((v) => !v)} aria-label={showKey ? 'Hide API key' : 'Show API key'}>
                {showKey ? <EyeOff size={14} /> : <Eye size={14} />}
              </button>
            </div>
            <span className="small dim">Encrypted with macOS Keychain (Electron safeStorage). Never written to plain-text settings or logs.</span>
          </label>
        )}

        <label className="kb-field">
          <span className="kb-field-label">Default model ID (optional)</span>
          <input className="input mono" dir="ltr" value={defaultModel} onChange={(e) => setDefaultModel(e.target.value)} placeholder="Leave blank to pick from live model list after connect" data-testid="setup-default-model" />
        </label>

        {method.supportsCustomModels && (
          <label className="kb-field">
            <span className="kb-field-label">Custom model configuration (optional comma-separated model IDs)</span>
            <input className="input mono" dir="ltr" value={customModelsText} onChange={(e) => setCustomModelsText(e.target.value)} placeholder="model-id-1, model-id-2" data-testid="setup-custom-models" />
          </label>
        )}
      </div>

      {entry.officialLimitations.length > 0 && (
        <div className="kb-prov-notes mt-12">
          <div className="small" style={{ fontWeight: 600, marginBottom: 4 }}>Important notes, official limitations & costs</div>
          <ul className="small muted kb-prov-notes-list">
            {entry.officialLimitations.map((n, i) => <li key={i}>{n}</li>)}
            {method.transportKind === 'api' && method.method !== 'local-endpoint' && <li>API calls may incur per-token charges according to the provider's pricing plan; only verified $0 entries are labeled free.</li>}
          </ul>
        </div>
      )}
    </Modal>
  );
}

function EditConnectionModal({
  connection,
  catalogEntry,
  onClose,
  onSaved,
}: {
  connection: ProviderConnectionPublic;
  catalogEntry?: ProviderCatalogEntry;
  onClose: () => void;
  onSaved: () => Promise<void>;
}): React.ReactElement {
  const [label, setLabel] = useState(connection.label);
  const [baseUrl, setBaseUrl] = useState(connection.baseUrl || '');
  const [binaryPath, setBinaryPath] = useState(connection.binaryPath || '');
  const [apiKey, setApiKey] = useState(connection.hasSecret ? MCP_SECRET_MASK : '');
  const [showKey, setShowKey] = useState(false);
  const [defaultModel, setDefaultModel] = useState(connection.defaultModel || '');
  const [customModelsText, setCustomModelsText] = useState(connection.customModelsText || '');
  const [busy, setBusy] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const showBaseUrl = connection.transportKind === 'api' || connection.transportKind === 'local';
  const showBinary = connection.transportKind === 'cli' || connection.transportKind === 'acp';

  const save = async () => {
    setBusy(true);
    setErrorText(null);
    try {
      await api('providersUpdateConnection', {
        connectionId: connection.id,
        patch: {
          label: label.trim() || connection.label,
          ...(showBaseUrl ? { baseUrl: baseUrl.trim() } : {}),
          ...(showBinary && binaryPath.trim() ? { binaryPath: binaryPath.trim() } : {}),
          apiKey,
          defaultModel: defaultModel.trim() || null,
          customModelsText,
        },
      });
      await onSaved();
    } catch (err) {
      setErrorText((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  void catalogEntry;

  return (
    <Modal
      title={`Edit ${connection.label}`}
      onClose={onClose}
      testId="edit-connection-modal"
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn btn-primary" onClick={() => void save()} disabled={busy} data-testid="save-edit-connection-btn">{busy ? 'Saving…' : 'Save & test'}</button>
        </>
      }
    >
      {errorText && <div className="kb-prov-error-box" role="alert">{errorText}</div>}
      <div className="kb-setup-form">
        <label className="kb-field"><span className="kb-field-label">Name</span><input className="input" value={label} onChange={(e) => setLabel(e.target.value)} /></label>
        {showBaseUrl && <label className="kb-field"><span className="kb-field-label">Base URL</span><input className="input mono" dir="ltr" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} data-testid="edit-base-url" /></label>}
        {showBinary && <label className="kb-field"><span className="kb-field-label">Binary path</span><input className="input mono" dir="ltr" value={binaryPath} onChange={(e) => setBinaryPath(e.target.value)} data-testid="edit-binary-path" /></label>}
        {(connection.transportKind === 'api' || connection.transportKind === 'cli' || connection.transportKind === 'acp') && (
          <label className="kb-field">
            <span className="kb-field-label">API key {connection.hasSecret ? '(saved — leave unchanged to keep)' : '(optional)'}</span>
            <div className="row" style={{ gap: 6 }}>
              <input className="input mono grow" dir="ltr" type={showKey ? 'text' : 'password'} value={apiKey} onChange={(e) => setApiKey(e.target.value)} autoComplete="off" data-testid="edit-api-key" />
              <button type="button" className="btn btn-sm" onClick={() => setShowKey((v) => !v)}>{showKey ? <EyeOff size={14} /> : <Eye size={14} />}</button>
              {connection.hasSecret && <button type="button" className="btn btn-sm btn-ghost" onClick={() => setApiKey('')}>Clear</button>}
            </div>
            <span className="small dim">Saving a new value rotates and deletes the old Keychain-encrypted secret. Clearing revokes stored key.</span>
          </label>
        )}
        <label className="kb-field">
          <span className="kb-field-label">Default model</span>
          {connection.models.length > 0 && (
            <select className="select mb-4" value={defaultModel} onChange={(e) => setDefaultModel(e.target.value)} data-testid="edit-model-select">
              <option value="">Auto-select / connection default</option>
              {connection.models.map((m) => <option key={m.id} value={m.id}>{m.label || m.id}</option>)}
            </select>
          )}
          <input className="input mono" dir="ltr" value={defaultModel} onChange={(e) => setDefaultModel(e.target.value)} placeholder="Model ID" data-testid="edit-default-model" />
        </label>
        <label className="kb-field"><span className="kb-field-label">Custom model IDs</span><input className="input mono" dir="ltr" value={customModelsText} onChange={(e) => setCustomModelsText(e.target.value)} /></label>
      </div>
    </Modal>
  );
}

export function AgentEngineSelector({ bot }: { bot: Agent }): React.ReactElement {
  const { showToast, refreshProjectData, openSettings } = useApp();
  const [connections, setConnections] = useState<ProviderConnectionPublic[]>([]);
  const [connectionId, setConnectionId] = useState(DEFAULT_KIMI_CONNECTION_ID);
  const [model, setModel] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void api('providersListConnections').then((c) => setConnections(c as ProviderConnectionPublic[]));
    void api('agentsGetEngineAssignments', { projectId: bot.projectId }).then((list) => {
      const found = (list as Array<{ agentId: string; connectionId: string; model: string | null }>).find((x) => x.agentId === bot.id);
      setConnectionId(found?.connectionId || DEFAULT_KIMI_CONNECTION_ID);
      setModel(found?.model || '');
    });
  }, [bot.id, bot.projectId]);

  const activeConn = connections.find((c) => c.id === connectionId) || connections[0];

  const apply = async (nextConnId: string, nextModel: string) => {
    setBusy(true);
    try {
      await api('agentsSetEngineAssignment', { agentId: bot.id, connectionId: nextConnId, model: nextModel || null });
      setConnectionId(nextConnId);
      setModel(nextModel);
      await refreshProjectData().catch(() => undefined);
      const label = connections.find((c) => c.id === nextConnId)?.label || 'Kimi Code (Built-in ACP)';
      showToast(`Engine for ${bot.name}: ${label}. Next turn uses this engine.`);
    } catch (err) {
      showToast(`Could not switch engine: ${(err as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="kb-agent-engine-box mt-8" data-testid="agent-engine-selector">
      <div className="small muted mb-4">Engine / Provider:</div>
      <select
        className="select w-full"
        value={connectionId}
        disabled={busy}
        onChange={(e) => { const next = connections.find((c) => c.id === e.target.value); void apply(e.target.value, next?.defaultModel || ''); }}
        data-testid="agent-engine-select"
      >
        {connections.length === 0 && <option value={DEFAULT_KIMI_CONNECTION_ID}>Kimi Code (Built-in ACP)</option>}
        {connections.map((c) => (
          <option key={c.id} value={c.id}>{c.label} — {providerConnectionStateLabel(c.status)}</option>
        ))}
      </select>
      {activeConn && !activeConn.isBuiltin && (
        <div className="mt-8">
          <div className="small muted mb-4">Model for this agent:</div>
          {activeConn.models.length > 0 && (
            <select className="select w-full mb-4" value={model} onChange={(e) => void apply(connectionId, e.target.value)} data-testid="agent-engine-model-select">
              <option value="">Connection default ({activeConn.defaultModel || 'agent default'})</option>
              {activeConn.models.slice(0, 80).map((m) => <option key={m.id} value={m.id}>{m.label || m.id}{m.free === true ? ' ($0 free tier)' : ''}</option>)}
            </select>
          )}
          <input
            className="input mono w-full"
            dir="ltr"
            defaultValue={model}
            key={`${connectionId}:${model}`}
            onBlur={(e) => { const v = e.target.value.trim(); if (v !== model) void apply(connectionId, v); }}
            placeholder={activeConn.defaultModel || 'Enter model ID…'}
          />
        </div>
      )}
      <div className="small dim mt-4" dir="auto">
        {activeConn ? `${providerConnectionStateLabel(activeConn.status)} · ${activeConn.statusDetail}` : 'Kimi Code built-in engine'}
      </div>
      <div className="mt-8">
        <button className="kb-link-btn small" type="button" onClick={() => openSettings('providers')}>
          <CheckCircle2 size={11} /> Manage providers in Settings
        </button>
        {activeConn && activeConn.status === 'auth_required' && (
          <div className="small mt-4" style={{ color: 'var(--warn)' }}><AlertTriangle size={11} /> Authentication required before turns can run on this connection.</div>
        )}
      </div>
    </div>
  );
}
