import React, { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { statusLabel, statusTone } from '../api.js';
import { api } from '../api.js';

export function StatusDot({ status }: { status: string }): React.ReactElement {
  return <span className={`status-dot ${status}`} aria-label={statusLabel(status)} title={statusLabel(status)} />;
}

export function Badge({ children, tone }: { children: React.ReactNode; tone?: 'ok' | 'warn' | 'danger' | 'info' | 'muted' }): React.ReactElement {
  return <span className={`badge ${tone ?? 'muted'}`}>{children}</span>;
}

export function StatusBadge({ status }: { status: string }): React.ReactElement {
  return <Badge tone={statusTone(status)}>{statusLabel(status)}</Badge>;
}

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
  const panelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    panelRef.current?.querySelector<HTMLElement>('input, textarea, select, button')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && onClose) onClose();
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
            <button className="icon-btn" onClick={onClose} aria-label="Close dialog">
              ✕
            </button>
          )}
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-footer">{footer}</div>}
      </div>
    </div>
  );
}

export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }): React.ReactElement {
  const [copied, setCopied] = useState(false);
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
      {copied ? 'Copied' : label}
    </button>
  );
}

export function Markdown({ content }: { content: string }): React.ReactElement {
  return (
    <div className="md msg-content" dir="auto">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          pre({ children }) {
            let raw = '';
            try {
              const arr = Array.isArray(children) ? children : [children];
              raw = arr.map((c: any) => (c?.props?.children ? String(c.props.children) : '')).join('');
            } catch {
              raw = '';
            }
            return (
              <div className="code-wrap">
                <CopyButton text={raw.replace(/\n$/, '')} />
                <pre>{children}</pre>
              </div>
            );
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
      <div style={{ fontWeight: 600, fontSize: 15, color: 'var(--text)' }}>{title}</div>
      {body && (
        <div className="small" style={{ maxWidth: 440 }}>
          {body}
        </div>
      )}
      {action && <div className="mt-8">{action}</div>}
    </div>
  );
}

export function LoadingLine({ label = 'Loading…' }: { label?: string }): React.ReactElement {
  return (
    <div className="muted small" role="status" style={{ padding: '16px 0' }}>
      {label}
    </div>
  );
}

export function ConfirmModal({
  title,
  body,
  confirmLabel = 'Confirm',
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
  return (
    <Modal
      title={title}
      onClose={onCancel}
      footer={
        <>
          <button className="btn" onClick={onCancel}>
            Cancel
          </button>
          <button className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`} onClick={onConfirm} data-testid="confirm-modal-ok">
            {confirmLabel}
          </button>
        </>
      }
    >
      <div>{body}</div>
    </Modal>
  );
}
