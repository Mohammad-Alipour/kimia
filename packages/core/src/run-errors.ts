export type RunErrorCategory = 'session_stale' | 'auth' | 'engine_crash' | 'generic';

export interface RunErrorClassification {
  category: RunErrorCategory;
  friendlySummary: string;
  canRecoverSession: boolean;
}

const STALE_SESSION_RE = /unknown session\b|unknown sessionid|session not found|no such session|session[^.]{0,60}(does not exist|not found|has expired|expired)|invalid params:[^\n]*session/i;

export function isStaleSessionError(message: string): boolean {
  return STALE_SESSION_RE.test(message);
}

export function classifyRunError(message: string, code?: string | null): RunErrorClassification {
  if (isStaleSessionError(message)) {
    return {
      category: 'session_stale',
      friendlySummary: 'The previous engine session could not be found or resumed. Local chat history is kept, and no previous prompt or tool was re-run.',
      canRecoverSession: true,
    };
  }
  if (code === 'AUTH_REQUIRED' || /not logged in|unauthorized|authentication required/i.test(message)) {
    return {
      category: 'auth',
      friendlySummary: 'The Kimi engine requires sign-in before a new run can start.',
      canRecoverSession: false,
    };
  }
  if (code === 'ENGINE_CRASHED' || /engine process exited|acp connection closed|process crashed/i.test(message)) {
    return {
      category: 'engine_crash',
      friendlySummary: 'The local engine process closed unexpectedly. Local chat history is kept and a new run can be retried.',
      canRecoverSession: false,
    };
  }
  const clean = String(message || 'The run could not start.').replace(/\s*sessionId[:=]\s*\S+/gi, '').replace(/fake-sess-[a-z0-9-]+/gi, '').slice(0, 280);
  return {
    category: 'generic',
    friendlySummary: clean,
    canRecoverSession: false,
  };
}

export function buildRunErrorNotice(message: string, code?: string | null, prefix = 'run'): { content: string; metadata: Record<string, unknown> } {
  const c = classifyRunError(message, code);
  return {
    content: c.friendlySummary,
    metadata: {
      type: 'run_error',
      stage: prefix,
      category: c.category,
      errorCode: code ?? null,
      rawMessage: String(message).slice(0, 2000),
      canRecoverSession: c.canRecoverSession,
    },
  };
}
