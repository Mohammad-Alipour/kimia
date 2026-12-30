import React, { useState } from 'react';
import { Wrench, ChevronDown, ChevronRight, Copy, Check } from 'lucide-react';
import type { Activity } from '../types.js';
import { useApp } from '../store.js';
import { mapToolStatus, type RunStatusKind } from '../file-utils.js';

export function RunStatusChip({ kind }: { kind: RunStatusKind }): React.ReactElement {
  const { t } = useApp();
  const label = kind === 'pending' ? t('runStPending') : kind === 'running' ? t('runStRunning') : kind === 'approval' ? t('runStApproval') : kind === 'completed' ? t('runStCompleted') : kind === 'failed' ? t('runStFailed') : t('runStCancelled');
  return <span className={`kb-status-chip ${kind}`} data-status={kind}>{label}</span>;
}

export function ToolRunCard({ a }: { a: Activity }): React.ReactElement {
  const { t, lang } = useApp();
  const [open, setOpen] = useState(false);
  const [showFull, setShowFull] = useState(false);
  const [copied, setCopied] = useState(false);
  const st = mapToolStatus(a.status);
  const outText = String(a.payload.outputText ?? '');
  const rawInput = a.payload.rawInput;
  const command = rawInput && typeof rawInput === 'object' && typeof (rawInput as Record<string, unknown>).command === 'string'
    ? String((rawInput as Record<string, unknown>).command)
    : null;
  const inputText = rawInput != null ? (typeof rawInput === 'string' ? rawInput : JSON.stringify(rawInput, null, 2)) : '';
  const truncatedOut = !showFull && outText.length > 1400 ? outText.slice(0, 1400) + '\n…' : outText;

  const copyText = async (txt: string) => {
    try { await navigator.clipboard.writeText(txt); setCopied(true); setTimeout(() => setCopied(false), 1400); } catch { /* ignore */ }
  };

  return (
    <div className="kb-toolrun-card" data-testid="tool-activity" data-run-status={st}>
      <button type="button" className="kb-toolrun-head" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        {st === 'running' ? <span className="kb-status-live-dot" /> : <Wrench size={14} className="muted" />}
        <span className="fill ellipsis" dir={command ? 'ltr' : 'auto'}>{command ? command : a.title}</span>
        <RunStatusChip kind={st} />
        {open ? <ChevronDown size={14} className="dim" /> : <ChevronRight size={14} className="dim" />}
      </button>
      {open && (
        <div className="kb-toolrun-body">
          {command && (
            <div className="kb-toolrun-sec">
              <div className="kb-toolrun-sec-head">
                <span>{t('commandLabel')}</span>
                <button type="button" className="kb-msg-copy-btn" onClick={() => void copyText(command)}>{copied ? <Check size={12} /> : <Copy size={12} />} {t('copyAction')}</button>
              </div>
              <pre className="pre-box" dir="ltr">{command}</pre>
            </div>
          )}
          {!command && inputText && (
            <div className="kb-toolrun-sec">
              <div className="kb-toolrun-sec-head"><span>{t('viewDetailsLabel')}</span></div>
              <pre className="pre-box" dir="ltr">{inputText}</pre>
            </div>
          )}
          {outText ? (
            <div className="kb-toolrun-sec">
              <div className="kb-toolrun-sec-head">
                <span>{t('outputLabel')}</span>
                <span className="fill" />
                {outText.length > 1400 && (
                  <button type="button" className="kb-msg-copy-btn" onClick={() => setShowFull((v) => !v)}>{showFull ? t('hideDetailsLabel') : t('showFullLabel')}</button>
                )}
                <button type="button" className="kb-msg-copy-btn" onClick={() => void copyText(outText)}>{t('copyAction')}</button>
              </div>
              <pre className="pre-box" dir="ltr">{truncatedOut}</pre>
            </div>
          ) : !inputText && !command && (
            <div className="small dim">{lang === 'fa' ? 'خروجی‌ای ثبت نشده است.' : 'No output recorded yet.'}</div>
          )}
        </div>
      )}
    </div>
  );
}
