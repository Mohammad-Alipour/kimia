import React, { useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, BookOpen, X } from 'lucide-react';
import Markdown from 'react-markdown';
import { api } from '../api.js';
import { t } from '../i18n.js';
import { useApp } from '../store.js';
import { useUpdateState } from '../useUpdates.js';
import './release-notes.css';

const installed = __KIMIA_RELEASE__;

interface ReleaseNotesProps {
  version: string;
  notes: string;
  highlights?: string;
  onDismiss: () => void;
}

export function ReleaseNotesDialog({ version, notes, highlights, onDismiss }: ReleaseNotesProps): React.ReactElement {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [details, setDetails] = useState(!highlights);
  const title = details ? t('releaseNotesLabel') : t('whatsNew');

  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  useLayoutEffect(() => {
    content.current?.scrollTo(0, 0);
    if (details) content.current?.focus();
    else heading.current?.focus();
  }, [details]);

  return (
    <dialog
      ref={dialog}
      className="release-notes"
      aria-labelledby="release-notes-title"
      data-testid="release-notes-dialog"
      onCancel={(event) => {
        event.preventDefault();
        onDismiss();
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <header>
        <img src="./icons/icon-dark.png" alt="" width={48} height={48} />
        <div>
          <span className="release-version">Kimia v{version}</span>
          <h1 ref={heading} tabIndex={-1} id="release-notes-title">{title}</h1>
        </div>
        <button className="kb-icon-btn" aria-label={t('closeReleaseNotes')} onClick={onDismiss}>
          <X size={18} />
        </button>
      </header>
      <div ref={content} className="release-content" tabIndex={0} role="region" aria-label={title}>
        <Markdown
          skipHtml
          allowedElements={['h1', 'h2', 'h3', 'h4', 'p', 'ul', 'ol', 'li', 'strong', 'em', 'code', 'pre', 'blockquote', 'br']}
          unwrapDisallowed
          components={{
            h1: ({ children }) => <h2 dir="auto">{children}</h2>,
            h2: ({ children }) => <h2 dir="auto">{children}</h2>,
            h3: ({ children }) => <h3 dir="auto">{children}</h3>,
            h4: ({ children }) => <h3 dir="auto">{children}</h3>,
            p: ({ children }) => <p dir="auto">{children}</p>,
            li: ({ children }) => <li dir="auto">{children}</li>,
            code: ({ children }) => <code dir="ltr">{children}</code>,
          }}
        >{details ? notes : highlights}</Markdown>
      </div>
      <footer>
        {highlights && notes && (
          <button className="btn btn-ghost" onClick={() => setDetails(!details)}>
            {details ? <ArrowLeft size={16} /> : <BookOpen size={16} />}
            {details ? t('backToHighlights') : t('fullReleaseNotes')}
          </button>
        )}
        <button className="btn btn-primary" onClick={onDismiss}>{t('releaseDone')}</button>
      </footer>
    </dialog>
  );
}

export function WhatsNew(): React.ReactElement | null {
  const update = useUpdateState();
  const { showToast, agentModal, loginModalOpen, quickSwitchOpen } = useApp();
  const [dismissed, setDismissed] = useState(false);
  if (!update?.showWhatsNew || dismissed || agentModal || loginModalOpen || quickSwitchOpen) return null;
  if (installed.version !== update.currentVersion || !(installed.highlights || installed.notes)) return null;

  const dismiss = () => {
    setDismissed(true);
    void api('updatesDismissWhatsNew', { version: installed.version })
      .catch(() => showToast(t('releaseDismissError')));
  };
  return <ReleaseNotesDialog {...installed} onDismiss={dismiss} />;
}

export function ReleaseNotesButton({ version, notes }: { version?: string; notes?: string }): React.ReactElement | null {
  const [open, setOpen] = useState(false);
  const release = version ? { version, notes: notes ?? '', highlights: '' } : installed;
  if (!release.notes && !release.highlights) return null;
  return (
    <>
      <button className="btn btn-sm btn-ghost" onClick={() => setOpen(true)} data-testid={version ? 'updates-release-notes' : 'updates-whats-new'}>
        {version ? t('releaseNotesLabel') : t('whatsNew')} <ArrowRight size={14} />
      </button>
      {open && <ReleaseNotesDialog {...release} onDismiss={() => setOpen(false)} />}
    </>
  );
}
