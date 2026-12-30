import React, { useEffect, useState } from 'react';
import { ShieldAlert, ShieldCheck, OctagonAlert } from 'lucide-react';
import type { Approval } from '@kimi-bot/protocol';
import { api, fmtDateTime } from '../api.js';
import { ApprovalCard } from '../components/ApprovalCard.js';
import { Badge, EmptyState, Modal, StatusBadge } from '../components/common.js';
import { useApp } from '../store.js';
import { bi } from '../i18n.js';

export function ApprovalsView(): React.ReactElement {
  const __lang = useApp().lang;
  const { pendingApprovals, projects, securityState, refreshAppState, showToast } = useApp();
  const [tab, setTab] = useState<'pending' | 'history'>('pending');
  const [history, setHistory] = useState<Approval[]>([]);
  const [confirmEmergency, setConfirmEmergency] = useState(false);

  const loadHistory = async () => {
    const all = await api('approvalsList', { limit: 200 });
    setHistory((all as Approval[]).filter((a) => a.status !== 'pending'));
  };

  useEffect(() => {
    if (tab === 'history') void loadHistory();
  }, [tab, pendingApprovals.length]);

  const projectName = (id: string) => projects.find((p) => p.id === id)?.name ?? '';

  const emergency = async () => {
    setConfirmEmergency(false);
    try {
      await api('securityEmergencyStop', { reason: 'User emergency stop from Approvals view' });
      await refreshAppState();
      showToast(bi(__lang, 'Emergency stop active. In-flight turns cancelled and new runs blocked.', 'توقف اضطراری فعال شد. اجراهای جاری لغو و اجراهای جدید مسدود شدند.'));
    } catch (err) {
      showToast(bi(__lang, 'Emergency stop error', 'خطای توقف اضطراری') + ': ' + (err as Error).message);
    }
  };

  return (
    <div className="center-pane" data-testid="approvals-view">
      <div className="view-header">
        <div>
          <strong style={{ fontSize: 16 }}>{bi(__lang, 'Approvals & Safety', 'تأییدها و ایمنی')}</strong>
          <div className="small muted">Every sensitive tool action waits here until you choose an explicit option. Decisions are once-only and digest-bound.</div>
        </div>
        <div className="row">
          {securityState?.emergencyStopped ? (
            <button className="btn btn-primary" onClick={async () => { await api('securityResumeAfterStop'); await refreshAppState(); }}>
              <ShieldCheck size={14} /> Resume workspace
            </button>
          ) : (
            <button className="btn btn-danger" onClick={() => setConfirmEmergency(true)} data-testid="emergency-stop-btn">
              <OctagonAlert size={14} /> Emergency Stop
            </button>
          )}
        </div>
      </div>

      <div className="tabs-bar">
        <button className={`tab-btn ${tab === 'pending' ? 'active' : ''}`} onClick={() => setTab('pending')}>
          Pending ({pendingApprovals.length})
        </button>
        <button className={`tab-btn ${tab === 'history' ? 'active' : ''}`} onClick={() => setTab('history')}>
          History
        </button>
      </div>

      <div className="view-body">
        <div className="content-wrap">
          {securityState?.emergencyStopped && (
            <div className="banner danger">
              <div className="row">
                <ShieldAlert size={18} />
                <strong>{bi(__lang, 'Emergency stop is ACTIVE', 'توقف اضطراری فعال است')}</strong>
              </div>
              <div className="small mt-4">
                Scheduled routines, new agent turns and app-owned actions are blocked until you click Resume. External side effects completed before stopping remain on disk/services.
              </div>
            </div>
          )}

          {tab === 'pending' ? (
            pendingApprovals.length === 0 ? (
              <EmptyState title={bi(__lang, 'No pending approvals', 'درخواست تأییدی در انتظار نیست')} body={bi(__lang, 'When Kimi needs permission for a write, command or tool, the request appears here and in the conversation.', 'وقتی Kimi برای نوشتن فایل، دستور یا ابزاری نیاز به مجوز داشته باشد، درخواست اینجا و در گفتگو نمایش داده می‌شود.')} />
            ) : (
              pendingApprovals.map((a) => (
                <div key={a.id}>
                  <div className="row small muted mb-4">
                    {projectName(a.projectId) && <Badge>{projectName(a.projectId)}</Badge>}
                    {a.scope && <span className="mono">Scope: {a.scope}</span>}
                  </div>
                  <ApprovalCard approval={a} />
                </div>
              ))
            )
          ) : (
            history.length === 0 ? (
              <EmptyState title={bi(__lang, 'No decided approvals yet', 'هنوز تصمیمی ثبت نشده است')} />
            ) : (
              history.map((h) => (
                <div key={h.id} className="card">
                  <div className="row space-between">
                    <strong>{h.toolTitle}</strong>
                    <StatusBadge status={h.status} />
                  </div>
                  <div className="small muted mt-4">
                    {h.description} · decided {fmtDateTime(h.decidedAt)}
                    {h.decisionOptionId ? ` · option: ${h.decisionOptionId}` : ''}
                  </div>
                </div>
              ))
            )
          )}
        </div>
      </div>

      {confirmEmergency && (
        <Modal
          title={bi(__lang, 'Confirm emergency stop', 'تأیید توقف اضطراری')}
          onClose={() => setConfirmEmergency(false)}
          footer={
            <>
              <button className="btn" onClick={() => setConfirmEmergency(false)}>
                Cancel
              </button>
              <button className="btn btn-danger" onClick={() => void emergency()}>
                Stop all agent work now
              </button>
            </>
          }
        >
          <p className="small">Cancels all in-flight turns, cancels pending approval requests, stops scheduled triggers and Computer Use leases, and blocks new runs until you explicitly resume.</p>
        </Modal>
      )}
    </div>
  );
}
