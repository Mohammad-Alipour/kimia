import React, { useEffect, useRef, useState } from 'react';
import { Plus, X, ArrowLeft, ArrowRight, RotateCw, Lock, Camera, CircleDot, Square, History, ShieldCheck, UserCheck } from 'lucide-react';
import type { BrowserTabInfo } from '@kimi-bot/protocol';
import { api } from '../api.js';
import { Badge, Modal } from '../components/common.js';
import { useApp } from '../store.js';
import { bi } from '../i18n.js';

export function BrowserView(): React.ReactElement {
  const __lang = useApp().lang;
  const { projectId, browserTabs, activeView, showToast } = useApp();
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [urlInput, setUrlInput] = useState('');
  const [screenshot, setScreenshot] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [historyItems, setHistoryItems] = useState<Array<{ id: string; url: string; title: string | null; visitedAt: string }>>([]);
  const [recording, setRecording] = useState(false);
  const [recordedSteps, setRecordedSteps] = useState<Array<Record<string, unknown>> | null>(null);
  const [skillName, setSkillName] = useState('Recorded workflow');
  const [skillDesc, setSkillDesc] = useState('Recorded browser workflow steps');
  const [savingSkill, setSavingSkill] = useState(false);
  const placeholderRef = useRef<HTMLDivElement>(null);
  const urlInputRef = useRef<HTMLInputElement>(null);
  const prevActiveRef = useRef<string | null>(null);

  const tabs = projectId ? browserTabs.filter((t) => t.projectId === projectId) : browserTabs;
  const current: BrowserTabInfo | undefined = tabs.find((t) => t.id === activeTabId) ?? tabs.find((t) => t.active) ?? tabs[0];

  useEffect(() => {
    const active = browserTabs.find((t) => t.active);
    if (active) {
      setActiveTabId(active.id);
      if (document.activeElement !== urlInputRef.current) {
        setUrlInput(active.url);
      }
      prevActiveRef.current = active.id;
    }
  }, [browserTabs]);

  // Report native WebContentsView bounds when Browser view is on screen & no modal obscures it.
  const modalOpen = Boolean(screenshot || recordedSteps);
  useEffect(() => {
    const el = placeholderRef.current;
    const update = () => {
      if (!el || activeView !== 'browser' || modalOpen) {
        void api('browserSetBounds', { x: 0, y: 0, width: 0, height: 0, visible: false }).catch(() => undefined);
        return;
      }
      const r = el.getBoundingClientRect();
      if (r.width < 20 || r.height < 20) return;
      void api('browserSetBounds', { x: r.left, y: r.top, width: r.width, height: r.height, visible: Boolean(current) }).catch(() => undefined);
    };
    update();
    const ro = new ResizeObserver(update);
    if (el) ro.observe(el);
    window.addEventListener('resize', update);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', update);
      void api('browserSetBounds', { x: 0, y: 0, width: 0, height: 0, visible: false }).catch(() => undefined);
    };
  }, [activeView, modalOpen, current?.id, current?.controller, tabs.length]);

  const ensureActiveSelected = async () => {
    const active = browserTabs.find((t) => t.active);
    if (active) return active.id;
    if (current && !activeTabId) {
      await api('browserTabActivate', { tabId: current.id });
      return current.id;
    }
    return activeTabId;
  };

  const openTab = async (url = 'about:blank') => {
    if (!projectId) return;
    try {
      const t = await api('browserTabOpen', { projectId, url, activate: true });
      setActiveTabId(t.id);
    } catch (err) {
      showToast(bi(__lang, 'Open tab failed', 'باز کردن تب ناموفق بود') + ': ' + (err as Error).message);
    }
  };

  const navigate = async () => {
    if (!current || !urlInput.trim()) return;
    try {
      const t = await api('browserNavigate', { tabId: current.id, url: urlInput });
      setUrlInput(t.url);
    } catch (err) {
      showToast(bi(__lang, 'Navigation failed', 'ناوبری مرورگر ناموفق بود') + ': ' + (err as Error).message);
    }
  };

  const saveRecordingAsSkill = async () => {
    if (!recordedSteps) return;
    setSavingSkill(true);
    try {
      const body = `Recorded browser workflow draft. Review every step before approving and replaying.\n\n## Steps\n${recordedSteps
        .map((s, i) => `${i + 1}. ${s.action} ${s.selector ?? ''}${s.value ? ` = ${String(s.value).slice(0, 60)}` : ''}`)
        .join('\n')}\n\n\`\`\`json\n${JSON.stringify(recordedSteps, null, 2)}\n\`\`\`\n`;
      await api('skillWriteCustom', { name: skillName, description: skillDesc, body, approve: false });
      showToast(bi(__lang, 'Workflow saved as staged skill — review and approve it in Plugins → Skills before replay.', 'گردش‌کار به‌عنوان پیش‌نویس مهارت ذخیره شد؛ پیش از اجرای مجدد آن را در بخش «پلاگین‌ها ← مهارت‌ها» بازبینی و تأیید کنید.'));
      setRecordedSteps(null);
    } catch (err) {
      showToast(bi(__lang, 'Save skill failed', 'ذخیرهٔ مهارت ناموفق بود') + ': ' + (err as Error).message);
    } finally {
      setSavingSkill(false);
    }
  };

  return (
    <div className="center-pane" style={{ minHeight: 0 }} data-testid="browser-view">
      <div style={{ padding: '48px 14px 8px', background: 'var(--surface)', borderBottom: '1px solid var(--border)', flexShrink: 0 }} className="titlebar-drag">
        <div className="row mb-8" style={{ gap: 6, overflowX: 'auto' }}>
          {tabs.map((t) => (
            <div key={t.id} className={`chip ${current?.id === t.id ? 'selected' : ''}`} style={{ background: current?.id === t.id ? 'var(--selected)' : 'var(--surface2)', cursor: 'pointer', maxWidth: 210 }} onClick={() => void api('browserTabActivate', { tabId: t.id })}>
              <span className="truncate">{t.title}</span>
              <button
                className="icon-btn"
                style={{ width: 18, height: 18 }}
                onClick={async (e) => {
                  e.stopPropagation();
                  await api('browserTabClose', { tabId: t.id });
                  const remaining = await api('browserTabsList', { projectId });
                  if (remaining.length) await api('browserTabActivate', { tabId: remaining[remaining.length - 1].id });
                }}
                aria-label={bi(__lang, 'Close tab', 'بستن تب')}
              >
                <X size={11} />
              </button>
            </div>
          ))}
          <button className="btn btn-sm" disabled={!projectId} onClick={() => void openTab()} title={bi(__lang, 'Open new browser tab', 'باز کردن تب جدید مرورگر')} data-testid="browser-new-tab-btn">
            <Plus size={13} /> {bi(__lang, 'Tab', 'تب')}
          </button>
        </div>

        <div className="row" style={{ gap: 6 }}>
          <button className="icon-btn" disabled={!current} onClick={() => current && void api('browserHistoryNav', { tabId: current.id, direction: 'back' })} aria-label={bi(__lang, 'Back', 'قبلی')}>
            <ArrowLeft size={15} />
          </button>
          <button className="icon-btn" disabled={!current} onClick={() => current && void api('browserHistoryNav', { tabId: current.id, direction: 'forward' })} aria-label={bi(__lang, 'Forward', 'بعدی')}>
            <ArrowRight size={15} />
          </button>
          <button className="icon-btn" disabled={!current} onClick={() => current && void api('browserHistoryNav', { tabId: current.id, direction: 'reload' })} aria-label={bi(__lang, 'Reload', 'بارگذاری مجدد')}>
            <RotateCw size={14} />
          </button>
          <div className="row grow" style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 8, padding: '0 10px' }}>
            <Lock size={12} className="muted" />
            <input ref={urlInputRef} className="grow" style={{ border: 'none', background: 'transparent', outline: 'none', padding: '6px 8px' }} value={urlInput} onChange={(e) => setUrlInput(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void navigate()} placeholder={bi(__lang, 'https://…', 'https://…')} data-testid="browser-url-input" />
          </div>
          <button className="btn btn-sm btn-primary" data-testid="browser-go-btn" disabled={!current} onClick={() => void navigate()}>
            Go
          </button>

          {current && current.controller === 'agent' ? (
            <button className="btn btn-sm btn-primary" onClick={() => void api('browserTakeOver', { tabId: current.id })} data-testid="browser-takeover-btn">
              <UserCheck size={12} /> Take over
            </button>
          ) : current ? (
            <button className="btn btn-sm" onClick={() => void api('browserReleaseLease', { tabId: current.id })} data-testid="browser-release-btn" title={bi(__lang, 'Release lease so an agent with browser scope may act on this tab', 'آزادسازی lease تا ایجنت مجاز مرورگر بتواند در این تب عمل کند')}>
              <ShieldCheck size={12} /> Release to agent
            </button>
          ) : null}

          <button
            className="icon-btn"
            title={bi(__lang, 'Screenshot tab', 'گرفتن تصویر از تب')}
            disabled={!current}
            onClick={async () => {
              if (!current) return;
              const r = await api('browserScreenshot', { tabId: current.id });
              setScreenshot(r.dataUrl);
            }}
          >
            <Camera size={15} />
          </button>

          {!recording ? (
            <button className="btn btn-sm" disabled={!current} title={bi(__lang, 'Record redacted clicks & non-password inputs', 'ضبط کلیک\u200cها و ورودی\u200cهای غیررمز (بدون رمز عبور)')} onClick={async () => { const id = await ensureActiveSelected(); if (id) { await api('browserWorkflowStart', { tabId: id }); setRecording(true); } }}>
              <CircleDot size={13} style={{ color: 'var(--danger)' }} /> Record
            </button>
          ) : (
            <button
              className="btn btn-sm btn-danger"
              onClick={async () => {
                const id = current?.id;
                setRecording(false);
                if (id) {
                  const r = await api('browserWorkflowStop', { tabId: id });
                  setRecordedSteps(r.steps);
                }
              }}
            >
              <Square size={12} /> Stop recording
            </button>
          )}

          <div style={{ position: 'relative' }}>
            <button className="icon-btn" title={bi(__lang, 'History', 'تاریخچه')} onClick={async () => { setHistoryItems(await api('browserHistoryList', { projectId, limit: 50 })); setShowHistory((v) => !v); }}>
              <History size={15} />
            </button>
            {showHistory && (
              <div className="card" style={{ position: 'absolute', right: 0, top: 34, width: 340, maxHeight: 340, overflowY: 'auto', zIndex: 150, boxShadow: 'var(--shadow)' }}>
                <div className="row space-between mb-8">
                  <strong className="small">{bi(__lang, 'Recent page visits', 'بازدیدهای اخیر صفحه')}</strong>
                  <button className="icon-btn" onClick={() => setShowHistory(false)}>
                    ✕
                  </button>
                </div>
                {historyItems.map((h) => (
                  <button key={h.id} className="nav-item" style={{ width: '100%', margin: 0 }} onClick={() => { setUrlInput(h.url); setShowHistory(false); void api('browserNavigate', { tabId: current!.id, url: h.url }); }}>
                    <span className="truncate small">{h.title || h.url}</span>
                  </button>
                ))}
                {historyItems.length === 0 && <div className="small muted">{bi(__lang, 'No history yet', 'هنوز تاریخچه\u200cای نیست')}</div>}
              </div>
            )}
          </div>
        </div>

        {current && (
          <div className="row small mt-4">
            <Badge tone={current.controller === 'agent' ? 'warn' : 'ok'}>{current.controller === 'agent' ? bi(__lang, 'Agent lease active', 'دسترسی ایجنت فعال است') : bi(__lang, 'User controls tab', 'کنترل دست کاربر است')}</Badge>
            <span className="muted">
              {bi(__lang, 'Profile', 'پروفایل')}: <span dir="ltr">{current.profileId}</span> · {bi(__lang, 'Origin', 'مبدأ')}: <span dir="ltr">{current.origin}</span> · {bi(__lang, 'Sandbox: no preload, no Node, isolated storage', 'ایزوله: بدون preload و Node، فضای ذخیره‌سازی مجزا')}
            </span>
          </div>
        )}
      </div>

      <div style={{ flex: 1, position: 'relative', background: '#1a262e', minHeight: 0 }} ref={placeholderRef}>
        {!current && (
          <div className="empty-state" style={{ height: '100%' }}>
            <div style={{ fontWeight: 600, color: 'var(--text)' }}>{bi(__lang, 'No browser tabs open', 'تبی در مرورگر باز نیست')}</div>
            <p className="small muted" style={{ maxWidth: 480 }}>
              {bi(__lang, 'Open a sandboxed Chromium tab. Pages cannot access Kimia IPC or your credentials. Give agents browser access only after enabling Browser scope on an agent and releasing a tab lease.', 'یک تب Chromium ایزوله باز کنید. صفحه‌ها به IPC یا اطلاعات ورود Kimia دسترسی ندارند. دسترسی مرورگر برای ایجنت را فقط پس از فعال‌کردن محدودهٔ مرورگر روی ایجنت و آزادسازی اجازهٔ تب بدهید.')}
            </p>
            <button className="btn btn-primary" onClick={() => void openTab()} disabled={!projectId} data-testid="browser-open-first-tab">
              {bi(__lang, 'Open browser tab', 'باز کردن تب مرورگر')}
            </button>
          </div>
        )}
      </div>

      {screenshot && (
        <Modal title={bi(__lang, 'Browser screenshot', 'تصویر صفحهٔ مرورگر')} onClose={() => setScreenshot(null)} wide>
          <img src={screenshot} alt={bi(__lang, 'Browser screenshot', 'تصویر صفحهٔ مرورگر')} style={{ maxWidth: '100%', borderRadius: 8 }} />
        </Modal>
      )}

      {recordedSteps && (
        <Modal
          title={bi(__lang, `Workflow draft (${recordedSteps.length} steps recorded)`, `پیش‌نویس گردش‌کار (${recordedSteps.length} گام ضبط‌شده)`) }
          onClose={() => setRecordedSteps(null)}
          wide
          footer={
            <>
              <button className="btn" onClick={() => setRecordedSteps(null)}>
                {bi(__lang, 'Discard', 'انصراف')}
              </button>
              <button className="btn btn-primary" disabled={savingSkill || recordedSteps.length === 0} onClick={() => void saveRecordingAsSkill()}>
                {savingSkill ? bi(__lang, 'Saving…', 'در حال ذخیره…') : bi(__lang, 'Save staged skill draft', 'ذخیرهٔ پیش‌نویس مهارت')}
              </button>
            </>
          }
        >
          <p className="small muted">
            {bi(__lang, 'Passwords, hidden fields, file inputs and checkboxes were never recorded. Review selectors and values below, then save as a staged skill. Replay requires approval.', 'رمزها، فیلدهای مخفی، ورودی‌های فایل و چک‌باکس‌ها هرگز ضبط نمی‌شوند. انتخابگرها و مقادیر زیر را بررسی کنید و سپس به‌عنوان پیش‌نویس مهارت ذخیره کنید. اجرای مجدد نیازمند تأیید است.')}
          </p>
          <pre className="pre-box" style={{ maxHeight: 260 }}>
            {JSON.stringify(recordedSteps, null, 2)}
          </pre>
          <div className="form-grid mt-8">
            <input className="input" value={skillName} onChange={(e) => setSkillName(e.target.value)} placeholder={bi(__lang, 'Skill name', 'نام اسکیل')} />
            <input className="input" value={skillDesc} onChange={(e) => setSkillDesc(e.target.value)} placeholder={bi(__lang, 'Description', 'توضیح')} />
          </div>
        </Modal>
      )}
    </div>
  );
}
