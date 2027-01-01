import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronsUpDown, Search } from 'lucide-react';

export interface AppSelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

interface PopPos { left: number; top: number; width: number; maxHeight: number }

export function AppSelect({
  value,
  options,
  onChange,
  placeholder = 'Select…',
  testId,
  ariaLabel,
  disabled = false,
  className = '',
  style,
  size = 'md',
}: {
  value: string | number | null | undefined;
  options: AppSelectOption[];
  onChange: (value: string) => void | Promise<void>;
  placeholder?: string;
  testId?: string;
  ariaLabel?: string;
  disabled?: boolean;
  className?: string;
  style?: React.CSSProperties;
  size?: 'sm' | 'md';
}): React.ReactElement {
  const val = value === null || value === undefined ? '' : String(value);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const [pos, setPos] = useState<PopPos>({ left: 0, top: 0, width: 200, maxHeight: 260 });
  const wrapRef = useRef<HTMLDivElement>(null);
  const trigRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const typeaheadRef = useRef<{ text: string; timer: ReturnType<typeof setTimeout> | null }>({ text: '', timer: null });

  const selectedOpt = options.find((o) => o.value === val);
  const displayLabel = selectedOpt ? selectedOpt.label : (val || placeholder);

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return options;
    return options.filter((o) => o.label.toLowerCase().includes(needle));
  }, [options, q]);

  const updatePos = useCallback(() => {
    const t = trigRef.current;
    if (!t) return;
    const r = t.getBoundingClientRect();
    if (r.width === 0) { setOpen(false); return; }
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.min(Math.max(r.width, 176), Math.max(200, vw - 16));
    const bodyH = Math.max(48, Math.min(options.length, 8) * 34 + (options.length > 10 ? 42 : 0));
    const spaceBelow = vh - r.bottom - 12;
    const spaceAbove = r.top - 12;
    const openUp = spaceBelow < Math.min(bodyH, 280) && spaceAbove > spaceBelow;
    const maxHeight = Math.min(300, bodyH + 8, openUp ? spaceAbove : spaceBelow);
    const top = openUp ? Math.max(8, r.top - 6 - maxHeight) : r.bottom + 6;
    const left = Math.max(8, Math.min(r.left, vw - width - 8));
    setPos({ left, top, width, maxHeight });
  }, [options.length]);

  useEffect(() => {
    if (!open) return;
    updatePos();
    const onReposition = () => { requestAnimationFrame(updatePos); };
    const onOutDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (wrapRef.current?.contains(target) || popRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        trigRef.current?.focus();
        return;
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        if (!filtered.length) return;
        setActiveIdx((prev) => {
          let next = prev;
          for (let step = 0; step < filtered.length; step++) {
            next = e.key === 'ArrowDown' ? (next + 1) % filtered.length : (next - 1 + filtered.length) % filtered.length;
            if (!filtered[next]?.disabled) break;
          }
          return next;
        });
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        const pickOpt = filtered[activeIdx] && !filtered[activeIdx].disabled ? filtered[activeIdx] : filtered.find((o) => !o.disabled);
        if (pickOpt) {
          void onChange(pickOpt.value);
          setOpen(false);
          trigRef.current?.focus();
        }
        return;
      }
      if (e.key === 'Tab') setOpen(false);
    };
    window.addEventListener('mousedown', onOutDown, true);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onReposition);
    window.addEventListener('scroll', onReposition, true);
    const focusT = setTimeout(() => {
      if (options.length > 10) searchRef.current?.focus();
      else popRef.current?.focus();
    }, 10);
    return () => {
      clearTimeout(focusT);
      window.removeEventListener('mousedown', onOutDown, true);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onReposition);
      window.removeEventListener('scroll', onReposition, true);
    };
  }, [open, filtered, activeIdx, options.length, onChange, updatePos]);

  useEffect(() => {
    if (!open || !listRef.current) return;
    const el = listRef.current.querySelectorAll<HTMLElement>('[role="option"]')[activeIdx];
    el?.scrollIntoView({ block: 'nearest' });
  }, [activeIdx, open]);

  const pick = (opt: AppSelectOption) => {
    if (opt.disabled) return;
    void onChange(opt.value);
    setOpen(false);
    trigRef.current?.focus();
  };

  const openMenu = () => {
    if (disabled) return;
    setQ('');
    setActiveIdx(Math.max(0, options.findIndex((o) => o.value === val)));
    setOpen(true);
  };

  const onTriggerKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (open) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openMenu();
      return;
    }
    if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      const ta = typeaheadRef.current;
      ta.text += e.key.toLowerCase();
      if (ta.timer) clearTimeout(ta.timer);
      ta.timer = setTimeout(() => { ta.text = ''; }, 600);
      const match = options.find((o) => !o.disabled && o.label.toLowerCase().startsWith(ta.text));
      if (match) void onChange(match.value);
    }
  };

  return (
    <div ref={wrapRef} className={`app-select-wrap ${style?.width === 'auto' ? 'auto-w' : ''} ${className}`} style={style}>
      <button
        ref={trigRef}
        type="button"
        className={`app-select-trigger ${size === 'sm' ? 'sm' : ''}`}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        data-testid={testId}
        onClick={() => (open ? setOpen(false) : openMenu())}
        onKeyDown={onTriggerKeyDown}
      >
        <span className={`app-select-label ellipsis ${!selectedOpt && !val ? 'placeholder' : ''}`}>{displayLabel}</span>
        <ChevronsUpDown size={size === 'sm' ? 12 : 13} className="app-select-chev" />
      </button>
      {open && typeof document !== 'undefined' && createPortal(
        <div
          ref={popRef}
          className="app-select-pop"
          style={{ left: pos.left, top: pos.top, width: pos.width, maxHeight: pos.maxHeight }}
          role="listbox"
          tabIndex={-1}
          aria-label={ariaLabel || placeholder}
          data-testid={testId ? `${testId}-popover` : undefined}
          data-app-select-popover="1"
          onMouseDown={(e) => e.stopPropagation()}
          onMouseDownCapture={(e) => e.stopPropagation()}
        >
          {options.length > 10 && (
            <div className="app-select-search">
              <Search size={13} />
              <input
                ref={searchRef}
                value={q}
                onChange={(e) => { setQ(e.target.value); setActiveIdx(0); }}
                placeholder="Search…"
                data-testid={testId ? `${testId}-search` : undefined}
              />
            </div>
          )}
          <div className="app-select-list" ref={listRef}>
            {filtered.map((o, idx) => {
              const isSel = o.value === val;
              return (
                <button
                  key={o.value || '__empty__'}
                  type="button"
                  role="option"
                  aria-selected={isSel}
                  disabled={o.disabled}
                  className={`app-select-item ${isSel ? 'selected' : ''} ${idx === activeIdx ? 'active' : ''}`}
                  onMouseEnter={() => setActiveIdx(idx)}
                  onClick={() => pick(o)}
                  data-testid={testId ? `${testId}-option-${o.value || '__empty'}` : undefined}
                  data-value={o.value}
                >
                  <span className="ellipsis grow">{o.label}</span>
                  {isSel && <Check size={13} />}
                </button>
              );
            })}
            {filtered.length === 0 && <div className="app-select-empty">No matching options</div>}
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
