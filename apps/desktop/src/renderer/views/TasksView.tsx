import React, { useEffect, useState } from 'react';
import { Plus, RefreshCw, Check, Square, RotateCw, GitBranch, X } from 'lucide-react';
import type { Task, TaskStatus } from '@kimi-bot/protocol';
import { api, fmtDateTime, fmtTime } from '../api.js';
import { Badge, EmptyState, Markdown, Modal, StatusBadge } from '../components/common.js';
import { BotAvatar } from '../components/BotAvatar.js';
import { useApp } from '../store.js';
import { bi, localizeStatus } from '../i18n.js';

const STATUS_FILTERS: Array<{ key: string; label: string; labelFa: string; statuses?: TaskStatus[] }> = [
  { key: 'all', label: 'All', labelFa: 'همه' },
  { key: 'needs_you', label: 'Needs You', labelFa: 'نیازمند شما', statuses: ['WAITING_FOR_APPROVAL', 'WAITING_FOR_USER', 'NEEDS_REVIEW', 'RATE_LIMITED'] },
  { key: 'active', label: 'Running / Queued', labelFa: 'در حال اجرا / صف', statuses: ['RUNNING', 'QUEUED', 'CANCEL_REQUESTED', 'WAITING_FOR_DEPENDENCY'] },
  { key: 'done', label: 'Completed', labelFa: 'تکمیل‌شده', statuses: ['COMPLETED'] },
  { key: 'issues', label: 'Failed / Interrupted', labelFa: 'ناموفق / متوقف‌شده', statuses: ['FAILED', 'INTERRUPTED', 'CANCELLED'] },
];

