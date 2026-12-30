import React, { useEffect, useState } from 'react';
import { Search, Plus, Check, X, Trash2 } from 'lucide-react';
import type { MemoryEntry } from '@kimi-bot/protocol';
import { api, fmtDateTime } from '../api.js';
import { Badge, EmptyState, Modal } from '../components/common.js';
import { useApp } from '../store.js';
import { bi, localizeStatus } from '../i18n.js';

export function MemoryView({ embedded = false }: { embedded?: boolean } = {}): React.ReactElement {
  const __lang = useApp().lang;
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

  if (!projectId || !project) return <EmptyState title={bi(__lang, 'Select a workspace first', 'ابتدا یک فضای کاری انتخاب کنید')} body={bi(__lang, 'Memory is strictly scoped per project and never leaks across projects.', 'حافظه دقیقاً به هر پروژه محدود است و هرگز بین پروژه‌ها مشترک نمی‌شود.')} />;

  const candidates = items.filter((i) => i.state === 'candidate').length;

  return (
    <div className={embedded ? 'kb-embedded-pane' : 'center-pane'} data-testid="memory-view">
      {!embedded && (<div className="view-header">
        <div>
          <strong style={{ fontSize: 16 }}>{bi(__lang, 'Project Memory', 'حافظهٔ پروژه')}</strong>
          <div className="small muted">
            {bi(__lang, `Full-text search · ${candidates} candidate(s) awaiting confirmation · only confirmed memories enter agent context`, `جستجوی متنی کامل · ${candidates} مورد در انتظار تأیید · فقط حافظه‌های تأییدشده وارد زمینهٔ ایجنت می‌شوند`)}
          </div>
        </div>
        <button className="btn btn-primary btn-sm" onClick={() => setAddOpen(true)}>
          <Plus size={13} />{bi(__lang, 'Add memory', 'افزودن حافظه')}</button>
      </div>
      )}

      <div style={{ padding: '12px 20px', borderBottom: '1px solid var(--border)' }} className="row-wrap">
        <div className="row grow" style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, padding: '0 8px', minWidth: 220, maxWidth: 440 }}>
          <Search size={14} className="muted" />
          <input dir="auto" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={bi(__lang, 'Search memories (FTS)…', 'جستجو در حافظه\u200cها…')} style={{ border: 'none', background: 'transparent', outline: 'none', padding: '6px 4px', width: '100%' }} />
        </div>
        <select className="select" style={{ width: 'auto' }} value={stateFilter} onChange={(e) => setStateFilter(e.target.value)} aria-label={bi(__lang, 'State filter', 'فیلتر وضعیت')}>
          <option value="">{bi(__lang, 'All states', 'همهٔ وضعیت\u200cها')}</option>
          <option value="confirmed">{bi(__lang, 'Confirmed', 'تأییدشده')}</option>
          <option value="candidate">{bi(__lang, 'Candidates', 'کاندیداها')}</option>
          <option value="rejected">{bi(__lang, 'Rejected', 'ردشده')}</option>
        </select>
        <select className="select" style={{ width: 'auto' }} value={ownerFilter} onChange={(e) => setOwnerFilter(e.target.value)} aria-label={bi(__lang, 'Scope filter', 'فیلتر محدوده')}>
          <option value="">{bi(__lang, 'All scopes', 'همهٔ محدوده\u200cها')}</option>
          <option value="agent">{bi(__lang, 'Agent private', 'خصوصی ایجنت')}</option>
          <option value="project">{bi(__lang, 'Project shared', 'اشتراکی پروژه')}</option>
          <option value="user">{bi(__lang, 'User global', 'سراسری کاربر')}</option>
        </select>
      </div>

      <div className="view-body">
        <div className="content-wrap">
          {items.length === 0 && <EmptyState title={bi(__lang, 'No memories found', 'حافظه‌ای یافت نشد')} body={bi(__lang, 'Add a project convention manually, or agents can propose memory candidates for your confirmation.', 'یک قرارداد پروژه را دستی اضافه کنید یا اجازه دهید ایجنت‌ها حافظهٔ پیشنهادی برای تأیید شما ارائه دهند.')} />}
          {items.map((m) => {
            const agentName = m.ownerType === 'agent' ? agents.find((a) => a.id === m.ownerId)?.name ?? bi(__lang, 'Agent', 'ایجنت') : m.ownerType === 'project' ? bi(__lang, 'Project shared', 'اشتراکی پروژه') : bi(__lang, 'User preference', 'ترجیح کاربر');
            return (
              <div key={m.id} className="card" data-testid={`memory-item-${m.id.slice(0, 8)}`} style={m.state === 'candidate' ? { borderColor: 'rgba(225,180,94,0.45)' } : undefined}>
                <div className="row space-between row-wrap">
                  <div className="row-wrap">
                    <Badge tone={m.state === 'confirmed' ? 'ok' : m.state === 'candidate' ? 'warn' : 'muted'}>{localizeStatus(m.state, __lang)}</Badge>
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
                  >{bi(__lang, 'Edit', 'ویرایش')}</button>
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
          title={bi(__lang, 'Edit memory', 'ویرایش حافظه')}
          onClose={() => setEditItem(null)}
          footer={
            <>
              <button className="btn" onClick={() => setEditItem(null)}>{bi(__lang, 'Cancel', 'لغو')}</button>
              <button className="btn btn-primary" onClick={async () => { await api('memoryUpdate', { memoryId: editItem.id, body: editBody, title: editTitle }); setEditItem(null); await load(); showToast(bi(__lang, 'Memory updated (search index refreshed)', 'حافظه به‌روزرسانی شد')); }}>{bi(__lang, 'Save', 'ذخیره')}</button>
            </>
          }
        >
          <div className="form-grid-1">
            <input dir="auto" className="input" value={editTitle} onChange={(e) => setEditTitle(e.target.value)} placeholder={bi(__lang, 'Title', 'عنوان')} />
            <textarea dir="auto" className="textarea" rows={5} value={editBody} onChange={(e) => setEditBody(e.target.value)} />
          </div>
        </Modal>
      )}
    </div>
  );
}

