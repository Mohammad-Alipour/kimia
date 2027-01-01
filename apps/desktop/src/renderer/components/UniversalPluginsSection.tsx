import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ShieldCheck, ShieldAlert, CheckCircle2, RefreshCw, Trash2, Plug, ExternalLink, Settings2 } from 'lucide-react';
import type {
  UniversalPluginCatalogEntry,
  UniversalPluginRecord,
  UniversalPluginTestResult,
} from '@kimi-bot/protocol';
import { api } from '../api.js';
import { Badge, Modal } from './common.js';
import { PluginIcon } from './PluginIcon.js';
import { useApp } from '../store.js';

type DetailTab = 'overview' | 'config' | 'permissions' | 'capabilities' | 'compatibility' | 'changelog';

const STATE_LABEL: Record<string, string> = {
  not_installed: 'Not installed',
  installing: 'Installing…',
  installed: 'Installed',
  auth_required: 'Auth required',
  connected: 'Connected',
  disabled: 'Disabled',
  update_available: 'Update available',
  error: 'Error',
};

const COMPAT_LABEL: Record<string, string> = {
  supported: 'Supported',
  partially_supported: 'Partial',
  requires_configuration: 'Requires config',
  unsupported: 'Unsupported',
};

const TRUST_LABEL: Record<string, string> = {
  official_vendor: 'Official publisher',
  kimia_curated: 'Kimia curated',
  community_github: 'Community GitHub',
  local_untrusted: 'Local (untrusted)',
};

const INTEGRITY_LABEL: Record<string, string> = {
  verified_pin: 'Pinned integrity',
  unverified_remote: 'Unverified remote',
  digest_mismatch: 'Digest mismatch',
  not_applicable: 'Remote / N/A',
};

