import React, { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, Download, Pin, FileText, Send, RotateCw, X, AlertTriangle, CornerUpLeft } from 'lucide-react';
import type { Artifact } from '../types.js';
import { api } from '../api.js';
import { useApp } from '../store.js';
import { tokenizeCode, langDisplayName } from '../code-highlight.js';

type PreviewData =
  | { type: 'text'; text: string; name: string }
  | { type: 'image'; dataUrl: string; name: string }
  | { type: 'too_large' | 'binary'; sizeBytes: number; name: string };

export function FilePreviewView({ artifactId, knownArtifact, onClose, onReplyInMainChat, onAskInChat }: {
  artifactId: string;
  knownArtifact?: Artifact | null;
  onClose: () => void;
  onReplyInMainChat: (artifactId: string, name: string) => void;
  onAskInChat: (artifactId: string, name: string, text: string) => Promise<void>;
}): React.ReactElement {
  const { t, showToast, activeConversationId } = useApp();
  const [data, setData] = useState<PreviewData | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [pinned, setPinned] = useState<boolean>(() => {
    try { return (JSON.parse(localStorage.getItem('kb.pinnedFiles.v1') || '[]') as string[]).includes(artifactId); } catch { return false; }
  });
  const [msg, setMsg] = useState('');
  const [sending, setSending] = useState(false);

  const name = data?.name ?? knownArtifact?.name ?? 'File';
  const langTag = (name.split('.').pop() || '').toLowerCase();

  const load = useCallback(async () => {
    setLoading(true);
    setErr(null);
    try {
      const r = await api('artifactPreview', { artifactId });
      setData(r as PreviewData);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [artifactId]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); onClose(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const togglePin = () => {
    let next: string[] = [];
    try { next = JSON.parse(localStorage.getItem('kb.pinnedFiles.v1') || '[]') as string[]; } catch { next = []; }
    const isPin = !next.includes(artifactId);
    next = isPin ? [...next, artifactId] : next.filter((x) => x !== artifactId);
    try { localStorage.setItem('kb.pinnedFiles.v1', JSON.stringify(next)); } catch { /* ignore */ }
    setPinned(isPin);
  };

  const download = async () => {
    try {
      const r = await api('artifactExport', { artifactId });
      if (r?.exportedTo) showToast(r.exportedTo);
    } catch (e) {
      showToast((e as Error).message);
    }
  };

  const sendAsk = async () => {
    const trimmed = msg.trim();
    if (!trimmed || !activeConversationId) return;
    setSending(true);
    try {
      await onAskInChat(artifactId, name, trimmed);
      onClose();
    } catch (e) {
      showToast((e as Error).message);
    } finally {
      setSending(false);
    }
  };

  const lines = data?.type === 'text' ? data.text.split('\n') : [];

  return (
    <div className="kb-file-preview-page" data-testid="file-preview-page">
      <div className="kb-file-preview-head">
        <button type="button" className="kb-icon-btn" onClick={onClose} title={t('backToChat')} aria-label={t('backToChat')} data-testid="file-preview-back-btn">
          <ArrowLeft size={17} />
        </button>
        <FileText size={15} className="muted" />
        <span className="kb-file-preview-name" dir="ltr">{name}</span>
        {knownArtifact?.sizeBytes != null && <span className="small dim mono" dir="ltr">{knownArtifact.sizeBytes} B</span>}
        {data && data.type === 'text' && <span className="kb-tier-tag" dir="ltr">{langDisplayName(langTag)}</span>}
        <span className="fill" />
        <button type="button" className={`kb-icon-btn ${pinned ? 'active' : ''}`} onClick={togglePin} aria-label={pinned ? t('unpinFileAction') : t('pinFileAction')} title={pinned ? t('unpinFileAction') : t('pinFileAction')} data-testid="file-preview-pin-btn">
          <Pin size={15} />
        </button>
        <button type="button" className="kb-icon-btn" onClick={() => void download()} aria-label={t('downloadFileAction')} title={t('downloadFileAction')} data-testid="file-preview-download-btn">
          <Download size={16} />
        </button>
        <button type="button" className="kb-icon-btn" onClick={onClose} aria-label={t('closeAction')} title={t('backToChat')} data-testid="file-preview-close-btn">
          <X size={18} />
        </button>
      </div>

      <div className="kb-file-preview-body">
        {loading && <div className="kb-file-state muted" role="status" data-testid="file-preview-loading">{t('filePreviewLoading')}</div>}
        {!loading && err && (
          <div className="kb-file-state" role="alert" data-testid="file-preview-error">
            <AlertTriangle size={20} className="red" />
            <p>{t('filePreviewErrorTitle')}</p>
            <p className="small dim mono" dir="ltr">{err}</p>
            <button type="button" className="btn btn-sm btn-primary" onClick={() => void load()}><RotateCw size={13} /> {t('retryAction')}</button>
          </div>
        )}
        {!loading && !err && data?.type === 'image' && (
          <div className="kb-file-img-wrap"><img src={data.dataUrl} alt={data.name} /></div>
        )}
        {!loading && !err && data?.type === 'text' && (
          <div className="kb-code-lines" data-testid="file-preview-code">
            {lines.map((line, idx) => (
              <div key={idx} className="kb-code-line">
                <span className="kb-code-ln">{idx + 1}</span>
                <span className="kb-code-lc">
                  {tokenizeCode(line, langTag).map((tk, i) => tk.k === 'plain' ? tk.v : <span key={i} className={`tok-${tk.k}`}>{tk.v}</span>)}
                  {line.length === 0 ? ' ' : ''}
                </span>
              </div>
            ))}
          </div>
        )}
        {!loading && !err && (data?.type === 'binary' || data?.type === 'too_large') && (
          <div className="kb-file-state">
            <p className="muted">{t('binaryOrLargeFileLabel')}</p>
            <button type="button" className="btn btn-sm btn-primary" onClick={() => void download()}><Download size={13} /> {t('downloadFileAction')}</button>
          </div>
        )}
      </div>

      <div className="kb-file-preview-composer-wrap">
        <div className="kb-file-preview-composer">
          <div className="kb-file-context-chip">
            <FileText size={13} /> <span className="ellipsis" dir="ltr">{name}</span>
            <span className="fill" />
            <button type="button" className="kb-chip-x" onClick={() => { onReplyInMainChat(artifactId, name); onClose(); }} title={t('askAboutFileLabel')} aria-label={t('askAboutFileLabel')} data-testid="file-preview-continue-in-chat-btn"><CornerUpLeft size={13} /></button>
            <button type="button" className="kb-chip-x" onClick={onClose} aria-label={t('closeAction')}><X size={12} /></button>
          </div>
          <div className="kb-file-composer-row">
            <input
              className="kb-file-composer-input"
              value={msg}
              onChange={(e) => setMsg(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); void sendAsk(); } }}
              placeholder={activeConversationId ? t('askInFilePreviewPh', { name }) : t('selectBotPrompt')}
              dir="auto"
              disabled={!activeConversationId || sending}
              data-testid="file-preview-input"
            />
            <button type="button" className="kb-send" disabled={!msg.trim() || !activeConversationId || sending} onClick={() => void sendAsk()} aria-label={t('sendMessageAria')} data-testid="file-preview-send-btn">
              <Send size={13} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
