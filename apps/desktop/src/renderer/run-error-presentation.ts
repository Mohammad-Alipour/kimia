export interface PresentedRunError {
  category: 'session_stale' | 'auth' | 'engine_crash' | 'timeout' | 'generic';
  rawMessage: string;
  canRecoverSession: boolean;
}

const RUN_NOTICE_RE = /^(Run could not start:|Turn failed:)|unknown sessionid|invalid params:.*session/i;

export function presentRunError(content: string, metadata?: Record<string, unknown> | null): PresentedRunError | null {
  if (!content) return null;
  const rawFromMeta = typeof metadata?.rawMessage === 'string' ? metadata.rawMessage : null;
  if (metadata?.type === 'run_error') {
    const cat = metadata.category === 'session_stale' || metadata.category === 'auth' || metadata.category === 'engine_crash' || metadata.category === 'timeout' ? metadata.category : 'generic';
    return {
      category: cat,
      rawMessage: rawFromMeta ?? content,
      canRecoverSession: Boolean(metadata.canRecoverSession) || cat === 'session_stale' || cat === 'timeout',
    };
  }
  // Legacy persisted notices from earlier builds may still hold raw session IDs in content.
  if (RUN_NOTICE_RE.test(content)) {
    const raw = content.replace(/^(Run could not start|Turn failed):\s*/i, '');
    const isStale = /unknown sessionid|session not found|no such session|invalid params:.*session/i.test(content);
    const isAuth = /auth|unauthorized|not logged in/i.test(raw);
    return {
      category: isStale ? 'session_stale' : isAuth ? 'auth' : 'generic',
      rawMessage: raw,
      canRecoverSession: isStale,
    };
  }
  return null;
}