export function TasksView(): React.ReactElement {
  const __lang = useApp().lang;
  const { tasks, agents, project, projectId, selectedTaskId, setSelectedTaskId, taskDetailRevision, refreshTasks, showToast } = useApp();
  const [filter, setFilter] = useState('all');
  const [agentFilter, setAgentFilter] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [detail, setDetail] = useState<any>(null);
  const [retryTarget, setRetryTarget] = useState<Task | null>(null);

  const activeFilter = STATUS_FILTERS.find((f) => f.key === filter);
  const filtered = tasks.filter((t) => {
    if (activeFilter?.statuses && !activeFilter.statuses.includes(t.status)) return false;
    if (agentFilter && t.agentId !== agentFilter) return false;
    return true;
  });

  useEffect(() => {
    if (selectedTaskId) {
      void api('taskDetail', { taskId: selectedTaskId })
        .then(setDetail)
        .catch(() => setDetail(null));
    } else {
      setDetail(null);
    }
  }, [selectedTaskId, taskDetailRevision]);

  return (
    <div className="center-pane">
      <div className="view-header">
        <div>
          <strong style={{ fontSize: 16 }}>{bi(__lang, 'Task Center', 'مرکز تسک\u200cها')}</strong>
          <div className="small muted">Durable tasks and handoffs — status comes from real engine runs; review before accepting results.</div>
        </div>
        <div className="row">
          <button className="btn btn-sm" onClick={() => void refreshTasks()}>
            <RefreshCw size={13} /> Refresh
          </button>
          <button className="btn btn-primary btn-sm" disabled={!projectId || agents.length === 0} onClick={() => setCreateOpen(true)} data-testid="new-task-btn">
            <Plus size={13} /> New Task
          </button>
        </div>
      </div>

      <div style={{ padding: '10px 20px', borderBottom: '1px solid var(--border)' }} className="row-wrap space-between">
        <div className="filter-pills">
          {STATUS_FILTERS.map((f) => (
            <button key={f.key} className={`pill-btn ${filter === f.key ? 'active' : ''}`} onClick={() => setFilter(f.key)}>
              {__lang === 'fa' ? f.labelFa : f.label}
            </button>
          ))}
        </div>
        <select className="select" style={{ width: 'auto', minWidth: 150 }} value={agentFilter} onChange={(e) => setAgentFilter(e.target.value)} aria-label={bi(__lang, 'Filter by agent', 'فیلتر بر اساس ایجنت')}>
          <option value="">{bi(__lang, 'All agents', 'همهٔ ایجنت\u200cها')}</option>
          {agents.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
      </div>

      <div className="split-row">
        <div className="view-body" style={{ flex: detail ? '0 0 46%' : 1 }}>
          {filtered.length === 0 ? (
            <EmptyState title={bi(__lang, 'No tasks match this filter', 'تسکی با این فیلتر یافت نشد')} body={bi(__lang, 'Tasks are created when you assign work, delegate from a group, schedule a routine, or click New Task.', 'هنگام تخصیص کار، تفویض از گروه، زمان‌بندی روتین یا کلیک روی تسک جدید، تسک ساخته می‌شود.')} />
          ) : (
            filtered.map((t) => {
              const a = agents.find((x) => x.id === t.agentId);
              return (
                <div key={t.id} className={`list-item-row ${selectedTaskId === t.id ? 'selected' : ''}`} onClick={() => setSelectedTaskId(t.id)} data-testid={`task-row-${t.id.slice(0, 8)}`}>
                  <div className="row space-between">
                    <div className="row grow">
                      {a && <BotAvatar agent={a} size={26} showPresence={false} />}
                      <div className="grow truncate">
                        <div className="truncate" style={{ fontWeight: 600 }}>
                          {t.brief}
                        </div>
                        <div className="small muted">
                          {a?.name ?? bi(__lang, 'Agent', 'ایجنت')} · {bi(__lang, 'attempt', 'تلاش')} {t.attempt} · {fmtDateTime(t.updatedAt)}
                          {t.depth > 0 ? ` · ${bi(__lang, 'delegated depth', 'عمق تفویض')} ${t.depth}` : ''}
                        </div>
                      </div>
                    </div>
                    <StatusBadge status={t.status} />
                  </div>
                  {t.error && <div className="small mt-4" style={{ color: 'var(--danger)' }}>{t.error.slice(0, 180)}</div>}
                </div>
              );
            })
          )}
        </div>

        {detail && (
          <div className="view-body" style={{ flex: 1, borderLeft: '1px solid var(--border)' }} data-testid="task-detail">
            <div className="row space-between mb-8">
              <StatusBadge status={detail.task.status} />
              <button className="icon-btn" onClick={() => setSelectedTaskId(null)} aria-label={bi(__lang, 'Close task detail', 'بستن جزئیات تسک')}>
                <X size={15} />
              </button>
            </div>
            <h3 style={{ margin: '0 0 8px' }} dir="auto">
              {detail.task.brief}
            </h3>
            <div className="small muted mb-12">
              Assigned to {agents.find((a) => a.id === detail.task.agentId)?.name ?? detail.task.agentId} · created {fmtDateTime(detail.task.createdAt)}
            </div>

            <div className="row-wrap mb-12">
              {['COMPLETED', 'CANCELLED', 'FAILED', 'INTERRUPTED'].includes(detail.task.status) ? null : (
                <button
                  className="btn btn-sm btn-danger"
                  onClick={async () => {
                    await api('taskCancel', { taskId: detail.task.id });
                    setDetail(await api('taskDetail', { taskId: detail.task.id }));
                  }}
                >
                  <Square size={11} />{bi(__lang, 'Cancel', 'لغو')}</button>
              )}
              {detail.task.status === 'NEEDS_REVIEW' && (
                <button
                  className="btn btn-sm btn-primary"
                  onClick={async () => {
                    await api('taskAcceptReview', { taskId: detail.task.id });
                    setDetail(await api('taskDetail', { taskId: detail.task.id }));
                    showToast(bi(__lang, 'Task accepted as completed', 'نتیجهٔ تسک به‌عنوان تکمیل‌شده پذیرفته شد'));
                  }}
                  data-testid="accept-review-btn"
                >
                  <Check size={12} /> {bi(__lang, 'Accept result', 'پذیرش نتیجه')}
                </button>
              )}
              {['FAILED', 'INTERRUPTED', 'CANCELLED', 'RATE_LIMITED'].includes(detail.task.status) && (
                <button className="btn btn-sm" onClick={() => setRetryTarget(detail.task)}>
                  <RotateCw size={12} /> {bi(__lang, 'Retry (new attempt)', 'تلاش مجدد (اجرای تازه)')}
                </button>
              )}
            </div>

            {detail.worktree && (
              <div className="card">
                <div className="card-title">
                  <GitBranch size={14} /> Worktree: {detail.worktree.branch}
                </div>
                <div className="small mono muted mt-4">{detail.worktree.path}</div>
              </div>
            )}

            {detail.task.resultSummary && (
              <div className="card">
                <div className="card-title">{bi(__lang, 'Result summary', 'خلاصهٔ نتیجه')}</div>
                <div className="mt-8">
                  <Markdown content={detail.task.resultSummary} />
                </div>
              </div>
            )}
            {detail.task.error && (
              <div className="banner danger small">
                <strong>{bi(__lang, 'Last error / note:', 'آخرین خطا / یادداشت:')}</strong> {detail.task.error}
              </div>
            )}

            {detail.parent && (
              <div className="small mb-8">
                <span className="muted">{bi(__lang, 'Parent task:', 'تسک والد:')}</span>
                <button className="btn btn-sm btn-ghost" onClick={() => setSelectedTaskId(detail.parent.id)}>
                  {detail.parent.brief.slice(0, 50)} ({detail.parent.status})
                </button>
              </div>
            )}
            {detail.children.length > 0 && (
              <div className="mb-12">
                <div className="field-label">Delegated child tasks ({detail.children.length})</div>
                {detail.children.map((c: Task) => (
                  <button key={c.id} className="list-item-row" style={{ display: 'block', width: '100%', textAlign: 'left' }} onClick={() => setSelectedTaskId(c.id)}>
                    <div className="row space-between small">
                      <span className="truncate">{c.brief}</span>
                      <StatusBadge status={c.status} />
                    </div>
                  </button>
                ))}
              </div>
            )}
            {detail.dependsOn.length > 0 && (
              <div className="small mb-12">
                <span className="muted">{bi(__lang, 'Depends on:', 'وابسته به:')}</span>
                {detail.dependsOn.map((d: Task) => `${d.status} (${d.brief.slice(0, 25)})`).join(', ')}
              </div>
            )}

            <div className="field-label">Attempts & runs ({detail.runs.length})</div>
            {detail.runs.map((r: any) => (
              <div key={r.id} className="small" style={{ padding: '4px 0', borderBottom: '1px solid var(--border)' }}>
                <div className="row space-between">
                  <span>
                    Attempt {r.attempt} · {r.stopReason ?? r.status}
                  </span>
                  <StatusBadge status={r.status} />
                </div>
                <div className="dim">
                  {fmtDateTime(r.startedAt)} · side effects: {r.sideEffectState}
                </div>
              </div>
            ))}

            {detail.messages.length > 0 && (
              <div className="mt-12">
                <div className="field-label">{bi(__lang, 'Task thread transcript', 'متن گفتگوی تسک')}</div>
                <div className="card" style={{ maxHeight: 300, overflowY: 'auto', padding: 10 }}>
                  {detail.messages.map((m: any) => (
                    <div key={m.id} className="small mb-8">
                      <div className="dim" style={{ fontSize: 11 }}>
                        {m.senderType === 'user' ? 'You' : m.agentName ?? m.senderType} · {fmtTime(m.createdAt)}
                      </div>
                      <div dir="auto" style={{ whiteSpace: 'pre-wrap' }}>
                        {m.content.slice(0, 1200)}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {createOpen && project && <CreateTaskModal projectId={project.id} onClose={() => setCreateOpen(false)} />}
      {retryTarget && (
        <Modal
          title={bi(__lang, 'Retry task (explicit new attempt)', 'تلاش مجدد تسک (تلاش تازه و صریح)')}
          onClose={() => setRetryTarget(null)}
          footer={
            <>
              <button className="btn" onClick={() => setRetryTarget(null)}>{bi(__lang, 'Cancel', 'لغو')}</button>
              <button
                className="btn btn-primary"
                onClick={async () => {
                  try {
                    await api('taskRetry', { taskId: retryTarget.id, confirmed: true });
                    setRetryTarget(null);
                  } catch (err) {
                    showToast((err as Error).message);
                  }
                }}
              >
                Confirm retry
              </button>
            </>
          }
        >
          <p className="small muted">
            Kimia never auto-retries tasks with uncertain side effects. Retrying creates a new attempt on the same workspace/worktree. Confirm only if you have checked what already ran.
          </p>
        </Modal>
      )}
    </div>
  );
}

function CreateTaskModal({ projectId, onClose }: { projectId: string; onClose: () => void }): React.ReactElement {
  const __lang = useApp().lang;
  const { agents, tasks, project, showToast } = useApp();
  const [agentId, setAgentId] = useState(agents[0]?.id ?? '');
  const [brief, setBrief] = useState('');
  const [priority, setPriority] = useState(50);
  const [repoId, setRepoId] = useState<string>('');
  const [useWorktree, setUseWorktree] = useState(false);
  const [deps, setDeps] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const create = async () => {
    setBusy(true);
    try {
      await api('taskCreate', { projectId, agentId, brief, priority, repoId: repoId || null, dependsOnIds: deps, useWorktree });
      showToast(bi(__lang, 'Task created and queued', 'تسک ساخته و در صف قرار گرفت'));
      onClose();
    } catch (err) {
      showToast(bi(__lang, 'Task create failed', 'ساخت تسک ناموفق بود') + ': ' + (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={bi(__lang, 'New durable task', 'تسک ماندگار جدید')}
      onClose={onClose}
      wide
      footer={
        <>
          <button className="btn" onClick={onClose}>{bi(__lang, 'Cancel', 'لغو')}</button>
          <button className="btn btn-primary" disabled={busy || !agentId || !brief.trim()} onClick={() => void create()}>
            {busy ? bi(__lang, 'Creating…', 'در حال ساخت…') : bi(__lang, 'Create & queue', 'ساخت و افزودن به صف')}
          </button>
        </>
      }
    >
      <div className="form-grid-1">
        <div>
          <label className="field-label">{bi(__lang, 'Task brief', 'شرح تسک')}</label>
          <textarea dir="auto" className="textarea" rows={4} value={brief} onChange={(e) => setBrief(e.target.value)} placeholder={bi(__lang, 'Describe the concrete outcome and where to work…', 'نتیجهٔ مشخص و محل انجام کار را توصیف کنید…')} />
        </div>
        <div className="form-grid">
          <div>
            <label className="field-label">{bi(__lang, 'Assignee', 'مسئول اجرا')}</label>
            <select className="select" value={agentId} onChange={(e) => setAgentId(e.target.value)}>
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} ({__lang === 'fa' ? ({ 'tech-lead': 'مسئول فنی', backend: 'بک‌اند', frontend: 'فرانت‌اند', qa: 'کنترل کیفیت', devops: 'دواپس', general: 'عمومی' } as Record<string, string>)[a.role] ?? a.role : a.role})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="field-label">{bi(__lang, 'Priority (0–100)', 'اولویت (۰ تا ۱۰۰)')}</label>
            <input dir="auto" className="input" type="number" min={0} max={100} value={priority} onChange={(e) => setPriority(Number(e.target.value))} />
          </div>
        </div>
        {project && (
          <div className="form-grid">
            <div>
              <label className="field-label">{bi(__lang, 'Repository target', 'مخزن مقصد')}</label>
              <select className="select" value={repoId} onChange={(e) => setRepoId(e.target.value)}>
                <option value="">{bi(__lang, 'Project default', 'پیش\u200cفرض پروژه')}</option>
                {project.repos.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.canonicalPath.split('/').pop()}
                  </option>
                ))}
              </select>
            </div>
            <label className="check-row" style={{ alignSelf: 'end', paddingBottom: 8 }}>
              <input dir="auto" type="checkbox" checked={useWorktree} onChange={(e) => setUseWorktree(e.target.checked)} />
              {bi(__lang, 'Isolate in new git worktree', 'ایزوله در worktree جدید Git')}
            </label>
          </div>
        )}
        {tasks.length > 0 && (
          <div>
            <div className="field-label">{bi(__lang, 'Depends on tasks (must be completed first; cycles blocked)', 'وابسته به تسک\u200cها (باید ابتدا تکمیل شوند؛ چرخه مسدود است)')}</div>
            <div style={{ maxHeight: 130, overflowY: 'auto' }}>
              {tasks.map((t) => (
                <label key={t.id} className="check-row">
                  <input dir="auto" type="checkbox" checked={deps.includes(t.id)} onChange={(e) => setDeps((prev) => (e.target.checked ? [...prev, t.id] : prev.filter((x) => x !== t.id)))} />
                  <span className="truncate">{t.brief}</span> <Badge>{localizeStatus(t.status, __lang)}</Badge>
                </label>
              ))}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
