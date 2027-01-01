import React, { useCallback, useEffect, useState } from 'react';
import { ChevronDown, Eye, EyeOff, KeyRound, Loader2, RefreshCw, Terminal, Trash2, Zap } from 'lucide-react';
import { DEFAULT_KIMI_CONNECTION_ID, agentSupportLevelLabel, providerConnectionStateLabel, verificationLevelLabel, type ProviderCatalogEntry, type ProviderConnectionPublic } from '@kimi-bot/protocol';
import { api, fmtDateTime } from '../api.js';
import { useApp } from '../store.js';
import { Modal } from './common.js';
import { ModelMenu, ProviderIcon, ProviderStatusLabel, SegmentedControl } from './provider-ui.js';

function protocolLabel(c: ProviderConnectionPublic): string {
  switch (c.transportKind) {
    case 'builtin-kimi': return 'Built-in ACP (official Kimi Code)';
    case 'acp': return 'ACP (Agent Client Protocol over stdio)';
    case 'cli': return c.cliKind === 'cursor' ? 'CLI stream-json' : 'CLI JSONL (non-interactive)';
    case 'local': return c.apiStyle === 'ollama' ? 'Ollama local HTTP API' : 'Local OpenAI-compatible HTTP';
    case 'api':
      if (c.apiStyle === 'anthropic') return 'Anthropic Messages API (HTTPS)';
      if (c.apiStyle === 'gemini') return 'Google Gemini API (HTTPS)';
      if (c.apiStyle === 'ollama') return 'Ollama HTTP API';
      return 'OpenAI-compatible API (HTTPS)';
    default: return c.transportKind;
  }
}

function isLoopbackUrl(raw: string | null): boolean {
  try {
    const u = new URL(raw || '');
    return u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '::1';
  } catch {
    return false;
  }
}

