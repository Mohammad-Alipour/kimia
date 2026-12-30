import React, { useEffect, useState } from 'react';
import { RefreshCw, Folder, FileText, GitBranch, ArrowLeft, Download } from 'lucide-react';
import type { Artifact, AuditEvent } from '../types.js';
import { api, fmtDateTime, fmtTime } from '../api.js';
import { Badge, EmptyState, Modal, StatusBadge } from './common.js';
import { useApp } from '../store.js';
import { bi } from '../i18n.js';

export type InspectorTab = 'changes' | 'files' | 'activity';

export function GitWorktreePanel(): React.ReactElement {
  return <div className="git-worktree-panel" data-testid="git-worktree-panel"><ChangesTab /></div>;
}

export function WorkspaceFilesPanel({ conversationId }: { conversationId: string | null }): React.ReactElement {
  return <FilesTab conversationId={conversationId} />;
}

export function Inspector({ tab, setTab }: { tab: InspectorTab; setTab: (t: InspectorTab) => void }): React.ReactElement {
  const { project, activeConversationId, activities } = useApp();
  return (
    <aside className="inspector" data-testid="inspector">
      <div className="tabs-bar" style={{ justifyContent: 'space-between' }}>
        <div className="row" style={{ gap: 0 }}>
          <button className={`tab-btn ${tab === 'changes' ? 'active' : ''}`} onClick={() => setTab('changes')}>
            Changes
          </button>
          <button className={`tab-btn ${tab === 'files' ? 'active' : ''}`} onClick={() => setTab('files')}>
            Files
          </button>
          <button className={`tab-btn ${tab === 'activity' ? 'active' : ''}`} onClick={() => setTab('activity')}>
            Activity
          </button>
        </div>
      </div>
      <div style={{ flex: 1, overflowY: 'auto', padding: 12 }}>
        {tab === 'changes' && <ChangesTab />}
        {tab === 'files' && <FilesTab conversationId={activeConversationId} />}
        {tab === 'activity' && <ActivityTab activityCount={activities.length} auditProjectId={project?.id} />}
      </div>
    </aside>
  );
}

