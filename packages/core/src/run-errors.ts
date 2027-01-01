export type RunErrorCategory = 'session_stale' | 'auth' | 'engine_crash' | 'timeout' | 'generic';

export interface RunErrorClassification {
  category: RunErrorCategory;
  friendlySummary: string;
  canRecoverSession: boolean;
}

const STALE_SESSION_RE = /unknown session\b|unknown sessionid|session not found|no such session|session[^.]{0,60}(does not exist|not found|has expired|expired)|invalid params:[^\n]*session/i;

export function isStaleSessionError(message: string): boolean {
  return STALE_SESSION_RE.test(message);
}

export function classifyRunError(message: string, code?: string | null, providerLabel?: string | null): RunErrorClassification {
  if (code === 'TURN_TIMEOUT') {
    return {
      category: 'timeout',
      friendlySummary: 'The turn timed out and its outcome is uncertain. New work on this session is stopped until you recover it with a new or resumed engine session.',
      canRecoverSession: true,
    };
  }
  if (isStaleSessionError(message)) {
    return {
      category: 'session_stale',
      friendlySummary: 'The previous engine session could not be found or resumed. Local chat history is kept, and no previous prompt or tool was re-run.',
      canRecoverSession: true,
    };
  }
  const clean = String(message || 'The run could not start.').replace(/\s*sessionId[:=]\s*\S+/gi, '').replace(/fake-sess-[a-z0-9-]+/gi, '').slice(0, 280);
  if (code === 'AUTH_REQUIRED' || /\b(not logged in|unauthorized|unauthenticated|authentication required|invalid[_ ]api[_ ]key|incorrect api key)\b/i.test(message)) {
    const label = providerLabel && providerLabel.trim() ? providerLabel.trim() : 'The Kimi engine';
    const isKimi = label === 'The Kimi engine' || /^kimi(\s+code)?$/i.test(label);
    return {
      category: 'auth',
      friendlySummary: isKimi
        ? 'The Kimi engine requires sign-in before a new run can start.'
        : `${label} requires sign-in or a valid API key before a new run can start.`,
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
  return {
    category: 'generic',
    friendlySummary: clean,
    canRecoverSession: false,
  };
}

export function buildRunErrorNotice(message: string, code?: string | null, prefix = 'run', providerLabel?: string | null): { content: string; metadata: Record<string, unknown> } {
  const c = classifyRunError(message, code, providerLabel);
  return {
    content: c.friendlySummary,
    metadata: {
      type: 'run_error',
      stage: prefix,
      category: c.category,
      errorCode: code ?? null,
      providerLabel: providerLabel ?? null,
      rawMessage: String(message).slice(0, 2000),
      canRecoverSession: c.canRecoverSession,
    },
  };
}