export function UniversalPluginsSection({
  mode,
  query,
  filter,
}: {
  mode: 'discover' | 'installed';
  query: string;
  filter: 'all' | 'official' | 'curated' | 'installed';
}): React.ReactElement {
  const { showToast } = useApp();
  const [catalog, setCatalog] = useState<UniversalPluginCatalogEntry[]>([]);
  const [installed, setInstalled] = useState<UniversalPluginRecord[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [active, setActive] = useState<{ entry: UniversalPluginCatalogEntry; rec?: UniversalPluginRecord; tab: DetailTab } | null>(null);
  const [cfgDraft, setCfgDraft] = useState<Record<string, unknown>>({});
  const [secDraft, setSecDraft] = useState<Record<string, string>>({});

  const refresh = useCallback(async () => {
    try {
      const [cat, inst] = await Promise.all([
        api('universalPluginsCatalog', {}) as Promise<UniversalPluginCatalogEntry[]>,
        api('universalPluginsInstalled', {}) as Promise<UniversalPluginRecord[]>,
      ]);
      setCatalog(Array.isArray(cat) ? cat : []);
      setInstalled(Array.isArray(inst) ? inst : []);
    } catch (err) {
      showToast(`Failed to load universal plugins: ${(err as Error).message}`);
    }
  }, [showToast]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const installedMap = useMemo(() => new Map(installed.map((r) => [r.id, r])), [installed]);

  const openDetail = (entry: UniversalPluginCatalogEntry, tab: DetailTab = 'overview') => {
    const rec = installedMap.get(entry.id);
    setCfgDraft({ ...entry.defaultConfig, ...(rec?.config ?? {}) });
    setSecDraft({});
    setActive({ entry, rec, tab });
  };

  const handleInstall = async (entry: UniversalPluginCatalogEntry) => {
    setBusyId(entry.id);
    try {
      const secretsToSend = Object.fromEntries(Object.entries(secDraft).filter(([, v]) => v.trim() !== ''));
      const rec = (await api('universalPluginInstall', {
        id: entry.id,
        confirmed: true,
        config: { ...entry.defaultConfig, ...cfgDraft },
        secrets: Object.keys(secretsToSend).length > 0 ? secretsToSend : undefined,
      })) as UniversalPluginRecord;
      showToast(`${entry.name} installed (${STATE_LABEL[rec.installState] ?? rec.installState}).`);
      await refresh();
      setActive((cur) => (cur && cur.entry.id === entry.id ? { ...cur, rec, tab: rec.installState === 'auth_required' ? 'config' : 'overview' } : cur));
      setSecDraft({});
    } catch (err) {
      showToast(`Install failed: ${(err as Error).message}`);
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveConfig = async (entry: UniversalPluginCatalogEntry) => {
    setBusyId(entry.id);
    try {
      const secretsToSend = Object.fromEntries(Object.entries(secDraft).filter(([, v]) => v.trim() !== ''));
      const rec = (await api('universalPluginConfigure', {
        id: entry.id,
        config: cfgDraft,
        secrets: Object.keys(secretsToSend).length > 0 ? secretsToSend : undefined,
      })) as UniversalPluginRecord;
      showToast(`${entry.name} configuration saved.`);
      setSecDraft({});
      await refresh();
      setActive((cur) => (cur && cur.entry.id === entry.id ? { ...cur, rec } : cur));
    } catch (err) {
      showToast(`Save failed: ${(err as Error).message}`);
    } finally {
      setBusyId(null);
    }
  };

  const handleToggle = async (id: string, enabled: boolean) => {
    setBusyId(id);
    try {
      const rec = (await api('universalPluginSetEnabled', { id, enabled })) as UniversalPluginRecord;
      await refresh();
      setActive((cur) => (cur && cur.entry.id === id ? { ...cur, rec } : cur));
      showToast(`${rec.metadata.name} ${enabled ? 'enabled' : 'disabled'}.`);
    } catch (err) {
      showToast(`Update failed: ${(err as Error).message}`);
    } finally {
      setBusyId(null);
    }
  };

  const handleTest = async (id: string) => {
    setBusyId(id);
    try {
      const res = (await api('universalPluginTestConnection', { id })) as UniversalPluginTestResult;
      showToast(res.message);
      await refresh();
      const updated = (await api('universalPluginGet', { id })) as UniversalPluginRecord | null;
      if (updated) setActive((cur) => (cur && cur.entry.id === id ? { ...cur, rec: updated } : cur));
    } catch (err) {
      showToast(`Test failed: ${(err as Error).message}`);
    } finally {
      setBusyId(null);
    }
  };

  const handleDisconnect = async (id: string) => {
    setBusyId(id);
    try {
      const rec = (await api('universalPluginDisconnect', { id, confirmed: true })) as UniversalPluginRecord;
      await refresh();
      setActive((cur) => (cur && cur.entry.id === id ? { ...cur, rec } : cur));
      showToast(`${rec.metadata.name} disconnected and credentials removed.`);
    } catch (err) {
      showToast(`Disconnect failed: ${(err as Error).message}`);
    } finally {
      setBusyId(null);
    }
  };

  const handleUninstall = async (id: string, name: string) => {
    setBusyId(id);
    try {
      await api('universalPluginUninstall', { id, confirmed: true });
      await refresh();
      setActive(null);
      showToast(`${name} uninstalled.`);
    } catch (err) {
      showToast(`Uninstall failed: ${(err as Error).message}`);
    } finally {
      setBusyId(null);
    }
  };

  const openUrl = async (url: string) => {
    try { await api('openExternalUrl', { url }); } catch { /* ignore */ }
  };

  const filteredCatalog = useMemo(() => {
    const q = query.trim().toLowerCase();
    return catalog.filter((e) => {
      const isInst = installedMap.has(e.id);
      if (filter === 'official' && e.trustLevel !== 'official_vendor') return false;
      if (filter === 'curated' && e.sourceKind !== 'kimia_curated') return false;
      if (filter === 'installed' && !isInst) return false;
      if (!q) return true;
      return `${e.name} ${e.publisher} ${e.description} ${e.category}`.toLowerCase().includes(q);
    });
  }, [catalog, installedMap, query, filter]);

  const filteredInstalled = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return installed;
    return installed.filter((r) => `${r.metadata.name} ${r.id} ${r.metadata.description}`.toLowerCase().includes(q));
  }, [installed, query]);

  if (mode === 'installed' && filteredInstalled.length === 0) return <></>;
  if (mode === 'discover' && filteredCatalog.length === 0) return <></>;

  return (
    <div style={{ marginBottom: 20 }} data-testid={`universal-plugins-${mode}`}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
        <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
          {mode === 'discover' ? 'Kimia Universal Plugins' : 'Installed Universal Plugins'}
        </div>
        <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
          {mode === 'discover' ? `${filteredCatalog.length} available · works without Kimi CLI` : `${filteredInstalled.length} installed`}
        </span>
      </div>

      {mode === 'discover' ? (
        <div className="kb-plugin-grid" data-testid="universal-plugins-discover-grid">
          {filteredCatalog.map((e) => {
            const rec = installedMap.get(e.id);
            const isBusy = busyId === e.id;
            return (
              <div key={e.id} className="kb-plugin-card" data-testid={`uplugin-card-${e.id}`}>
                <div className="kb-plugin-card-head">
                  <PluginIcon size={38} name={e.name} />
                  <button className="kb-plugin-title-btn fill" onClick={() => openDetail(e, 'overview')} data-testid={`uplugin-open-${e.id}`}>
                    <b>{e.name}</b>
                    <span className="mono kb-ver-inline" dir="ltr">v{e.version}</span>
                  </button>
                  {rec ? (
                    <button className="btn btn-sm" onClick={() => openDetail(e, rec.installState === 'auth_required' ? 'config' : 'overview')} data-testid={`uplugin-manage-${e.id}`}>
                      {rec.installState === 'connected' ? 'Connected' : 'Manage'}
                    </button>
                  ) : (
                    <button className="btn btn-sm kb-plugin-install-cta" disabled={isBusy} onClick={() => openDetail(e, 'overview')} data-testid={`uplugin-install-open-${e.id}`}>
                      Install
                    </button>
                  )}
                </div>
                <p className="kb-plugin-desc" style={{ fontSize: 12.5, color: 'var(--text-muted)', margin: '6px 0 8px', lineHeight: 1.45 }}>{e.description}</p>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <Badge tone={e.kind === 'skills' ? 'muted' : 'ok'}>{e.kind === 'skills' ? 'Skills' : 'MCP'}</Badge>
                  <Badge tone="muted">{e.category}</Badge>
                  {rec && <Badge tone={rec.installState === 'connected' ? 'ok' : rec.installState === 'error' ? 'warn' : 'muted'}>{STATE_LABEL[rec.installState] ?? rec.installState}</Badge>}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="kb-plugin-grid" data-testid="universal-plugins-installed-grid">
          {filteredInstalled.map((r) => {
            const isBusy = busyId === r.id;
            return (
              <div key={r.id} className="kb-plugin-card" data-testid={`uplugin-installed-${r.id}`}>
                <div className="kb-plugin-card-head">
                  <PluginIcon size={36} name={r.metadata.name} />
                  <button className="kb-plugin-title-btn fill" onClick={() => openDetail(r.metadata, 'overview')}>
                    <b>{r.metadata.name}</b>
                    <span className="mono kb-ver-inline" dir="ltr">v{r.version}</span>
                  </button>
                  <button
                    className={`btn btn-sm ${r.enabled ? '' : 'btn-primary'}`}
                    disabled={isBusy}
                    onClick={() => void handleToggle(r.id, !r.enabled)}
                    data-testid={`uplugin-toggle-${r.id}`}
                  >
                    {r.enabled ? 'Disable' : 'Enable'}
                  </button>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, margin: '8px 0', flexWrap: 'wrap' }}>
                  <Badge tone={r.installState === 'connected' ? 'ok' : r.installState === 'error' || r.installState === 'auth_required' ? 'warn' : 'muted'}>
                    {STATE_LABEL[r.installState] ?? r.installState}
                  </Badge>
                  {r.ownedSkillNames.length > 0 && <Badge tone="muted">{r.ownedSkillNames.length} skills</Badge>}
                  {r.ownedMcpServerIds.length > 0 && <Badge tone="muted">{r.ownedMcpServerIds.length} MCP</Badge>}
                </div>
                {r.lastError && <div style={{ fontSize: 11.5, color: 'var(--warn)', marginBottom: 8 }}>{r.lastError}</div>}
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <button className="btn btn-sm" onClick={() => openDetail(r.metadata, 'config')}><Settings2 size={12} /> Configure</button>
                  <button className="btn btn-sm" disabled={isBusy} onClick={() => void handleTest(r.id)} data-testid={`uplugin-test-${r.id}`}>
                    <RefreshCw size={12} className={isBusy ? 'spin' : ''} /> Test
                  </button>
                  {r.secretKeysSet.length > 0 && (
                    <button className="btn btn-sm" disabled={isBusy} onClick={() => void handleDisconnect(r.id)}>Disconnect</button>
                  )}
                  <button className="btn btn-sm" disabled={isBusy} onClick={() => void handleUninstall(r.id, r.metadata.name)} data-testid={`uplugin-uninstall-${r.id}`}>
                    <Trash2 size={12} /> Uninstall
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {active && (
        <Modal
          title={`${active.entry.name} (v${active.entry.version})`}
          onClose={() => setActive(null)}
          wide
          testId="uplugin-details-modal"
        >
          <div style={{ display: 'flex', gap: 6, borderBottom: '1px solid var(--border)', paddingBottom: 8, marginBottom: 12, flexWrap: 'wrap' }}>
            {([
              ['overview', 'Overview'],
              ['config', 'Configuration'],
              ['permissions', 'Permissions'],
              ['capabilities', active.entry.kind === 'skills' ? 'Skills' : 'Tools'],
              ['compatibility', 'Compatibility'],
              ['changelog', 'Changelog'],
            ] as Array<[DetailTab, string]>).map(([k, label]) => (
              <button
                key={k}
                className={`kb-filter-pill ${active.tab === k ? 'active' : ''}`}
                onClick={() => setActive({ ...active, tab: k })}
              >
                {label}
              </button>
            ))}
          </div>

          {active.tab === 'overview' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <p style={{ fontSize: 13, lineHeight: 1.5, margin: 0 }}>{active.entry.longDescription}</p>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <Badge tone="muted">{active.entry.trustLevel === 'official_vendor' ? <ShieldCheck size={11} /> : <ShieldAlert size={11} />} {TRUST_LABEL[active.entry.trustLevel]}</Badge>
                <Badge tone={active.entry.integrityStatus === 'verified_pin' ? 'ok' : 'muted'}>{INTEGRITY_LABEL[active.entry.integrityStatus]}</Badge>
                <Badge tone="muted">License: {active.entry.license}</Badge>
                <Badge tone="muted">By {active.entry.publisher}</Badge>
              </div>
              {active.entry.dependencies.length > 0 && (
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Prerequisites: {active.entry.dependencies.join(', ')}</div>
              )}
              {active.entry.rateLimitNote && (
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{active.entry.rateLimitNote}</div>
              )}
              <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                {!active.rec ? (
                  <button className="btn btn-primary btn-sm" disabled={busyId === active.entry.id} onClick={() => void handleInstall(active.entry)} data-testid="uplugin-confirm-install">
                    <Plug size={13} /> Confirm &amp; Install
                  </button>
                ) : (
                  <>
                    <button className="btn btn-sm" disabled={busyId === active.entry.id} onClick={() => void handleTest(active.entry.id)}>
                      <RefreshCw size={12} /> Test Connection
                    </button>
                    <button className="btn btn-sm" disabled={busyId === active.entry.id} onClick={() => void handleUninstall(active.entry.id, active.entry.name)}>
                      <Trash2 size={12} /> Uninstall
                    </button>
                  </>
                )}
                {active.entry.homepage && (
                  <button className="btn btn-sm" onClick={() => void openUrl(active.entry.homepage!)}>
                    Docs <ExternalLink size={12} />
                  </button>
                )}
              </div>
            </div>
          )}

          {active.tab === 'config' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {active.entry.configFields.length === 0 ? (
                <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>No configuration required for this plugin.</div>
              ) : active.entry.configFields.map((f) => {
                const isSet = Boolean(active.rec?.secretKeysSet.includes(f.key));
                if (f.type === 'boolean') {
                  return (
                    <label key={f.key} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                      <input
                        type="checkbox"
                        checked={cfgDraft[f.key] !== false && Boolean(cfgDraft[f.key] ?? f.defaultValue)}
                        onChange={(e) => setCfgDraft((d) => ({ ...d, [f.key]: e.target.checked }))}
                      />
                      <span><b>{f.label}</b> — <span style={{ color: 'var(--text-muted)' }}>{f.description}</span></span>
                    </label>
                  );
                }
                return (
                  <label key={f.key} style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12.5 }}>
                    <span><b>{f.label}</b>{f.required ? ' *' : ''}{isSet ? ' (saved in Keychain)' : ''}</span>
                    <input
                      className="input"
                      type={f.type === 'secret' ? 'password' : 'text'}
                      placeholder={isSet ? '•••••••• (leave empty to keep)' : (f.placeholder ?? '')}
                      value={f.type === 'secret' ? (secDraft[f.key] ?? '') : String(cfgDraft[f.key] ?? '')}
                      onChange={(e) => {
                        if (f.type === 'secret') setSecDraft((s) => ({ ...s, [f.key]: e.target.value }));
                        else setCfgDraft((d) => ({ ...d, [f.key]: e.target.value }));
                      }}
                    />
                    {f.description && <span style={{ color: 'var(--text-muted)', fontSize: 11.5 }}>{f.description}</span>}
                  </label>
                );
              })}
              <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
                {!active.rec ? (
                  <button className="btn btn-primary btn-sm" disabled={busyId === active.entry.id} onClick={() => void handleInstall(active.entry)}>Install with config</button>
                ) : (
                  <>
                    <button className="btn btn-primary btn-sm" disabled={busyId === active.entry.id} onClick={() => void handleSaveConfig(active.entry)}>Save configuration</button>
                    {active.rec.secretKeysSet.length > 0 && (
                      <button className="btn btn-sm" disabled={busyId === active.entry.id} onClick={() => void handleDisconnect(active.entry.id)}>Disconnect</button>
                    )}
                  </>
                )}
              </div>
            </div>
          )}

          {active.tab === 'permissions' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {active.entry.permissions.map((p) => (
                <div key={p.id} style={{ padding: 10, border: '1px solid var(--border)', borderRadius: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <b style={{ fontSize: 13 }}>{p.label}</b>
                    <Badge tone={p.level === 'destructive' ? 'warn' : 'muted'}>{p.level}</Badge>
                    {p.requiresApproval && <Badge tone="muted">Requires approval</Badge>}
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 4 }}>{p.description}</div>
                </div>
              ))}
            </div>
          )}

          {active.tab === 'capabilities' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {active.entry.skills.map((s) => (
                <div key={s.name} style={{ padding: 8, border: '1px solid var(--border)', borderRadius: 8 }}>
                  <div style={{ fontSize: 13, fontWeight: 600 }}><CheckCircle2 size={12} style={{ marginRight: 6 }} />{s.title}</div>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{s.description}</div>
                </div>
              ))}
              {active.entry.mcpServers.map((m) => (
                <div key={m.id} style={{ padding: 8, border: '1px solid var(--border)', borderRadius: 8 }}>
                  <div style={{ fontSize: 13, fontWeight: 600 }}>{m.name} ({m.transport})</div>
                  <div className="mono" style={{ fontSize: 11.5, color: 'var(--text-muted)' }} dir="ltr">
                    {m.transport === 'http' ? m.url : `${m.command} ${m.args.join(' ')}`}
                  </div>
                </div>
              ))}
            </div>
          )}

          {active.tab === 'compatibility' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {active.entry.compatibility.map((c) => (
                <div key={c.providerId} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '6px 8px', borderBottom: '1px solid var(--border)' }}>
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 500 }}>{c.label}</div>
                    <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{c.note}</div>
                  </div>
                  <Badge tone={c.status === 'supported' ? 'ok' : c.status === 'unsupported' ? 'warn' : 'muted'}>
                    {COMPAT_LABEL[c.status] ?? c.status}
                  </Badge>
                </div>
              ))}
            </div>
          )}

          {active.tab === 'changelog' && (
            <div style={{ fontSize: 13, lineHeight: 1.5 }}>{active.entry.changelog}</div>
          )}
        </Modal>
      )}
    </div>
  );
}
