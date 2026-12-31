import React, { useCallback, useEffect, useState } from 'react';
import { Check, ChevronRight, Cpu, Folder, Loader2, Plus, RefreshCw, Search, Settings2, ShieldCheck, Sparkles } from 'lucide-react';
import { DEFAULT_KIMI_CONNECTION_ID, agentSupportLevelLabel, type Agent, type AgentEngineAssignment, type ContextMode, type ProviderCatalogEntry, type ProviderConnectionPublic } from '@kimi-bot/protocol';
import { api } from '../api.js';
import { useApp } from '../store.js';
import { Modal } from './common.js';
import { ProviderIcon, ProviderStatusLabel } from './provider-ui.js';
import { ConnectProviderDialog } from './ConnectProviderDialog.js';

export function ContextSwitchModal({
  botName,
  fromConn,
  toConn,
  onConfirm,
  onCancel,
}: {
  botName: string;
  fromConn: string;
  toConn: string;
  onConfirm: (mode: ContextMode) => Promise<void>;
  onCancel: () => void;
}): React.ReactElement {
  const [mode, setMode] = useState<ContextMode>('fresh');
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      title={`Switch provider for ${botName}?`}
      onClose={() => { if (!busy) onCancel(); }}
      testId="provider-switch-confirm-modal"
      footer={
        <>
          <button className="btn" disabled={busy} onClick={onCancel}>Cancel</button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            data-testid="confirm-provider-switch-btn"
            onClick={async () => {
              setBusy(true);
              try { await onConfirm(mode); onCancel(); } catch { /* caller toasts */ } finally { setBusy(false); }
            }}
          >
            {busy && <Loader2 size={14} className="spin" />} Switch provider
          </button>
        </>
      }
    >
      <div className="prov-switch-fromto">
        <div className="row space-between small"><span className="muted">Current</span><b>{fromConn}</b></div>
        <div className="row space-between small mt-4"><span className="muted">New</span><b>{toConn}</b></div>
      </div>
      <p className="prov-subtle-desc">
        Previous session IDs are never reused on the new provider. Any active turn for this agent is stopped safely before switching, and its local chat history is kept.
      </p>
      <div className="col" style={{ gap: 8 }} role="radiogroup" aria-label="Context transfer choice">
        <button
          type="button"
          role="radio"
          aria-checked={mode === 'fresh'}
          className={`prov-method-option ${mode === 'fresh' ? 'selected' : ''}`}
          onClick={() => setMode('fresh')}
          data-testid="context-mode-fresh"
        >
          <span className="fill col">
            <b>Start fresh (recommended)</b>
            <small>Only new messages are sent to {toConn}. Prior chat history and memory are not sent.</small>
          </span>
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={mode === 'with-history'}
          className={`prov-method-option ${mode === 'with-history' ? 'selected' : ''}`}
          onClick={() => setMode('with-history')}
          data-testid="context-mode-history"
        >
          <span className="fill col">
            <b>Include conversation history</b>
            <small>Send prior messages from this chat and relevant saved memory to {toConn}. Content will leave this Mac to that provider.</small>
          </span>
        </button>
      </div>
      <div className="prov-note-xs mt-8" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <ShieldCheck size={13} /> Kimia never sends your files, memory or history to a new provider without this confirmation.
      </div>
    </Modal>
  );
}

