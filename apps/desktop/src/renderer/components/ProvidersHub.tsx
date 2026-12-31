import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, Eye, EyeOff, Loader2, Plus, RefreshCw, Search, Server } from 'lucide-react';
import { type ConnectionMethodOption, type DetectedTool, type ProviderCatalogEntry, type ProviderConnectionPublic } from '@kimi-bot/protocol';
import { api } from '../api.js';
import { useApp } from '../store.js';
import { Modal } from './common.js';
import { ProviderIcon, ProviderStatusLabel, SegmentedControl } from './provider-ui.js';
import { ConnectProviderDialog } from './ConnectProviderDialog.js';
import { ManageProviderModal } from './ManageProviderModal.js';

export { AgentEngineSelector } from './AgentProviderSelector.js';

interface ConnectTarget {
  entry: ProviderCatalogEntry;
  optionId?: string;
  baseUrl?: string;
  binaryPath?: string;
}

function groupDetected(detected: DetectedTool[], catalog: ProviderCatalogEntry[]): Array<{
  providerId: string;
  entry?: ProviderCatalogEntry;
  tools: DetectedTool[];
  labels: string[];
}> {
  const out: Array<{ providerId: string; entry?: ProviderCatalogEntry; tools: DetectedTool[]; labels: string[] }> = [];
  const map = new Map<string, DetectedTool[]>();
  for (const t of detected) {
    if (!t.installed) continue;
    const arr = map.get(t.providerId) || [];
    arr.push(t);
    map.set(t.providerId, arr);
  }
  for (const [providerId, tools] of map.entries()) {
    const entry = catalog.find((c) => c.id === providerId);
    const labels: string[] = [];
    for (const t of tools) {
      const short = t.shortLabel || t.name.replace(/\s*(CLI|local server)$/i, '').trim();
      if (short && !labels.includes(short)) labels.push(short);
    }
    out.push({ providerId, entry, tools, labels });
  }
  out.sort((a, b) => (a.entry?.name || a.providerId).localeCompare(b.entry?.name || b.providerId));
  return out;
}

function findDetectedVersion(c: ProviderConnectionPublic, detected: DetectedTool[]): string | null {
  if (!c.binaryPath) return null;
  const match = detected.find((d) => d.path === c.binaryPath || (d.path && d.path.endsWith(`/${c.binaryPath!.split('/').pop()}`)));
  return match?.version || null;
}

