import React, { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export type MenuPlacement = 'top' | 'bottom' | 'right';

const ITEM_SELECTOR = 'button[role="menuitem"]:not([disabled]), [role="menuitem"]:not([aria-disabled="true"])';

export function FloatingMenu({
  anchorRef,
  point,
  placement = 'bottom',
  align = 'start',
  matchAnchorWidth = false,
  className = '',
  style,
  onClose,
  role = 'menu',
  label,
  testId,
  autoFocus = true,
  children,
}: {
  anchorRef?: React.RefObject<HTMLElement | null>;
  point?: { x: number; y: number };
  placement?: MenuPlacement;
  align?: 'start' | 'end';
  matchAnchorWidth?: boolean;
  className?: string;
  style?: React.CSSProperties;
  onClose: () => void;
  role?: 'menu' | 'dialog';
  label?: string;
  testId?: string;
  autoFocus?: boolean;
  children: React.ReactNode;
}): React.ReactElement | null {
  const menuRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [pos, setPos] = useState<{ left: number; top: number; width?: number; up: boolean; ready: boolean }>({
    left: 8,
    top: 8,
    up: placement === 'top',
    ready: false,
  });
  const posRef = useRef(pos);

  useLayoutEffect(() => {
    let raf = 0;
    const compute = () => {
      const el = menuRef.current;
      if (!el) return;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const rect = el.getBoundingClientRect();
      const w = matchAnchorWidth ? Math.max(rect.width, anchorRef?.current?.getBoundingClientRect().width ?? rect.width) : rect.width;
      const h = Math.min(rect.height, vh - 16);
      let left = 8;
      let top = 8;
      let up = false;

      if (point) {
        left = point.x;
        top = point.y;
        if (left + w > vw - 8) left = left - w > 8 ? left - w : vw - w - 8;
        if (top + h > vh - 8) {
          const above = point.y - h - 4;
          top = above >= 8 ? above : vh - h - 8;
          up = above >= 8;
        }
      } else {
        const anchor = anchorRef?.current;
        if (anchor) {
          const a = anchor.getBoundingClientRect();
          if (placement === 'top') {
            top = a.top - h - 6;
            if (top < 8) { top = a.bottom + 6; up = false; } else { up = true; }
          } else if (placement === 'right') {
            left = a.right + 8;
            if (left + w > vw - 8) left = Math.max(8, a.left - w - 8);
            top = a.top;
          } else {
            top = a.bottom + 6;
            if (top + h > vh - 8) {
              const above = a.top - h - 6;
              if (above >= 8) { top = above; up = true; }
            }
          }
          if (placement !== 'right') {
            left = align === 'end' ? a.right - w : a.left;
          }
          if (placement === 'right') {
            if (top + h > vh - 8) top = vh - h - 8;
          }
        }
      }
      left = Math.min(Math.max(8, left), Math.max(8, vw - w - 8));
      top = Math.min(Math.max(8, top), Math.max(8, vh - h - 8));
      const next = { left: Math.round(left), top: Math.round(top), width: matchAnchorWidth ? Math.round(w) : undefined, up, ready: true };
      posRef.current = next;
      setPos(next);
    };

    compute();
    raf = requestAnimationFrame(compute);

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
        anchorRef?.current?.focus?.();
        return;
      }
      if (e.key === 'Tab') {
        onCloseRef.current();
        return;
      }
      const el = menuRef.current;
      if (!el || el.getAttribute('role') !== 'menu') return;
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;
      const items = Array.from(el.querySelectorAll<HTMLElement>(ITEM_SELECTOR)).filter((n) => n.offsetParent !== null);
      if (!items.length) return;
      e.preventDefault();
      const activeIdx = items.indexOf(document.activeElement as HTMLElement);
      let nextIdx = activeIdx;
      if (e.key === 'ArrowDown') nextIdx = activeIdx < 0 ? 0 : (activeIdx + 1) % items.length;
      else if (e.key === 'ArrowUp') nextIdx = activeIdx < 0 ? items.length - 1 : (activeIdx - 1 + items.length) % items.length;
      else if (e.key === 'Home') nextIdx = 0;
      else if (e.key === 'End') nextIdx = items.length - 1;
      items[nextIdx]?.focus();
    };

    const onDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (menuRef.current?.contains(target)) return;
      if (anchorRef?.current?.contains(target)) return;
      onCloseRef.current();
    };

    const onScroll = (e: Event) => {
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) return;
      if (point) { onCloseRef.current(); return; }
      if (anchorRef?.current && !anchorRef.current.isConnected) { onCloseRef.current(); return; }
      compute();
    };

    const onContext = (e: MouseEvent) => {
      if (menuRef.current?.contains(e.target as Node)) return;
      onCloseRef.current();
    };

    window.addEventListener('keydown', onKey, true);
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('contextmenu', onContext, true);
    window.addEventListener('resize', compute);
    document.addEventListener('scroll', onScroll, true);

    const focusTimer = autoFocus && role === 'menu'
      ? setTimeout(() => {
          const el = menuRef.current;
          if (!el) return;
          const first = el.querySelector<HTMLElement>(ITEM_SELECTOR);
          first?.focus();
        }, 0)
      : null;

    return () => {
      cancelAnimationFrame(raf);
      if (focusTimer) clearTimeout(focusTimer);
      window.removeEventListener('keydown', onKey, true);
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('contextmenu', onContext, true);
      window.removeEventListener('resize', compute);
      document.removeEventListener('scroll', onScroll, true);
    };
  }, [placement, align, matchAnchorWidth, point?.x, point?.y, role, autoFocus, anchorRef]);

  return createPortal(
    <div
      ref={menuRef}
      role={role}
      aria-orientation={role === 'menu' ? 'vertical' : undefined}
      aria-label={label}
      className={`${className} kb-floating-menu ${pos.up ? 'kb-float-up' : 'kb-float-down'}`}
      data-testid={testId}
      style={{
        position: 'fixed',
        left: pos.left,
        top: pos.top,
        right: 'auto',
        bottom: 'auto',
        insetInlineStart: 'auto',
        insetInlineEnd: 'auto',
        margin: 0,
        visibility: pos.ready ? 'visible' : 'hidden',
        zIndex: 320,
        ...(pos.width ? { width: pos.width, minWidth: pos.width, maxWidth: pos.width } : null),
        ...style,
      }}
    >
      {children}
    </div>,
    document.body,
  );
}
