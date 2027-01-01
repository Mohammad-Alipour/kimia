import React, { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { Plus, Trash2, TerminalSquare } from 'lucide-react';
import { api } from '../api.js';
import type { TerminalOutputEvent } from '@kimi-bot/protocol';
import { Badge, EmptyState } from '../components/common.js';
import { useApp } from '../store.js';

interface TermTab {
  id: string;
  title: string;
  cwd: string;
  exited: boolean;
  exitCode: number | null;
}

export function TerminalView(): React.ReactElement {
  const { projectId, project, showToast } = useApp();
  const [terms, setTerms] = useState<TermTab[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const instances = useRef(new Map<string, { term: Terminal; fit: FitAddon; el: HTMLDivElement }>());
  const idsRef = useRef<string[]>([]);

  const loadExisting = async () => {
    if (!projectId) { setTerms([]); setActiveId(null); return; }
    const list = (await api('terminalList', { projectId })) as Array<{ id: string; kind: string; title: string; cwd: string; exited: boolean; exitCode: number | null }>;
    const tabs: TermTab[] = list
      .filter((t: { kind: string }) => t.kind === 'user_terminal')
      .map((t: { id: string; title: string; cwd: string; exited: boolean; exitCode: number | null }) => ({ id: t.id, title: t.title, cwd: t.cwd, exited: t.exited, exitCode: t.exitCode }));
    setTerms(tabs);
    setActiveId((prev) => (prev && tabs.some((t) => t.id === prev) ? prev : tabs[0]?.id ?? null));
  };

  useEffect(() => {
    void loadExisting();
  }, [projectId]);

  // Stream real PTY output into xterm instances
  useEffect(() => {
    const unsub = window.kimiBot.onStream((ev) => {
      if (ev.kind !== 'terminal_output') return;
      const d = ev.data as TerminalOutputEvent;
      const inst = instances.current.get(d.terminalId);
      if (!inst) return;
      if (d.data) inst.term.write(d.data);
      if (d.exited !== undefined) {
        setTerms((prev) => prev.map((t) => (t.id === d.terminalId ? { ...t, exited: true, exitCode: d.exitCode ?? null } : t)));
        inst.term.write(`\r\n\x1b[33m[process exited — code=${d.exitCode ?? 'null'}, signal=${d.signal ?? 'none'}]\x1b[0m\r\n`);
      }
    });
    return unsub;
  }, []);

  // Mount/unmount xterm instances as terminals list changes
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const currentIds = new Set(terms.map((t) => t.id));
    // Remove xterm instances for deleted terminals
    for (const [id, inst] of [...instances.current.entries()]) {
      if (!currentIds.has(id)) {
        inst.term.dispose();
        inst.el.remove();
        instances.current.delete(id);
      }
    }
    for (const t of terms) {
      if (!instances.current.has(t.id)) {
        const el = document.createElement('div');
        el.style.width = '100%';
        el.style.height = '100%';
        el.dataset.termId = t.id;
        host.appendChild(el);
        const term = new Terminal({
          fontFamily: "'SF Mono', ui-monospace, Menlo, monospace",
          fontSize: 12.5,
          cursorBlink: true,
          convertEol: false,
          theme: {
            background: '#0c1419',
            foreground: '#e6eef0',
            cursor: '#45b8a6',
            selectionBackground: 'rgba(69,184,166,0.3)',
          },
        });
        const fit = new FitAddon();
        term.loadAddon(fit);
        term.open(el);
        term.onData((data) => {
          void api('terminalWrite', { terminalId: t.id, data }).catch(() => undefined);
        });
        instances.current.set(t.id, { term, fit, el });
      }
      const inst = instances.current.get(t.id)!;
      inst.el.style.display = t.id === activeId ? 'block' : 'none';
    }
    idsRef.current = terms.map((t) => t.id);
    requestAnimationFrame(() => {
      const active = activeId ? instances.current.get(activeId) : null;
      if (active && active.el.style.display !== 'none') {
        try {
          active.fit.fit();
          void api('terminalResize', { terminalId: activeId, cols: active.term.cols, rows: active.term.rows });
        } catch {
          // fit during hidden layout
        }
      }
    });
  }, [terms, activeId]);

  // Cleanup on unmount
  useEffect(() => {
    const map = instances.current;
    return () => {
      for (const inst of map.values()) {
        inst.term.dispose();
        inst.el.remove();
      }
      map.clear();
    };
  }, []);

  const createTerm = async () => {
    if (!projectId) return;
    try {
      const t = await api('terminalCreate', { projectId });
      setTerms((prev) => (prev.some((x) => x.id === t.id) ? prev : [...prev, { id: t.id, title: t.title, cwd: t.cwd, exited: false, exitCode: null }]));
      setActiveId(t.id);
    } catch (err) {
      showToast(`Open terminal failed: ${(err as Error).message}`);
    }
  };

  const closeTerm = async (id: string) => {
    try {
      await api('terminalKill', { terminalId: id });
      setTerms((prev) => prev.filter((t) => t.id !== id));
      if (activeId === id) setActiveId(terms.find((t) => t.id !== id)?.id ?? null);
    } catch (err) {
      showToast(`Close terminal failed: ${(err as Error).message}`);
    }
  };

  return (
    <div className="center-pane" data-testid="terminal-view">
      <div className="view-header" style={{ paddingBottom: 10 }}>
        <div>
          <strong style={{ fontSize: 16 }}>{'Integrated Terminal'}</strong>
          <div className="small muted">Real zsh PTY in workspace scope — keystrokes go directly to your user shell (not model-controlled).</div>
        </div>
        <button className="btn btn-primary btn-sm" disabled={!projectId} onClick={() => void createTerm()} data-testid="new-terminal-btn">
          <Plus size={13} /> New terminal
        </button>
      </div>

      {terms.length > 0 && (
        <div className="row" style={{ padding: '6px 16px', gap: 6, borderBottom: '1px solid var(--border)', overflowX: 'auto' }}>
          {terms.map((t) => (
            <div key={t.id} className="chip" style={{ background: activeId === t.id ? 'var(--selected)' : undefined, cursor: 'pointer' }} onClick={() => setActiveId(t.id)}>
              <TerminalSquare size={12} />
              <span>{t.title}</span>
              {t.exited && <Badge tone="muted">exit {t.exitCode}</Badge>}
              <button className="icon-btn" style={{ width: 18, height: 18 }} onClick={(e) => { e.stopPropagation(); void closeTerm(t.id); }} aria-label={'Close terminal'}>
                <Trash2 size={11} />
              </button>
            </div>
          ))}
          {project && <span className="small muted ml-8">Scope: {project.repos.map((r) => r.canonicalPath).join(' · ')}</span>}
        </div>
      )}

      <div style={{ flex: 1, padding: 12, minHeight: 0, position: 'relative' }}>
        {terms.length === 0 ? (
          <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <EmptyState
              title={'Open a workspace-scoped shell'}
              body="Commands run with your macOS user permissions inside the project folder. Kimi built-in Bash commands execute through its own runtime with Always Ask permission prompts."
              action={
                <button className="btn btn-primary" disabled={!projectId} onClick={() => void createTerm()}>
                  Open terminal
                </button>
              }
            />
          </div>
        ) : (
          <div ref={hostRef} className="terminal-host" style={{ position: 'absolute', inset: 12 }} data-testid="xterm-host" />
        )}
      </div>
    </div>
  );
}
