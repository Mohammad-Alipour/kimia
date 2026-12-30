import React, { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { Modal } from './common.js';
import { useApp } from '../store.js';
import { te } from '../locales-extra.js';
import type { TerminalOutputEvent, UiStreamEvent } from '@kimi-bot/protocol';

export function LoginModal(): React.ReactElement {
  const { setLoginModalOpen, refreshEngine, showToast, t, providerLoginFlow } = useApp();
  const isProvider = Boolean(providerLoginFlow);
  const [lines, setLines] = useState('');
  const [terminalId, setTerminalId] = useState<string | null>(null);
  const [inputLine, setInputLine] = useState('');
  const [done, setDone] = useState(false);
  const termRef = useRef<string | null>(null);

  useEffect(() => {
    let mounted = true;
    const unsub = window.kimiBot.onStream((ev: UiStreamEvent) => {
      if (ev.kind !== 'terminal_output') return;
      const item = ev.data as TerminalOutputEvent;
      if (!termRef.current || item.terminalId !== termRef.current) return;
      if (item.data) setLines((prev) => (prev + item.data).slice(-16000));
      if (item.exited) {
        setDone(true);
        if (isProvider) {
          window.dispatchEvent(new CustomEvent('kb:providers-refresh'));
          showToast('Sign-in process finished. Provider status refreshed.');
        } else {
          void (async () => {
            await refreshEngine();
            const st = await api('engineGetStatus');
            if (mounted && st.authState === 'authenticated') {
              showToast(te('signedInToast'));
              setTimeout(() => setLoginModalOpen(false), 900);
            }
          })();
        }
      }
    });
    const req = isProvider
      ? api('providersStartLogin', { connectionId: providerLoginFlow!.connectionId })
      : api('engineStartLogin');
    void req
      .then((r) => {
        if (mounted) {
          const tid = (r as { terminalId: string }).terminalId;
          termRef.current = tid;
          setTerminalId(tid);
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
  }, [refreshEngine, setLoginModalOpen, showToast, isProvider, providerLoginFlow]);

  const clean = lines.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '').replace(/\r/g, '');
  const rawUrls = (clean.match(/https:\/\/[^\s'"<>)\]]+/g) ?? []).map((u) => u.replace(/[.,;]+$/, ''));
  const urls = Array.from(new Set(rawUrls))
    .filter((u) => {
      try {
        const parsed = new URL(u);
        if (isProvider) return parsed.protocol === 'https:' && parsed.hostname !== 'support.apple.com';
        return u.includes('kimi') || u.includes('moonshot');
      } catch { return false; }
    })
    .slice(0, 6);

  const close = async () => {
    if (!done) {
      if (isProvider) await api('providersCancelLogin', { connectionId: providerLoginFlow!.connectionId }).catch(() => undefined);
      else await api('engineCancelLogin');
    }
    setLoginModalOpen(false);
  };

  const sendInput = (appendEnter = true) => {
    if (!terminalId) return;
    const data = inputLine + (appendEnter ? '\r' : '');
    void api('terminalWrite', { terminalId, data });
    setInputLine('');
  };

  return (
    <Modal
      title={isProvider ? providerLoginFlow!.label : te('officialLoginTitle')}
      onClose={() => void close()}
      testId="login-modal"
      footer={
        <>
          {!done && (
            <button className="btn btn-danger" onClick={() => void close()}>
              {te('cancelLoginBtn')}
            </button>
          )}
          <button className="btn" onClick={() => setLoginModalOpen(false)}>
            {done ? t('closeAction') : te('hideKeepWaitingBtn')}
          </button>
        </>
      }
    >
      <p className="small muted login-flow-desc" dir="auto">
        {isProvider ? providerLoginFlow!.instructions : te('loginFlowFullDesc')}
      </p>

      {urls.length > 0 && (
        <div className="banner accent mt-8">
          <div className="small muted mb-8">{te('verificationFoundLabel')}</div>
          <div className="row-wrap">
            {urls.map((u) => (
              <button key={u} className="btn btn-primary" onClick={() => api('openExternalUrl', { url: u })} data-testid="login-open-url">
                {`Open ${new URL(u).host}`}
              </button>
            ))}
          </div>
        </div>
      )}

      <pre className="pre-box login-pre mt-8" style={{ maxHeight: 320, minHeight: 140 }} data-testid="login-output" dir="ltr">
        {clean || te('startingLoginText')}
      </pre>

      {!done && terminalId && (
        <div className="row mt-8" style={{ gap: 6 }}>
          <input
            className="input mono grow"
            dir="ltr"
            value={inputLine}
            onChange={(e) => setInputLine(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); sendInput(true); } }}
            placeholder="Paste verification code / input here, then Send"
            data-testid="login-terminal-input"
          />
          <button className="btn btn-sm btn-primary" onClick={() => sendInput(true)} data-testid="login-terminal-send">Send</button>
          <button className="btn btn-sm" onClick={() => void api('terminalWrite', { terminalId, data: '\r' })} title="Send Enter key">Enter ↵</button>
        </div>
      )}

      {done && <div className="small muted mt-8">{te('loginFinishedText')}</div>}
      {terminalId && !done && <div className="small dim mt-8">{te('pollingLoginText')}</div>}
    </Modal>
  );
}
