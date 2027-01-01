import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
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
  const [pos, setPos] = useState<{ left: number; top: number; width: number; maxHeight: number }>({ left: 0, top: 0, width: 260, maxHeight: 260 });
  const wrapRef = useRef<HTMLDivElement>(null);
  const trigRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);

  const updatePos = useCallback(() => {
    const t = trigRef.current;
    if (!t) return;
    const r = t.getBoundingClientRect();
    if (r.width === 0) { setOpen(false); return; }
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.min(Math.max(r.width, 220), Math.min(290, vw - 16));
    const estH = Math.min(300, Math.max(56, items.length * 36 + (allowEmpty ? 36 : 0) + (items.length > 8 ? 42 : 0) + 12));
    const spaceBelow = vh - r.bottom - 12;
    const spaceAbove = r.top - 12;
    const openUp = spaceBelow < Math.min(estH, 240) && spaceAbove > spaceBelow;
    const maxHeight = Math.max(80, Math.min(300, openUp ? spaceAbove : spaceBelow));
    const top = openUp ? Math.max(8, r.top - 5 - Math.min(estH, maxHeight)) : r.bottom + 5;
    const left = Math.max(8, Math.min(r.right - width, vw - width - 8));
    setPos({ left, top, width, maxHeight });
  }, [items.length, allowEmpty]);

  useEffect(() => {
    if (!open) return;
    updatePos();
    const onReposition = () => { requestAnimationFrame(updatePos); };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
        trigRef.current?.focus();
      }
    };
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (target && (wrapRef.current?.contains(target) || popRef.current?.contains(target))) return;
      setOpen(false);
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('mousedown', onDown);
    window.addEventListener('resize', onReposition);
    window.addEventListener('scroll', onReposition, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('resize', onReposition);
      window.removeEventListener('scroll', onReposition, true);
    };
  }, [open, updatePos]);

  const filtered = q.trim()
    ? items.filter((i) => `${i.label} ${i.value}`.toLowerCase().includes(q.trim().toLowerCase()))
    : items;
  const current = items.find((i) => i.value === value);

  return (
    <div className="prov-menu-wrap" ref={wrapRef}>
      <button
        ref={trigRef}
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
      {open && createPortal(
        <div
          ref={popRef}
          className="prov-menu-pop"
          role="listbox"
          aria-label={placeholder}
          data-testid={testId ? `${testId}-menu` : undefined}
          style={{ position: 'fixed', left: pos.left, top: pos.top, right: 'auto', width: pos.width, maxHeight: pos.maxHeight, zIndex: 420 }}
        >
          {items.length > 8 && (
            <div className="prov-menu-search">
              <Search size={13} />
              <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={searchPlaceholder} />
            </div>
          )}
          <div className="prov-menu-list" style={{ maxHeight: Math.max(44, pos.maxHeight - (items.length > 8 ? 42 : 8)) }}>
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
        </div>,
        document.body,
      )}
    </div>
  );
}
