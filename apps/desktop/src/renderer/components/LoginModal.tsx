import React, { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { Modal } from './common.js';
import { useApp } from '../store.js';
import { te } from '../locales-extra.js';
import type { TerminalOutputEvent, UiStreamEvent } from '@kimi-bot/protocol';

export function LoginModal(): React.ReactElement {
  const { setLoginModalOpen, refreshEngine, showToast, lang, t } = useApp();
  const [lines, setLines] = useState('');
  const [terminalId, setTerminalId] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const termRef = useRef<string | null>(null);

  useEffect(() => {
    let mounted = true;
    const unsub = window.kimiBot.onStream((ev: UiStreamEvent) => {
      if (ev.kind !== 'terminal_output') return;
      const item = ev.data as TerminalOutputEvent;
      if (item.kind !== 'login') return;
      if (termRef.current && item.terminalId !== termRef.current) return;
      termRef.current = item.terminalId;
      setTerminalId(item.terminalId);
      if (item.data) setLines((prev) => (prev + item.data).slice(-12000));
      if (item.exited) {
        setDone(true);
        void (async () => {
          await refreshEngine();
          const st = await api('engineGetStatus');
          if (mounted && st.authState === 'authenticated') {
            showToast(te('signedInToast', lang));
            setTimeout(() => setLoginModalOpen(false), 900);
          }
        })();
      }
    });
    void api('engineStartLogin')
      .then((r: { terminalId: string }) => {
        if (mounted) {
          termRef.current = r.terminalId;
          setTerminalId(r.terminalId);
        }
      })
      .catch((e) => {
        if (mounted) {
          setLines((prev) => `${prev}\nCould not start login: ${(e as Error).message}\n`);
          setDone(true);
        }
      });
    return () => {
      mounted = false;
      unsub();
    };
  }, [lang, refreshEngine, setLoginModalOpen, showToast]);

  const clean = lines.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '');
  const urls = Array.from(new Set((clean.match(/https:\/\/[^\s'"<>)\]]+/g) ?? []).filter((u) => u.includes('kimi') || u.includes('moonshot'))));

  const close = async () => {
    if (!done) await api('engineCancelLogin');
    setLoginModalOpen(false);
  };

  return (
    <Modal
      title={te('officialLoginTitle', lang)}
      onClose={() => void close()}
      testId="login-modal"
      footer={
        <>
          {!done && (
            <button className="btn btn-danger" onClick={() => void close()}>
              {te('cancelLoginBtn', lang)}
            </button>
          )}
          <button className="btn" onClick={() => setLoginModalOpen(false)}>
            {done ? t('closeAction') : te('hideKeepWaitingBtn', lang)}
          </button>
        </>
      }
    >
      <p className="small muted login-flow-desc" dir="auto">
        {te('loginFlowFullDesc', lang)}
      </p>

      {urls.length > 0 && (
        <div className="banner accent mt-8">
          <div className="small muted mb-8">{te('verificationFoundLabel', lang)}</div>
          <div className="row-wrap">
            {urls.map((u) => (
              <button key={u} className="btn btn-primary" onClick={() => api('openExternalUrl', { url: u })} data-testid="login-open-url">
                {lang === 'fa' ? te('openHostLabel', lang, { host: new URL(u).host }) : `Open ${new URL(u).host}`}
              </button>
            ))}
          </div>
        </div>
      )}

      <pre className="pre-box login-pre" style={{ maxHeight: 340, minHeight: 140 }} data-testid="login-output" dir="ltr">
        {clean || te('startingLoginText', lang)}
      </pre>
      {done && <div className="small muted mt-8">{te('loginFinishedText', lang)}</div>}
      {terminalId && !done && <div className="small dim mt-8">{te('pollingLoginText', lang)}</div>}
    </Modal>
  );
}
