import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, Check, CheckCircle2, ChevronDown, ExternalLink, Eye, EyeOff, Loader2, Terminal, TimerReset } from 'lucide-react';
import { MCP_SECRET_MASK, providerConnectionStateLabel, type ConnectionMethodOption, type ProviderCatalogEntry, type ProviderConnectionPublic } from '@kimi-bot/protocol';
import { api } from '../api.js';
import { useApp } from '../store.js';
import { Modal } from './common.js';
import { ModelMenu, ProviderIcon, ProviderStatusLabel, SegmentedControl } from './provider-ui.js';

type Phase = 'idle' | 'submitting' | 'awaiting-auth' | 'success' | 'error';

function methodNeedsKey(opt: ConnectionMethodOption): boolean {
  return opt.method === 'api-key' || opt.requiresKey;
}

export function ConnectProviderDialog({
  entry,
  initialOptionId,
  initialBaseUrl,
  initialBinaryPath,
  onClose,
  onConnected,
}: {
  entry: ProviderCatalogEntry;
  initialOptionId?: string;
  initialBaseUrl?: string;
  initialBinaryPath?: string;
  onClose: () => void;
  onConnected: (conn: ProviderConnectionPublic) => void | Promise<void>;
}): React.ReactElement {
  const { showToast, startProviderLoginFlow, setLoginModalOpen, agents, projectId } = useApp();
  const defaultOpt = entry.methods.find((m) => m.id === initialOptionId) || entry.methods[0]!;
  const [optionId, setOptionId] = useState(defaultOpt.id);
  const opt = entry.methods.find((m) => m.id === optionId) || defaultOpt;

  const [label, setLabel] = useState('');
  const [accountLabel, setAccountLabel] = useState('');
  const [baseUrl, setBaseUrl] = useState(initialBaseUrl || defaultOpt.defaultBaseUrl || '');
  const [binaryPath, setBinaryPath] = useState(initialBinaryPath || '');
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [authKind, setAuthKind] = useState<'key' | 'none'>(entry.id === 'custom' ? 'key' : 'key');
  const [defaultModel, setDefaultModel] = useState('');
  const [customModelsText, setCustomModelsText] = useState('');
  const [executionMode, setExecutionMode] = useState<'agent' | 'chat-only'>('agent');
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const [phase, setPhase] = useState<Phase>('idle');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [errorKind, setErrorKind] = useState<'error' | 'auth' | 'expired' | 'timeout' | null>(null);
  const [statusLine, setStatusLine] = useState<string | null>(null);
  const [resultConn, setResultConn] = useState<ProviderConnectionPublic | null>(null);
  const [loginBusy, setLoginBusy] = useState(false);

  const [assignAgentId, setAssignAgentId] = useState<string>('');
  const [assignBusy, setAssignBusy] = useState(false);
  const [assignedName, setAssignedName] = useState<string | null>(null);

  const connIdRef = useRef<string | null>(null);
  const connIdOptionRef = useRef<string>(defaultOpt.id);
  const cancelRef = useRef(false);

  useEffect(() => {
    setBaseUrl(opt.defaultBaseUrl || '');
    setBinaryPath(initialBinaryPath && (opt.transportKind === 'cli' || opt.transportKind === 'acp') ? initialBinaryPath : '');
    setApiKey('');
    setDefaultModel('');
    setCustomModelsText('');
    setErrorMsg(null);
    setErrorKind(null);
    if (phase !== 'success') setPhase('idle');
    // Only reset per-method inputs when switching methods.
  }, [optionId]);

  const checkStatus = useCallback(async () => {
    const cid = connIdRef.current;
    if (!cid) return;
    setPhase('submitting');
    try {
      const c = (await api('providersTestConnection', { connectionId: cid })) as ProviderConnectionPublic;
      setResultConn(c);
      if (c.status === 'ready' || c.status === 'connected') {
        setPhase('success');
        setStatusLine(null);
        void onConnected(c);
      } else {
        setPhase(c.status === 'auth_required' ? 'awaiting-auth' : 'error');
        setStatusLine(`${providerConnectionStateLabel(c.status)} — ${c.statusDetail}`);
      }
    } catch (e) {
      setPhase('error');
      setErrorMsg((e as Error).message);
      setErrorKind('error');
    }
  }, [onConnected]);

  useEffect(() => {
    if (phase !== 'awaiting-auth') return;
    const t = setInterval(() => {
      if (!loginBusy && connIdRef.current) {
        void api('providersTestConnection', { connectionId: connIdRef.current })
          .then((c: ProviderConnectionPublic) => {
            setResultConn(c);
            if (c.status === 'ready' || c.status === 'connected') {
              setPhase('success');
              setStatusLine(null);
              void onConnected(c);
            }
          })
          .catch(() => undefined);
      }
    }, 3500);
    return () => clearInterval(t);
  }, [phase, loginBusy, onConnected]);

  const payloadFor = (targetOpt: ConnectionMethodOption, cid?: string | null) => {
    const isCustom = entry.id === 'custom';
    const keyValue = isCustom && authKind === 'none'
      ? ''
      : apiKey.trim()
        ? apiKey.trim()
        : (cid ? MCP_SECRET_MASK : undefined);
    return {
      providerId: entry.id,
      methodOptionId: targetOpt.id,
      method: targetOpt.method,
      label: label.trim() || `${entry.name}${entry.name === targetOpt.engineLabel ? '' : ` · ${targetOpt.engineLabel}`}`,
      ...(accountLabel.trim() ? { accountLabel: accountLabel.trim() } : {}),
      ...(targetOpt.transportKind === 'api' || targetOpt.transportKind === 'local' ? { baseUrl: baseUrl.trim() || targetOpt.defaultBaseUrl || '' } : {}),
      ...(targetOpt.transportKind === 'cli' || targetOpt.transportKind === 'acp' ? (binaryPath.trim() ? { binaryPath: binaryPath.trim() } : {}) : {}),
      ...(keyValue !== undefined ? { apiKey: keyValue } : {}),
      ...(defaultModel.trim() ? { defaultModel: defaultModel.trim() } : {}),
      ...(customModelsText.trim() ? { customModelsText: customModelsText.trim() } : {}),
      executionMode: (targetOpt.transportKind === 'api' || targetOpt.transportKind === 'local') ? executionMode : 'agent',
    };
  };

  const saveDraft = async (targetOpt: ConnectionMethodOption): Promise<ProviderConnectionPublic> => {
    if (connIdRef.current && connIdOptionRef.current === targetOpt.id) {
      const p = payloadFor(targetOpt, connIdRef.current);
      const { providerId: _pid, methodOptionId: _mid, method: _m, ...patch } = p;
      void _pid; void _mid; void _m;
      return (await api('providersUpdateConnection', { connectionId: connIdRef.current, patch })) as ProviderConnectionPublic;
    }
    if (connIdRef.current && connIdOptionRef.current !== targetOpt.id) {
      await api('providersDeleteConnection', { connectionId: connIdRef.current, confirmed: true }).catch(() => undefined);
      connIdRef.current = null;
    }
    const created = (await api('providersCreateConnection', payloadFor(targetOpt))) as ProviderConnectionPublic;
    connIdRef.current = created.id;
    connIdOptionRef.current = targetOpt.id;
    return created;
  };

  const handleConnect = async () => {
    if (cancelRef.current) return;
    setPhase('submitting');
    setErrorMsg(null);
    setErrorKind(null);
    setStatusLine('Contacting provider…');
    try {
      if (opt.requiresKey && !apiKey.trim()) {
        setPhase('error');
        setErrorKind('auth');
        setErrorMsg('Enter your API key to continue.');
        setStatusLine(null);
        return;
      }
      const timeoutGuard = new Promise<never>((_, reject) => setTimeout(() => reject(Object.assign(new Error('Connection check timed out. Verify the server address or credentials and retry.'), { code: 'TIMEOUT' })), 40_000));
      const c = await Promise.race([saveDraft(opt), timeoutGuard]);
      if (cancelRef.current) return;
      setResultConn(c);

      if (c.status === 'ready' || c.status === 'connected') {
        setPhase('success');
        setStatusLine(null);
        await onConnected(c);
        return;
      }

      if (opt.transportKind === 'builtin-kimi') {
        setPhase('error');
        setErrorKind('auth');
        setErrorMsg(c.statusDetail || 'Sign in to Kimi Code to continue.');
        setStatusLine(null);
        return;
      }

      if (opt.method === 'oauth-cli' || opt.method === 'device-auth') {
        setPhase('awaiting-auth');
        setStatusLine('Sign in with your browser in the secure sign-in window. Kimia never reads or stores your account password.');
        await launchOfficialLogin(c.id);
        return;
      }

      if (c.status === 'auth_required' && (opt.transportKind === 'cli' || opt.transportKind === 'acp')) {
        setPhase('awaiting-auth');
        setStatusLine('Sign-in is required for this local tool. Start official sign-in or sign in externally, then check status.');
        return;
      }

      setPhase('error');
      setErrorKind(c.status === 'connection_expired' ? 'expired' : c.status === 'auth_required' ? 'auth' : 'error');
      setErrorMsg(c.statusDetail || providerConnectionStateLabel(c.status));
      setStatusLine(null);
    } catch (err) {
      if (cancelRef.current) return;
      const e = err as Error & { code?: string };
      setPhase('error');
      if (e.code === 'TIMEOUT' || /timed out/i.test(e.message)) setErrorKind('timeout');
      else if (e.code === 'AUTH_REQUIRED' || e.code === 'API_KEY_REQUIRED') setErrorKind('auth');
      else setErrorKind('error');
      setErrorMsg(e.message);
      setStatusLine(null);
    }
  };

  const launchOfficialLogin = async (cid: string) => {
    setLoginBusy(true);
    try {
      if (opt.transportKind === 'acp' && !opt.loginCommand?.length) {
        const r = await api('providersAcpAuthenticate', { connectionId: cid }) as { ok: boolean; detail: string };
        setStatusLine(r.detail);
        const c = await api('providersTestConnection', { connectionId: cid }) as ProviderConnectionPublic;
        setResultConn(c);
        if (c.status === 'ready' || c.status === 'connected') {
          setPhase('success');
          void onConnected(c);
        } else {
          setPhase(c.status === 'auth_required' ? 'awaiting-auth' : 'error');
          setErrorMsg(c.status === 'auth_required' ? null : c.statusDetail);
        }
      } else {
        const r = await api('providersStartLogin', { connectionId: cid }) as { terminalId: string; flow: { connectionId: string; label: string; instructions: string } };
        startProviderLoginFlow(r.flow);
      }
    } catch (e) {
      setErrorMsg((e as Error).message);
      setPhase('error');
    } finally {
      setLoginBusy(false);
    }
  };

  const handleClose = useCallback(() => {
    cancelRef.current = true;
    if (connIdRef.current && phase === 'awaiting-auth') {
      void api('providersCancelLogin', { connectionId: connIdRef.current }).catch(() => undefined);
    }
    onClose();
  }, [onClose, phase]);

  const showKeyField = methodNeedsKey(opt) || ((entry.id === 'custom') && authKind === 'key');
  const showBaseUrlField = (opt.transportKind === 'api' || opt.transportKind === 'local') && !(opt.method === 'local-endpoint' && opt.id.endsWith('-detected')) && (entry.id === 'custom' || opt.method === 'local-endpoint' || advancedOpen);
  const showLocalDetectedUrl = opt.method === 'local-endpoint' && opt.id.endsWith('-detected');
  const showManualButtonForDetected = opt.method === 'local-endpoint' && opt.id.endsWith('-detected') && entry.methods.some((m) => m.id === `${entry.id}-manual`);

  const connectBtnLabel = phase === 'submitting'
    ? 'Connecting…'
    : phase === 'awaiting-auth'
      ? 'Checking sign-in…'
      : opt.transportKind === 'local'
        ? 'Connect local server'
        : methodNeedsKey(opt) || entry.id === 'custom'
          ? 'Connect'
          : opt.method === 'oauth-cli' || opt.method === 'device-auth'
            ? opt.label
            : opt.method === 'cli-session'
              ? 'Use this session'
              : 'Connect';

  const submitDisabled = phase === 'submitting' || loginBusy || (showKeyField && Boolean(opt.requiresKey) && !apiKey.trim()) || (showBaseUrlField && !baseUrl.trim());

  return (
    <Modal
      title={
        <span className="prov-modal-title">
          <ProviderIcon brandKey={entry.brandKey} size={26} />
          <span>Connect {entry.name}</span>
        </span>
      }
      onClose={handleClose}
      testId="provider-connect-dialog"
      footer={
        phase === 'success' ? (
          <button className="btn btn-primary" onClick={handleClose} data-testid="connect-done-btn">Done</button>
        ) : phase === 'awaiting-auth' ? (
          <>
            <button className="btn" onClick={() => void checkStatus()} data-testid="connect-check-status-btn">Check status</button>
            <button className="btn btn-primary" disabled={loginBusy} onClick={() => connIdRef.current && void launchOfficialLogin(connIdRef.current)} data-testid="connect-signin-again-btn">
              {loginBusy ? <Loader2 size={14} className="spin" /> : <Terminal size={14} />} Open sign-in
            </button>
          </>
        ) : (
          <>
            <button className="btn" onClick={handleClose} data-testid="connect-cancel-btn">Cancel</button>
            <button className="btn btn-primary" disabled={submitDisabled} onClick={() => void handleConnect()} data-testid="provider-connect-submit">
              {phase === 'submitting' && <Loader2 size={14} className="spin" />}
              {connectBtnLabel}
            </button>
          </>
        )
      }
    >
      <p className="prov-subtle-desc">Choose how you want to connect.</p>

      {phase !== 'success' && entry.methods.length > 1 && (
        <div className="prov-method-list" role="radiogroup" aria-label="Connection methods" data-testid="connect-method-options">
          {entry.methods.map((m) => (
            <button
              key={m.id}
              type="button"
              role="radio"
              aria-checked={optionId === m.id}
              className={`prov-method-option ${optionId === m.id ? 'selected' : ''}`}
              onClick={() => { if (phase !== 'submitting') setOptionId(m.id); }}
              data-testid={`connect-method-${m.id}`}
            >
              <span className="fill col">
                <b>{m.label}</b>
                <small>{m.description}</small>
              </span>
              <span className={`prov-radio-dot ${optionId === m.id ? 'on' : ''}`} aria-hidden="true">{optionId === m.id && <Check size={11} />}</span>
            </button>
          ))}
        </div>
      )}

      {phase === 'success' && resultConn && (
        <div className="prov-success-box" data-testid="connect-success-state">
          <div className="prov-success-head">
            <CheckCircle2 size={20} className="prov-ok-icon" />
            <div className="col fill">
              <b>{entry.name} connected</b>
              <small>{resultConn.accountLabel} · {resultConn.engineLabel}</small>
            </div>
            <ProviderStatusLabel status={resultConn.status} />
          </div>
          {resultConn.models.length > 0 && (
            <div className="prov-success-meta">{resultConn.models.length} model{resultConn.models.length === 1 ? '' : 's'} available</div>
          )}
          {agents.filter((a) => !a.archivedAt).length > 0 && (
            <div className="prov-assign-box">
              <div className="prov-assign-label">Use this account for an agent (optional)</div>
              <div className="row" style={{ gap: 8 }}>
                <div className="grow">
                  <ModelMenu
                    items={agents.filter((a) => !a.archivedAt).map((a) => ({ value: a.id, label: a.name }))}
                    value={assignAgentId}
                    onSelect={setAssignAgentId}
                    placeholder="Choose an agent…"
                    testId="connect-assign-agent-select"
                  />
                </div>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={!assignAgentId || assignBusy}
                  data-testid="connect-assign-agent-btn"
                  onClick={async () => {
                    const ag = agents.find((a) => a.id === assignAgentId);
                    if (!ag) return;
                    setAssignBusy(true);
                    try {
                      await api('agentsSetEngineAssignment', {
                        agentId: ag.id,
                        connectionId: resultConn.id,
                        model: resultConn.defaultModel || null,
                        contextConfirmed: true,
                        contextMode: 'fresh',
                      });
                      setAssignedName(ag.name);
                      showToast(`${ag.name} now uses ${entry.name} (fresh session).`);
                    } catch (e) {
                      showToast(`Could not assign connection: ${(e as Error).message}`);
                    } finally {
                      setAssignBusy(false);
                    }
                  }}
                >
                  {assignBusy ? 'Assigning…' : 'Assign'}
                </button>
              </div>
              {assignedName && <div className="small green mt-4">Assigned to {assignedName}. Chat history was kept local.</div>}
              {!assignedName && <p className="prov-note-xs">Assignment is only applied when you click Assign and starts a fresh session on this connection.</p>}
            </div>
          )}
        </div>
      )}

      {phase === 'awaiting-auth' && (
        <div className="prov-wait-box" role="status" data-testid="connect-awaiting-auth">
          <Loader2 size={16} className="spin" />
          <div className="col fill">
            <b>Waiting for authentication</b>
            <span>{statusLine}</span>
          </div>
        </div>
      )}

      {(phase === 'idle' || phase === 'error' || (phase === 'submitting' && !loginBusy)) && (
        <div className="prov-form" data-testid="connect-form">
          {opt.method === 'builtin-kimi' ? (
            <div className="prov-inline-note">
              Uses the official Kimi Code engine via ACP on this Mac. Credentials stay with the official Kimi CLI; Kimia never reads its token store.
              {resultConn?.status === 'auth_required' && (
                <div className="mt-8">
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => setLoginModalOpen(true)}>Sign in to Kimi Code</button>
                </div>
              )}
            </div>
          ) : (
            <>
              {showBaseUrlField && (
                <label className="prov-field">
                  <span className="prov-label">Base URL</span>
                  <input className="input mono" dir="ltr" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder={opt.defaultBaseUrl || 'https://…'} data-testid="connect-base-url-input" />
                </label>
              )}
              {showLocalDetectedUrl && (
                <div className="prov-detected-endpoint">
                  <div className="row space-between">
                    <span className="small muted">Server address</span>
                    {showManualButtonForDetected && (
                      <button type="button" className="prov-link-btn" onClick={() => setOptionId(`${entry.id}-manual`)}>Enter manually</button>
                    )}
                  </div>
                  <div className="mono small" dir="ltr">{baseUrl || opt.defaultBaseUrl}</div>
                </div>
              )}

              {entry.id === 'custom' && (
                <>
                  <label className="prov-field">
                    <span className="prov-label">Display name</span>
                    <input className="input" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="My local or self-hosted server" data-testid="connect-display-name-input" />
                  </label>
                  <div className="prov-field">
                    <span className="prov-label">Authentication</span>
                    <SegmentedControl
                      options={[{ value: 'key', label: 'API key' }, { value: 'none', label: 'None' }]}
                      value={authKind}
                      onChange={setAuthKind}
                      testId="connect-auth-kind-seg"
                    />
                  </div>
                </>
              )}

              {showKeyField && (
                <label className="prov-field">
                  <span className="prov-label">{entry.id === 'custom' ? 'API key' : opt.requiresKey ? 'API key' : 'API key (optional)'}</span>
                  <div className="prov-key-wrap">
                    <input
                      className="input mono grow"
                      dir="ltr"
                      type={showKey ? 'text' : 'password'}
                      value={apiKey}
                      onChange={(e) => setApiKey(e.target.value)}
                      placeholder={entry.id === 'custom' ? 'Paste API key (or leave blank)' : 'Paste API key'}
                      autoComplete="off"
                      spellCheck={false}
                      data-testid="connect-api-key-input"
                    />
                    <button type="button" className="prov-eye-btn" onClick={() => setShowKey((v) => !v)} aria-label={showKey ? 'Hide API key' : 'Show API key'}>
                      {showKey ? <EyeOff size={15} /> : <Eye size={15} />}
                    </button>
                  </div>
                  <small className="prov-field-hint">Stored encrypted via macOS Keychain. Never written to settings files or logs.</small>
                </label>
              )}

              {(opt.transportKind === 'api' || opt.transportKind === 'local') && (entry.id === 'custom' || defaultModel || advancedOpen) && (
                <label className="prov-field">
                  <span className="prov-label">Model {entry.id === 'custom' ? '' : '(optional)'}</span>
                  <input
                    className="input mono"
                    dir="ltr"
                    value={defaultModel}
                    onChange={(e) => setDefaultModel(e.target.value)}
                    placeholder={entry.id === 'custom' ? 'Model ID on this server' : 'Auto-select from available models'}
                    data-testid="connect-model-input"
                  />
                </label>
              )}
              {(opt.transportKind === 'api' || opt.transportKind === 'local') && entry.id !== 'custom' && !defaultModel && !advancedOpen && (
                <div className="prov-model-inline-row">
                  <button type="button" className="prov-link-btn" onClick={() => setAdvancedOpen(true)}>Choose a specific model</button>
                </div>
              )}

              <button type="button" className="prov-adv-toggle" onClick={() => setAdvancedOpen((v) => !v)} aria-expanded={advancedOpen} data-testid="connect-advanced-toggle">
                <ChevronDown size={14} style={{ transform: advancedOpen ? 'rotate(180deg)' : 'none' }} />
                Advanced settings
              </button>
              {advancedOpen && (
                <div className="prov-adv-body">
                  {(opt.transportKind === 'cli' || opt.transportKind === 'acp') && (
                    <label className="prov-field">
                      <span className="prov-label">Executable path (optional override)</span>
                      <input className="input mono" dir="ltr" value={binaryPath} onChange={(e) => setBinaryPath(e.target.value)} placeholder={`Auto-detect ${opt.binaryName || opt.binaryCandidates[0] || ''} in PATH`} data-testid="connect-binary-path-input" />
                    </label>
                  )}
                  {(opt.transportKind === 'api' || opt.transportKind === 'local') && (
                    <label className="prov-field">
                      <span className="prov-label">Execution mode</span>
                      <SegmentedControl
                        options={[{ value: 'agent', label: `Agent${opt.supportsToolLoop ? '' : ' (chat only)'}` }, { value: 'chat-only', label: 'Chat only' }]}
                        value={executionMode}
                        onChange={setExecutionMode}
                        testId="connect-execution-mode-seg"
                      />
                    </label>
                  )}
                  {opt.supportsCustomModels && (
                    <label className="prov-field">
                      <span className="prov-label">Custom model IDs (comma separated)</span>
                      <input className="input mono" dir="ltr" value={customModelsText} onChange={(e) => setCustomModelsText(e.target.value)} placeholder="model-a, model-b" data-testid="connect-custom-models-input" />
                    </label>
                  )}
                  <label className="prov-field">
                    <span className="prov-label">Account label</span>
                    <input className="input" value={accountLabel} onChange={(e) => setAccountLabel(e.target.value)} placeholder={opt.defaultAccountLabel} data-testid="connect-account-label-input" />
                  </label>
                </div>
              )}

              {entry.officialLimitations.length > 0 && (
                <div className="prov-billing-note">
                  {entry.officialLimitations[0]}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {phase === 'submitting' && statusLine && (
        <div className="prov-loading-line" role="status"><Loader2 size={14} className="spin" /> {statusLine}</div>
      )}

      {(errorMsg || phase === 'error') && (
        <div className={`prov-error-box prov-error-${errorKind || 'error'}`} role="alert" data-testid="connect-error-state">
          <div className="row" style={{ gap: 8, alignItems: 'flex-start' }}>
            {errorKind === 'timeout' ? <TimerReset size={16} /> : <AlertCircle size={16} />}
            <div className="col fill">
              <b>
                {errorKind === 'timeout' ? 'Connection timed out' : errorKind === 'expired' ? 'Session expired' : errorKind === 'auth' ? 'Authentication failed or required' : 'Connection error'}
              </b>
              {errorMsg && <span>{errorMsg}</span>}
            </div>
          </div>
          {opt.method === 'builtin-kimi' && errorKind === 'auth' && (
            <button type="button" className="btn btn-sm btn-primary mt-8" onClick={() => setLoginModalOpen(true)}>Sign in to Kimi Code</button>
          )}
        </div>
      )}

      {entry.officialDocsUrl && phase !== 'success' && (
        <div className="prov-doc-link-row">
          <button type="button" className="prov-link-btn" onClick={() => void api('openExternalUrl', { url: entry.officialDocsUrl })}>
            Official documentation <ExternalLink size={11} />
          </button>
          {projectId && phase === 'awaiting-auth' && <span className="prov-muted-xs">Browser OAuth uses the official provider page.</span>}
        </div>
      )}
    </Modal>
  );
}
