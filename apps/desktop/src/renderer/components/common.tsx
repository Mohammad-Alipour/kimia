import React, { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { statusLabel, statusTone } from '../api.js';
import { api } from '../api.js';

export function LogoMark({ size = 26 }: { size?: number }): React.ReactElement {
  return (
    <svg width={size} height={size} viewBox="0 0 1024 1024" fill="none" aria-hidden="true" className="avatar" style={{ borderRadius: size * 0.24, background: '#162932' }}>
      <path d="M 395 333 A 228 228 0 0 1 672 480" stroke="#f4efe5" strokeWidth="62" strokeLinecap="round" />
      <path d="M 814 590 A 300 300 0 0 1 470 780" stroke="#4ec5b1" strokeWidth="62" strokeLinecap="round" />
      <path d="M 260 560 A 372 372 0 0 1 430 150" stroke="#8582e8" strokeWidth="62" strokeLinecap="round" />
      <circle cx="512" cy="512" r="74" fill="#2d9a8e" />
      <circle cx="512" cy="512" r="52" fill="#f4efe5" />
    </svg>
  );
}

function hashSeed(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

const AVATAR_PALETTES = [
  ['#2c7d73', '#7ee2cf', '#163a37'],
  ['#45489c', '#a9abff', '#1e2048'],
  ['#8a5b2a', '#f0c987', '#3a2714'],
  ['#2c6285', '#8fd1f2', '#132c3b'],
  ['#7b3f68', '#eba8d2', '#33192b'],
  ['#3d6e3b', '#a4e39b', '#1b2e1a'],
];

export function GeometricAvatar({ seed, name, size = 30 }: { seed: string; name?: string; size?: number }): React.ReactElement {
  const h = hashSeed(seed || name || 'seed');
  const [bg, fg, dark] = AVATAR_PALETTES[h % AVATAR_PALETTES.length];
  const variant = (h >> 4) % 3;
  const rot = (h >> 8) % 360;
  const id = `g-${(h % 99999).toString(36)}`;
  return (
    <span className="avatar" style={{ width: size, height: size }} aria-hidden="true">
      <svg width={size} height={size} viewBox="0 0 40 40">
        <rect width="40" height="40" rx="9" fill={bg} />
        <defs>
          <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor={bg} />
            <stop offset="100%" stopColor={dark} />
          </linearGradient>
        </defs>
        <rect width="40" height="40" rx="9" fill={`url(#${id})`} />
        {variant === 0 && (
          <g transform={`rotate(${rot} 20 20)`}>
            <circle cx="20" cy="20" r="12" stroke={fg} strokeWidth="4" fill="none" strokeDasharray="48 30" />
            <circle cx="20" cy="20" r="4.5" fill={fg} />
          </g>
        )}
        {variant === 1 && (
          <g transform={`rotate(${rot} 20 20)`}>
            <path d="M8 26 L20 8 L32 26 Z" stroke={fg} strokeWidth="3.5" fill="none" strokeLinejoin="round" />
            <circle cx="20" cy="25" r="3.5" fill={fg} />
          </g>
        )}
        {variant === 2 && (
          <g transform={`rotate(${rot} 20 20)`}>
            <path d="M9 15 A 12 12 0 0 1 31 15" stroke={fg} strokeWidth="4" fill="none" strokeLinecap="round" />
            <path d="M11 26 A 11 11 0 0 0 29 26" stroke={fg} strokeWidth="3" fill="none" strokeLinecap="round" />
            <circle cx="20" cy="20" r="3" fill={fg} />
          </g>
        )}
      </svg>
    </span>
  );
}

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
