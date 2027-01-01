import { describe, expect, it } from 'vitest';
import { sanitizeUrlForStorage, presentBrowserSubmitOutcome } from '@kimi-bot/core';
import { AppError, TaskStatus } from '@kimi-bot/protocol';
import {
  TASK_TRANSITIONS,
  assertTaskTransition,
  commandDigestForAction,
  computeApprovalDigest,
  parseMentions,
  wouldCreateDependencyCycle,
} from '@kimi-bot/core';
import { redactValue, safeJson, classifyOperation, minimalChildEnv, mcpDefsToAcp } from '@kimi-bot/kimi-adapter';

describe('Task state machine', () => {
  it('allows documented lifecycle transitions and rejects invalid ones', () => {
    expect(() => assertTaskTransition('QUEUED', 'RUNNING')).not.toThrow();
    expect(() => assertTaskTransition('RUNNING', 'NEEDS_REVIEW')).not.toThrow();
    expect(() => assertTaskTransition('NEEDS_REVIEW', 'COMPLETED')).not.toThrow();
    expect(() => assertTaskTransition('RUNNING', 'WAITING_FOR_APPROVAL')).not.toThrow();
    expect(() => assertTaskTransition('WAITING_FOR_APPROVAL', 'RUNNING')).not.toThrow();
    expect(() => assertTaskTransition('RUNNING', 'CANCEL_REQUESTED')).not.toThrow();
    expect(() => assertTaskTransition('CANCEL_REQUESTED', 'CANCELLED')).not.toThrow();
    expect(() => assertTaskTransition('QUEUED', 'COMPLETED')).toThrow(AppError);
    expect(() => assertTaskTransition('COMPLETED', 'RUNNING')).toThrow();
  });

  it('treats terminal states as immutable unless explicit new attempt', () => {
    for (const t of ['COMPLETED', 'FAILED', 'CANCELLED', 'INTERRUPTED'] as TaskStatus[]) {
      expect(() => assertTaskTransition(t, 'RUNNING')).toThrow();
      expect(() => assertTaskTransition(t, 'RUNNING', { allowNewAttempt: true })).toThrow();
      if (t === 'COMPLETED') expect(() => assertTaskTransition(t, 'QUEUED', { allowNewAttempt: true })).toThrow();
      else expect(() => assertTaskTransition(t, 'QUEUED', { allowNewAttempt: true })).not.toThrow();
    }
    expect(TASK_TRANSITIONS.COMPLETED).toHaveLength(0);
  });
});