function ChangesTab(): React.ReactElement {
  const __lang = useApp().lang;
  const { project, showToast } = useApp();
  const [repoId, setRepoId] = useState<string>(project?.repos[0]?.id ?? '');
  const [worktrees, setWorktrees] = useState<any[]>([]);
  const [selectedWt, setSelectedWt] = useState<string>('');
  const [diffData, setDiffData] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [branchName, setBranchName] = useState('');
  const [commitOpen, setCommitOpen] = useState(false);
  const [prOpen, setPrOpen] = useState(false);

  const load = async () => {
    if (!project) return;
    const wtList = await api('worktreeList', { projectId: project.id });
    const targetRepo = project.repos.find((r) => r.id === repoId)?.id ?? project.repos[0]?.id;
    setWorktrees(wtList.filter((w: { repoId: string }) => w.repoId === targetRepo));
    if (targetRepo && targetRepo !== repoId) setRepoId(targetRepo);
    if (targetRepo) {
      setLoading(true);
      try {
        const d = await api('repoDiff', { repoId: targetRepo, worktreeId: selectedWt || undefined });
        setDiffData(d);
      } catch (err) {
        showToast(bi(__lang, 'Diff failed', 'دریافت تغییرات ناموفق بود') + ': ' + (err as Error).message);
      } finally {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    void load();
  }, [project?.id, repoId, selectedWt]);

  if (!project) return <EmptyState title={bi(__lang, 'Select a workspace', 'یک فضای کاری انتخاب کنید')} />;
  if (project.repos.length === 0) return <EmptyState title={bi(__lang, 'No repositories', 'مخزنی وجود ندارد')} body={bi(__lang, 'Add a repository folder in project settings.', 'یک پوشهٔ مخزن در تنظیمات پروژه اضافه کنید.')} />;

  return (
    <div>
      <div className="form-grid-1">
        <div>
          <label className="field-label">{bi(__lang, 'Repository', 'مخزن')}</label>
          <select className="select" value={repoId} onChange={(e) => { setRepoId(e.target.value); setSelectedWt(''); }} data-testid="git-repo-select">
            {project.repos.map((r) => (
              <option key={r.id} value={r.id}>
                {r.canonicalPath.split('/').pop()} ({r.branch ?? 'non-git'})
              </option>
            ))}
          </select>
        </div>
        <div className="row-wrap">
          <button className="btn btn-sm grow" onClick={() => void load()}>
            <RefreshCw size={12} /> Refresh
          </button>
          <button className="btn btn-sm" disabled={!repoId} onClick={() => setCommitOpen(true)}>
            Commit…
          </button>
          <button className="btn btn-sm" onClick={() => setPrOpen(true)}>
            Draft PR…
          </button>
        </div>

        <div className="card" style={{ padding: 10, marginBottom: 4 }}>
          <div className="row space-between">
            <span className="small" style={{ fontWeight: 600 }}>
              <GitBranch size={12} style={{ display: 'inline' }} /> Isolated worktrees
            </span>
            <select className="select" style={{ width: 'auto', minWidth: 120, fontSize: 11.5 }} value={selectedWt} onChange={(e) => setSelectedWt(e.target.value)}>
              <option value="">{bi(__lang, 'Main checkout diff', 'تغییرات شاخهٔ اصلی')}</option>
              {worktrees.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.branch}
                </option>
              ))}
            </select>
          </div>
          {diffData && (
            <div className="kb-target-box mt-8 small" data-testid="git-target-box" dir="ltr">
              <div><strong>{bi(__lang, 'Target path:', 'مسیر مقصد:')}</strong> {diffData.cwd}</div>
              <div><strong>{bi(__lang, "Branch:", "شاخه:")}</strong> {diffData.branch ?? bi(__lang, "unknown", "نامشخص")} {selectedWt ? bi(__lang, "(selected worktree)", "(worktree انتخاب‌شده)") : bi(__lang, "(main checkout)", "(شاخهٔ اصلی)")}</div>

              <div><strong>{bi(__lang, 'Remote:', 'مخزن راه دور:')}</strong> {diffData.remoteUrl ?? bi(__lang, 'none', 'ندارد')}</div>
            </div>
          )}
          <div className="row mt-8">
            <input className="input" style={{ fontSize: 12, minHeight: 28 }} placeholder={bi(__lang, 'branch name e.g. kb/feature', 'نام شاخه، مثلاً kb/feature')} value={branchName} onChange={(e) => setBranchName(e.target.value)} />
            <button
              className="btn btn-sm"
              disabled={!branchName.trim() || !repoId}
              onClick={async () => {
                try {
                  await api('worktreeCreate', { repoId, branch: branchName.trim() });
                  setBranchName('');
                  await load();
                  showToast(bi(__lang, 'Worktree created', 'Worktree ساخته شد'));
                } catch (err) {
                  showToast((err as Error).message);
                }
              }}
            >
              {bi(__lang, 'Create', 'ساخت')}
            </button>
          </div>
          {worktrees.map((w) => (
            <div key={w.id} className="row space-between small mt-8">
              <span className="truncate mono" style={{ fontSize: 11 }} title={w.path}>
                {w.branch}
              </span>
              <button
                className="btn btn-sm btn-ghost"
                onClick={async () => {
                  try {
                    await api('worktreeRemove', { worktreeId: w.id, forceDirty: false });
                    if (selectedWt === w.id) setSelectedWt('');
                    await load();
                    showToast(bi(__lang, 'Worktree removed', 'Worktree حذف شد'));
                  } catch (err) {
                    const force = window.confirm(`${(err as Error).message}\n\n${bi(__lang, 'Force remove and discard uncommitted changes in this worktree?', 'به‌زور حذف شود و تغییرات ذخیره‌نشدهٔ این worktree دور ریخته شوند؟')}`);
                    if (force) {
                      await api('worktreeRemove', { worktreeId: w.id, forceDirty: true });
                      await load();
                    }
                  }
                }}
              >
                {bi(__lang, 'Remove', 'حذف')}
              </button>
            </div>
          ))}
        </div>
      </div>

      <div className="mt-12">
        <div className="row space-between mb-8">
          <strong className="small">{diffData ? diffData.statusSummary : bi(__lang, 'Working tree changes', 'تغییرات فضای کاری')}</strong>
          {diffData?.branch && <Badge>{diffData.branch}</Badge>}
        </div>
        {loading ? (
          <div className="small muted">{bi(__lang, 'Loading diff…', 'در حال بارگذاری تغییرات…')}</div>
        ) : diffData && (diffData.diff || diffData.untracked?.length) ? (
          <>
            {diffData.untracked?.length > 0 && (
              <div className="small muted mb-8">
                {bi(__lang, 'Untracked', 'پیگیری‌نشده')}: {diffData.untracked.join(', ')}
                {diffData.truncated ? bi(__lang, ' (diff truncated)', ' (تغییرات بریده شده)') : ''}
              </div>
            )}
            <div className="diff-box" dir="ltr">
              {(diffData.diff as string).split('\n').map((line, i) => (
                <div key={i} className={`diff-line ${line.startsWith('+') && !line.startsWith('+++') ? 'add' : line.startsWith('-') && !line.startsWith('---') ? 'del' : ''}`}>
                  {line || ' '}
                </div>
              ))}
            </div>
          </>
        ) : (
          <div className="small muted">{bi(__lang, 'No uncommitted changes in this checkout.', 'تغییر کامیت\u200cنشده\u200cای در این شاخه نیست.')}</div>
        )}
      </div>

      {commitOpen && <CommitModal repoId={repoId} worktreeId={selectedWt || undefined} target={diffData} onClose={() => setCommitOpen(false)} onDone={() => { setCommitOpen(false); void load(); }} />}
      {prOpen && <PrModal repoId={repoId} worktreeId={selectedWt || undefined} target={diffData} defaultBranch={project.repos.find((r) => r.id === repoId)?.defaultRef?.replace(/^origin\//, '') || 'main'} onClose={() => setPrOpen(false)} />}
    </div>
  );
}

function CommitModal({ repoId, worktreeId, target, onClose, onDone }: { repoId: string; worktreeId?: string; target: { cwd?: string; branch?: string | null; remoteUrl?: string | null } | null; onClose: () => void; onDone: () => void }): React.ReactElement {
  const __lang = useApp().lang;
  const { showToast } = useApp();
  const [message, setMessage] = useState('');
  const [includeAll, setIncludeAll] = useState(true);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      const r = await api('repoCommit', { repoId, worktreeId, message, includeAllTracked: includeAll, confirmed: true });
      showToast(bi(__lang, `Committed ${String(r.commit).slice(0, 8)}`, `کامیت ${String(r.commit).slice(0, 8)} ثبت شد`));
      onDone();
    } catch (err) {
      showToast(bi(__lang, 'Commit failed', 'ثبت کامیت ناموفق بود') + ': ' + (err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={bi(__lang, 'Create local commit (no push)', 'ساخت کامیت محلی (بدون Push)')}
      testId="commit-modal"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={busy || !message.trim()} onClick={() => void submit()} data-testid="confirm-commit-btn">
            {busy ? bi(__lang, 'Committing…', 'در حال ثبت کامیت…') : bi(__lang, 'Commit locally', 'ثبت کامیت محلی')}
          </button>
        </>
      }
    >
      <div className="form-grid-1">
        <div className="kb-target-box small" dir="ltr">
          <div><strong>{bi(__lang, 'Commit target:', 'هدف کامیت:')}</strong> {target?.cwd ?? worktreeId ?? repoId}</div>
          <div><strong>{bi(__lang, 'Branch:', 'شاخه:')}</strong> {target?.branch ?? 'unknown'}</div>
        </div>
        <div>
          <label className="field-label">{bi(__lang, 'Commit message', 'پیام کامیت')}</label>
          <input className="input" value={message} onChange={(e) => setMessage(e.target.value)} placeholder={bi(__lang, 'feat: describe change', 'feat: توضیح تغییر')} />
        </div>
        <label className="check-row">
          <input type="checkbox" checked={includeAll} onChange={(e) => setIncludeAll(e.target.checked)} />
          {bi(__lang, 'Include all tracked modified files (git add -u)', 'شامل همهٔ فایل‌های پیگیری‌شدهٔ تغییریافته (git add -u)')}
        </label>
        <div className="small muted">{bi(__lang, 'Creates a local git commit only. Pushing or merging is never automatic.', 'فقط یک کامیت محلی Git ایجاد می\u200cشود. Push یا Merge هرگز خودکار انجام نمی\u200cشود.')}</div>
      </div>
    </Modal>
  );
}

function PrModal({ repoId, worktreeId, target, defaultBranch, onClose }: { repoId: string; worktreeId?: string; target: { cwd?: string; branch?: string | null; remoteUrl?: string | null } | null; defaultBranch: string; onClose: () => void }): React.ReactElement {
  const __lang = useApp().lang;
  const { showToast } = useApp();
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [base, setBase] = useState(defaultBranch);
  const [busy, setBusy] = useState(false);
  const [prUrl, setPrUrl] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    try {
      const r = await api('repoCreateDraftPr', { repoId, worktreeId, title, body, base: base || undefined, confirmed: true });
      setPrUrl(r.prUrl);
      showToast(bi(__lang, 'Draft PR created', 'Pull Request پیش‌نویس ساخته شد'));
    } catch (err) {
      showToast(bi(__lang, 'Draft PR failed', 'ساخت PR پیش‌نویس ناموفق بود') + ': ' + (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={bi(__lang, 'Push branch and create draft GitHub PR', 'ارسال شاخه و ساخت PR پیش‌نویس GitHub')}
      testId="pr-modal"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {prUrl ? bi(__lang, 'Close', 'بستن') : bi(__lang, 'Cancel', 'لغو')}
          </button>
          {!prUrl && (
            <button className="btn btn-primary" disabled={busy || !title.trim()} onClick={() => void submit()} data-testid="confirm-draft-pr-btn">
              {busy ? bi(__lang, 'Pushing…', 'در حال Push…') : bi(__lang, 'Approve push & create draft PR', 'تأیید Push و ساخت PR پیش‌نویس')}
            </button>
          )}
        </>
      }
    >
      {prUrl ? (
        <div>
          <div className="small">{bi(__lang, 'Draft pull request created:', 'Pull Request پیش\u200cنویس ایجاد شد:')}</div>
          <button className="btn btn-primary mt-8" onClick={() => void api('openExternalUrl', { url: prUrl })}>
            {prUrl}
          </button>
          <p className="small muted mt-8">{bi(__lang, 'Kimia never merges pull requests automatically.', 'Kimia هرگز Pull Requestها را به\u200cصورت خودکار Merge نمی\u200cکند.')}</p>
        </div>
      ) : (
        <div className="form-grid-1">
          <div className="kb-target-box small" dir="ltr">
            <div><strong>{bi(__lang, 'Target path:', 'مسیر مقصد:')}</strong> {target?.cwd ?? worktreeId ?? repoId}</div>
            <div><strong>{bi(__lang, 'Push branch:', 'شاخهٔ Push\u200cشونده:')}</strong> {target?.branch ?? 'unknown'}</div>
            <div><strong>{bi(__lang, 'Remote:', 'مخزن راه دور:')}</strong> {target?.remoteUrl ?? 'origin'}</div>
          </div>
          <div className="banner warn small">Explicit action: pushes the current feature branch to origin (never force-pushes, refuses default branch) and runs `gh pr create --draft`.</div>
          <div>
            <label className="field-label">{bi(__lang, 'PR title', 'عنوان PR')}</label>
            <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} />
          </div>
          <div>
            <label className="field-label">{bi(__lang, 'Base branch', 'شاخهٔ پایه')}</label>
            <input className="input" value={base} onChange={(e) => setBase(e.target.value)} />
          </div>
          <div>
            <label className="field-label">{bi(__lang, 'Body', 'متن توضیحات')}</label>
            <textarea className="textarea" rows={4} value={body} onChange={(e) => setBody(e.target.value)} />
          </div>
        </div>
      )}
    </Modal>
  );
}

function FilesTab({ conversationId }: { conversationId: string | null }): React.ReactElement {
  const __lang = useApp().lang;
  const { project } = useApp();
  const [rel, setRel] = useState('.');
  const [entries, setEntries] = useState<Array<{ name: string; relativePath: string; kind: string; sizeBytes: number }>>([]);
  const [filePreview, setFilePreview] = useState<{ path: string; content: string } | null>(null);
  const [artifacts, setArtifacts] = useState<Artifact[]>([]);
  const [artifactPreview, setArtifactPreview] = useState<{ name: string; type: string; content?: string; dataUrl?: string; sizeBytes?: number; path?: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setRel('.');
    setFilePreview(null);
  }, [project?.id]);

  useEffect(() => {
    if (!project) return;
    void api('workspaceFilesList', { projectId: project.id, relativePath: rel })
      .then((r) => {
        setEntries(r);
        setError(null);
      })
      .catch((e) => setError((e as Error).message));
    void api('artifactList', { projectId: project.id, conversationId: conversationId ?? undefined }).then(setArtifacts).catch(() => undefined);
  }, [project, rel, conversationId]);

  if (!project) return <EmptyState title={bi(__lang, 'Select a workspace', 'یک فضای کاری انتخاب کنید')} />;

  const parent = rel === '.' ? '.' : rel.split('/').slice(0, -1).join('/') || '.';

  return (
    <div>
      <div className="row space-between mb-8">
        <button className="btn btn-sm btn-ghost" disabled={rel === '.'} onClick={() => setRel(parent)}>
          <ArrowLeft size={12} /> Up
        </button>
        <span className="small mono truncate" title={rel}>
          /{rel}
        </span>
      </div>
      {error && <div className="small" style={{ color: 'var(--danger)' }}>{error}</div>}
      {filePreview ? (
        <div className="card" style={{ padding: 8 }}>
          <div className="row space-between mb-8">
            <span className="small mono truncate">{filePreview.path}</span>
            <button className="btn btn-sm btn-ghost" onClick={() => setFilePreview(null)}>
              Close
            </button>
          </div>
          <pre className="pre-box" style={{ maxHeight: 420 }} dir="auto">
            {filePreview.content}
          </pre>
        </div>
      ) : (
        <div style={{ marginBottom: 14 }}>
          {entries.map((e) => (
            <button
              key={e.relativePath}
              className="nav-item"
              style={{ width: '100%', margin: '1px 0' }}
              onClick={async () => {
                if (e.kind === 'directory') setRel(e.relativePath);
                else {
                  try {
                    const r = await api('workspaceFileRead', { projectId: project.id, relativePath: e.relativePath });
                    setFilePreview({ path: e.name, content: r.content });
                  } catch (err) {
                    setError((err as Error).message);
                  }
                }
              }}
            >
              {e.kind === 'directory' ? <Folder size={14} /> : <FileText size={14} />}
              <span className="nav-item-label truncate">{e.name}</span>
              {e.kind === 'file' && <span className="small dim">{Math.round(e.sizeBytes / 1024) || '<1'}KB</span>}
            </button>
          ))}
          {entries.length === 0 && <div className="small muted">{bi(__lang, 'Empty directory', 'پوشهٔ خالی')}</div>}
        </div>
      )}

      <div className="sidebar-section-label" style={{ paddingLeft: 0 }}>
        Artifacts & attachments
      </div>
      {artifacts.length === 0 && <div className="small muted">{bi(__lang, 'No artifacts attached to this chat yet.', 'هنوز فایلی به این گفتگو پیوست نشده است.')}</div>}
      {artifacts.map((a) => (
        <div key={a.id} className="row space-between small card" style={{ padding: 8, marginBottom: 6 }}>
          <div className="grow truncate">
            <div className="truncate">{a.name}</div>
            <div className="small dim">
              {Math.max(1, Math.round(a.sizeBytes / 1024))} KB · {a.provenance}
            </div>
          </div>
          <div className="row" style={{ gap: 4 }}>
            <button
              className="btn btn-sm"
              onClick={async () => {
                const p = await api('artifactPreview', { artifactId: a.id });
                setArtifactPreview(p);
              }}
            >
              {bi(__lang, 'View', 'مشاهده')}
            </button>
            <button className="icon-btn" title={bi(__lang, 'Export…', 'خروجی…')} onClick={() => void api('artifactExport', { artifactId: a.id })}>
              <Download size={13} />
            </button>
          </div>
        </div>
      ))}

      {artifactPreview && (
        <Modal title={artifactPreview.name} onClose={() => setArtifactPreview(null)} wide>
          {artifactPreview.type === 'image' && artifactPreview.dataUrl ? (
            <img src={artifactPreview.dataUrl} alt={artifactPreview.name} style={{ maxWidth: '100%', borderRadius: 8 }} />
          ) : (
            <pre className="pre-box" style={{ maxHeight: '60vh' }}>
              {artifactPreview.content ?? `Binary preview unavailable (size ${artifactPreview.sizeBytes ?? ''})`}
            </pre>
          )}
        </Modal>
      )}
    </div>
  );
}

