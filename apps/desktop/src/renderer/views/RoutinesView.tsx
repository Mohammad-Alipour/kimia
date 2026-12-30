import React, { useEffect, useState } from 'react';
import { Plus, Play, Pause, Trash2, Clock } from 'lucide-react';
import type { Routine } from '@kimi-bot/protocol';
import { api, fmtDateTime } from '../api.js';
import { Badge, EmptyState, Modal } from '../components/common.js';
import { useApp } from '../store.js';
import { bi } from '../i18n.js';

const CRON_PRESET_FA: Record<string, string> = {
  'Every 15 minutes': 'هر ۱۵ دقیقه',
  'Every hour': 'هر ساعت',
  'Daily at 9:00': 'روزانه ساعت ۹:۰۰',
  'Weekdays at 9:00': 'روزهای کاری ساعت ۹:۰۰',
};
const CRON_PRESETS = [
  { label: 'Every 15 minutes', cron: '*/15 * * * *' },
  { label: 'Every hour', cron: '0 * * * *' },
  { label: 'Daily at 9:00', cron: '0 9 * * *' },
  { label: 'Weekdays at 9:00', cron: '0 9 * * 1-5' },
];

export function RoutinesView(): React.ReactElement {
  const __lang = useApp().lang;
  const { routines, projectId, agents, appState, showToast, refreshProjectData } = useApp();
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Routine | null>(null);

  if (!projectId) return <EmptyState title={bi(__lang, 'Select a workspace first', 'ابتدا یک فضای کاری انتخاب کنید')} />;

  const toggleEnabled = async (r: Routine) => {
    try {
      await api('routineUpdate', { routineId: r.id, patch: { enabled: !r.enabled } });
    } catch (err) {
      showToast((err as Error).message);
    }
  };

  return (
    <div className="center-pane" data-testid="routines-view">
      <div className="view-header">
        <div>
          <strong style={{ fontSize: 16 }}>{bi(__lang, 'Routines & Schedules', 'روتین\u200cها و زمان\u200cبندی\u200cها')}</strong>
          <div className="small muted">{bi(__lang, 'Opt-in scheduled tasks. Occurrences are durable and deduplicated by schedule timestamp.', 'تسک\u200cهای زمان\u200cبندی\u200cشده با فعال\u200cسازی صریح. اجراها ماندگار و بر اساس زمان برنامه بدون تکرار هستند.')}</div>
        </div>
        <button className="btn btn-primary btn-sm" disabled={agents.length === 0} onClick={() => { setEditing(null); setModalOpen(true); }}>
          <Plus size={13} /> {bi(__lang, 'New Routine', 'روتین جدید')}
        </button>
      </div>

      <div className="view-body">
        <div className="content-wrap">
          <div className="banner accent small">
            <strong>{bi(__lang, 'Host sleep & background policy:', 'سیاست خواب سیستم و اجرای پس\u200cزمینه:')}</strong> {bi(__lang, String(appState?.sleepDisclosure ?? 'Routines run only while this Mac and app are awake.'), 'اجرای پس‌زمینه و روتین‌ها فقط تا وقتی این مک بیدار و روشن است انجام می‌شود. خواب یا خاموش شدن سیستم اجرای موتور محلی را متوقف می‌کند؛ اجراهای جاافتاده طبق سیاست اجرای جاافتادهٔ هر روتین مدیریت می‌شوند.')}
            {appState && <div className="mt-4">{bi(__lang, 'Background mode:', 'حالت پس‌زمینه:')} {appState.backgroundModeEnabled ? bi(__lang, 'Enabled (window close keeps app in menu bar)', 'فعال (بستن پنجره برنامه را در نوار منو نگه می‌دارد)') : bi(__lang, 'Disabled (closing all windows stops app)', 'غیرفعال (بستن همهٔ پنجره‌ها برنامه را متوقف می‌کند)')} · {bi(__lang, 'configure in Settings → General.', 'تنظیم در بخش «تنظیمات ← عمومی».')}</div>}
          </div>

          {routines.length === 0 && <EmptyState title={bi(__lang, 'No routines yet', 'هنوز روتینی نیست')} body={bi(__lang, 'Create a routine, review its next occurrences and timezone, then enable it explicitly.', 'یک روتین بسازید، زمان‌های بعدی و منطقهٔ زمانی آن را بررسی کنید و سپس آن را صریحاً فعال کنید.')} />}

          {routines.map((r) => {
            const agent = agents.find((a) => a.id === r.agentId);
            return (
              <div key={r.id} className="card">
                <div className="row space-between row-wrap">
                  <div className="card-title">
                    <Clock size={15} />
                    {r.name}
                    <Badge tone={r.enabled ? 'ok' : 'muted'}>{r.enabled ? bi(__lang, 'Enabled', 'فعال') : bi(__lang, 'Paused', 'متوقف')}</Badge>
                  </div>
                  <div className="row">
                    <button className="btn btn-sm" onClick={() => void toggleEnabled(r)}>
                      {r.enabled ? <Pause size={12} /> : <Play size={12} />} {r.enabled ? bi(__lang, 'Pause', 'توقف موقت') : bi(__lang, 'Enable', 'فعال‌سازی')}
                    </button>
                    <button
                      className="btn btn-sm btn-primary"
                      onClick={async () => {
                        try {
                          await api('routineRunNow', { routineId: r.id });
                          showToast(bi(__lang, `Started manual run of ${r.name}`, `اجرای دستی «${r.name}» آغاز شد`));
                        } catch (err) {
                          showToast(bi(__lang, 'Run failed', 'اجرای روتین ناموفق بود') + ': ' + (err as Error).message);
                        }
                      }}
                    >
                      {bi(__lang, 'Run now', 'اجرای فوری')}
                    </button>
                    <button className="btn btn-sm" onClick={() => { setEditing(r); setModalOpen(true); }}>
                      {bi(__lang, 'Edit', 'ویرایش')}
                    </button>
                    <button
                      className="icon-btn"
                      aria-label={bi(__lang, 'Delete routine', 'حذف روتین')}
                      onClick={async () => {
                        if (!window.confirm(bi(__lang, `Delete routine ${r.name}? History occurrences are removed.`, `روتین «${r.name}» حذف شود؟ تاریخچهٔ اجراهای آن نیز پاک می‌شود.`))) return;
                        await api('routineDelete', { routineId: r.id });
                        showToast(bi(__lang, 'Routine deleted', 'روتین حذف شد'));
                        await refreshProjectData();
                      }}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
                <div className="small muted mt-4">{r.prompt.slice(0, 200)}</div>
                <div className="row-wrap small mt-8">
                  <span className="mono">{r.cron}</span>
                  <span>·</span>
                  <span>{r.timezone}</span>
                  <span>·</span>
                  <span>Next: {r.enabled ? fmtDateTime(r.nextAt) : 'paused'}</span>
                  <span>·</span>
                  <span>Last: {r.lastStatus ?? 'never run'}</span>
                  <span>·</span>
                  <span>Missed: {r.missedPolicy === 'skip' ? 'skip missed runs' : 'catch up once'}</span>
                  <span>·</span>
                  <span>Cooldown {r.cooldownMinutes}m</span>
                  <span>Assignee: {agent?.name ?? 'agent'}</span>
                </div>
                {r.lastRunAt && <div className="small dim mt-4">Last triggered: {fmtDateTime(r.lastRunAt)}</div>}
              </div>
            );
          })}
        </div>
      </div>

      {modalOpen && <RoutineModal initial={editing} onClose={() => setModalOpen(false)} />}
    </div>
  );
}

