import React, { useEffect, useState } from 'react';
import { Monitor, MousePointer, ShieldCheck, Square, Camera } from 'lucide-react';
import { api } from '../api.js';
import { Badge, Modal } from '../components/common.js';
import { useApp } from '../store.js';
import { bi } from '../i18n.js';

export function CuView(): React.ReactElement {
  const __lang = useApp().lang;
  const { projectId, showToast } = useApp();
  const [status, setStatus] = useState<any>(null);
  const [targetName, setTargetName] = useState('');
  const [maxMinutes, setMaxMinutes] = useState(5);
  const [consent, setConsent] = useState(false);
  const [x, setX] = useState('500');
  const [y, setY] = useState('400');
  const [text, setText] = useState('');
  const [shotData, setShotData] = useState<string | null>(null);

  const load = async () => setStatus(await api('cuStatus'));

  useEffect(() => {
    void load().catch(() => undefined);
    const t = setInterval(() => void load().catch(() => undefined), 8000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    const unsub = window.kimiBot.onStream((ev) => {
      if (ev.kind === 'cu_event') void load().catch(() => undefined);
    });
    return unsub;
  }, []);

  const step = async (action: 'screenshot' | 'move' | 'click' | 'type' | 'key') => {
    try {
      const r = await api('cuStep', {
        action,
        x: Number(x),
        y: Number(y),
        text: action === 'type' ? text : undefined,
        key: action === 'key' ? 'return' : undefined,
      });
      showToast(`CU ${action}: ${r.message}`);
      if (action === 'screenshot' && r.dataUrl) {
        setShotData(r.dataUrl);
        showToast(bi(__lang, 'Window screenshot captured and frame anchored. Click on the image to pick a target point.', 'تصویر پنجره گرفته و کادر لنگر گرفت. روی تصویر کلیک کنید تا نقطهٔ هدف انتخاب شود.'));
      }
      await load();
    } catch (err) {
      showToast(`CU ${action} blocked: ${(err as Error).message}`);
      await load();
    }
  };

  return (
    <div className="center-pane" data-testid="cu-view">
      <div className="view-header">
        <div>
          <strong style={{ fontSize: 16 }}>{bi(__lang, 'Computer Use (opt-in)', 'کنترل بومی رایانه (با فعال\u200cسازی اختیاری)')}</strong>
          <div className="small muted">{bi(__lang, 'Off by default. Uses macOS Accessibility & Screen Recording permissions knowingly. Never bypasses TCC.', 'به‌صورت پیش‌فرض خاموش است. با اطلاع شما از مجوزهای دسترسی‌پذیری و ضبط صفحهٔ macOS استفاده می‌کند و هرگز سیستم مجوزها (TCC) را دور نمی‌زند.')}</div>
        </div>
        {status?.lease ? (
          <button className="btn btn-danger btn-sm" onClick={async () => { await api('cuStopLease'); await load(); }} data-testid="cu-stop-lease-btn">
            <Square size={12} /> {bi(__lang, 'Release lease', 'پایان دسترسی')}
          </button>
        ) : null}
      </div>

      <div className="view-body">
        <div className="content-wrap">
          {status?.lease && (
            <div className="banner danger">
              <div className="row space-between">
                <strong>
                  <Monitor size={15} style={{ display: 'inline' }} /> Computer Use lease active: {status.lease.targetName}{status.lease.windowId ? ` (window #${status.lease.windowId})` : ""}
                </strong>
                <Badge tone="warn">Expires {new Date(status.lease.expiresAt).toLocaleTimeString()}</Badge>
              </div>
              <div className="small mt-4">Input is restricted to the leased window (refused if target app is not frontmost or point is outside its bounds) and logged below. Non-zero helper exits are reported as errors. Stop lease to revoke immediately.</div>
            </div>
          )}

          <div className="form-grid">
            <div className="card">
              <div className="card-title">
                <ShieldCheck size={15} /> Accessibility permission
              </div>
              <div className="small muted mt-4">{bi(__lang, 'Status:', 'وضعیت:')} {status ? (status.accessibility ? bi(__lang, 'Granted', 'مجاز') : bi(__lang, 'Not granted', 'مجاز نیست')) : bi(__lang, 'Checking…', 'در حال بررسی…')} ({bi(__lang, 'helper', 'ابزار کمکی')}: {status?.helperAvailable ? bi(__lang, 'built', 'آماده') : bi(__lang, 'missing', 'موجود نیست')})</div>
              <div className="row mt-8">
                <button className="btn btn-sm" onClick={async () => { await api('cuRequestAccess', { kind: 'accessibility' }); await load(); }}>
                  Request macOS prompt
                </button>
                <button className="btn btn-sm btn-ghost" onClick={() => void api('cuOpenPrivacySettings', { kind: 'accessibility' })}>
                  System Settings…
                </button>
              </div>
            </div>
            <div className="card">
              <div className="card-title">
                <Camera size={15} /> Screen Recording permission
              </div>
              <div className="small muted mt-4">{bi(__lang, 'Status:', 'وضعیت:')} {status ? (status.screenRecording ? bi(__lang, 'Granted', 'مجاز') : bi(__lang, 'Not granted', 'مجاز نیست')) : bi(__lang, 'Checking…', 'در حال بررسی…')}</div>
              <div className="row mt-8">
                <button className="btn btn-sm" onClick={async () => { await api('cuRequestAccess', { kind: 'screen' }); await load(); }}>
                  Request macOS prompt
                </button>
                <button className="btn btn-sm btn-ghost" onClick={() => void api('cuOpenPrivacySettings', { kind: 'screen' })}>
                  System Settings…
                </button>
              </div>
            </div>
          </div>

          <div className="card">
            <div className="card-title">{bi(__lang, 'Exclusive desktop lease', 'دسترسی انحصاری موقت به دسکتاپ')}</div>
            <p className="small muted">Only one controller may hold the desktop lease. Starting a lease is explicit user consent for this session window; each step is logged below.</p>
            <div className="form-grid">
              <input className="input" value={targetName} onChange={(e) => setTargetName(e.target.value)} placeholder={bi(__lang, 'Running app name (e.g. Safari)', 'نام برنامهٔ در حال اجرا (مثلاً Safari)')} />
              <input className="input" type="number" min={1} max={30} value={maxMinutes} onChange={(e) => setMaxMinutes(Number(e.target.value))} />
            </div>
            <label className="check-row mt-8">
              <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
              I authorize Computer Use on this Mac for the duration of the lease and accept the visible action log.
            </label>
            {!status?.lease && (
              <button
                className="btn btn-primary mt-8"
                disabled={!projectId || !consent || !targetName.trim()}
                onClick={async () => {
                  try {
                    await api('cuStartLease', { projectId, targetName, maxMinutes, confirmed: true });
                    await load();
                  } catch (err) {
                    showToast((err as Error).message);
                  }
                }}
                data-testid="cu-start-lease-btn"
              >
                Start Computer Use lease
              </button>
            )}
          </div>

          {status?.lease && (
            <div className="card">
              <div className="card-title">
                <MousePointer size={14} /> Execute scoped action (user-driven test)
              </div>
              <div className="small dim">Window anchor bounds: {status.lease.bounds ? `x=${status.lease.bounds.x}, y=${status.lease.bounds.y}, ${status.lease.bounds.width}×${status.lease.bounds.height}` : '—'} (if window moves/resizes, take a fresh Screenshot before clicking)</div>
              <div className="row-wrap mt-8">
                <label className="small">
                  x <input className="input" style={{ width: 80 }} value={x} onChange={(e) => setX(e.target.value)} />
                </label>
                <label className="small">
                  y <input className="input" style={{ width: 80 }} value={y} onChange={(e) => setY(e.target.value)} />
                </label>
                <input className="input grow" style={{ minWidth: 180 }} value={text} onChange={(e) => setText(e.target.value)} placeholder={bi(__lang, 'Text to type (avoid passwords)', 'متن برای تایپ (از نوشتن رمز عبور خودداری کنید)')} />
              </div>
              <div className="small dim">Window anchor bounds: {status.lease.bounds ? `x=${status.lease.bounds.x}, y=${status.lease.bounds.y}, ${status.lease.bounds.width}×${status.lease.bounds.height}` : '—'} (if window moves/resizes, take a fresh Screenshot before clicking)</div>
              <div className="row-wrap mt-8">
                <button className="btn btn-sm" onClick={() => void step('screenshot')}>{bi(__lang, 'Screenshot', 'تصویر صفحه')}</button>
                <button className="btn btn-sm" onClick={() => void step('move')}>{bi(__lang, 'Move pointer', 'جابه\u200cجایی اشاره\u200cگر')}</button>
                <button className="btn btn-sm" onClick={() => void step('click')}>{bi(__lang, 'Left click', 'کلیک چپ')}</button>
                <button className="btn btn-sm" onClick={() => void step('type')} disabled={!text}>{bi(__lang, 'Type text', 'تایپ متن')}</button>
                <button className="btn btn-sm" onClick={() => void step('key')}>{bi(__lang, 'Press Return', 'فشردن Return')}</button>
              </div>
            </div>
          )}

          <div className="field-label">Visible action log ({status?.log?.length ?? 0})</div>
          {(status?.log ?? []).map((l: { at: string; action: string; summary: string }, i: number) => (
            <div key={i} className="small mono" style={{ padding: '4px 0', borderBottom: '1px solid var(--border)' }}>
              {new Date(l.at).toLocaleTimeString()} · {l.action} · {l.summary}
            </div>
          ))}
          {(!status?.log || status.log.length === 0) && <div className="small muted">{bi(__lang, 'No actions recorded this session.', 'هیچ عملیاتی در این نشست ثبت نشده است.')}</div>}
        </div>
      </div>

      {shotData && (
        <Modal
          title={bi(__lang, 'Window screenshot — click to select x, y', 'تصویر پنجره — برای انتخاب مختصات کلیک کنید')}
          onClose={() => setShotData(null)}
          wide
          footer={<><span className="small muted fill">Selected point: {x}, {y} (screen coordinates inside anchored window)</span><button className="btn btn-primary btn-sm" onClick={() => setShotData(null)}>{bi(__lang, 'Use this point', 'استفاده از این نقطه')}</button></>}
        >
          <img
            src={shotData}
            alt="Leased window screenshot"
            style={{ width: '100%', display: 'block', borderRadius: 8, cursor: 'crosshair' }}
            onClick={(e) => {
              const b = status?.lease?.bounds;
              if (!b) return;
              const rect = e.currentTarget.getBoundingClientRect();
              const px = (e.clientX - rect.left) / rect.width;
              const py = (e.clientY - rect.top) / rect.height;
              setX(String(Math.round(b.x + px * b.width)));
              setY(String(Math.round(b.y + py * b.height)));
            }}
          />
        </Modal>
      )}
    </div>
  );
}