function ActivityTab({ activityCount, auditProjectId }: { activityCount: number; auditProjectId?: string }): React.ReactElement {
  const __lang = useApp().lang;
  const { activeConversationId } = useApp();
  const [audit, setAudit] = useState<AuditEvent[]>([]);
  const [snapshot, setSnapshot] = useState<any>(null);

  useEffect(() => {
    void api('auditList', { projectId: auditProjectId, limit: 40 }).then(setAudit);
    if (activeConversationId) void api('sessionConfigSnapshot', { conversationId: activeConversationId }).then(setSnapshot);
  }, [auditProjectId, activeConversationId, activityCount]);

  return (
    <div>
      {snapshot?.externalSessionId && (
        <div className="card" style={{ padding: 10 }}>
          <div className="small muted">{bi(__lang, 'Engine session', 'نشست موتور')}</div>
          <div className="mono small">{String(snapshot.externalSessionId).slice(0, 26)}…</div>
          <div className="row space-between small mt-4">
            <span className="muted">{bi(__lang, 'Mode', 'حالت')}</span>
            <Badge>{snapshot.currentModeId ?? 'default'}</Badge>
          </div>
        </div>
      )}
      <div className="sidebar-section-label" style={{ paddingLeft: 0 }}>
        Audit trail (no prompt bodies)
      </div>
      {audit.map((a) => (
        <div key={a.id} className="small" style={{ padding: '6px 0', borderBottom: '1px solid var(--border)' }}>
          <div className="row space-between">
            <span style={{ fontWeight: 500 }}>{a.actionClass}</span>
            <StatusBadge status={a.outcome === 'ok' ? 'ok' : a.outcome} />
          </div>
          <div className="dim" style={{ fontSize: 11 }}>
            {fmtTime(a.createdAt)} · {fmtDateTime(a.createdAt)}
          </div>
        </div>
      ))}
      {audit.length === 0 && <div className="small muted">{bi(__lang, 'No audit events recorded yet.', 'هنوز رویداد حسابرسی ثبت نشده است.')}</div>}
    </div>
  );
}
