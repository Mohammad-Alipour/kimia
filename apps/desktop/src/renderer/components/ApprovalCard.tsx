import React, { useEffect, useState } from 'react';
import type { Approval } from '../types.js';
import { api, fmtTime, statusLabel } from '../api.js';
import { Badge } from './common.js';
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
    <div className="approval-card" data-testid="approval-card" data-approval-id={approval.id}>
      <div className="row-wrap space-between">
        <div className="card-title">
          <Badge tone={approval.actionClass === 'destructive_shell' || approval.actionClass === 'git_disruptive' ? 'danger' : 'warn'}>
            {approval.kind === 'permission' ? 'Permission' : approval.kind === 'elicitation' ? 'Question' : 'App action'}
          </Badge>
          <span>{approval.toolTitle}</span>
        </div>
        <span className="small muted">Expires in {remainingSec > 60 ? `${Math.ceil(remainingSec / 60)}m` : `${remainingSec}s`}</span>
      </div>

      <div className="mt-4 small muted">{approval.description}</div>

      {approval.command && (
        <div className="pre-box mt-8" dir="ltr">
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
        <div className="mt-8">
          <button className="btn btn-sm btn-ghost" onClick={() => setShowArgs((v) => !v)}>
            {showArgs ? 'Hide' : 'Inspect'} arguments
          </button>
          {showArgs && (
            <div className="pre-box mt-4" dir="ltr">
              {approval.argumentsSummary}
            </div>
          )}
        </div>
      )}

      <div className="row-wrap mt-12">
        {isElicitationForm ? (
          <>
            <button className="btn btn-primary btn-sm" disabled={submitting} onClick={() => decide('accept')}>
              {submitting ? 'Submitting…' : 'Submit answers'}
            </button>
            <button className="btn btn-sm" disabled={submitting} onClick={() => decide('decline')}>
              Decline
            </button>
          </>
        ) : approval.options.length > 0 ? (
          approval.options.map((opt) => {
            const isAllow = opt.kind.startsWith('allow');
            return (
              <button
                key={opt.optionId}
                className={`btn btn-sm ${isAllow ? 'btn-primary' : ''}`}
                disabled={submitting}
                onClick={() => decide(opt.optionId)}
                data-testid={isAllow ? 'approval-allow-btn' : 'approval-reject-btn'}
                data-option-kind={opt.kind}
              >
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
        <span className="small dim">Requested {fmtTime(approval.createdAt)}</span>
      </div>
    </div>
  );
}