function RoutineModal({ initial, onClose }: { initial: Routine | null; onClose: () => void }): React.ReactElement {
  const __lang = useApp().lang;
  const { projectId, agents, showToast, refreshProjectData } = useApp();
  const localTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const [name, setName] = useState(initial?.name ?? '');
  const [agentId, setAgentId] = useState(initial?.agentId ?? agents[0]?.id ?? '');
  const [prompt, setPrompt] = useState(initial?.prompt ?? '');
  const [cron, setCron] = useState(initial?.cron ?? '0 9 * * *');
  const [timezone, setTimezone] = useState(initial?.timezone ?? localTz);
  const [missedPolicy, setMissedPolicy] = useState<'skip' | 'catch_up_once'>(initial?.missedPolicy ?? 'skip');
  const [cooldown, setCooldown] = useState(initial?.cooldownMinutes ?? 5);
  const [maxRun, setMaxRun] = useState(initial?.maxRunMinutes ?? 30);
  const [enabled, setEnabled] = useState(false); // Never enable implicitly on edit/create without explicit check
  const [preview, setPreview] = useState<string[]>([]);
  const [previewErr, setPreviewErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const t = setTimeout(async () => {
      try {
        const res = await api('routinePreview', { cron, timezone, count: 5 });
        setPreview(res.runs);
        setPreviewErr(null);
      } catch (err) {
        setPreview([]);
        setPreviewErr((err as Error).message);
      }
    }, 200);
    return () => clearTimeout(t);
  }, [cron, timezone]);

  const zones = Array.from(new Set([localTz, 'UTC', 'Asia/Tehran', 'Europe/London', 'Europe/Berlin', 'America/New_York', 'America/Los_Angeles', 'Asia/Dubai', 'Asia/Tokyo']));

  const save = async () => {
    if (!projectId) return;
    setBusy(true);
    try {
      if (initial) {
        await api('routineUpdate', {
          routineId: initial.id,
          patch: { name, prompt, cron, timezone, missedPolicy, cooldownMinutes: cooldown, maxRunMinutes: maxRun, enabled: enabled || initial.enabled ? enabled : false },
        });
        if (initial.enabled && !enabled) {
          await api('routineUpdate', { routineId: initial.id, patch: { enabled: false } });
        }
      } else {
        await api('routineCreate', { projectId, agentId, name, prompt, cron, timezone, missedPolicy, cooldownMinutes: cooldown, maxRunMinutes: maxRun, enabled });
      }
      await refreshProjectData();
      showToast(initial ? bi(__lang, 'Routine updated', 'روتین به‌روزرسانی شد') : enabled ? bi(__lang, 'Routine created and enabled', 'روتین ساخته و فعال شد') : bi(__lang, 'Routine saved (paused)', 'روتین ذخیره شد (متوقف)'));
      onClose();
    } catch (err) {
      showToast(bi(__lang, 'Save routine failed', 'ذخیرهٔ روتین ناموفق بود') + ': ' + (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={initial ? bi(__lang, `Edit routine: ${initial.name}`, `ویرایش روتین: ${initial.name}`) : bi(__lang, 'Create routine', 'ساخت روتین')}
      onClose={onClose}
      wide
      footer={
        <>
          <button className="btn" onClick={onClose}>{bi(__lang, 'Cancel', 'لغو')}</button>
          <button className="btn btn-primary" disabled={busy || !name.trim() || !prompt.trim() || Boolean(previewErr)} onClick={() => void save()} data-testid="save-routine-btn">
            {busy ? bi(__lang, 'Saving…', 'در حال ذخیره…') : bi(__lang, 'Save routine', 'ذخیرهٔ روتین')}
          </button>
        </>
      }
    >
      <div className="form-grid-1">
        <div className="form-grid">
          <div>
            <label className="field-label">{bi(__lang, 'Routine name', 'نام روتین')}</label>
            <input dir="auto" className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder={bi(__lang, 'Morning repo triage', 'بررسی صبحگاهی مخزن')} data-testid="routine-name-input" />
          </div>
          <div>
            <label className="field-label">{bi(__lang, 'Assigned teammate', 'ایجنت مسئول')}</label>
            <select className="select" value={agentId} onChange={(e) => setAgentId(e.target.value)}>
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} ({a.role})
                </option>
              ))}
            </select>
          </div>
        </div>

        <div>
          <label className="field-label">{bi(__lang, 'Prompt executed on each run', 'دستوری که در هر اجرا فرستاده می\u200cشود')}</label>
          <textarea dir="auto" className="textarea" rows={4} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder={bi(__lang, 'Inspect git status and summarize changed files and failing checks…', 'وضعیت Git را بررسی کن و فایل\u200cهای تغییرکرده و خطاها را خلاصه کن…')} />
        </div>

        <div>
          <div className="field-label">{bi(__lang, 'Schedule presets', 'زمان\u200cبندی\u200cهای آماده')}</div>
          <div className="row-wrap">
            {CRON_PRESETS.map((p) => (
              <button key={p.cron} className={`pill-btn ${cron === p.cron ? 'active' : ''}`} onClick={() => setCron(p.cron)}>
                {__lang === 'fa' ? (CRON_PRESET_FA[p.label] ?? p.label) : p.label}
              </button>
            ))}
          </div>
        </div>

        <div className="form-grid">
          <div>
            <label className="field-label">{bi(__lang, 'Cron expression (5-field)', 'عبارت Cron (۵ فیلدی)')}</label>
            <input className="input mono" value={cron} onChange={(e) => setCron(e.target.value)} data-testid="routine-cron-input" />
          </div>
          <div>
            <label className="field-label">{bi(__lang, 'IANA timezone', 'منطقهٔ زمانی IANA')}</label>
            <input dir="auto" className="input" value={timezone} onChange={(e) => setTimezone(e.target.value)} list="tz-list" />
            <datalist id="tz-list">
              {zones.map((z) => (
                <option key={z} value={z} />
              ))}
            </datalist>
          </div>
        </div>

        <div className="card" style={{ marginBottom: 0 }}>
          <div className="small" style={{ fontWeight: 600 }}>
            Next 5 occurrences (real timezone/DST preview)
          </div>
          {previewErr ? (
            <div className="small" style={{ color: 'var(--danger)' }}>{previewErr}</div>
          ) : (
            <div className="mt-4 small muted">
              {preview.map((iso) => (
                <div key={iso} className="mono">
                  {new Intl.DateTimeFormat('en-GB', { timeZone: timezone, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso))} ({timezone})
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="form-grid">
          <div>
            <label className="field-label">{bi(__lang, 'Missed-run policy (after sleep/offline)', 'سیاست اجراهای جاافتاده (پس از خواب یا آفلاین)')}</label>
            <select className="select" value={missedPolicy} onChange={(e) => setMissedPolicy(e.target.value as 'skip' | 'catch_up_once')}>
              <option value="skip">{bi(__lang, 'Skip missed runs (no surprise catch-up)', 'رد کردن اجراهای جاافتاده (بدون اجرای غافلگیرانه در اولین باز شدن)')}</option>
              <option value="catch_up_once">{bi(__lang, 'Catch up once when awake', 'یک بار جبران هنگام بیداری مک')}</option>
            </select>
          </div>
          <div className="row" style={{ gap: 10 }}>
            <div className="grow">
              <label className="field-label">{bi(__lang, 'Cooldown (min)', 'فاصلهٔ زمانی بین اجرا (دقیقه)')}</label>
              <input dir="auto" className="input" type="number" min={0} value={cooldown} onChange={(e) => setCooldown(Number(e.target.value))} />
            </div>
            <div className="grow">
              <label className="field-label">{bi(__lang, 'Budget (min)', 'بودجهٔ زمان (دقیقه)')}</label>
              <input dir="auto" className="input" type="number" min={1} value={maxRun} onChange={(e) => setMaxRun(Number(e.target.value))} />
            </div>
          </div>
        </div>

        <label className="check-row">
          <input dir="auto" type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} data-testid="routine-enabled-checkbox" />
          Enable schedule now (explicit opt-in — runs create real Kimi tasks while host is awake)
        </label>
      </div>
    </Modal>
  );
}
