import React, { useEffect, useState } from 'react';
import { Search, Plus, Check, X, Trash2 } from 'lucide-react';
import type { MemoryEntry } from '@kimi-bot/protocol';
import { api, fmtDateTime } from '../api.js';
import { Badge, EmptyState, Modal } from '../components/common.js';
import { useApp } from '../store.js';
import { localizeStatus } from '../i18n.js';

export function MemoryView({ embedded = false }: { embedded?: boolean } = {}): React.ReactElement {
  const { projectId, project, agents, showToast } = useApp();
  const [items, setItems] = useState<MemoryEntry[]>([]);
  const [query, setQuery] = useState('');
  const [stateFilter, setStateFilter] = useState<string>('');
  const [ownerFilter, setOwnerFilter] = useState<string>('');
  const [addOpen, setAddOpen] = useState(false);
  const [editItem, setEditItem] = useState<MemoryEntry | null>(null);
  const [editBody, setEditBody] = useState('');
  const [editTitle, setEditTitle] = useState('');

  const load = async () => {
    if (!projectId) return;
    const list = await api('memoryList', {
      projectId,
      query: query.trim() || undefined,
      state: (stateFilter || undefined) as MemoryEntry['state'] | undefined,
      ownerType: (ownerFilter || undefined) as MemoryEntry['ownerType'] | undefined,
    });
    setItems(list);
  };

  useEffect(() => {
    const t = setTimeout(() => void load().catch(() => undefined), 120);
    return () => clearTimeout(t);
  }, [projectId, query, stateFilter, ownerFilter]);

  // Refresh live when candidates arrive via MCP gateway
  useEffect(() => {
    const unsub = window.kimiBot.onStream((ev) => {
      if (ev.kind === 'memory_upsert') void load().catch(() => undefined);
    });
    return unsub;
  }, [projectId, query, stateFilter, ownerFilter]);

  if (!projectId || !project) return <EmptyState title={'Select a workspace first'} body={'Memory is strictly scoped per project and never leaks across projects.'} />;

  const candidates = items.filter((i) => i.state === 'candidate').length;

  return (
    <div className={embedded ? 'kb-embedded-pane' : 'center-pane'} data-testid="memory-view">
      {!embedded && (<div className="view-header">
        <div>
          <strong style={{ fontSize: 16 }}>{'Project Memory'}</strong>
          <div className="small muted">
            {`Full-text search · ${candidates} candidate(s) awaiting confirmation · only confirmed memories enter agent context`}
          </div>
        </div>
        <button className="btn btn-primary btn-sm" onClick={() => setAddOpen(true)}>
          <Plus size={13} />{'Add memory'}</button>
      </div>
      )}

      <div style={{ padding: '12px 20px', borderBottom: '1px solid var(--border)' }} className="row-wrap">
        <div className="row grow" style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, padding: '0 8px', minWidth: 220, maxWidth: 440 }}>
          <Search size={14} className="muted" />
          <input dir="auto" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={'Search memories (FTS)…'} style={{ border: 'none', background: 'transparent', outline: 'none', padding: '6px 4px', width: '100%' }} />
        </div>
        <select className="select" style={{ width: 'auto' }} value={stateFilter} onChange={(e) => setStateFilter(e.target.value)} aria-label={'State filter'}>
          <option value="">{'All states'}</option>
          <option value="confirmed">{'Confirmed'}</option>
          <option value="candidate">{'Candidates'}</option>
          <option value="rejected">{'Rejected'}</option>
        </select>
        <select className="select" style={{ width: 'auto' }} value={ownerFilter} onChange={(e) => setOwnerFilter(e.target.value)} aria-label={'Scope filter'}>
          <option value="">{'All scopes'}</option>
          <option value="agent">{'Agent private'}</option>
          <option value="project">{'Project shared'}</option>
          <option value="user">{'User global'}</option>
        </select>
      </div>

      <div className="view-body">
        <div className="content-wrap">
          {items.length === 0 && <EmptyState title={'No memories found'} body={'Add a project convention manually, or agents can propose memory candidates for your confirmation.'} />}
          {items.map((m) => {
            const agentName = m.ownerType === 'agent' ? agents.find((a) => a.id === m.ownerId)?.name ?? 'Agent' : m.ownerType === 'project' ? 'Project shared' : 'User preference';
            return (
              <div key={m.id} className="card" data-testid={`memory-item-${m.id.slice(0, 8)}`} style={m.state === 'candidate' ? { borderColor: 'rgba(225,180,94,0.45)' } : undefined}>
                <div className="row space-between row-wrap">
                  <div className="row-wrap">
                    <Badge tone={m.state === 'confirmed' ? 'ok' : m.state === 'candidate' ? 'warn' : 'muted'}>{localizeStatus(m.state)}</Badge>
                    <Badge>{agentName}</Badge>
                    {m.title && <strong>{m.title}</strong>}
                  </div>
                  <span className="small dim">
                    rev {m.revision} · {fmtDateTime(m.updatedAt)}
                  </span>
                </div>
                <div className="mt-8" dir="auto" style={{ whiteSpace: 'pre-wrap' }}>
                  {m.body}
                </div>
                {m.sourceRef && <div className="small dim mt-4">Source: {m.sourceRef}</div>}
                <div className="row-wrap mt-8">
                  {m.state !== 'confirmed' && (
                    <button className="btn btn-sm btn-primary" onClick={async () => { await api('memorySetState', { memoryId: m.id, state: 'confirmed' }); await load(); }}>
                      <Check size={12} /> Confirm (activate)
                    </button>
                  )}
                  {m.state === 'confirmed' && (
                    <button className="btn btn-sm" onClick={async () => { await api('memorySetState', { memoryId: m.id, state: 'candidate' }); await load(); }}>
                      Deactivate to candidate
                    </button>
                  )}
                  {m.state !== 'rejected' && (
                    <button className="btn btn-sm" onClick={async () => { await api('memorySetState', { memoryId: m.id, state: 'rejected' }); await load(); }}>
                      <X size={12} /> Reject
                    </button>
                  )}
                  <button
                    className="btn btn-sm"
                    onClick={() => {
                      setEditItem(m);
                      setEditBody(m.body);
                      setEditTitle(m.title);
                    }}
                  >{'Edit'}</button>
                  <button className="btn btn-sm btn-danger" onClick={async () => { await api('memoryDelete', { memoryId: m.id }); await load(); }}>
                    <Trash2 size={12} /> Delete
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {addOpen && (
        <AddMemoryModal
          projectId={projectId}
          agents={agents}
          onClose={() => setAddOpen(false)}
          onSaved={async () => {
            setAddOpen(false);
            await load();
          }}
        />
      )}

      {editItem && (
        <Modal
          title={'Edit memory'}
          onClose={() => setEditItem(null)}
          footer={
            <>
              <button className="btn" onClick={() => setEditItem(null)}>{'Cancel'}</button>
              <button className="btn btn-primary" onClick={async () => { await api('memoryUpdate', { memoryId: editItem.id, body: editBody, title: editTitle }); setEditItem(null); await load(); showToast('Memory updated (search index refreshed)'); }}>{'Save'}</button>
            </>
          }
        >
          <div className="form-grid-1">
            <input dir="auto" className="input" value={editTitle} onChange={(e) => setEditTitle(e.target.value)} placeholder={'Title'} />
            <textarea dir="auto" className="textarea" rows={5} value={editBody} onChange={(e) => setEditBody(e.target.value)} />
          </div>
        </Modal>
      )}
    </div>
  );
}

function AddMemoryModal({ projectId, agents, onClose, onSaved }: { projectId: string; agents: { id: string; name: string }[]; onClose: () => void; onSaved: () => void }): React.ReactElement {
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [ownerType, setOwnerType] = useState<'project' | 'agent' | 'user'>('project');
  const [agentId, setAgentId] = useState(agents[0]?.id ?? '');
  const [state, setState] = useState<'confirmed' | 'candidate'>('confirmed');

  return (
    <Modal
      title={'Add memory'}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>{'Cancel'}</button>
          <button
            className="btn btn-primary"
            disabled={!body.trim()}
            onClick={async () => {
              await api('memoryCreate', {
                projectId,
                ownerType,
                ownerId: ownerType === 'agent' ? agentId : ownerType === 'project' ? projectId : 'local-user',
                title,
                body,
                visibility: ownerType === 'project' ? 'project' : 'private',
                state,
              });
              onSaved();
            }}
          >
            Save memory
          </button>
        </>
      }
    >
      <div className="form-grid-1">
        <input dir="auto" className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={'Short title (e.g. Test command convention)'} />
        <textarea dir="auto" className="textarea" rows={5} value={body} onChange={(e) => setBody(e.target.value)} placeholder={'Fact, decision or preference to remember…'} />
        <div className="form-grid">
          <select className="select" value={ownerType} onChange={(e) => setOwnerType(e.target.value as 'project' | 'agent' | 'user')}>
            <option value="project">{'Project shared (all teammates in project)'}</option>
            <option value="agent">{'Private to one agent'}</option>
            <option value="user">{'User preference (this project)'}</option>
          </select>
          {ownerType === 'agent' && (
            <select className="select" value={agentId} onChange={(e) => setAgentId(e.target.value)}>
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          )}
        </div>
        <label className="check-row">
          <input dir="auto" type="checkbox" checked={state === 'confirmed'} onChange={(e) => setState(e.target.checked ? 'confirmed' : 'candidate')} />
          Confirmed immediately (inject into matching agent prompts)
        </label>
      </div>
    </Modal>
  );
}
