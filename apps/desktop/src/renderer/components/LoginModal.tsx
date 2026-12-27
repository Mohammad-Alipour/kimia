import React, { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { Modal } from './common.js';
import { useApp } from '../store.js';
import type { TerminalOutputEvent, UiStreamEvent } from '@kimi-bot/protocol';

export function LoginModal(): React.ReactElement {
  const { setLoginModalOpen, refreshEngine, showToast } = useApp();
  const [lines, setLines] = useState('');
  const [terminalId, setTerminalId] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const termRef = useRef<string | null>(null);

  useEffect(() => {
    let mounted = true;
    const unsub = window.kimiBot.onStream((ev: UiStreamEvent) => {
      if (ev.kind !== 'terminal_output') return;
      const t = ev.data as TerminalOutputEvent;
      if (t.kind !== 'login') return;
      if (termRef.current && t.terminalId !== termRef.current) return;
      termRef.current = t.terminalId;
      setTerminalId(t.terminalId);
      if (t.data) setLines((prev) => (prev + t.data).slice(-12000));
      if (t.exited) {
        setDone(true);
        void (async () => {
          await refreshEngine();
          const st = await api('engineGetStatus');
          if (mounted && st.authState === 'authenticated') {
            showToast('Signed in to Kimi successfully.');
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
  }, [refreshEngine, setLoginModalOpen, showToast]);

  // Extract verification URL(s) from ANSI-cleaned login output
  const clean = lines.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '');
  const urls = Array.from(new Set((clean.match(/https:\/\/[^\s'"<>)\]]+/g) ?? []).filter((u) => u.includes('kimi') || u.includes('moonshot'))));

  const close = async () => {
    if (!done) await api('engineCancelLogin');
    setLoginModalOpen(false);
  };

  return (
    <Modal
      title="Official Kimi sign-in (device code)"
      onClose={() => void close()}
      testId="login-modal"
      footer={
        <>
          {!done && (
            <button className="btn btn-danger" onClick={() => void close()}>
              Cancel login
            </button>
          )}
          <button className="btn" onClick={() => setLoginModalOpen(false)}>
            {done ? 'Close' : 'Hide (keep waiting)'}
          </button>
        </>
      }
    >
      <p className="small muted mt-0">
        Kimi Bot runs the official <code className="mono">kimi login</code> device-code flow. Kimi Code CLI writes its own credentials; this app never reads or stores tokens.
        Open the verification URL below, confirm in your browser, and this window will finish automatically.
      </p>

      {urls.length > 0 && (
        <div className="banner accent mt-8">
          <div className="small muted mb-8">Verification page found in official CLI output:</div>
          <div className="row-wrap">
            {urls.map((u) => (
              <button key={u} className="btn btn-primary" onClick={() => api('openExternalUrl', { url: u })} data-testid="login-open-url">
                Open {new URL(u).host}
              </button>
            ))}
          </div>
        </div>
      )}

      <pre className="pre-box" style={{ maxHeight: 340, minHeight: 140 }} data-testid="login-output">
        {clean || 'Starting official Kimi login…'}
      </pre>
      {done && <div className="small muted mt-8">Login process finished. Checking authentication status…</div>}
      {terminalId && !done && <div className="small dim mt-8">Process is polling until you authorize in the browser.</div>}
    </Modal>
  );
}
