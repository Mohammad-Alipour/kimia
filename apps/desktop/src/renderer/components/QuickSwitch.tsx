import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Modal } from './common.js';
import { useApp } from '../store.js';

interface Item {
  id: string;
  label: string;
  sub: string;
  run: () => void;
}

export function QuickSwitch(): React.ReactElement {
  const {
    quickSwitchOpen,
    setQuickSwitchOpen,
    projects,
    projectId,
    agents,
    conversations,
    tasks,
    navigate,
    selectProject,
    openConversation,
    openDirectWithAgent,
    setSelectedTaskId,
  } = useApp();
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (quickSwitchOpen) {
      setQuery('');
      setIndex(0);
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [quickSwitchOpen]);

  const items: Item[] = useMemo(() => {
    if (!quickSwitchOpen) return [];
    const list: Item[] = [
      { id: 'v-tasks', label: 'Go to Tasks', sub: 'View', run: () => navigate('tasks') },
      { id: 'v-approvals', label: 'Go to Approvals', sub: 'View', run: () => navigate('approvals') },
      { id: 'v-routines', label: 'Go to Routines', sub: 'View', run: () => navigate('routines') },
      { id: 'v-memory', label: 'Go to Memory', sub: 'View', run: () => navigate('memory') },
      { id: 'v-browser', label: 'Go to Browser', sub: 'View', run: () => navigate('browser') },
      { id: 'v-terminal', label: 'Go to Terminal', sub: 'View', run: () => navigate('terminal') },
      { id: 'v-tools', label: 'Go to Skills & MCP', sub: 'View', run: () => navigate('tools') },
      { id: 'v-settings', label: 'Go to Settings', sub: 'View', run: () => navigate('settings') },
    ];
    for (const a of agents) list.push({ id: `a-${a.id}`, label: a.name, sub: `Teammate · ${a.role}`, run: () => void openDirectWithAgent(a.id) });
    for (const c of conversations) if (c.kind !== 'task') list.push({ id: `c-${c.id}`, label: c.title, sub: `Conversation · ${c.kind}`, run: () => openConversation(c.id) });
    for (const t of tasks.slice(0, 60)) list.push({ id: `t-${t.id}`, label: t.brief.slice(0, 80), sub: `Task · ${t.status}`, run: () => { setSelectedTaskId(t.id); navigate('tasks'); } });
    for (const p of projects) list.push({ id: `p-${p.id}`, label: `Switch project: ${p.name}`, sub: 'Workspace', run: () => selectProject(p.id) });
    void projectId;
    const q = query.trim().toLowerCase();
    return (q ? list.filter((i) => i.label.toLowerCase().includes(q) || i.sub.toLowerCase().includes(q)) : list).slice(0, 40);
  }, [agents, conversations, navigate, openConversation, openDirectWithAgent, projectId, projects, quickSwitchOpen, query, selectProject, setSelectedTaskId, tasks]);

  if (!quickSwitchOpen) return <></>;

  const exec = (i: Item) => {
    setQuickSwitchOpen(false);
    i.run();
  };

  return (
    <Modal title="Quick Switch (⌘K)" onClose={() => setQuickSwitchOpen(false)} testId="quick-switch-modal">
      <input
        ref={inputRef}
        className="input"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setIndex(0);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setIndex((i) => Math.min(items.length - 1, i + 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setIndex((i) => Math.max(0, i - 1));
          } else if (e.key === 'Enter' && items[index]) {
            e.preventDefault();
            exec(items[index]);
          }
        }}
        placeholder="Search agents, conversations, tasks, views…"
        data-testid="quick-switch-input"
      />
      <div style={{ maxHeight: 340, overflowY: 'auto', marginTop: 10 }}>
        {items.map((it, i) => (
          <button key={it.id} className={`nav-item ${i === index ? 'active' : ''}`} style={{ width: '100%', margin: '1px 0' }} onClick={() => exec(it)} onMouseEnter={() => setIndex(i)}>
            <span className="nav-item-label">{it.label}</span>
            <span className="small muted">{it.sub}</span>
          </button>
        ))}
        {items.length === 0 && <div className="small muted" style={{ padding: 10 }}>No matches</div>}
      </div>
    </Modal>
  );
}
