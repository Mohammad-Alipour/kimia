import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw, Plug, AlertTriangle, Trash2, ExternalLink, Search } from 'lucide-react';
import { comparePluginVersions, type InstalledPlugin, type PluginDetails, type PluginMarketplaceEntry } from '@kimi-bot/protocol';
import { api } from '../api.js';
import { Badge, EmptyState, LoadingLine, Modal } from '../components/common.js';
import { PluginIcon } from '../components/PluginIcon.js';
import { useApp, type PluginsTab } from '../store.js';
import { bi } from '../i18n.js';
import { te } from '../locales-extra.js';
import { SkillsPane, McpPane } from './SkillsMcpView.js';

type FilterKind = 'all' | 'official' | 'curated' | 'installed';

export function PluginsView(): React.ReactElement {
  const { pluginsTab, setPluginsTab, lang, t: tr, showToast } = useApp();
  const [market, setMarket] = useState<PluginMarketplaceEntry[] | null>(null);
  const [marketErr, setMarketErr] = useState<string | null>(null);
  const [installed, setInstalled] = useState<InstalledPlugin[]>([]);
  const [instLoaded, setInstLoaded] = useState(false);
  const [filter, setFilter] = useState<FilterKind>('all');
  const [query, setQuery] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const scrollBodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (scrollBodyRef.current) scrollBodyRef.current.scrollTop = 0; }, [pluginsTab]);

  const [installTarget, setInstallTarget] = useState<{ entry?: PluginMarketplaceEntry; custom?: boolean } | null>(null);
  const [customSource, setCustomSource] = useState('');
  const [installBusy, setInstallBusy] = useState(false);
  const [installErr, setInstallErr] = useState<string | null>(null);

  const [removeTarget, setRemoveTarget] = useState<{ id: string; name: string } | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);
  const [removeErr, setRemoveErr] = useState<string | null>(null);

  const [rowBusy, setRowBusy] = useState<Record<string, boolean>>({});
  const [rowErr, setRowErr] = useState<Record<string, string>>({});
  const [detailsState, setDetailsState] = useState<{ id: string; installed: boolean; iconUrl: string | null; data: PluginDetails | null; loading: boolean; error: string | null } | null>(null);



  const loadAll = useCallback(async (forceMarket = false) => {
    setMarketErr(null);
    const [mRes, iRes] = await Promise.allSettled([
      api('pluginsMarketplace', { refresh: forceMarket }),
      api('pluginsInstalled', {}),
    ]);
    if (iRes.status === 'fulfilled' && Array.isArray(iRes.value)) {
      setInstalled(iRes.value as InstalledPlugin[]);
      setInstLoaded(true);
    }
    if (mRes.status === 'fulfilled' && Array.isArray(mRes.value)) {
      setMarket(mRes.value as PluginMarketplaceEntry[]);
      setMarketErr(null);
    } else if (mRes.status === 'rejected') {
      setMarketErr((mRes.reason as Error)?.message || String(mRes.reason));
      if (!instLoaded && iRes.status === 'fulfilled') setInstLoaded(true);
    }
  }, [instLoaded]);

  useEffect(() => {
    void loadAll(false);
  }, []);

  const installedMap = useMemo(() => {
    const m = new Map<string, InstalledPlugin>();
    for (const p of installed) m.set(p.id, p);
    return m;
  }, [installed]);

  const marketById = useMemo(() => {
    const m = new Map<string, PluginMarketplaceEntry>();
    for (const e of market ?? []) m.set(e.id, e);
    return m;
  }, [market]);

  const marketEntryFor = useCallback((p: InstalledPlugin): PluginMarketplaceEntry | undefined => {
    if (p.catalogId) {
      const byCat = marketById.get(p.catalogId);
      if (byCat) return byCat;
    }
    return marketById.get(p.id);
  }, [marketById]);

  const updateAvailableFor = useCallback((p: InstalledPlugin): PluginMarketplaceEntry | undefined => {
    const m = marketEntryFor(p);
    if (m?.version && comparePluginVersions(p.version, m.version) < 0) return m;
    return undefined;
  }, [marketEntryFor]);

  const availableUpdatesCount = useMemo(() => installed.filter((p) => updateAvailableFor(p)).length, [installed, updateAvailableFor]);

  const openDetails = useCallback(async (id: string, isInstalled: boolean, iconUrl: string | null) => {
    setDetailsState({ id, installed: isInstalled, iconUrl, data: null, loading: true, error: null });
    try {
      const data = (isInstalled ? await api('pluginGetInfo', { id }) : await api('pluginPreview', { id })) as PluginDetails;
      setDetailsState((cur) => (cur && cur.id === id ? { ...cur, data, loading: false } : cur));
    } catch (e) {
      setDetailsState((cur) => (cur && cur.id === id ? { ...cur, loading: false, error: (e as Error).message } : cur));
    }
  }, []);

  const filteredMarket = useMemo(() => {
    const list = market ?? [];
    const q = query.trim().toLowerCase();
    return list.filter((m) => {
      if (filter === 'official' && m.tier !== 'official' && m.classification !== 'official') return false;
      if (filter === 'curated' && m.tier !== 'curated') return false;
      if (filter === 'installed' && !installedMap.has(m.id) && m.installedVersion == null) return false;
      if (!q) return true;
      return `${m.displayName} ${m.shortDescription} ${m.description} ${m.keywords.join(' ')}`.toLowerCase().includes(q);
    });
  }, [market, query, filter, installedMap]);

  const filteredInstalled = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return installed;
    return installed.filter((p) => `${p.displayName} ${p.id} ${p.shortDescription} ${p.description}`.toLowerCase().includes(q));
  }, [installed, query]);

  const startInstall = (entry: PluginMarketplaceEntry) => {
    setInstallErr(null);
    setInstallTarget({ entry });
  };

  const runInstall = async () => {
    if (!installTarget) return;
    setInstallBusy(true);
    setInstallErr(null);
    try {
      if (installTarget.entry) {
        await api('pluginInstall', { marketplaceId: installTarget.entry.id, confirmed: true });
      } else {
        await api('pluginInstall', { source: customSource.trim(), confirmed: true });
      }
      setInstallTarget(null);
      setCustomSource('');
      await loadAll(true);
      showToast(bi(lang, 'Plugin installed', 'پلاگین نصب شد'));
    } catch (e) {
      setInstallErr((e as Error).message);
    } finally {
      setInstallBusy(false);
    }
  };

  const runToggle = async (p: InstalledPlugin) => {
    setRowBusy((m) => ({ ...m, [p.id]: true }));
    setRowErr((m) => ({ ...m, [p.id]: '' }));
    try {
      await api('pluginSetEnabled', { id: p.id, enabled: !p.enabled });
      await loadAll(false);
      if (detailsState?.id === p.id) await openDetails(p.id, true, detailsState.iconUrl);
    } catch (e) {
      setRowErr((m) => ({ ...m, [p.id]: (e as Error).message }));
    } finally {
      setRowBusy((m) => ({ ...m, [p.id]: false }));
    }
  };

  const runRemove = async () => {
    if (!removeTarget) return;
    setRemoveBusy(true);
    setRemoveErr(null);
    try {
      await api('pluginRemove', { id: removeTarget.id, confirmed: true });
      const id = removeTarget.id;
      setRemoveTarget(null);
      if (detailsState?.id === id) setDetailsState(null);
      await loadAll(true);
      showToast(bi(lang, 'Plugin removed', 'پلاگین حذف شد'));
    } catch (e) {
      setRemoveErr((e as Error).message);
    } finally {
      setRemoveBusy(false);
    }
  };

  const tabs: Array<{ id: PluginsTab; label: string; testid: string }> = [
    { id: 'discover', label: te('plgDiscover', lang), testid: 'plugins-tab-discover' },
    { id: 'installed', label: te('plgInstalledTab', lang), testid: 'plugins-tab-installed' },
    { id: 'skills', label: tr('skillsTabLabel'), testid: 'plugins-tab-skills' },
    { id: 'mcp', label: tr('mcpServersTabLabel'), testid: 'plugins-tab-mcp' },
  ];

  const showSearch = pluginsTab === 'discover' || pluginsTab === 'installed';
  const installTargetIsUpdate = Boolean(
    installTarget?.entry && (
      installedMap.has(installTarget.entry.id) ||
      (installTarget.entry.installedVersion != null)
    ),
  );

  return (
    <div className="plugins-page" data-testid="plugins-view">
      <div className="plugins-topbar">
        <div className="tabs-bar plugins-tabs-bar" role="tablist" aria-label={te('plgTablistAria', lang)}>
          {tabs.map((tb) => (
            <button
              key={tb.id}
              role="tab"
              aria-selected={pluginsTab === tb.id}
              dir="auto"
              className={`tab-btn ${pluginsTab === tb.id ? 'active' : ''}`}
              onClick={() => { setPluginsTab(tb.id); setQuery(''); }}
              data-testid={tb.testid}
            >
              {tb.label}
              {tb.id === 'installed' && instLoaded && installed.length > 0 && (
                <span className={`kb-tab-count ${availableUpdatesCount > 0 ? 'has-update' : ''}`} title={availableUpdatesCount > 0 ? te('plgUpdatesAvailableFmt', lang, { count: availableUpdatesCount }) : undefined}>{installed.length}</span>
              )}
            </button>
          ))}
        </div>
        <div className="plugins-topbar-actions">
          <button
            className="kb-icon-btn"
            title={te('plgRefreshCatalog', lang)}
            aria-label={te('plgRefreshCatalog', lang)}
            disabled={refreshing}
            onClick={async () => {
              setRefreshing(true);
              try { await loadAll(true); } finally { setRefreshing(false); }
            }}
            data-testid="plugins-refresh-btn"
          >
            <RefreshCw size={15} className={refreshing ? 'spin' : ''} />
          </button>
        </div>
      </div>

      {showSearch && (
        <div className="plugins-filter-bar">
          <label className="plugins-search-box">
            <Search size={14} className="muted" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={te('plgSearchPh', lang)}
              aria-label={te('plgSearchPh', lang)}
              data-testid="plugins-search-input"
            />
          </label>
          {pluginsTab === 'discover' && (
            <div className="kb-filter-pills" role="group" aria-label={lang === 'fa' ? 'دسته‌بندی‌ها' : 'Categories'}>
              {([
                ['all', te('plgFilterAll', lang)],
                ['official', te('plgFilterOfficial', lang)],
                ['curated', te('plgFilterCurated', lang)],
                ['installed', te('plgFilterInstalled', lang)],
              ] as Array<[FilterKind, string]>).map(([id, label]) => (
                <button
                  key={id}
                  className={`kb-filter-pill ${filter === id ? 'active' : ''}`}
                  aria-pressed={filter === id}
                  onClick={() => setFilter(id)}
                  data-testid={`plugins-filter-${id}`}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          {pluginsTab === 'installed' && (
            <button className="btn btn-sm btn-primary" onClick={() => { setInstallErr(null); setCustomSource(''); setInstallTarget({ custom: true }); }} data-testid="plugin-custom-install-btn">
              <Plug size={13} /> {te('plgCustomInstall', lang)}
            </button>
          )}
        </div>
      )}

      <div ref={scrollBodyRef} className="plugins-scroll-body" data-testid={`plugins-body-${pluginsTab}`}>
        {pluginsTab === 'discover' && (
          <>
            {market === null && marketErr === null && (
              <div className="plugins-loading-box"><LoadingLine label={lang === 'fa' ? 'در حال بارگذاری فهرست رسمی پلاگین‌ها…' : 'Loading official plugin catalog…'} /></div>
            )}
            {marketErr !== null && (
              <div className="plugins-error-state" data-testid="plugins-market-error">
                <EmptyState
                  title={te('plgLoadErrorTitle', lang)}
                  body={marketErr}
                  action={<button className="btn btn-sm btn-primary" onClick={() => void loadAll(true)}>{tr('retryAction')}</button>}
                />
              </div>
            )}
            {market !== null && filteredMarket.length === 0 && marketErr === null && (
              <EmptyState title={te('plgNoResults', lang)} body={te('plgNoResultsBody', lang)} />
            )}
            {market !== null && filteredMarket.length > 0 && (
              <div className="kb-plugin-grid" data-testid="plugins-discover-grid">
                {filteredMarket.map((m) => {
                  const inst = installedMap.get(m.id);
                  const instVersion = inst?.version ?? m.installedVersion;
                  const isInstalled = Boolean(inst) || instVersion != null;
                  const hasUpdate = isInstalled && m.version != null && comparePluginVersions(instVersion, m.version) < 0;
                  const isCurated = m.tier === 'curated' || m.classification === 'third_party';
                  return (
                    <div key={m.id} className="kb-plugin-card" data-testid={`plugin-card-${m.id}`}>
                      <div className="kb-plugin-card-head">
                        <PluginIcon size={40} iconUrl={m.iconUrl} pluginId={isInstalled ? m.id : undefined} name={m.displayName} />
                        <button className="kb-plugin-title-btn fill" onClick={() => void openDetails(m.id, isInstalled, m.iconUrl)} title={m.displayName} data-testid={`plugin-open-details-${m.id}`}>
                          <b dir="auto">{m.displayName}</b>
                          {m.version && <span className="mono kb-ver-inline" dir="ltr">v{m.version}</span>}
                        </button>
                        {hasUpdate ? (
                          <button className="btn btn-sm btn-primary kb-plugin-cta-btn" onClick={() => startInstall(m)} data-testid={`plugin-update-${m.id}`}>{te('plgUpdate', lang)}</button>
                        ) : !isInstalled ? (
                          <button className="btn btn-sm kb-plugin-install-cta" onClick={() => startInstall(m)} data-testid={`plugin-install-${m.id}`}>{te('plgInstall', lang)}</button>
                        ) : null}
                      </div>
                      <p className="kb-plugin-desc" dir="auto">{m.shortDescription || m.description}</p>
                      <div className="kb-plugin-meta-row">
                        <span className="kb-tier-tag">{isCurated ? te('plgFilterCurated', lang) : te('plgFilterOfficial', lang)}</span>
                        {m.billing === 'paid' && <Badge tone="warn">{te('plgPaidLabel', lang)}</Badge>}
                        {hasUpdate ? (
                          <span className="kb-state-tag update">{tr('plgUpdateAvailableBadge')}</span>
                        ) : isInstalled && inst ? (
                          <span className={`kb-state-tag ${inst.enabled ? 'ok' : 'muted'}`}>{inst.enabled ? te('plgEnabledLabel', lang) : te('plgDisabledLabel', lang)}</span>
                        ) : isInstalled ? (
                          <span className="kb-state-tag ok">{tr('plgInstalledStatusBadge')}</span>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}

        {pluginsTab === 'installed' && (
          <>
            {!instLoaded && <div className="plugins-loading-box"><LoadingLine /></div>}
            {instLoaded && filteredInstalled.length === 0 && query.trim() === '' && (
              <EmptyState
                title={te('plgEmptyInstalled', lang)}
                body={te('plgEmptyInstalledBody', lang)}
                action={<button className="btn btn-primary btn-sm" onClick={() => setPluginsTab('discover')}>{te('plgBrowseDiscover', lang)}</button>}
              />
            )}
            {instLoaded && query.trim() !== '' && filteredInstalled.length === 0 && (
              <EmptyState title={te('plgNoResults', lang)} body={te('plgNoResultsBody', lang)} />
            )}
            {availableUpdatesCount > 0 && query.trim() === '' && (
              <div className="kb-plugin-update-summary" role="status" data-testid="plugins-installed-update-summary">
                <span className="small">{te('plgUpdatesAvailableFmt', lang, { count: availableUpdatesCount })}</span>
              </div>
            )}
            {filteredInstalled.length > 0 && (
              <div className="kb-plugin-list" data-testid="plugins-installed-list">
                {filteredInstalled.map((p) => {
                  const updEntry = updateAvailableFor(p);
                  const catEntry = marketEntryFor(p);
                  const iconUrl = p.iconUrl || catEntry?.iconUrl || null;
                  return (
                    <div key={p.id} className="kb-plugin-row-card" data-testid={`installed-plugin-${p.id}`}>
                      <div className="kb-plugin-row-main">
                        <PluginIcon size={42} iconUrl={iconUrl} pluginId={p.id} name={p.displayName} />
                        <div className="kb-plugin-row-info">
                          <div className="kb-plugin-name-line">
                            <b dir="auto">{p.displayName}</b>
                            {p.version && <span className="mono small muted" dir="ltr">v{p.version}</span>}
                            <Badge tone={p.enabled ? 'ok' : 'muted'}>{p.enabled ? te('plgEnabledLabel', lang) : te('plgDisabledLabel', lang)}</Badge>
                            {!catEntry && <Badge tone="muted">{te('plgLocalTag', lang)}</Badge>}
                          </div>
                          <div className="small muted kb-plugin-desc-text" dir="auto">{p.shortDescription || p.description}</div>
                          <div className="small dim kb-plugin-counts-line" dir="auto">
                            {te('plgSkillsCountFmt', lang, { count: p.skillCount })} · {te('plgMcpCountFmt', lang, { count: p.mcpServerCount })} · {te('plgHooksFmt', lang, { count: p.hookCount })}
                            {updEntry && <span className="kb-state-inline-update"> · {tr('plgUpdateAvailableBadge')}</span>}
                          </div>
                        </div>
                        <div className="kb-plugin-row-actions">
                          <input
                            type="checkbox"
                            role="switch"
                            className="kb-switch-input"
                            checked={p.enabled}
                            disabled={rowBusy[p.id]}
                            aria-label={`${te('plgEnabledLabel', lang)} ${p.displayName}`}
                            onChange={() => void runToggle(p)}
                            data-testid={`plugin-toggle-${p.id}`}
                          />
                          {updEntry && (
                            <button className="btn btn-sm btn-primary" onClick={() => startInstall(updEntry)} data-testid={`plugin-update-installed-${p.id}`}>{te('plgUpdate', lang)}</button>
                          )}
                          <button className="btn btn-sm" onClick={() => void openDetails(p.id, true, iconUrl)} data-testid={`plugin-details-${p.id}`}>{te('plgDetails', lang)}</button>
                          <button className="kb-icon-btn danger-hover" title={te('plgRemove', lang)} aria-label={`${te('plgRemove', lang)} ${p.displayName}`} onClick={() => { setRemoveErr(null); setRemoveTarget({ id: p.id, name: p.displayName }); }} data-testid={`plugin-remove-${p.id}`}>
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </div>
                      {(p.hasErrors || (p.state && p.state !== 'ok')) && (
                        <div className="kb-inline-warn small">
                          <AlertTriangle size={13} /> <span dir="auto">{te('plgDiagnosticsFound', lang)} ({p.state})</span>
                        </div>
                      )}
                      {rowErr[p.id] && <div className="kb-inline-warn small red" role="alert" dir="auto">{rowErr[p.id]}</div>}
                    </div>
                  );
                })}
              </div>
            )}
            <p className="small muted plugins-share-footnote">{te('plgShareNote', lang)}</p>
          </>
        )}

        {pluginsTab === 'skills' && (
          <div className="plugins-embedded-pane" data-testid="plugins-skills-pane">
            <SkillsPane />
          </div>
        )}
        {pluginsTab === 'mcp' && (
          <div className="plugins-embedded-pane" data-testid="plugins-mcp-pane">
            <McpPane />
          </div>
        )}
      </div>

      {installTarget && (
        <Modal
          title={installTarget.entry
            ? te(installTargetIsUpdate ? 'plgUpdateTitle' : 'plgInstallTitle', lang, { name: installTarget.entry.displayName })
            : te('plgCustomTitle', lang)}
          onClose={installBusy ? undefined : () => setInstallTarget(null)}
          testId="plugin-install-modal"
          footer={
            <>
              <button className="btn" disabled={installBusy} onClick={() => setInstallTarget(null)}>{tr('cancelAction')}</button>
              <button
                className="btn btn-primary"
                disabled={installBusy || (installTarget.custom && !customSource.trim())}
                onClick={() => void runInstall()}
                data-testid="plugin-confirm-install-btn"
              >
                {installTarget.entry && !installTargetIsUpdate ? te('plgConfirmInstall', lang) : installTarget.entry ? te('plgConfirmUpdate', lang) : te('plgConfirmInstall', lang)}
              </button>
            </>
          }
        >
          <div className="form-grid-1">
            {installTarget.entry ? (
              <>
                <div className="row" style={{ gap: 12, alignItems: 'center' }}>
                  <PluginIcon size={44} iconUrl={installTarget.entry.iconUrl} name={installTarget.entry.displayName} />
                  <div className="fill">
                    <b>{installTarget.entry.displayName}</b>
                    <div className="small muted mono" dir="ltr">v{installTarget.entry.version ?? '—'}</div>
                  </div>
                </div>
                <div className="small muted">{te('plgInstallBody', lang)}</div>
                <div className="pre-box small" dir="ltr">
                  {te('plgSourceLabel', lang)}: {installTarget.entry.source || installTarget.entry.id}
                  {installTarget.entry.sha256sum ? `\n${te('plgDigestLabel', lang)}:\n${installTarget.entry.sha256sum}` : ''}
                </div>
              </>
            ) : (
              <>
                <div className="small muted">{te('plgInstallBody', lang)}</div>
                <label className="field-label">
                  {te('plgCustomLabel', lang)}
                  <input
                    className="input mono"
                    style={{ direction: 'ltr' }}
                    value={customSource}
                    onChange={(e) => setCustomSource(e.target.value)}
                    placeholder={te('plgCustomPh', lang)}
                    data-testid="plugin-custom-source-input"
                    autoFocus
                  />
                </label>
              </>
            )}
            {installErr && <div className="panel-banner danger-banner small" role="alert" dir="auto" data-testid="plugin-install-error">{installErr}</div>}
          </div>
        </Modal>
      )}

      {removeTarget && (
        <Modal
          title={te('plgRemoveTitle', lang, { name: removeTarget.name })}
          onClose={removeBusy ? undefined : () => setRemoveTarget(null)}
          testId="plugin-remove-modal"
          footer={
            <>
              <button className="btn" disabled={removeBusy} onClick={() => setRemoveTarget(null)}>{tr('cancelAction')}</button>
              <button className="btn btn-danger" disabled={removeBusy} onClick={() => void runRemove()} data-testid="plugin-confirm-remove-btn">{te('plgRemove', lang)}</button>
            </>
          }
        >
          <p className="small muted">{te('plgRemoveBody', lang)}</p>
          {removeErr && <div className="panel-banner small mt-8" role="alert" dir="auto">{removeErr}</div>}
        </Modal>
      )}

      {detailsState && (
        <PluginDetailsModal
          state={detailsState}
          installedMap={installedMap}
          onClose={() => setDetailsState(null)}
          onInstall={(entryLike) => {
            setDetailsState(null);
            const m = market?.find((x) => x.id === entryLike.id);
            if (m) startInstall(m);
          }}
          onToggle={async () => {
            const p = installedMap.get(detailsState.id);
            if (p) await runToggle(p);
          }}
          onRemove={(id, name) => {
            setRemoveErr(null);
            setRemoveTarget({ id, name });
          }}
        />
      )}
    </div>
  );
}

function PluginDetailsModal({
  state,
  installedMap,
  onClose,
  onInstall,
  onToggle,
  onRemove,
}: {
  state: { id: string; installed: boolean; iconUrl: string | null; data: PluginDetails | null; loading: boolean; error: string | null };
  installedMap: Map<string, InstalledPlugin>;
  onClose: () => void;
  onInstall: (entryLike: { id: string }) => void;
  onToggle: () => void;
  onRemove: (id: string, name: string) => void;
}): React.ReactElement {
  const { lang, t: tr } = useApp();
  const d = state.data;
  const inst = installedMap.get(state.id);
  const name = d?.displayName || inst?.displayName || state.id;
  const homepage = d?.homepage;
  const resolvedIconUrl = d?.iconUrl || state.iconUrl || inst?.iconUrl || null;

  return (
    <Modal
      title={name}
      onClose={onClose}
      wide
      testId="plugin-details-modal"
      footer={
        <>
          <button className="btn" onClick={onClose}>{tr('closeAction')}</button>
          {!inst && !state.installed && (
            <button className="btn btn-primary" onClick={() => onInstall({ id: state.id })} data-testid="details-install-btn">{te('plgInstall', lang)}</button>
          )}
          {inst && (
            <button className="btn btn-danger" onClick={() => onRemove(inst.id, inst.displayName)}>{te('plgRemove', lang)}</button>
          )}
        </>
      }
    >
      {state.loading && <div className="plugins-loading-box"><LoadingLine label={te('plgPreviewLoading', lang)} /></div>}
      {state.error && (
        <div className="panel-banner small" role="alert" dir="auto">{state.error}</div>
      )}
      {d && (
        <div className="kb-plugin-detail-body" data-testid="plugin-details-body">
          <div className="row space-between row-wrap" style={{ gap: 12 }}>
            <div className="row" style={{ gap: 14 }}>
              <PluginIcon size={56} iconUrl={resolvedIconUrl} pluginId={d.installed ? d.id : undefined} name={d.displayName} />
              <div>
                <div className="row-wrap" style={{ gap: 6 }}>
                  {d.version && <Badge>v{d.version}</Badge>}
                  <Badge tone={d.installed ? 'ok' : 'muted'}>{d.installed ? te('plgInstalledBadge', lang) : te('plgNotInstalledBadge', lang)}</Badge>
                  {d.enabled !== null && <Badge tone={d.enabled ? 'ok' : 'muted'}>{d.enabled ? te('plgEnabledLabel', lang) : te('plgDisabledLabel', lang)}</Badge>}
                </div>
                {d.skills.length > 0 && <div className="small muted mt-4">{te('plgSkillsCountFmt', lang, { count: d.skills.length })} · {te('plgMcpCountFmt', lang, { count: d.mcpServers.length })}</div>}
              </div>
            </div>
            {inst && (
              <button className={`btn btn-sm ${d.enabled ? '' : 'btn-primary'}`} onClick={onToggle}>{d.enabled ? te('plgDisableAction', lang) : te('plgEnableAction', lang)}</button>
            )}
          </div>

          <p className="kb-plugin-long-desc" dir="auto">{d.longDescription || d.description}</p>

          <section className="kb-detail-sec">
            <h4 className="kb-detail-sec-title">{te('plgSkillsSection', lang)} ({d.skills.length})</h4>
            {d.skills.length === 0 && <div className="small muted">{te('plgNoPreviewSkills', lang)}</div>}
            <div className="kb-detail-list">
              {d.skills.map((s) => (
                <div key={s.name} className="kb-detail-item">
                  <b className="mono small" dir="ltr">{s.name}</b>
                  {s.displayName && s.displayName !== s.name && <span className="small muted"> · {s.displayName}</span>}
                  {s.description && <div className="small dim" dir="auto">{s.description}</div>}
                </div>
              ))}
            </div>
          </section>

          <section className="kb-detail-sec">
            <h4 className="kb-detail-sec-title">{te('plgMcpSection', lang)} ({d.mcpServers.length})</h4>
            {d.mcpServers.length === 0 && <div className="small muted">{te('plgNoPreviewMcp', lang)}</div>}
            <div className="kb-detail-list">
              {d.mcpServers.map((m) => (
                <div key={m.name} className="kb-detail-item">
                  <div className="row-wrap space-between">
                    <b>{m.displayName || m.name}</b>
                    <span className="row" style={{ gap: 6 }}>
                      <Badge>{m.transport}</Badge>
                      <Badge tone={m.enabled ? 'ok' : 'muted'}>{m.enabled ? te('plgEnabledLabel', lang) : te('plgDisabledLabel', lang)}</Badge>
                    </span>
                  </div>
                  {m.description && <div className="small dim" dir="auto">{m.description}</div>}
                  {(m.command || m.url) && (
                    <div className="pre-box small mt-4" dir="ltr">
                      {m.command ? `${m.command} ${m.args.join(' ')}`.trim() : m.url}
                    </div>
                  )}
                  {m.envKeys.length > 0 && <div className="small dim mono mt-4" dir="ltr">env: {m.envKeys.join(', ')}</div>}
                </div>
              ))}
            </div>
          </section>

          <section className="kb-detail-sec">
            <h4 className="kb-detail-sec-title">{te('plgSecuritySection', lang)}</h4>
            <p className="small muted">{te('plgSecurityNote', lang)}</p>
            <div className="row-wrap mt-4">
              {d.hookCount !== null ? <Badge tone={d.hookCount > 0 ? 'warn' : 'muted'}>{te('plgHooksFmt', lang, { count: d.hookCount })}</Badge> : <span className="small dim">{te('plgUnknownBeforeInstall', lang)}</span>}
              {d.commandCount !== null && d.commandCount > 0 && <Badge>{te('plgCommandsFmt', lang, { count: d.commandCount })}</Badge>}
            </div>
            {d.diagnostics.length > 0 && (
              <div className="mt-8">
                <div className="small muted mb-8">{te('plgDiagnosticsFound', lang)}</div>
                {d.diagnostics.map((dg, i) => (
                  <div key={i} className={`small ${dg.severity === 'error' ? 'red' : 'warn'}`} style={{ padding: '4px 0' }} dir="auto">
                    [{dg.severity}] {dg.message}
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="kb-detail-sec">
            <h4 className="kb-detail-sec-title">{te('plgInfoSection', lang)}</h4>
            <div className="kb-kv-table">
              {d.author && <div className="kb-kv-row"><span>{te('plgAuthorLabel', lang)}</span><span dir="auto">{d.author}</span></div>}
              {d.license && <div className="kb-kv-row"><span>{te('plgLicenseLabel', lang)}</span><span dir="ltr">{d.license}</span></div>}
              <div className="kb-kv-row"><span>{te('plgSourceLabel', lang)}</span><span dir="ltr" className="kb-kv-source">{inst?.originalSource || d.source || state.id}</span></div>
              {d.sha256sum && <div className="kb-kv-row"><span>{te('plgDigestLabel', lang)}</span><span className="mono small" dir="ltr">{d.sha256sum}</span></div>}
            </div>
            {homepage && homepage.startsWith('https://') && (
              <button className="btn btn-sm btn-ghost mt-8" onClick={() => void api('openExternalUrl', { url: homepage })}>
                <ExternalLink size={13} /> {te('plgWebsiteLabel', lang)}
              </button>
            )}
          </section>
        </div>
      )}
    </Modal>
  );
}
