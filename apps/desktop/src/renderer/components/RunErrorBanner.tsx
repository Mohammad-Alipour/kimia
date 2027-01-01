import React, { useState } from 'react';
import { AlertTriangle, RotateCw, PlusCircle, Copy, Check, ChevronDown, ChevronUp } from 'lucide-react';
import { useApp } from '../store.js';
import { api } from '../api.js';
import type { PresentedRunError } from '../run-error-presentation.js';

export function RunErrorBanner({ err, conversationId }: { err: PresentedRunError; conversationId: string }): React.ReactElement {
  const { t, showToast, reloadActiveConversation } = useApp();
  const [busy, setBusy] = useState<'resume' | 'new' | null>(null);
  const [showDetails, setShowDetails] = useState(false);
  const [copied, setCopied] = useState(false);

  const title = err.category === 'session_stale' ? t('runErrSessionTitle') : err.category === 'auth' ? t('runErrAuthTitle') : err.category === 'timeout' ? 'Turn timed out — recovery required' : t('runErrGenericTitle');
  const body = err.category === 'session_stale'
    ? t('runErrSessionBody')
    : err.category === 'auth'
      ? t('runErrAuthBody')
      : err.category === 'timeout'
        ? 'The turn outcome and side effects are uncertain. New work on this session is paused until you start a new session or retry the session below.'
        : ('Your local chat history is kept. You can send a new message or inspect the technical details below.');

  const runRecovery = async (mode: 'resume' | 'new') => {
    setBusy(mode);
    try {
      await api('conversationRecoverSession', { conversationId, mode });
      await reloadActiveConversation();
      showToast(mode === 'new' ? t('newSessionToast') : t('retryToast'));
    } catch (e) {
      showToast((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const copyDetails = async () => {
    try {
      await navigator.clipboard.writeText(err.rawMessage);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* clipboard unavailable */ }
  };

  return (
    <div className="kb-run-error-card" role="alert" data-testid="run-error-banner" data-error-category={err.category} dir="auto">
      <div className="kb-run-error-head">
        <span className="kb-run-error-icon"><AlertTriangle size={17} /></span>
        <strong className="kb-run-error-title">{title}</strong>
      </div>
      <p className="kb-run-error-body">{body}</p>
      <div className="kb-run-error-actions">
        {err.canRecoverSession && (
          <button type="button" className="btn btn-sm btn-primary" disabled={busy !== null} onClick={() => void runRecovery('new')} data-testid="new-session-btn">
            <PlusCircle size={14} /> {t('runErrNewSession')}
          </button>
        )}
        {err.canRecoverSession && (
          <button type="button" className="btn btn-soft btn-sm" disabled={busy !== null} onClick={() => void runRecovery('resume')} data-testid="retry-session-btn">
            <RotateCw size={13} className={busy ? 'spin' : ''} /> {t('runErrRetry')}
          </button>
        )}
        <button type="button" className="kb-voice-bar-btn" onClick={copyDetails} data-testid="copy-error-details-btn">
          {copied ? <Check size={13} /> : <Copy size={13} />} {t('runErrDetailsCopy')}
        </button>
      </div>
      <button type="button" className="kb-run-error-details-toggle" onClick={() => setShowDetails((v) => !v)} aria-expanded={showDetails} data-testid="toggle-error-details-btn">
        {showDetails ? <ChevronUp size={13} /> : <ChevronDown size={13} />} {t('runErrTechnical')}
      </button>
      {showDetails && <pre className="kb-run-error-pre" dir="ltr" data-testid="error-technical-pre">{err.rawMessage}</pre>}
    </div>
  );
}