export function UniversalProvidersPanel(): React.ReactElement {
  const { showToast } = useApp();
  const [connections, setConnections] = useState<ProviderConnectionPublic[]>([]);
  const [catalog, setCatalog] = useState<ProviderCatalogEntry[]>([]);
  const [detected, setDetected] = useState<DetectedTool[]>([]);
  const [scanning, setScanning] = useState(false);
  const [search, setSearch] = useState('');
  const [groupFilter, setGroupFilter] = useState<'all' | 'platforms' | 'api' | 'local'>('all');
  const [connectTarget, setConnectTarget] = useState<ConnectTarget | null>(null);
  const [manageId, setManageId] = useState<string | null>(null);
  const [addPickerOpen, setAddPickerOpen] = useState(false);
  const [addSearch, setAddSearch] = useState('');

  // Custom provider form
  const [cName, setCName] = useState('');
  const [cBaseUrl, setCBaseUrl] = useState('');
  const [cAuth, setCAuth] = useState<'key' | 'none'>('key');
  const [cKey, setCKey] = useState('');
  const [cShowKey, setCShowKey] = useState(false);
  const [cModel, setCModel] = useState('');
  const [cModelsText, setCModelsText] = useState('');
  const [cExecMode, setCExecMode] = useState<'agent' | 'chat-only'>('agent');
  const [cAdvOpen, setCAdvOpen] = useState(false);
  const [cBusy, setCBusy] = useState(false);
  const [cResult, setCResult] = useState<{ ok: boolean; text: string } | null>(null);
  const customDraftRef = useRef<string | null>(null);

  const refreshConnections = useCallback(async () => {
    const list = (await api('providersListConnections')) as ProviderConnectionPublic[];
    setConnections(list);
  }, []);

  const runScan = useCallback(async (quiet = false) => {
    setScanning(true);
    try {
      const res = (await api('providersScanLocal', { force: true })) as DetectedTool[];
      setDetected(res);
      if (!quiet) showToast('Finished scanning this Mac for AI apps, CLIs and local servers.');
    } catch (e) {
      showToast(`Scan failed: ${(e as Error).message}`);
    } finally {
      setScanning(false);
    }
  }, [showToast]);

  useEffect(() => {
    void api('providersCatalog').then((c) => setCatalog(c as ProviderCatalogEntry[])).catch(() => undefined);
    void refreshConnections().catch(() => undefined);
    void runScan(true);
    const onRefresh = () => { void refreshConnections().catch(() => undefined); };
    window.addEventListener('kb:providers-refresh', onRefresh);
    const unsub = window.kimiBot.onStream((ev) => {
      if (ev.kind === 'run_event') {
        const d = ev.data as { type?: string };
        if (d?.type === 'providers_changed') void refreshConnections().catch(() => undefined);
      }
    });
    return () => {
      window.removeEventListener('kb:providers-refresh', onRefresh);
      unsub();
    };
  }, [refreshConnections, runScan]);

  const entryById = useMemo(() => {
    const m = new Map<string, ProviderCatalogEntry>();
    for (const e of catalog) m.set(e.id, e);
    return m;
  }, [catalog]);

  const detectedGroups = useMemo(() => groupDetected(detected, catalog), [detected, catalog]);

  const connectedSorted = useMemo(() => {
    const rank = (c: ProviderConnectionPublic) => (c.status === 'ready' || c.status === 'connected' ? 0 : 1);
    return [...connections].sort((a, b) => rank(a) - rank(b));
  }, [connections]);

  const exploreItems = useMemo(() => {
    return catalog
      .filter((e) => e.id !== 'custom')
      .filter((e) => {
        if (groupFilter === 'platforms') return e.group === 'platforms';
        if (groupFilter === 'api') return e.group === 'api';
        if (groupFilter === 'local') return e.group === 'local';
        return true;
      })
      .filter((e) => !search.trim() || `${e.name} ${e.shortDescription} ${e.summary}`.toLowerCase().includes(search.trim().toLowerCase()));
  }, [catalog, groupFilter, search]);

  const openDetected = (pid: string) => {
    const g = detectedGroups.find((x) => x.providerId === pid);
    const entry = entryById.get(pid);
    if (!entry || !g) return;
    const readyConn = connections.find((c) => c.providerId === pid && ['ready', 'connected'].includes(c.status));
    if (readyConn) {
      setManageId(readyConn.id);
      return;
    }
    const builtinConn = pid === 'moonshot' ? connections.find((c) => c.isBuiltin) : undefined;
    if (builtinConn) {
      setManageId(builtinConn.id);
      return;
    }
    const preferredOptId = g.tools.flatMap((t) => t.suggestedOptionIds || [])[0];
    const localTool = g.tools.find((t) => t.kind === 'local-server');
    const cliTool = g.tools.find((t) => t.kind === 'cli');
    const opt: ConnectionMethodOption | undefined = entry.methods.find((m) => m.id === preferredOptId);
    setConnectTarget({
      entry,
      optionId: opt?.id,
      baseUrl: localTool?.path || undefined,
      binaryPath: cliTool && opt && (opt.transportKind === 'cli' || opt.transportKind === 'acp') ? (cliTool.path || undefined) : undefined,
    });
  };

  const saveCustom = async (closeAfter: boolean): Promise<ProviderConnectionPublic> => {
    setCBusy(true);
    setCResult(null);
    try {
      const payload = {
        providerId: 'custom',
        methodOptionId: 'custom-openai-endpoint',
        label: cName.trim() || 'Custom provider',
        baseUrl: cBaseUrl.trim(),
        apiKey: cAuth === 'key' ? (cKey.trim() || undefined) : '',
        defaultModel: cModel.trim() || undefined,
        customModelsText: cModelsText.trim() || undefined,
        executionMode: cExecMode,
        accountLabel: cAuth === 'key' ? 'Custom API key' : 'Custom endpoint',
      };
      let conn: ProviderConnectionPublic;
      if (customDraftRef.current) {
        const { providerId: _p, methodOptionId: _mo, ...patch } = payload;
        void _p; void _mo;
        const cleanPatch: Record<string, unknown> = { ...patch };
        if (cleanPatch.apiKey === undefined) delete cleanPatch.apiKey;
        conn = (await api('providersUpdateConnection', { connectionId: customDraftRef.current, patch: cleanPatch })) as ProviderConnectionPublic;
      } else {
        conn = (await api('providersCreateConnection', payload)) as ProviderConnectionPublic;
        customDraftRef.current = conn.id;
      }
      await refreshConnections();
      const ok = conn.status === 'ready' || conn.status === 'connected';
      setCResult({ ok, text: `${conn.status === 'ready' || conn.status === 'connected' ? 'Connection verified' : 'Connection needs attention'}: ${conn.statusDetail}` });
      if (ok) {
        customDraftRef.current = null;
        setCName(''); setCBaseUrl(''); setCKey(''); setCModel(''); setCModelsText('');
        setCResult({ ok: true, text: `Connection verified: ${conn.label} is now in Connected providers above.` });
        showToast(`${conn.label} added to Connected providers.`);
      } else if (closeAfter) {
        setCResult({ ok: false, text: `Connection is not ready yet: ${conn.statusDetail}` });
      }
      return conn;
    } catch (e) {
      setCResult({ ok: false, text: (e as Error).message });
      throw e;
    } finally {
      setCBusy(false);
    }
  };

  const discardCustomDraft = () => {
    if (customDraftRef.current) {
      void api('providersDeleteConnection', { connectionId: customDraftRef.current, confirmed: true }).then(() => refreshConnections()).catch(() => undefined);
      customDraftRef.current = null;
    }
    setCResult(null);
  };

  const manageConn = manageId ? (connections.find((c) => c.id === manageId) || null) : null;

  return (
    <div data-testid="section-providers" className="prov-page">
      <div className="settings-section-head prov-page-head">
        <div className="col">
          <h2 className="settings-section-title">Providers</h2>
          <p className="settings-section-sub" style={{ margin: 0 }}>Connect your AI accounts and local engines.</p>
        </div>
        <button type="button" className="btn btn-primary btn-sm" onClick={() => { setAddSearch(''); setAddPickerOpen(true); }} data-testid="add-provider-btn">
          <Plus size={14} /> Add provider
        </button>
      </div>

      <section className="prov-section" data-testid="providers-connected-section">
        <div className="prov-section-head">
          <h3>Connected</h3>
        </div>
        <div className="prov-panel">
          {connectedSorted.map((c) => {
            const entry = entryById.get(c.providerId);
            const title = c.isBuiltin ? 'Kimi Code' : (entry?.name || c.label);
            return (
              <button type="button" key={c.id} className="prov-list-row" onClick={() => setManageId(c.id)} data-testid={`connected-provider-${c.id}`}>
                <ProviderIcon brandKey={c.isBuiltin ? 'kimi' : (entry?.brandKey || c.providerId)} size={32} />
                <span className="fill col prov-row-text">
                  <b className="ellipsis">{title}</b>
                  <small className="ellipsis">{c.accountLabel}</small>
                </span>
                <span className="prov-row-status"><ProviderStatusLabel status={c.status} /></span>
                <span className="prov-manage-hint">Manage <ChevronRight size={13} /></span>
              </button>
            );
          })}
          {connectedSorted.length === 0 && <div className="prov-empty-row">No providers connected yet.</div>}
        </div>
      </section>

      <section className="prov-section" data-testid="providers-detected-section">
        <div className="prov-section-head">
          <h3>Detected on your Mac</h3>
          <button type="button" className="prov-link-btn" disabled={scanning} onClick={() => void runScan(false)} data-testid="providers-scan-again-btn">
            <RefreshCw size={12} className={scanning ? 'spin' : ''} /> Scan again
          </button>
        </div>
        <div className="prov-panel">
          {detectedGroups.length === 0 ? (
            <div className="prov-empty-row">{scanning ? 'Scanning installed apps, CLIs and local servers…' : 'No additional AI apps or local servers were detected on this Mac.'}</div>
          ) : detectedGroups.map((g) => {
            const entry = g.entry;
            const brandKey = entry?.brandKey || g.providerId;
            const title = entry?.name || g.providerId;
            const connected = connections.some((c) => c.providerId === g.providerId && ['ready', 'connected'].includes(c.status));
            const builtinForGroup = g.providerId === 'moonshot' ? connections.find((c) => c.isBuiltin) : undefined;
            const authReq = g.tools.some((t) => t.status === 'auth_required') || (builtinForGroup ? !['ready', 'connected'].includes(builtinForGroup.status) : false);
            const btnLabel = connected ? 'Manage' : authReq ? 'Configure' : 'Connect';
            return (
              <div key={g.providerId} className="prov-list-row" data-testid={`detected-group-${g.providerId}`}>
                <ProviderIcon brandKey={brandKey} size={32} />
                <span className="fill col prov-row-text">
                  <b className="ellipsis">{title}</b>
                  <small className="ellipsis">{g.labels.join(' · ')}</small>
                </span>
                <button type="button" className="btn btn-sm prov-row-btn" onClick={() => openDetected(g.providerId)} data-testid={`detected-action-${g.providerId}`}>
                  {btnLabel}
                </button>
              </div>
            );
          })}
        </div>
      </section>

      <section className="prov-section" data-testid="providers-explore-section">
        <div className="prov-section-head">
          <h3>Explore providers</h3>
        </div>
        <div className="prov-explore-toolbar">
          <div className="prov-search-box grow" dir="ltr">
            <Search size={14} />
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search providers…" data-testid="explore-provider-search" />
          </div>
          <SegmentedControl
            options={[
              { value: 'all', label: 'All' },
              { value: 'platforms', label: 'Accounts & agents' },
              { value: 'api', label: 'API' },
              { value: 'local', label: 'Local' },
            ]}
            value={groupFilter}
            onChange={(v) => setGroupFilter(v as 'all' | 'platforms' | 'api' | 'local')}
            testId="explore-filter-seg"
          />
        </div>
        {exploreItems.length === 0 ? (
          <div className="prov-panel prov-empty-row">No providers match your search.</div>
        ) : (
          <div className="prov-explore-grid">
            {exploreItems.map((entry) => {
              const isConnected = connections.some((c) => c.providerId === entry.id && ['ready', 'connected'].includes(c.status));
              return (
                <button
                  type="button"
                  key={entry.id}
                  className="prov-explore-card"
                  onClick={() => setConnectTarget({ entry })}
                  data-testid={`explore-provider-${entry.id}`}
                >
                  <ProviderIcon brandKey={entry.brandKey} size={32} />
                  <span className="fill col prov-row-text">
                    <b className="ellipsis">{entry.name}</b>
                    <small>{entry.shortDescription}</small>
                  </span>
                  <span className="prov-explore-action">{isConnected ? <CheckMark /> : <ChevronRight size={15} className="prov-chevron" />}</span>
                </button>
              );
            })}
          </div>
        )}
      </section>

      <section className="prov-section" data-testid="providers-custom-section">
        <div className="prov-section-head">
          <h3>Custom provider</h3>
        </div>
        <div className="prov-panel prov-custom-body">
          <div className="prov-custom-grid-main">
            <label className="prov-field">
              <span className="prov-label">Display Name</span>
              <input className="input" value={cName} onChange={(e) => setCName(e.target.value)} placeholder="Self-hosted server" data-testid="custom-display-name" />
            </label>
            <label className="prov-field">
              <span className="prov-label">Base URL</span>
              <input className="input mono" dir="ltr" value={cBaseUrl} onChange={(e) => setCBaseUrl(e.target.value)} placeholder="http://127.0.0.1:8000/v1" data-testid="custom-base-url" />
            </label>
          </div>
          <div className="prov-custom-row-2">
            <div className="prov-field">
              <span className="prov-label">Authentication</span>
              <SegmentedControl
                options={[{ value: 'key', label: 'API key' }, { value: 'none', label: 'None' }]}
                value={cAuth}
                onChange={setCAuth}
                testId="custom-auth-seg"
              />
            </div>
            <label className="prov-field">
              <span className="prov-label">Model</span>
              <input className="input mono" dir="ltr" value={cModel} onChange={(e) => setCModel(e.target.value)} placeholder="Model ID on this server" data-testid="custom-model" />
            </label>
          </div>
          {cAuth === 'key' && (
            <label className="prov-field">
              <span className="prov-label">API key</span>
              <div className="prov-key-wrap">
                <input className="input mono grow" dir="ltr" type={cShowKey ? 'text' : 'password'} value={cKey} onChange={(e) => setCKey(e.target.value)} placeholder="Paste API key (leave blank for unauthenticated local server)" autoComplete="off" data-testid="custom-api-key" />
                <button type="button" className="prov-eye-btn" onClick={() => setCShowKey((v) => !v)} aria-label={cShowKey ? 'Hide key' : 'Show key'}>{cShowKey ? <EyeOff size={15} /> : <Eye size={15} />}</button>
              </div>
            </label>
          )}
          <button type="button" className="prov-adv-toggle" onClick={() => setCAdvOpen((v) => !v)} aria-expanded={cAdvOpen} data-testid="custom-advanced-toggle">
            <ChevronRight size={13} style={{ transform: cAdvOpen ? 'rotate(90deg)' : 'none' }} />
            Advanced settings
          </button>
          {cAdvOpen && (
            <div className="prov-adv-body">
              <label className="prov-field">
                <span className="prov-label">Additional model IDs (comma separated)</span>
                <input className="input mono" dir="ltr" value={cModelsText} onChange={(e) => setCModelsText(e.target.value)} placeholder="model-a, model-b" data-testid="custom-models-text" />
              </label>
              <div className="prov-field">
                <span className="prov-label">Execution mode</span>
                <SegmentedControl
                  options={[{ value: 'agent', label: 'Agent (tools)' }, { value: 'chat-only', label: 'Chat only' }]}
                  value={cExecMode}
                  onChange={setCExecMode}
                  testId="custom-exec-mode-seg"
                />
              </div>
            </div>
          )}
          {cResult && (
            <div className={`prov-inline-banner ${cResult.ok ? 'ok' : 'err'}`} role="status" data-testid="custom-test-result">
              <span className="grow">{cResult.text}</span>
              {!cResult.ok && <button type="button" className="prov-link-btn" onClick={discardCustomDraft}>Discard draft</button>}
            </div>
          )}
          <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
            <button
              type="button"
              className="btn btn-sm"
              disabled={cBusy || !cBaseUrl.trim()}
              onClick={() => void saveCustom(false).catch(() => undefined)}
              data-testid="custom-test-btn"
            >
              {cBusy ? <Loader2 size={13} className="spin" /> : <Server size={13} />} Test Connection
            </button>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={cBusy || !cBaseUrl.trim()}
              onClick={() => void saveCustom(true).then(() => showToast('Custom provider is ready to assign to agents.')).catch(() => undefined)}
              data-testid="custom-save-btn"
            >
              Add provider
            </button>
          </div>
        </div>
      </section>

      {connectTarget && (
        <ConnectProviderDialog
          entry={connectTarget.entry}
          initialOptionId={connectTarget.optionId}
          initialBaseUrl={connectTarget.baseUrl}
          initialBinaryPath={connectTarget.binaryPath}
          onClose={() => setConnectTarget(null)}
          onConnected={async () => {
            await refreshConnections();
            void runScan(true);
          }}
        />
      )}

      {manageConn && (
        <ManageProviderModal
          initialConnection={manageConn}
          entry={entryById.get(manageConn.providerId)}
          detectedVersion={findDetectedVersion(manageConn, detected)}
          allConnections={connections}
          onClose={() => setManageId(null)}
          onChanged={refreshConnections}
          onAddAnother={(pid) => {
            setManageId(null);
            const e = entryById.get(pid);
            if (e) setConnectTarget({ entry: e });
          }}
        />
      )}

      {addPickerOpen && (
        <Modal
          title="Add provider"
          onClose={() => setAddPickerOpen(false)}
          testId="add-provider-picker-modal"
          footer={
            <button type="button" className="btn btn-sm" onClick={() => { setAddPickerOpen(false); document.querySelector<HTMLInputElement>('[data-testid="custom-base-url"]')?.focus(); }} data-testid="add-picker-custom-btn">
              Set up a custom OpenAI-compatible server
            </button>
          }
        >
          <p className="prov-subtle-desc">Choose a provider to connect an account, API key or local engine.</p>
          <div className="prov-search-box" dir="ltr">
            <Search size={14} />
            <input autoFocus value={addSearch} onChange={(e) => setAddSearch(e.target.value)} placeholder="Search providers…" data-testid="add-provider-search" />
          </div>
          <div className="col mt-8" style={{ gap: 4 }} data-testid="add-provider-options">
            {catalog
              .filter((e) => !addSearch.trim() || `${e.name} ${e.shortDescription}`.toLowerCase().includes(addSearch.toLowerCase()))
              .map((e) => (
                <button
                  key={e.id}
                  type="button"
                  className="prov-pick-row"
                  onClick={() => {
                    setAddPickerOpen(false);
                    setConnectTarget({ entry: e });
                  }}
                  data-testid={`add-provider-pick-${e.id}`}
                >
                  <ProviderIcon brandKey={e.brandKey} size={30} />
                  <span className="fill col">
                    <b>{e.name}</b>
                    <small>{e.shortDescription}</small>
                  </span>
                  <ChevronRight size={14} className="prov-chevron" />
                </button>
              ))}
          </div>
        </Modal>
      )}
    </div>
  );
}

function CheckMark(): React.ReactElement {
  return <span className="small green" style={{ fontSize: 12 }}>Connected</span>;
}
