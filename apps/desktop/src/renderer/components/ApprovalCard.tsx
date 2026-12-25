import React, { useEffect, useState } from 'react';
import type { Approval } from '../types.js';
import { api, fmtTime, statusLabel } from '../api.js';
import { ShieldAlert, ShieldCheck, MessageCircleQuestion, Lock, Check } from 'lucide-react';
import { useApp } from '../store.js';

export function ApprovalCard({ approval }: { approval: Approval }): React.ReactElement {
  const { showToast, refreshAppState } = useApp();
  const [submitting, setSubmitting] = useState(false);
  const [showArgs, setShowArgs] = useState(approval.kind === 'app_action');
  const [answers, setAnswers] = useState<Record<string, string | number | boolean>>({});
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(t);
  }, []);

  const remainingSec = Math.max(0, Math.round((Date.parse(approval.expiresAt) - now) / 1000));

  const decide = async (optionId?: string) => {
    if (submitting) return;
    setSubmitting(true);
    try {
      await api('approvalDecide', {
        approvalId: approval.id,
        optionId,
        data: approval.kind === 'elicitation' && optionId === 'accept' ? answers : undefined,
        digest: approval.digest,
      });
      await refreshAppState();
    } catch (err) {
      showToast(`Approval failed: ${(err as Error).message}`);
    } finally {
      setSubmitting(false);
    }
  };

  const setField = (key: string, val: string | number | boolean) => setAnswers((prev) => ({ ...prev, [key]: val }));

  const isElicitationForm = approval.kind === 'elicitation' && Array.isArray(approval.questions) && !(approval.questions[0] && approval.questions[0].url);

  return (
    <div className="kb-inline-card kb-approval approval-card" data-testid="approval-card" data-approval-id={approval.id}>
      <div className="kb-card-head">
        <span className="kb-card-icon">
          {approval.kind === 'elicitation' ? <MessageCircleQuestion size={15} /> : remainingSec <= 0 ? <ShieldCheck size={15} /> : <ShieldAlert size={15} />}
        </span>
        <span className="fill">
          <span className="kb-card-title">{approval.toolTitle}</span>
          <span className="kb-card-sub">{approval.kind === 'permission' ? 'Permission request' : approval.kind === 'elicitation' ? 'Question from agent' : 'Action approval'} · expires in {remainingSec > 60 ? `${Math.ceil(remainingSec / 60)}m` : `${remainingSec}s`}</span>
        </span>
      </div>
      <p className="kb-card-text" dir="auto">{approval.description}</p>
      {approval.command && (
        <div className="kb-approval-command" dir="ltr">
          {approval.command}
        </div>
      )}

      {approval.locations.length > 0 && (
        <div className="mt-8 small mono muted">
          Paths: {approval.locations.map((p) => p.split('/').slice(-3).join('/')).join(', ')}
        </div>
      )}

      {isElicitationForm ? (
        <div className="mt-8 form-grid-1">
          {(approval.questions as Array<Record<string, unknown>>).map((q, idx) => {
            const key = String(q.key ?? idx);
            const enumVals = Array.isArray(q.enum) ? q.enum.map(String) : null;
            const type = String(q.type ?? 'string');
            return (
              <div key={key}>
                <label className="field-label">{String(q.label ?? key)}</label>
                {enumVals ? (
                  <select className="select" value={String(answers[key] ?? '')} onChange={(e) => setField(key, e.target.value)}>
                    <option value="">Select…</option>
                    {enumVals.map((v) => (
                      <option key={v} value={v}>
                        {v}
                      </option>
                    ))}
                  </select>
                ) : type === 'boolean' ? (
                  <input type="checkbox" checked={Boolean(answers[key])} onChange={(e) => setField(key, e.target.checked)} />
                ) : (
                  <input
                    className="input"
                    type={type === 'number' || type === 'integer' ? 'number' : 'text'}
                    value={String(answers[key] ?? '')}
                    onChange={(e) => setField(key, type === 'number' || type === 'integer' ? Number(e.target.value) : e.target.value)}
                  />
                )}
                {q.description ? <div className="small dim mt-4">{String(q.description)}</div> : null}
              </div>
            );
          })}
        </div>
      ) : approval.questions && approval.questions[0]?.url ? (
        <div className="mt-8">
          <button className="btn btn-sm" onClick={() => api('openExternalUrl', { url: String(approval.questions![0].url) })}>
            Open requested URL
          </button>
        </div>
      ) : (
        <div style={{ padding: "0 12px" }}>
          <button className="kb-link-btn" onClick={() => setShowArgs((v) => !v)}>
            {showArgs ? 'Hide' : 'Inspect'} arguments
          </button>
          {showArgs && (
            <div className="pre-box mt-4" dir="ltr">
              {approval.argumentsSummary}
            </div>
          )}
        </div>
      )}

      <div className="kb-card-foot">
        <span className="kb-scope"><Lock size={11} /> Ask first</span>
        {isElicitationForm ? (
          <>
            <button className="btn btn-primary btn-sm" disabled={submitting} onClick={() => decide('accept')} data-testid="approval-allow-btn">
              {submitting ? 'Submitting…' : 'Submit answers'}
            </button>
            <button className="btn btn-sm" disabled={submitting} onClick={() => decide('decline')} data-testid="approval-reject-btn">
              Decline
            </button>
          </>
        ) : approval.options.length > 0 ? (
          approval.options.map((opt) => {
            const isAllow = opt.kind.startsWith('allow');
            return (
              <button
                key={opt.optionId}
                className={`btn btn-sm ${isAllow ? 'btn-primary' : 'btn-soft'}`}
                disabled={submitting}
                onClick={() => decide(opt.optionId)}
                data-testid={isAllow ? 'approval-allow-btn' : 'approval-reject-btn'}
                data-option-kind={opt.kind}
              >
                {isAllow && <Check size={13} />}
                {submitting ? 'Applying…' : opt.name || statusLabel(opt.kind)}
              </button>
            );
          })
        ) : (
          <>
            <button className="btn btn-primary btn-sm" disabled={submitting} onClick={() => decide('allow_once')}>
              Allow once
            </button>
            <button className="btn btn-sm" disabled={submitting} onClick={() => decide('reject_once')}>
              Deny
            </button>
          </>
        )}
        <span className="kb-req-time">{fmtTime(approval.createdAt)}</span>
      </div>
    </div>
  );
}
