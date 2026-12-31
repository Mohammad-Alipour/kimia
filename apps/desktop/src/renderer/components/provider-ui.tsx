import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Search } from 'lucide-react';
import { providerConnectionStateLabel, type ProviderConnectionState } from '@kimi-bot/protocol';
import { PROVIDER_BRAND_ICONS } from './provider-brand-icons.js';

const BRAND_ALIAS: Record<string, string> = {
  'moonshot-kimi': 'kimi',
  gemini: 'gemini',
  google: 'google',
  kimi: 'kimi',
  moonshot: 'moonshot',
  groq: 'groq',
  antigravity: 'antigravity',
};

export function resolveBrandKey(raw?: string | null): string {
  if (!raw) return 'custom';
  if (PROVIDER_BRAND_ICONS[raw]) return raw;
  return BRAND_ALIAS[raw] || 'custom';
}

export function ProviderIcon({ brandKey, size = 32, iconSize }: { brandKey?: string | null; size?: number; iconSize?: number }): React.ReactElement {
  const key = resolveBrandKey(brandKey);
  if (key === 'gapcode') {
    return (
      <span className="prov-icon" style={{ width: size, height: size, borderRadius: Math.max(7, Math.round(size * 0.27)), overflow: 'hidden' }} aria-hidden="true">
        <img src="./providers/gapgpt-icon-v3.png" alt="" width={Math.round(size * 0.82)} height={Math.round(size * 0.82)} style={{ borderRadius: Math.max(4, Math.round(size * 0.18)), objectFit: 'contain', display: 'block' }} />
      </span>
    );
  }
  const spec = PROVIDER_BRAND_ICONS[key] || PROVIDER_BRAND_ICONS.custom!;
  const inner = iconSize ?? Math.round(size * 0.56);
  return (
    <span className="prov-icon" style={{ width: size, height: size, borderRadius: Math.max(7, Math.round(size * 0.27)) }} aria-hidden="true">
      <svg viewBox={spec.viewBox} width={inner} height={inner} fill="currentColor" focusable="false">
        <path d={spec.path} fillRule="evenodd" clipRule="evenodd" />
      </svg>
    </span>
  );
}

export function ProviderStatusLabel({ status, className = '' }: { status: ProviderConnectionState; className?: string }): React.ReactElement {
  const tone = status === 'ready' || status === 'connected'
    ? 'ok'
    : status === 'auth_required' || status === 'connection_expired' || status === 'not_connected'
      ? 'warn'
      : status === 'unavailable'
        ? 'danger'
        : 'muted';
  return (
    <span className={`prov-status prov-status-${tone} ${className}`} data-testid={`provider-status-${status}`}>
      <span className="prov-status-dot" aria-hidden="true" />
      <span>{providerConnectionStateLabel(status)}</span>
    </span>
  );
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  testId,
  ariaLabel,
}: {
  options: Array<{ value: T; label: string }>;
  value: T;
  onChange: (v: T) => void;
  testId?: string;
  ariaLabel?: string;
}): React.ReactElement {
  return (
    <div className="prov-seg" role="group" aria-label={ariaLabel} data-testid={testId}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          className={`prov-seg-btn ${value === o.value ? 'active' : ''}`}
          aria-pressed={value === o.value}
          data-value={o.value}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export interface ModelMenuItem {
  value: string;
  label: string;
  hint?: string;
}

export function ModelMenu({
  items,
  value,
  onSelect,
  buttonContent,
  placeholder = 'Select model',
  searchPlaceholder = 'Search models',
  testId,
  allowEmpty,
}: {
  items: ModelMenuItem[];
  value: string;
  onSelect: (value: string) => void;
  buttonContent?: React.ReactNode;
  placeholder?: string;
  searchPlaceholder?: string;
  testId?: string;
  allowEmpty?: boolean;
}): React.ReactElement {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('mousedown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('mousedown', onDown);
    };
  }, [open]);

  const filtered = q.trim()
    ? items.filter((i) => `${i.label} ${i.value}`.toLowerCase().includes(q.trim().toLowerCase()))
    : items;
  const current = items.find((i) => i.value === value);

  return (
    <div className="prov-menu-wrap" ref={wrapRef}>
      <button
        type="button"
        className="prov-menu-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => { setOpen((v) => !v); setQ(''); }}
        data-testid={testId}
      >
        <span className="fill ellipsis">{buttonContent ?? current?.label ?? placeholder}</span>
        <ChevronDown size={14} className="prov-chevron" />
      </button>
      {open && (
        <div className="prov-menu-pop" role="listbox" aria-label={placeholder} data-testid={testId ? `${testId}-menu` : undefined}>
          {items.length > 8 && (
            <div className="prov-menu-search">
              <Search size={13} />
              <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={searchPlaceholder} />
            </div>
          )}
          <div className="prov-menu-list">
            {allowEmpty && (
              <button type="button" role="option" aria-selected={value === ''} className="prov-menu-item" onClick={() => { onSelect(''); setOpen(false); }}>
                <span className="fill">{placeholder}</span>
                {value === '' && <Check size={14} />}
              </button>
            )}
            {filtered.map((it) => (
              <button
                key={it.value || '__default__'}
                type="button"
                role="option"
                aria-selected={value === it.value}
                className="prov-menu-item"
                onClick={() => { onSelect(it.value); setOpen(false); }}
                data-testid={testId ? `${testId}-opt-${it.value || 'default'}` : undefined}
              >
                <span className="col fill">
                  <span className="ellipsis" dir="ltr">{it.label}</span>
                  {it.hint && <small className="prov-muted-xs" dir="ltr">{it.hint}</small>}
                </span>
                {value === it.value && <Check size={14} />}
              </button>
            ))}
            {filtered.length === 0 && <div className="prov-menu-empty">No matching models.</div>}
          </div>
        </div>
      )}
    </div>
  );
}