function AddMemoryModal({ projectId, agents, onClose, onSaved }: { projectId: string; agents: { id: string; name: string }[]; onClose: () => void; onSaved: () => void }): React.ReactElement {
  const __lang = useApp().lang;
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [ownerType, setOwnerType] = useState<'project' | 'agent' | 'user'>('project');
  const [agentId, setAgentId] = useState(agents[0]?.id ?? '');
  const [state, setState] = useState<'confirmed' | 'candidate'>('confirmed');

  return (
    <Modal
      title={bi(__lang, 'Add memory', 'افزودن حافظه')}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>{bi(__lang, 'Cancel', 'لغو')}</button>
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
        <input dir="auto" className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={bi(__lang, 'Short title (e.g. Test command convention)', 'عنوان کوتاه (مثلاً قرارداد دستور تست)')} />
        <textarea dir="auto" className="textarea" rows={5} value={body} onChange={(e) => setBody(e.target.value)} placeholder={bi(__lang, 'Fact, decision or preference to remember…', 'واقعیت، تصمیم یا ترجیحی که باید به خاطر بماند…')} />
        <div className="form-grid">
          <select className="select" value={ownerType} onChange={(e) => setOwnerType(e.target.value as 'project' | 'agent' | 'user')}>
            <option value="project">{bi(__lang, 'Project shared (all teammates in project)', 'اشتراکی پروژه (همهٔ ایجنت\u200cهای پروژه)')}</option>
            <option value="agent">{bi(__lang, 'Private to one agent', 'خصوصی یک ایجنت')}</option>
            <option value="user">{bi(__lang, 'User preference (this project)', 'ترجیح کاربر (این پروژه)')}</option>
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