describe('Approval digest and security helpers', () => {
  it('computes deterministic digest independent of option order', () => {
    const base = { engineSessionKey: 's1', toolCallId: 't1', title: 'Write', rawInput: { a: 1 }, locations: ['/tmp/a'] };
    const d1 = computeApprovalDigest({ ...base, options: [{ optionId: 'b' }, { optionId: 'a' }] });
    const d2 = computeApprovalDigest({ ...base, options: [{ optionId: 'a' }, { optionId: 'b' }] });
    expect(d1).toBe(d2);
    expect(computeApprovalDigest({ ...base, rawInput: { a: 2 }, options: [{ optionId: 'a' }] })).not.toBe(d1);
  });

  it('commandDigestForAction binds scope and args', () => {
    expect(commandDigestForAction('push', 'repo1', { branch: 'x' })).not.toBe(commandDigestForAction('push', 'repo2', { branch: 'x' }));
  });

  it('redacts secret-like keys recursively', () => {
    const redacted = redactValue({ apiKey: 'sk-123', password: 'pw', nested: { authorization: 'Bearer x', safe: 'ok' }, list: [{ token: 'tok' }] }) as Record<string, any>;
    expect(redacted.apiKey).toBe('[REDACTED]');
    expect(redacted.password).toBe('[REDACTED]');
    expect(redacted.nested.authorization).toBe('[REDACTED]');
    expect(redacted.nested.safe).toBe('ok');
    expect(redacted.list[0].token).toBe('[REDACTED]');
    expect(safeJson({ cookie: 'abc' })).not.toContain('abc');
  });

  it('minimalChildEnv strips API keys and secrets so CLI never silently uses paid API billing', () => {
    const prevOpenai = process.env.OPENAI_API_KEY;
    const prevKimiKey = process.env.KIMI_API_KEY;
    process.env.OPENAI_API_KEY = 'sk-test-secret';
    process.env.KIMI_API_KEY = 'secret-kimi';
    try {
      const env = minimalChildEnv({ CUSTOM_TOKEN: 'tok123', CUSTOM_TOOL_FLAG: '1' });
      expect(env.OPENAI_API_KEY).toBeUndefined();
      expect(env.KIMI_API_KEY).toBeUndefined();
      expect(env.CUSTOM_TOKEN).toBeUndefined();
      expect(env.CUSTOM_TOOL_FLAG).toBe('1');
      expect(env.HOME).toBeTruthy();
    } finally {
      if (prevOpenai === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = prevOpenai;
      if (prevKimiKey === undefined) delete process.env.KIMI_API_KEY;
      else process.env.KIMI_API_KEY = prevKimiKey;
    }
  });

  it('classifyOperation labels destructive and git push as high risk', () => {
    expect(classifyOperation('execute', 'Bash', { command: 'git push origin main' }).risk).toBe('high');
    expect(classifyOperation('execute', 'Bash', { command: 'rm -rf /tmp/x' }).actionClass).toBe('destructive_shell');
    expect(classifyOperation('read', 'Read', { path: 'a.txt' }).actionClass).toBe('read_only');
  });

  it('mcpDefsToAcp only passes trusted+enabled servers and uses ACP header/env array shape', () => {
    const servers: any[] = [
      { id: '1', name: 'http-one', scope: 'project', projectId: 'p', enabled: true, trusted: true, transport: { type: 'http', url: 'http://127.0.0.1:9999/mcp', headers: { 'X-Test': 'v' } } },
      { id: '2', name: 'untrusted', scope: 'project', projectId: 'p', enabled: true, trusted: false, transport: { type: 'http', url: 'http://127.0.0.1:9998/mcp', headers: {} } },
      { id: '3', name: 'stdio-two', scope: 'project', projectId: 'p', enabled: true, trusted: true, transport: { type: 'stdio', command: '/bin/echo', args: ['hi'], env: { A: 'B' } } },
    ];
    const acp = mcpDefsToAcp(servers);
    expect(acp).toHaveLength(2);
    expect((acp[0] as any).headers).toEqual([{ name: 'X-Test', value: 'v' }]);
    expect((acp[1] as any).env).toEqual([{ name: 'A', value: 'B' }]);
    expect('type' in acp[1]!).toBe(false);
  });
});

describe('DAG and mentions', () => {
  it('detects self-dependency, transitive cycles and parent cycles', () => {
    const deps: Record<string, string[]> = { A: ['B'], B: ['C'], C: [] };
    expect(wouldCreateDependencyCycle('C', ['A'], (id) => deps[id] ?? [])).toBe(true);
    expect(wouldCreateDependencyCycle('D', ['A'], (id) => deps[id] ?? [])).toBe(false);
    expect(wouldCreateDependencyCycle('A', ['A'], (id) => deps[id] ?? [])).toBe(true);
    expect(wouldCreateDependencyCycle('P', ['child'], () => [], (id) => (id === 'child' ? 'P' : null))).toBe(true);
  });

  it('parses mentions including unicode/Persian names', () => {
    expect(parseMentions('hi @Sara and @علی please review')).toEqual(['sara', 'علی']);
  });
});

describe('Phase 12 — browser URL sanitization and honest submit outcomes', () => {
  it('redacts sensitive query values and strips URL fragments while keeping page identity', () => {
    const raw = 'https://example.com/search?q=hello&token=secret-token-123&page=2#access_token=frag-secret';
    const clean = sanitizeUrlForStorage(raw);
    expect(clean).toContain('q=hello');
    expect(clean).toContain('page=2');
    expect(clean).toContain('token=redacted');
    expect(clean).not.toContain('secret-token-123');
    expect(clean).not.toContain('frag-secret');
    expect(clean).not.toContain('#');
  });

  it('maps local DOM submit outcomes to truthful non-overclaiming messages', () => {
    const ok = presentBrowserSubmitOutcome({ code: 'SUBMISSION_REQUESTED', navigated: false });
    expect(ok.isError).toBe(false);
    expect(ok.text).toMatch(/submission requested/i);
    expect(ok.text).not.toMatch(/successfully processed|submitted successfully/i);

    for (const code of ['SUBMIT_PREVENTED', 'SUBMIT_NOT_DISPATCHED', 'BLOCKED_NO_FORM', 'BLOCKED_DESCRIPTOR_CHANGED', 'BLOCKED_TOKEN_INVALID'] as const) {
      const r = presentBrowserSubmitOutcome({ code });
      expect(r.isError).toBe(true);
      expect(r.text.length).toBeGreaterThan(15);
      expect(r.text).not.toMatch(/form was submitted\.|form submitted with/i);
    }
    expect(presentBrowserSubmitOutcome({ code: 'SUBMIT_PREVENTED' }).text).toMatch(/preventDefault|cancelled/i);
    expect(presentBrowserSubmitOutcome({ code: 'BLOCKED_NO_FORM' }).text).toMatch(/input|not.*submitted|no.*form/i);
  });
});