export function AgentEngineSelector({ bot }: { bot: Agent }): React.ReactElement {
  const { showToast, refreshProjectData, openSettings, project } = useApp();
  const [connections, setConnections] = useState<ProviderConnectionPublic[]>([]);
  const [catalog, setCatalog] = useState<ProviderCatalogEntry[]>([]);
  const [assignment, setAssignment] = useState<AgentEngineAssignment | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerSearch, setPickerSearch] = useState('');
  const [addCatalogView, setAddCatalogView] = useState(false);
  const [modelSheetOpen, setModelSheetOpen] = useState(false);
  const [modelSearch, setModelSearch] = useState('');
  const [customModel, setCustomModel] = useState('');
  const [pendingSwitch, setPendingSwitch] = useState<{ connectionId: string; model: string | null } | null>(null);
  const [connectEntry, setConnectEntry] = useState<{ entry: ProviderCatalogEntry; optionId?: string } | null>(null);
  const [refreshingModels, setRefreshingModels] = useState(false);

  const loadAll = useCallback(async () => {
    const [conns, list, cat] = await Promise.all([
      api('providersListConnections') as Promise<ProviderConnectionPublic[]>,
      api('agentsGetEngineAssignments', { projectId: bot.projectId }) as Promise<AgentEngineAssignment[]>,
      api('providersCatalog') as Promise<ProviderCatalogEntry[]>,
    ]);
    setConnections(conns);
    setCatalog(cat);
    const found = list.find((x) => x.agentId === bot.id);
    setAssignment(found || { agentId: bot.id, connectionId: DEFAULT_KIMI_CONNECTION_ID, model: null, contextMode: 'fresh', contextApprovedForConnectionId: DEFAULT_KIMI_CONNECTION_ID, contextSinceIso: null, contextGeneration: 0 });
  }, [bot.id, bot.projectId]);

  useEffect(() => {
    void loadAll().catch(() => undefined);
    const onRefresh = () => { void loadAll().catch(() => undefined); };
    window.addEventListener('kb:providers-refresh', onRefresh);
    return () => window.removeEventListener('kb:providers-refresh', onRefresh);
  }, [loadAll]);

  const activeConnId = assignment?.connectionId || DEFAULT_KIMI_CONNECTION_ID;
  const activeConn = connections.find((c) => c.id === activeConnId) || connections.find((c) => c.isBuiltin);
  const entryFor = (c?: ProviderConnectionPublic | null) => c ? catalog.find((e) => e.id === c.providerId) : undefined;
  const activeEntry = entryFor(activeConn);
  const activeBrand = activeConn?.isBuiltin ? 'kimi' : (activeEntry?.brandKey || activeConn?.providerId || 'moonshot');
  const activeTitle = activeConn?.isBuiltin ? 'Kimi Code' : (activeEntry?.name || activeConn?.label || 'Kimi Code');
  const activeSub = activeConn
    ? `${activeConn.accountLabel} · ${activeConn.engineLabel}`
    : 'Built-in Kimi Code ACP';

  const commitSwitch = async (connectionId: string, model: string | null, contextMode: ContextMode) => {
    try {
      const next = await api('agentsSetEngineAssignment', {
        agentId: bot.id,
        connectionId,
        model,
        contextConfirmed: true,
        contextMode,
      }) as AgentEngineAssignment;
      setAssignment(next);
      await refreshProjectData().catch(() => undefined);
      const target = connections.find((c) => c.id === connectionId);
      showToast(`${bot.name} now uses ${target?.isBuiltin ? 'Kimi Code' : (entryFor(target)?.name || target?.label || 'selected connection')}.`);
    } catch (err) {
      showToast(`Could not switch provider: ${(err as Error).message}`);
      throw err;
    }
  };

  const requestConnection = (conn: ProviderConnectionPublic) => {
    if (conn.id === activeConnId) return;
    const defaultModel = conn.capabilities.modelSelection === 'engine-managed'
      ? null
      : (conn.defaultModel || conn.models[0]?.id || null);
    setPickerOpen(false);
    setPendingSwitch({ connectionId: conn.id, model: defaultModel });
  };

  const chooseModel = async (m: string | null) => {
    if (!activeConn) return;
    try {
      const next = await api('agentsSetEngineAssignment', {
        agentId: bot.id,
        connectionId: activeConn.id,
        model: m,
        contextConfirmed: true,
        contextMode: assignment?.contextMode || 'fresh',
      }) as AgentEngineAssignment;
      setAssignment(next);
      setModelSheetOpen(false);
      await refreshProjectData().catch(() => undefined);
    } catch (err) {
      showToast((err as Error).message);
    }
  };

  const modelLabel = activeConn?.capabilities.modelSelection === 'engine-managed'
    ? `Managed by ${activeConn.engineLabel}`
    : (assignment?.model || activeConn?.defaultModel || (activeConn?.models[0] ? 'Connection default' : 'Default model'));

  const visiblePickerConns = connections
    .filter((c) => ['ready', 'connected'].includes(c.status) || c.id === activeConnId || c.status === 'auth_required')
    .filter((c) => {
      if (!pickerSearch.trim()) return true;
      const q = pickerSearch.toLowerCase();
      return `${c.label} ${c.accountLabel} ${c.engineLabel} ${entryFor(c)?.name || ''}`.toLowerCase().includes(q);
    });

  return (
    <div className="prov-agent-selector" data-testid="agent-engine-selector">
      <button type="button" className="prov-sel-row" onClick={() => { setAddCatalogView(false); setPickerSearch(''); setPickerOpen(true); }} data-testid="agent-provider-row">
        <ProviderIcon brandKey={activeBrand} size={32} />
        <span className="fill col">
          <b className="ellipsis">{activeTitle}</b>
          <small className="ellipsis">{activeSub}</small>
        </span>
        <ChevronRight size={15} className="prov-chevron" />
      </button>

      {activeConn && activeConn.capabilities.modelSelection !== 'engine-managed' ? (
        <button type="button" className="prov-sel-row" onClick={() => { setCustomModel(assignment?.model || ''); setModelSearch(''); setModelSheetOpen(true); }} data-testid="agent-model-row">
          <span className="prov-sel-lead"><Cpu size={16} /></span>
          <span className="fill col">
            <b className="ellipsis" dir="auto">{modelLabel}</b>
            <small>{agentSupportLevelLabel(activeConn.capabilities.agentLevel)}</small>
          </span>
          <ChevronRight size={15} className="prov-chevron" />
        </button>
      ) : (
        <div className="prov-sel-row static" data-testid="agent-model-managed">
          <span className="prov-sel-lead"><Cpu size={16} /></span>
          <span className="fill col">
            <b className="ellipsis">{modelLabel}</b>
            <small>Model is chosen by this agent engine</small>
          </span>
        </div>
      )}

      {project && (
        <div className="prov-sel-row static" data-testid="agent-workspace-row">
          <span className="prov-sel-lead"><Folder size={16} /></span>
          <span className="fill col">
            <b className="ellipsis">Workspace · {project.name}</b>
            <small className="ellipsis mono" dir="ltr">{project.repos[0]?.canonicalPath || 'Project folder'}</small>
          </span>
        </div>
      )}

      {pickerOpen && (
        <Modal
          title={addCatalogView ? 'Add another provider' : 'Choose provider'}
          onClose={() => { setConnectEntry(null); setPickerOpen(false); }}
          testId="agent-provider-picker"
          footer={
            <>
              <button type="button" className="btn btn-sm" onClick={() => { setAddCatalogView((v) => !v); setPickerSearch(''); }} data-testid="agent-picker-add-another">
                <Plus size={13} /> {addCatalogView ? 'Back to connected' : 'Add another provider'}
              </button>
              <span className="grow" />
              <button type="button" className="btn btn-sm" onClick={() => { setPickerOpen(false); openSettings('providers'); }} data-testid="agent-picker-manage-providers">
                <Settings2 size={13} /> Manage providers
              </button>
            </>
          }
        >
          <div className="prov-search-box" dir="ltr">
            <Search size={14} />
            <input autoFocus value={pickerSearch} onChange={(e) => setPickerSearch(e.target.value)} placeholder={addCatalogView ? 'Search providers to connect…' : 'Search connected accounts…'} data-testid="agent-provider-search" />
          </div>

          {addCatalogView ? (
            <div className="col mt-8" style={{ gap: 4 }} data-testid="agent-picker-catalog">
              {catalog
                .filter((e) => !pickerSearch.trim() || `${e.name} ${e.shortDescription}`.toLowerCase().includes(pickerSearch.toLowerCase()))
                .map((e) => (
                  <button key={e.id} type="button" className="prov-pick-row" onClick={() => setConnectEntry({ entry: e })} data-testid={`agent-picker-catalog-${e.id}`}>
                    <ProviderIcon brandKey={e.brandKey} size={30} />
                    <span className="fill col">
                      <b>{e.name}</b>
                      <small>{e.shortDescription}</small>
                    </span>
                    <ChevronRight size={14} className="prov-chevron" />
                  </button>
                ))}
            </div>
          ) : (
            <div className="col mt-8" style={{ gap: 4 }} data-testid="agent-provider-options">
              {visiblePickerConns.map((c) => {
                const selected = c.id === activeConnId;
                const cEntry = entryFor(c);
                return (
                  <button
                    key={c.id}
                    type="button"
                    className={`prov-pick-row ${selected ? 'selected' : ''}`}
                    onClick={() => requestConnection(c)}
                    data-testid={`agent-provider-option-${c.id}`}
                  >
                    <ProviderIcon brandKey={c.isBuiltin ? 'kimi' : (cEntry?.brandKey || c.providerId)} size={32} />
                    <span className="fill col">
                      <b>{c.isBuiltin ? 'Kimi Code' : (cEntry?.name || c.label)}</b>
                      <small>{c.accountLabel} · {c.engineLabel}</small>
                    </span>
                    {selected ? <Check size={16} /> : <ProviderStatusLabel status={c.status} />}
                  </button>
                );
              })}
              {visiblePickerConns.length === 0 && (
                <p className="small muted" style={{ padding: 12, textAlign: 'center' }}>No connected accounts match. Use &quot;Add another provider&quot; to connect one.</p>
              )}
            </div>
          )}
        </Modal>
      )}

      {modelSheetOpen && activeConn && (
        <Modal
          title={`Model · ${activeTitle}`}
          onClose={() => setModelSheetOpen(false)}
          testId="agent-model-picker-modal"
          footer={
            <>
              <button type="button" className="btn btn-sm" disabled={refreshingModels} onClick={async () => {
                setRefreshingModels(true);
                try {
                  await api('providersFetchModels', { connectionId: activeConn.id });
                  await loadAll();
                } catch (e) { showToast((e as Error).message); } finally { setRefreshingModels(false); }
              }} data-testid="agent-model-refresh-btn">
                <RefreshCw size={13} className={refreshingModels ? 'spin' : ''} /> Refresh models
              </button>
              <span className="grow" />
              <button type="button" className="btn btn-sm" onClick={() => setModelSheetOpen(false)}>Close</button>
            </>
          }
        >
          {activeConn.models.length > 6 && (
            <div className="prov-search-box" dir="ltr">
              <Search size={14} />
              <input autoFocus value={modelSearch} onChange={(e) => setModelSearch(e.target.value)} placeholder="Search models…" data-testid="agent-model-search" />
            </div>
          )}
          <div className="col mt-8" style={{ gap: 4 }} data-testid="agent-model-options">
            <button type="button" className={`prov-pick-row ${!assignment?.model ? 'selected' : ''}`} onClick={() => void chooseModel(null)} data-testid="agent-model-option-default">
              <span className="prov-sel-lead"><Sparkles size={14} /></span>
              <span className="fill col">
                <b>Connection default</b>
                {activeConn.defaultModel && <small dir="ltr">{activeConn.defaultModel}</small>}
              </span>
              {!assignment?.model && <Check size={16} />}
            </button>
            {activeConn.models
              .filter((m) => !modelSearch.trim() || `${m.label || ''} ${m.id}`.toLowerCase().includes(modelSearch.toLowerCase()))
              .slice(0, 200)
              .map((m) => {
                const val = assignment?.model || '';
                const sel = val === m.id;
                return (
                  <button key={m.id} type="button" className={`prov-pick-row ${sel ? 'selected' : ''}`} onClick={() => void chooseModel(m.id)} data-testid={`agent-model-option-${m.id}`}>
                    <span className="prov-sel-lead"><Sparkles size={14} /></span>
                    <span className="fill col">
                      <b dir="ltr">{m.label || m.id}</b>
                      {m.id !== (m.label || '') && <small dir="ltr">{m.id}{m.free === true ? ' · $0 catalog price' : ''}</small>}
                    </span>
                    {sel && <Check size={16} />}
                  </button>
                );
              })}
          </div>
          {activeConn.capabilities.modelSelection === 'freeform' && (
            <div className="row mt-12" style={{ gap: 8 }}>
              <input className="input mono grow" dir="ltr" value={customModel} onChange={(e) => setCustomModel(e.target.value)} placeholder="Custom model ID…" data-testid="agent-custom-model-input" />
              <button type="button" className="btn btn-primary btn-sm" disabled={!customModel.trim()} onClick={() => void chooseModel(customModel.trim())} data-testid="agent-custom-model-apply">Use model</button>
            </div>
          )}
        </Modal>
      )}

      {pendingSwitch && (
        <ContextSwitchModal
          botName={bot.name}
          fromConn={`${activeTitle} (${activeSub})`}
          toConn={(() => {
            const t = connections.find((c) => c.id === pendingSwitch.connectionId);
            return t ? `${t.isBuiltin ? 'Kimi Code' : (entryFor(t)?.name || t.label)} (${t.accountLabel})` : pendingSwitch.connectionId;
          })()}
          onConfirm={async (mode) => commitSwitch(pendingSwitch.connectionId, pendingSwitch.model, mode)}
          onCancel={() => setPendingSwitch(null)}
        />
      )}

      {connectEntry && (
        <ConnectProviderDialog
          entry={connectEntry.entry}
          initialOptionId={connectEntry.optionId}
          onClose={() => setConnectEntry(null)}
          onConnected={async () => {
            await loadAll();
            setAddCatalogView(false);
          }}
        />
      )}
    </div>
  );
}

