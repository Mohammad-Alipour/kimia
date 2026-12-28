import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Modal } from './common.js';
import { useApp } from '../store.js';
import { te } from '../locales-extra.js';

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
    lang,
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
    const viewSub = te('viewCategoryLabel', lang);
    const list: Item[] = [
      { id: 'v-tasks', label: te('goToTasksItem', lang), sub: viewSub, run: () => navigate('tasks') },
      { id: 'v-approvals', label: te('goToApprovalsItem', lang), sub: viewSub, run: () => navigate('approvals') },
      { id: 'v-routines', label: te('goToRoutinesItem', lang), sub: viewSub, run: () => navigate('routines') },
      { id: 'v-memory', label: te('goToMemoryItem', lang), sub: viewSub, run: () => navigate('memory') },
      { id: 'v-browser', label: te('goToBrowserItem', lang), sub: viewSub, run: () => navigate('browser') },
      { id: 'v-terminal', label: te('goToTerminalItem', lang), sub: viewSub, run: () => navigate('terminal') },
      { id: 'v-tools', label: te('goToToolsItem', lang), sub: viewSub, run: () => navigate('tools') },
      { id: 'v-settings', label: te('goToSettingsItem', lang), sub: viewSub, run: () => navigate('settings') },
    ];
    for (const a of agents) list.push({ id: `a-${a.id}`, label: a.name, sub: `${te('teammateCategoryLabel', lang)} · ${a.role}`, run: () => void openDirectWithAgent(a.id) });
    for (const c of conversations) if (c.kind !== 'task') list.push({ id: `c-${c.id}`, label: c.title, sub: `${te('conversationCategoryLabel', lang)} · ${c.kind}`, run: () => openConversation(c.id) });
    for (const taskItem of tasks.slice(0, 60)) list.push({ id: `t-${taskItem.id}`, label: taskItem.brief.slice(0, 80), sub: `${te('taskCategoryLabel', lang)} · ${taskItem.status}`, run: () => { setSelectedTaskId(taskItem.id); navigate('tasks'); } });
    for (const p of projects) list.push({ id: `p-${p.id}`, label: te('switchProjectItem', lang, { name: p.name }), sub: te('workspaceCategoryLabel', lang), run: () => selectProject(p.id) });
    void projectId;
    const q = query.trim().toLowerCase();
    return (q ? list.filter((i) => i.label.toLowerCase().includes(q) || i.sub.toLowerCase().includes(q)) : list).slice(0, 40);
  }, [agents, conversations, lang, navigate, openConversation, openDirectWithAgent, projectId, projects, quickSwitchOpen, query, selectProject, setSelectedTaskId, tasks]);

  if (!quickSwitchOpen) return <></>;

  const exec = (i: Item) => {
    setQuickSwitchOpen(false);
    i.run();
  };

  return (
    <Modal title={te('quickSwitchTitle', lang)} onClose={() => setQuickSwitchOpen(false)} testId="quick-switch-modal">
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
        placeholder={te('quickSwitchPh', lang)}
        data-testid="quick-switch-input"
      />
      <div className="quick-switch-list">
        {items.map((it, i) => (
          <button type="button" key={it.id} className={`nav-item ${i === index ? 'active' : ''}`} style={{ width: '100%', margin: '1px 0' }} onClick={() => exec(it)} onMouseEnter={() => setIndex(i)}>
            <span className="nav-item-label" dir="auto">{it.label}</span>
            <span className="small muted" dir="auto">{it.sub}</span>
          </button>
        ))}
        {items.length === 0 && <div className="small muted quick-switch-empty">{te('noMatchesText', lang)}</div>}
      </div>
    </Modal>
  );
}