export function ManageProviderModal({
  initialConnection,
  entry,
  detectedVersion,
  allConnections,
  onClose,
  onChanged,
  onAddAnother,
}: {
  initialConnection: ProviderConnectionPublic;
  entry?: ProviderCatalogEntry;
  detectedVersion?: string | null;
  allConnections: ProviderConnectionPublic[];
  onClose: () => void;
  onChanged: () => Promise<void>;
  onAddAnother: (providerId: string) => void;
}): React.ReactElement {
  const { showToast, startProviderLoginFlow, setLoginModalOpen, refreshEngine } = useApp();
  const [conn, setConn] = useState(initialConnection);
  useEffect(() => { setConn(initialConnection); }, [initialConnection]);

  const [accountInput, setAccountInput] = useState(initialConnection.accountLabel);
  useEffect(() => { setAccountInput(initialConnection.accountLabel); }, [initialConnection.accountLabel]);
  const [baseUrlInput, setBaseUrlInput] = useState(initialConnection.baseUrl || '');
  useEffect(() => { setBaseUrlInput(initialConnection.baseUrl || ''); }, [initialConnection.baseUrl]);
  const [binaryInput, setBinaryInput] = useState(initialConnection.binaryPath || '');
  useEffect(() => { setBinaryInput(initialConnection.binaryPath || ''); }, [initialConnection.binaryPath]);

  const [newKey, setNewKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [advOpen, setAdvOpen] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [liveConfirm, setLiveConfirm] = useState(false);

  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [usageAgents, setUsageAgents] = useState<Array<{ id: string; name: string }>>([]);
  const [replacementId, setReplacementId] = useState<string>(DEFAULT_KIMI_CONNECTION_ID);

  const displayName = conn.isBuiltin ? 'Kimi Code' : (entry?.name || conn.label);
  const brandKey = entry?.brandKey || (conn.isBuiltin ? 'kimi' : conn.providerId);

  const applyConn = useCallback(async (c: ProviderConnectionPublic) => {
    setConn(c);
    await onChanged();
  }, [onChanged]);

  const runTask = async (key: string, fn: () => Promise<void>) => {
    setBusyAction(key);
    setActionError(null);
    try {
      await fn();
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setBusyAction(null);
    }
  };

  const openDisconnectConfirm = () => {
    void runTask('usage', async () => {
      const u = await api('providersConnectionUsage', { connectionId: conn.id }) as { agents: Array<{ id: string; name: string }> };
      setUsageAgents(u.agents);
      const otherReady = allConnections.filter((c) => c.id !== conn.id && ['ready', 'connected'].includes(c.status));
      const preferred = otherReady.find((c) => c.id === DEFAULT_KIMI_CONNECTION_ID)?.id || otherReady[0]?.id || DEFAULT_KIMI_CONNECTION_ID;
      setReplacementId(preferred);
      setConfirmDisconnect(true);
    });
  };

  if (confirmDisconnect) {
    return (
      <Modal
        title={`Disconnect ${displayName}`}
        onClose={() => setConfirmDisconnect(false)}
        testId="manage-disconnect-dialog"
        footer={
          <>
            <button className="btn" onClick={() => setConfirmDisconnect(false)} data-testid="disconnect-cancel-btn">Cancel</button>
            <button
              type="button"
              className="btn btn-danger"
              disabled={busyAction === 'disconnect'}
              data-testid="disconnect-confirm-btn"
              onClick={() => void runTask('disconnect', async () => {
                await api('providersDeleteConnection', { connectionId: conn.id, confirmed: true, replacementConnectionId: replacementId });
                await onChanged();
                onClose();
                showToast(`Disconnected ${displayName} account.`);
              })}
            >
              {busyAction === 'disconnect' ? 'Disconnecting…' : 'Disconnect'}
            </button>
          </>
        }
      >
        <p className="prov-subtle-desc">The saved API key or connection credential is removed from Kimia Keychain storage. Sessions on this connection are closed.</p>
        <div className="prov-impact-box" data-testid="disconnect-impact">
          {usageAgents.length === 0 ? (
            <p className="small muted" style={{ margin: 0 }}>No agents are currently assigned to this connection. Disconnecting will not affect any agent.</p>
          ) : (
            <>
              <div className="small" style={{ fontWeight: 600, marginBottom: 6 }}>Agents using this connection ({usageAgents.length})</div>
              <p className="small muted" style={{ margin: '0 0 8px' }}>{usageAgents.map((a) => a.name).join(', ')} will be moved to the replacement below with fresh context.</p>
              <div className="prov-label mb-4">Replacement connection</div>
              <div className="prov-replace-list">
                {allConnections.filter((c) => c.id !== conn.id && ['ready', 'connected'].includes(c.status)).map((c) => (
                  <button key={c.id} type="button" className={`prov-method-option ${replacementId === c.id ? 'selected' : ''}`} onClick={() => setReplacementId(c.id)} data-testid={`disconnect-replacement-${c.id}`}>
                    <ProviderIcon brandKey={c.isBuiltin ? 'kimi' : c.providerId} size={24} />
                    <span className="fill col">
                      <b>{c.isBuiltin ? 'Kimi Code' : c.label}</b>
                      <small>{c.accountLabel}</small>
                    </span>
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      </Modal>
    );
  }

  const showModelMenu = conn.capabilities.modelSelection !== 'engine-managed';
  const modelItems = conn.models.slice(0, 300).map((m) => ({
    value: m.id,
    label: m.label || m.id,
    hint: m.free === true ? '$0 catalog price (rate limits apply)' : (m.supportsTools === false ? 'Chat only (no tool calling)' : undefined),
  }));

  return (
    <Modal
      title={
        <span className="prov-modal-title">
          <ProviderIcon brandKey={brandKey} size={26} />
          <span>{displayName}</span>
        </span>
      }
      onClose={onClose}
      wide
      testId="manage-provider-modal"
      footer={
        <>
          {!conn.isBuiltin && (
            <button type="button" className="btn btn-danger prov-footer-left" onClick={openDisconnectConfirm} data-testid="manage-disconnect-btn">
              <Trash2 size={14} /> Disconnect
            </button>
          )}
          <span className="grow" />
          <button type="button" className="btn" onClick={onClose} data-testid="manage-close-btn">Done</button>
        </>
      }
    >
      <div className="prov-manage-head" data-testid="manage-account-summary">
        <div className="col fill">
          <div className="prov-manage-account">{conn.accountLabel}</div>
          <div className="small muted">{conn.accountTypeLabel} · {conn.engineLabel}</div>
        </div>
        <div className="col" style={{ alignItems: 'flex-end', gap: 4 }}>
          <ProviderStatusLabel status={conn.status} />
          <span className="prov-muted-xs">{verificationLevelLabel(conn.verificationLevel)}</span>
        </div>
      </div>

      {(feedback || actionError) && (
        <div className={`prov-inline-banner ${actionError ? 'err' : 'ok'}`} role={actionError ? 'alert' : 'status'} data-testid="manage-feedback">
          {actionError || feedback}
        </div>
      )}

      {conn.statusDetail && conn.status !== 'ready' && (
        <div className="prov-status-detail small muted">{conn.statusDetail}</div>
      )}

      <div className="prov-manage-section">
        <div className="kb-set-card">
          <div className="kb-set-row">
            <div className="kb-set-row-text">
              <div className="kb-set-row-label">Account label</div>
            </div>
            <div className="kb-set-row-control row" style={{ gap: 6 }}>
              <input className="input" style={{ width: 190 }} value={accountInput} onChange={(e) => setAccountInput(e.target.value)} data-testid="manage-account-label-input" />
              <button
                type="button"
                className="btn btn-sm"
                disabled={busyAction !== null || accountInput.trim() === conn.accountLabel}
                onClick={() => void runTask('account', async () => {
                  const c = await api('providersUpdateConnection', { connectionId: conn.id, patch: { accountLabel: accountInput.trim() || conn.accountLabel } }) as ProviderConnectionPublic;
                  await applyConn(c);
                  setFeedback('Account label saved.');
                })}
                data-testid="manage-save-account-label"
              >Save</button>
            </div>
          </div>
          <div className="kb-set-row">
            <div className="kb-set-row-text">
              <div className="kb-set-row-label">Default model</div>
              <div className="kb-set-row-desc">{showModelMenu ? 'Used for new sessions on this connection unless an agent overrides it.' : `Managed automatically by ${conn.engineLabel}.`}</div>
            </div>
            <div className="kb-set-row-control" style={{ minWidth: 210 }}>
              {showModelMenu ? (
                <ModelMenu
                  items={modelItems}
                  value={conn.defaultModel || ''}
                  buttonContent={conn.defaultModelUnsupported && conn.defaultModel ? `${conn.defaultModel} (unsupported)` : undefined}
                  onSelect={(v) => void runTask('default-model', async () => {
                    const c = await api('providersUpdateConnection', { connectionId: conn.id, patch: { defaultModel: v || null } }) as ProviderConnectionPublic;
                    await applyConn(c);
                    setFeedback('Default model updated.');
                  })}
                  placeholder="Connection default"
                  allowEmpty
                  testId="manage-default-model-select"
                />
              ) : (
                <span className="small muted">Managed by {conn.engineLabel}</span>
              )}
            </div>
          </div>
          {conn.defaultModelUnsupported && conn.defaultModel && (
            <div className="small" style={{ color: 'var(--danger)', padding: '6px 0 4px' }} data-testid="manage-unsupported-model-warning">
              Selected model <code dir="ltr">{conn.defaultModel}</code> is no longer in the provider model list. Choose a model below or add it as a custom model ID — Kimia does not switch models automatically.
            </div>
          )}
        </div>
      </div>

      {showModelMenu && (
        <div className="prov-manage-section" data-testid="manage-models-section">
          <div className="row space-between" style={{ marginBottom: 6 }}>
            <div className="kb-set-group-title" style={{ margin: 0 }}>Available models ({conn.models.length})</div>
            <button
              type="button"
              className="prov-link-btn"
              disabled={busyAction !== null}
              onClick={() => void runTask('models', async () => {
                const r = await api('providersFetchModels', { connectionId: conn.id }) as { models: Array<{ id: string }>; note: string };
                await onChanged();
                const fresh = await api('providersTestConnection', { connectionId: conn.id }) as ProviderConnectionPublic;
                setConn(fresh);
                setFeedback(`${r.models.length} model(s) available. ${r.note}`);
              })}
              data-testid="manage-refresh-models"
            >
              <RefreshCw size={12} className={busyAction === 'models' ? 'spin' : ''} /> Refresh Models
            </button>
          </div>
          {conn.models.length === 0 ? (
            <p className="small muted" style={{ margin: '4px 0 0' }}>No models discovered yet. Click Refresh Models or set a custom model ID.</p>
          ) : (
            <div className="prov-model-chips" dir="ltr">
              {conn.models.slice(0, 120).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className={`prov-model-chip ${conn.defaultModel === m.id ? 'active' : ''}`}
                  onClick={() => void runTask('default-model', async () => {
                    const c = await api('providersUpdateConnection', { connectionId: conn.id, patch: { defaultModel: m.id } }) as ProviderConnectionPublic;
                    await applyConn(c);
                  })}
                  title={m.label || m.id}
                  data-testid={`manage-model-chip-${m.id}`}
                >
                  <span className="ellipsis">{m.label || m.id}</span>
                  {m.free === true && <span className="prov-free-tag">$0</span>}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="prov-manage-section">
        <div className="kb-set-group-title">Connection</div>
        <div className="kb-set-card">
          <div className="kb-set-row">
            <div className="kb-set-row-text">
              <div className="kb-set-row-label">Test Connection</div>
              <div className="kb-set-row-desc">Verifies authentication and discovers models without sending a prompt.</div>
            </div>
            <div className="kb-set-row-control">
              <button type="button" className="btn btn-sm" disabled={busyAction !== null} onClick={() => void runTask('test', async () => {
                const c = await api('providersTestConnection', { connectionId: conn.id }) as ProviderConnectionPublic;
                await applyConn(c);
                setFeedback(`Test result: ${providerConnectionStateLabel(c.status)} — ${c.statusDetail}`);
              })} data-testid="manage-test-connection-btn">
                {busyAction === 'test' && <Loader2 size={13} className="spin" />} Test Connection
              </button>
            </div>
          </div>

          {!conn.isBuiltin && (
            <div className="kb-set-row">
              <div className="kb-set-row-text">
                <div className="kb-set-row-label">Live test</div>
                <div className="kb-set-row-desc">Sends a tiny prompt (&quot;Reply with OK only&quot;) to prove end-to-end generation. Local servers are free; hosted APIs may use quota.</div>
              </div>
              <div className="kb-set-row-control">
                <button type="button" className="btn btn-sm" disabled={busyAction !== null} onClick={() => {
                  const localFree = conn.providerId === 'ollama' || conn.providerId === 'lm-studio' || isLoopbackUrl(conn.baseUrl);
                  if (!localFree && !liveConfirm) {
                    setLiveConfirm(true);
                    setFeedback('Live test sends a real API request on your account. Confirm below to continue.');
                    return;
                  }
                  void runTask('live', async () => {
                    try {
                      const c = await api('providersLiveTest', { connectionId: conn.id, confirmedCost: true }) as ProviderConnectionPublic;
                      setLiveConfirm(false);
                      await applyConn(c);
                      setFeedback(`Live test passed with ${c.defaultModel || 'selected model'}.`);
                    } catch (e) {
                      const err = e as Error & { code?: string };
                      if (err.code === 'COST_CONFIRMATION_REQUIRED') setLiveConfirm(true);
                      throw err;
                    }
                  });
                }} data-testid="manage-live-test-btn">
                  {busyAction === 'live' ? <Loader2 size={13} className="spin" /> : <Zap size={13} />} Live test
                </button>
              </div>
            </div>
          )}

          {liveConfirm && (
            <div className="prov-live-confirm" data-testid="live-cost-confirm-box">
              <span className="small">This prompt may consume paid API quota or subscription usage on {displayName}.</span>
              <div className="row" style={{ gap: 6 }}>
                <button type="button" className="btn btn-sm" onClick={() => setLiveConfirm(false)}>Cancel</button>
                <button type="button" className="btn btn-sm btn-primary" onClick={() => void runTask('live', async () => {
                  const c = await api('providersLiveTest', { connectionId: conn.id, confirmedCost: true }) as ProviderConnectionPublic;
                  setLiveConfirm(false);
                  await applyConn(c);
                  setFeedback(`Live test passed with ${c.defaultModel || 'selected model'}.`);
                })} data-testid="live-cost-confirm-btn">Confirm &amp; send</button>
              </div>
            </div>
          )}

          <div className="kb-set-row">
            <div className="kb-set-row-text">
              <div className="kb-set-row-label">{conn.status === 'auth_required' || conn.status === 'connection_expired' ? 'Sign in again' : 'Reconnect'}</div>
              <div className="kb-set-row-desc">Re-authenticates through the official method for this connection type.</div>
            </div>
            <div className="kb-set-row-control">
              <button type="button" className="btn btn-sm" disabled={busyAction !== null} onClick={() => {
                if (conn.isBuiltin) {
                  setLoginModalOpen(true);
                  return;
                }
                void runTask('reconnect', async () => {
                  const r = await api('providersReconnect', { connectionId: conn.id }) as {
                    mode: 'login' | 'verified' | 'acp-auth';
                    flow?: { connectionId: string; label: string; instructions: string };
                    connection?: ProviderConnectionPublic;
                    detail?: string;
                  };
                  if (r.mode === 'login' && r.flow) {
                    startProviderLoginFlow(r.flow);
                    setFeedback('Official sign-in started. Complete sign-in in the sign-in window.');
                  } else if (r.connection) {
                    await applyConn(r.connection);
                    setFeedback(r.detail || (r.mode === 'verified' ? `Connection verified (${providerConnectionStateLabel(r.connection.status)}).` : 'Re-authentication checked.'));
                  }
                  await onChanged();
                });
              }} data-testid="manage-reconnect-btn">
                <KeyRound size={13} /> {conn.status === 'auth_required' || conn.status === 'connection_expired' ? 'Sign in' : 'Reconnect'}
              </button>
            </div>
          </div>

          <div className="kb-set-row">
            <div className="kb-set-row-text">
              <div className="kb-set-row-label">Add another account</div>
              <div className="kb-set-row-desc">Add an additional {displayName} account or connection method.</div>
            </div>
            <div className="kb-set-row-control">
              <button type="button" className="btn btn-sm" onClick={() => onAddAnother(conn.providerId)} data-testid="manage-add-another-account">Add account</button>
            </div>
          </div>
        </div>
      </div>

      <button type="button" className="prov-adv-toggle" onClick={() => setAdvOpen((v) => !v)} aria-expanded={advOpen} data-testid="manage-advanced-toggle">
        <ChevronDown size={14} style={{ transform: advOpen ? 'rotate(180deg)' : 'none' }} />
        Advanced settings &amp; diagnostics
      </button>

      {advOpen && (
        <div className="prov-manage-section" data-testid="manage-advanced-section">
          <div className="prov-diag-card" dir="ltr">
            <div className="prov-diag-row"><span>Runtime Version</span><b>{conn.isBuiltin ? (detectedVersion || 'ACP negotiated') : (detectedVersion || 'Not reported')}</b></div>
            <div className="prov-diag-row"><span>Protocol</span><b>{protocolLabel(conn)}</b></div>
            <div className="prov-diag-row"><span>Adapter Type</span><b>{conn.adapterKey}</b></div>
            <div className="prov-diag-row"><span>Supported Capabilities</span><b>{agentSupportLevelLabel(conn.capabilities.agentLevel)} · {conn.capabilities.streaming ? 'Streaming' : 'No streaming'} · {conn.capabilities.toolCalling ? 'Tool calling' : 'No tool loop'}</b></div>
            <div className="prov-diag-row"><span>Last Successful Verification</span><b>{conn.lastVerifiedAt ? fmtDateTime(conn.lastVerifiedAt) : 'Never'}</b></div>
            <div className="prov-diag-row"><span>Endpoint</span><b className="mono prov-wrap-anywhere">{conn.baseUrl || 'Local process runtime'}</b></div>
            <div className="prov-diag-row"><span>Executable Path</span><b className="mono prov-wrap-anywhere">{conn.binaryPath || 'Built-in'}</b></div>
            <div className="prov-diag-row prov-diag-block"><span>Diagnostics</span><p className="small muted" style={{ margin: '4px 0 0' }}>{conn.statusDetail || 'No diagnostic detail recorded.'}</p></div>
          </div>

          {(conn.transportKind === 'api' || conn.transportKind === 'local') && (
            <div className="prov-adv-edit-grid">
              <label className="prov-field">
                <span className="prov-label">Endpoint (Base URL)</span>
                <div className="row" style={{ gap: 6 }}>
                  <input className="input mono grow" dir="ltr" value={baseUrlInput} onChange={(e) => setBaseUrlInput(e.target.value)} data-testid="manage-edit-base-url" />
                  <button type="button" className="btn btn-sm" disabled={!baseUrlInput.trim() || busyAction !== null} onClick={() => void runTask('base-url', async () => {
                    const c = await api('providersUpdateConnection', { connectionId: conn.id, patch: { baseUrl: baseUrlInput.trim() } }) as ProviderConnectionPublic;
                    await applyConn(c);
                    setFeedback(`Endpoint updated: ${providerConnectionStateLabel(c.status)}`);
                  })}>Save</button>
                </div>
              </label>
              <div className="prov-field">
                <span className="prov-label">Execution mode</span>
                <SegmentedControl
                  options={[{ value: 'agent', label: conn.capabilities.toolCalling ? 'Agent' : 'Agent (limited)' }, { value: 'chat-only', label: 'Chat only' }]}
                  value={conn.executionMode}
                  onChange={(v) => void runTask('exec-mode', async () => {
                    const c = await api('providersUpdateConnection', { connectionId: conn.id, patch: { executionMode: v } }) as ProviderConnectionPublic;
                    await applyConn(c);
                    setFeedback(v === 'agent' ? 'Agent tool loop enabled for tool-capable models.' : 'Switched to Chat Only mode (no tools are called).');
                  })}
                  testId="manage-execution-mode-seg"
                />
              </div>
            </div>
          )}

          {(conn.transportKind === 'cli' || conn.transportKind === 'acp') && (
            <label className="prov-field">
              <span className="prov-label">Executable path override</span>
              <div className="row" style={{ gap: 6 }}>
                <input className="input mono grow" dir="ltr" value={binaryInput} onChange={(e) => setBinaryInput(e.target.value)} data-testid="manage-edit-binary-path" />
                <button type="button" className="btn btn-sm" disabled={!binaryInput.trim() || busyAction !== null} onClick={() => void runTask('binary', async () => {
                  const c = await api('providersUpdateConnection', { connectionId: conn.id, patch: { binaryPath: binaryInput.trim() } }) as ProviderConnectionPublic;
                  await applyConn(c);
                  setFeedback(`Executable updated: ${providerConnectionStateLabel(c.status)}`);
                })}>Save</button>
              </div>
            </label>
          )}

          {!conn.isBuiltin && (
            <label className="prov-field">
              <span className="prov-label">API key / credential (Keychain)</span>
              <div className="row" style={{ gap: 6 }}>
                <div className="prov-key-wrap grow">
                  <input
                    className="input mono grow"
                    dir="ltr"
                    type={showKey ? 'text' : 'password'}
                    value={newKey}
                    onChange={(e) => setNewKey(e.target.value)}
                    placeholder={conn.hasSecret ? 'Saved in Keychain — paste new key to rotate' : 'No key saved — paste key to add'}
                    autoComplete="off"
                    data-testid="manage-api-key-input"
                  />
                  <button type="button" className="prov-eye-btn" onClick={() => setShowKey((v) => !v)} aria-label={showKey ? 'Hide key' : 'Show key'}>{showKey ? <EyeOff size={15} /> : <Eye size={15} />}</button>
                </div>
                <button type="button" className="btn btn-sm" disabled={!newKey.trim() || busyAction !== null} onClick={() => void runTask('key', async () => {
                  const c = await api('providersUpdateConnection', { connectionId: conn.id, patch: { apiKey: newKey.trim() } }) as ProviderConnectionPublic;
                  setNewKey('');
                  await applyConn(c);
                  setFeedback(`Credential rotated in Keychain. Status: ${providerConnectionStateLabel(c.status)}`);
                })} data-testid="manage-rotate-key-btn">Rotate</button>
                {conn.hasSecret && (
                  <button type="button" className="btn btn-sm btn-ghost" disabled={busyAction !== null} onClick={() => void runTask('key', async () => {
                    const c = await api('providersUpdateConnection', { connectionId: conn.id, patch: { apiKey: '' } }) as ProviderConnectionPublic;
                    setNewKey('');
                    await applyConn(c);
                    setFeedback('Saved key removed from Keychain storage.');
                  })} data-testid="manage-clear-key-btn">Clear</button>
                )}
              </div>
              <small className="prov-field-hint">Secrets are sealed with macOS safeStorage and are never displayed or logged.</small>
            </label>
          )}

          {conn.isBuiltin && (
            <div className="prov-adv-edit-grid">
              <div className="prov-field">
                <span className="prov-label">Kimi Code engine</span>
                <div className="row-wrap" style={{ gap: 6 }}>
                  <button type="button" className="btn btn-sm" onClick={() => void runTask('reprobe', async () => { await api('engineProbe', { force: true }); await refreshEngine(); await onChanged(); setFeedback('Engine re-probed.'); })}>
                    <Terminal size={13} /> Reprobe engine
                  </button>
                  <button type="button" className="btn btn-sm" onClick={() => void runTask('choose-bin', async () => { await api('engineSelectBinary'); await refreshEngine(); setFeedback('Engine binary updated.'); })}>Choose binary…</button>
                  <button type="button" className="btn btn-sm" onClick={() => void api('engineOpenInstallGuide')}>Install guide</button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
