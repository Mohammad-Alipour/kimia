import { describe, expect, it } from 'vitest';
import { buildRunErrorNotice, classifyRunError, isStaleSessionError } from '../../packages/core/src/run-errors.js';
import { presentRunError } from '../../apps/desktop/src/renderer/run-error-presentation.js';
import { isStructuredContent, tokenizeCode } from '../../apps/desktop/src/renderer/code-highlight.js';

describe('run error classification & safe presentation (K-2 regression)', () => {
  it('classifies Unknown sessionId as recoverable session_stale and never puts session ID in visible summary', () => {
    const raw = 'Invalid params: Unknown sessionId: fake-sess-92686fc0-448';
    expect(isStaleSessionError(raw)).toBe(true);
    const c = classifyRunError(raw, '-32602');
    expect(c.category).toBe('session_stale');
    expect(c.canRecoverSession).toBe(true);
    expect(c.friendlySummary).not.toMatch(/sessionId|fake-sess/i);
    const notice = buildRunErrorNotice(raw, '-32602', 'start');
    expect(notice.content).not.toMatch(/fake-sess|sessionId/i);
    expect(notice.metadata.rawMessage).toBe(raw);
  });

  it('presentRunError sanitizes both new metadata notices and legacy raw persisted notices without showing raw session IDs as summary', () => {
    const legacy = 'Run could not start: Invalid params: Unknown sessionId: fake-sess-1234-abcd';
    const p = presentRunError(legacy, null);
    expect(p).not.toBeNull();
    expect(p!.category).toBe('session_stale');
    expect(p!.rawMessage).toContain('fake-sess-1234-abcd');
    expect(presentRunError('بدون خطا، پاسخ معمولی', null)).toBeNull();
    const n = buildRunErrorNotice('Invalid params: Unknown sessionId: abc', '-32602');
    expect(presentRunError(n.content, n.metadata)?.category).toBe('session_stale');
  });
});

describe('code tokenizer & structured bubble detection', () => {
  it('preserves exact code string across tokens and highlights keywords/strings/comments safely', () => {
    const code = 'const x = "hi"; // note\nfunction f(n: number) { return n < 0 ? -1 : n; }';
    const toks = tokenizeCode(code, 'ts');
    expect(toks.map((t) => t.v).join('')).toBe(code);
    expect(toks.some((t) => t.k === 'kw' && t.v === 'const')).toBe(true);
    expect(toks.some((t) => t.k === 'str' && t.v === '"hi"')).toBe(true);
    expect(toks.some((t) => t.k === 'com' && t.v === '// note')).toBe(true);
  });

  it('detects structured markdown consistently', () => {
    expect(isStructuredContent('Short one-line answer')).toBe(false);
    expect(isStructuredContent('### Heading\n- item 1\n- item 2')).toBe(true);
  });
});
