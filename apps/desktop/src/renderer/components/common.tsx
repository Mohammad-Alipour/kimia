import React, { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Copy, Check, X, WrapText } from 'lucide-react';
import { tokenizeCode, langDisplayName } from '../code-highlight.js';
import { statusLabel, statusTone, api } from '../api.js';
import { localizeStatus, bi } from '../i18n.js';
import { useApp } from '../store.js';

export function StatusDot({ status }: { status: string }): React.ReactElement {
  const { lang } = useApp();
  const lbl = localizeStatus(status, lang, statusLabel(status));
  return <span className={`status-dot ${status}`} aria-label={lbl} title={lbl} />;
}

export function Badge({ children, tone }: { children: React.ReactNode; tone?: 'ok' | 'warn' | 'danger' | 'info' | 'muted' }): React.ReactElement {
  return <span className={`badge ${tone ?? 'muted'}`}>{children}</span>;
}

export function StatusBadge({ status }: { status: string }): React.ReactElement {
  const { lang } = useApp();
  return <Badge tone={statusTone(status)}>{localizeStatus(status, lang, statusLabel(status))}</Badge>;
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

export function Modal({
  title,
  children,
  onClose,
  footer,
  wide,
  testId,
}: {
  title: React.ReactNode;
  children: React.ReactNode;
  onClose?: () => void;
  footer?: React.ReactNode;
  wide?: boolean;
  testId?: string;
}): React.ReactElement {
  const { t } = useApp();
  const panelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    panelRef.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && onClose) {
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key === 'Tab' && panelRef.current) {
        const items = Array.from(panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.offsetParent !== null);
        if (items.length === 0) return;
        const first = items[0]!;
        const last = items[items.length - 1]!;
        if (e.shiftKey && (document.activeElement === first || !panelRef.current.contains(document.activeElement))) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      prev?.focus?.();
    };
  }, [onClose]);

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && onClose) onClose();
      }}
    >
      <div ref={panelRef} className={`modal-panel ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : 'Dialog'} data-testid={testId}>
        <div className="modal-header">
          <strong>{title}</strong>
          {onClose && (
            <button type="button" className="icon-btn" onClick={onClose} aria-label={t('closeDialog')}>
              <X size={15} />
            </button>
          )}
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-footer">{footer}</div>}
      </div>
    </div>
  );
}

export function CopyButton({ text, label }: { text: string; label?: string }): React.ReactElement {
  const { t } = useApp();
  const [copied, setCopied] = useState(false);
  const baseLabel = label ?? t('copyAction');
  return (
    <button
      type="button"
      className="btn btn-sm code-copy-btn"
      onClick={async (e) => {
        e.stopPropagation();
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } catch {
          // clipboard may be unavailable in some contexts
        }
      }}
    >
      {copied ? <Check size={12} /> : <Copy size={12} />}
      {copied ? t('copiedAction') : baseLabel}
    </button>
  );
}

function extractCodeText(node: unknown): string {
  try {
    const arr = Array.isArray(node) ? node : [node];
    return arr.map((c: any) => {
      if (c == null) return '';
      if (typeof c === 'string') return c;
      if (typeof c === 'number') return String(c);
      if (Array.isArray(c.props?.children) || typeof c.props?.children === 'string') return extractCodeText(c.props.children);
      return '';
    }).join('');
  } catch {
    return '';
  }
}

function CodeBlock({ children }: { children?: React.ReactNode }): React.ReactElement {
  const { t, lang } = useApp();
  const [wrap, setWrap] = useState(false);
  const raw = extractCodeText(children).replace(/\n$/, '');
  let langTag = '';
  try {
    const arr = Array.isArray(children) ? children : [children];
    const first = arr[0] as { props?: { className?: string } } | undefined;
    const m = first?.props?.className?.match(/language-([\w+-]+)/);
    langTag = m ? m[1]! : '';
  } catch { langTag = ''; }
  const tokens = tokenizeCode(raw, langTag);
  return (
    <div className="code-wrap" dir="ltr">
      <div className="code-bar" dir="ltr">
        <span className="code-lang mono">{langDisplayName(langTag)}</span>
        <div className="code-actions">
          <button
            type="button"
            className={`btn btn-sm code-wrap-toggle ${wrap ? 'active' : ''}`}
            aria-pressed={wrap}
            aria-label={wrap ? bi(lang, 'Disable line wrap', 'غیرفعال کردن چینش خط') : bi(lang, 'Wrap long lines', 'شکستن خطوط بلند')}
            title={bi(lang, 'Wrap long lines', 'شکستن خطوط بلند')}
            onClick={() => setWrap((v) => !v)}
          >
            <WrapText size={13} />
            <span>{bi(lang, 'Wrap', 'چینش')}</span>
          </button>
          <CopyButton text={raw} label={t('copyAction')} />
        </div>
      </div>
      <pre dir="ltr" className={wrap ? 'wrap-code' : undefined}>
        <code className="code-block-code" dir="ltr">
          {tokens.map((tk, idx) => tk.k === 'plain' ? tk.v : <span key={idx} className={`tok-${tk.k}`}>{tk.v}</span>)}
        </code>
      </pre>
    </div>
  );
}

export function Markdown({ content }: { content: string }): React.ReactElement {
  return (
    <div className="md msg-content">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          pre({ children }: { children?: React.ReactNode }) {
            return <CodeBlock>{children}</CodeBlock>;
          },
          table({ children }: { children?: React.ReactNode }) {
            return (
              <div className="md-table-wrap">
                <table>{children}</table>
              </div>
            );
          },
          code({ children }) {
            return <code dir="ltr">{children}</code>;
          },
          p({ children }) {
            return <p dir="auto">{children}</p>;
          },
          h1({ children }) {
            return <h1 dir="auto">{children}</h1>;
          },
          h2({ children }) {
            return <h2 dir="auto">{children}</h2>;
          },
          h3({ children }) {
            return <h3 dir="auto">{children}</h3>;
          },
          h4({ children }) {
            return <h4 dir="auto">{children}</h4>;
          },
          li({ children }) {
            return <li dir="auto">{children}</li>;
          },
          a({ href, children }) {
            return (
              <a
                href={href}
                onClick={(e) => {
                  e.preventDefault();
                  if (href && /^https?:\/\//i.test(href)) void api('openExternalUrl', { url: href });
                }}
              >
                {children}
              </a>
            );
          },
          img({ alt }) {
            return <span className="small muted">[image: {alt ?? 'image'}]</span>;
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}

export function EmptyState({ title, body, action }: { title: string; body?: string; action?: React.ReactNode }): React.ReactElement {
  return (
    <div className="empty-state">
      <div className="empty-state-title">{title}</div>
      {body && (
        <div className="small muted empty-state-body">
          {body}
        </div>
      )}
      {action && <div className="mt-8">{action}</div>}
    </div>
  );
}

export function LoadingLine({ label }: { label?: string }): React.ReactElement {
  const { t } = useApp();
  return (
    <div className="muted small loading-line" role="status">
      <span className="loading-dot" aria-hidden="true" />
      {label ?? t('loadingAction')}
    </div>
  );
}

export function ConfirmModal({
  title,
  body,
  confirmLabel,
  danger,
  onConfirm,
  onCancel,
}: {
  title: string;
  body: React.ReactNode;
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}): React.ReactElement {
  const { t } = useApp();
  return (
    <Modal
      title={title}
      onClose={onCancel}
      footer={
        <>
          <button className="btn" onClick={onCancel}>
            {t('cancelAction')}
          </button>
          <button className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`} onClick={onConfirm} data-testid="confirm-modal-ok">
            {confirmLabel ?? t('confirmAction')}
          </button>
        </>
      }
    >
      <div>{body}</div>
    </Modal>
  );
}
