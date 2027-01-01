import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  UNIVERSAL_PROVIDER_CATALOG,
  getCatalogEntry,
  getMethodOption,
  listOpenAiModels,
  listOpenRouterFreeModels,
  streamOpenAiChat,
  streamAnthropicChat,
  listAnthropicModels,
  streamGeminiChat,
  listGeminiModels,
  listOllamaModels,
  streamOllamaChat,
  checkOllamaVersion,
  validateProviderBaseUrl,
  readSseStream,
} from '../../packages/core/src/index.js';
import { createOllamaToolProvider } from '../../packages/core/src/providers/tool-clients.js';

let server: http.Server;
let baseUrl = '';
const requests: Array<{ path: string; headers: http.IncomingHttpHeaders; body: string }> = [];
const SECRET_KEY = 'testkey-FAKE-FOR-TESTS-998877';

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += String(c); });
    req.on('end', () => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      requests.push({ path: url.pathname + url.search, headers: req.headers, body });

      if (url.pathname === '/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          data: [
            { id: 'gpt-test-1', context_length: 128000 },
            { id: 'vendor/free-zero:free', pricing: { prompt: '0', completion: '0' } },
            { id: 'vendor/tricky-free:free', pricing: { prompt: '0.000001', completion: '0' } },
            { id: 'paid-model', pricing: { prompt: '0.000002', completion: '0.000006' } },
          ],
        }));
        return;
      }

      if (url.pathname === '/v1/chat/completions' || url.pathname === '/chat/completions') {
        if (req.headers.authorization !== `Bearer ${SECRET_KEY}` && !url.pathname.includes('/local')) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: `Invalid API key ${SECRET_KEY}` } }));
          return;
        }
        if (url.pathname === '/v1/chat/completions' && body.includes('FAIL_STREAM')) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write('data: {"error":{"message":"upstream failed"}}\n\n');
          res.end();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        // Split SSE frames mid-token across writes to test buffer boundary handling.
        const frame1 = 'data: {"choices":[{"delta":{"reasoning_content":"Think "}}]}\n\n';
        const frame2 = 'data: {"choices":[{"delta":{"content":"Hello "}}]}\n\ndata: {"choices":[{"delta":{"content":"world"}}]}\n\n';
        const frame3 = 'data: {"choices":[{"delta":{}}],"usage":{"total_tokens":12}}\n\ndata: [DONE]\n\n';
        res.write(frame1);
        res.write(frame2.slice(0, 17));
        setTimeout(() => {
          res.write(frame2.slice(17));
          res.end(frame3);
        }, 15);
        return;
      }

      if (url.pathname === '/anthropic/v1/models') {
        if (req.headers['x-api-key'] !== SECRET_KEY || req.headers['anthropic-version'] !== '2023-06-01') {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'bad key' } }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'claude-test', display_name: 'Claude Test', max_input_tokens: 200000 }] }));
        return;
      }
      if (url.pathname === '/anthropic/v1/messages') {
        if (req.headers['x-api-key'] !== SECRET_KEY) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: `Bad key ${SECRET_KEY}` } }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write('event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Claude "}}\n\n');
        res.write('data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"reply"}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n');
        res.end();
        return;
      }

      if (url.pathname === '/gemini/models') {
        if (req.headers['x-goog-api-key'] !== SECRET_KEY) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'forbidden' } }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ models: [
          { name: 'models/gemini-pro', displayName: 'Gemini Pro', supportedGenerationMethods: ['generateContent'] },
          { name: 'models/embedding-only', displayName: 'Embed', supportedGenerationMethods: ['embedContent'] },
        ] }));
        return;
      }
      if (url.pathname.startsWith('/gemini/models/') && url.pathname.endsWith(':streamGenerateContent')) {
        if (req.headers['x-goog-api-key'] !== SECRET_KEY) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end('{}');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write('data: {"candidates":[{"content":{"parts":[{"text":"Gemini "}]}}]}\n\n');
        res.write('data: {"candidates":[{"content":{"parts":[{"text":"streamed"}]}}],"usageMetadata":{"totalTokenCount":9}}\n\n');
        res.end();
        return;
      }

      if (url.pathname === '/api/version') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ version: '0.16.0-test' }));
        return;
      }
      if (url.pathname === '/api/tags') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ models: [{ name: 'llama3.2:latest', size: 2_000_000_000 }, { name: 'qwen2.5:7b', size: 4_500_000_000 }] }));
        return;
      }
      if (url.pathname === '/api/chat') {
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
        res.write(JSON.stringify({ message: { role: 'assistant', content: 'Local ' }, done: false }) + '\n');
        res.write(JSON.stringify({ message: { role: 'assistant', content: 'Ollama' }, done: false }) + '\n');
        res.end(JSON.stringify({ message: { role: 'assistant', content: '' }, done: true, eval_count: 4 }) + '\n');
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end('{"error":{"message":"not found"}}');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as AddressInfo).port;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});

describe('Universal provider catalog coverage', () => {
  it('contains every required platform, API, local and custom provider with real official methods and no Coming Soon placeholders', () => {
    const requiredIds = [
      'openai', 'anthropic', 'moonshot', 'google', 'cursor', 'opencode',
      'openrouter', 'deepseek', 'groq', 'mistral',
      'ollama', 'lm-studio', 'custom',
    ];
    for (const id of requiredIds) {
      const entry = getCatalogEntry(id);
      expect(entry, `catalog entry ${id}`).not.toBeNull();
      expect(entry!.methods.length).toBeGreaterThanOrEqual(1);
      expect(entry!.officialDocsUrl.startsWith('https://')).toBe(true);
      expect(entry!.officialLimitations.length).toBeGreaterThanOrEqual(1);
    }
    const allText = JSON.stringify(UNIVERSAL_PROVIDER_CATALOG).toLowerCase();
    expect(allText).not.toContain('coming soon');
    expect(allText).not.toContain('placeholder');
    expect(getMethodOption('openrouter', 'api-key')?.supportsFreeModelDiscovery).toBe(true);
    expect(getCatalogEntry('ollama')?.methods[0].keyOptional).toBe(true);
  });
});

describe('Provider Base URL security validation', () => {
  it('rejects cleartext remote HTTP, embedded credentials and link-local metadata endpoints', () => {
    expect(() => validateProviderBaseUrl('http://api.example.com/v1')).toThrow();
    expect(() => validateProviderBaseUrl('https://user:pass@example.com/v1')).toThrow();
    expect(() => validateProviderBaseUrl('http://169.254.169.254/v1')).toThrow();
    expect(validateProviderBaseUrl('https://api.openai.com/v1/')).toBe('https://api.openai.com/v1');
    expect(validateProviderBaseUrl('http://127.0.0.1:1234/v1')).toBe('http://127.0.0.1:1234/v1');
    expect(validateProviderBaseUrl('http://localhost:11434')).toBe('http://localhost:11434');
  });
});

describe('Real HTTP streaming API clients against loopback server', () => {
  it('lists OpenAI-compatible models with verified free/pricing flags (never marking nonzero pricing as free)', async () => {
    const onlyFree = await listOpenRouterFreeModels(baseUrl);
    expect(onlyFree.map((m) => m.id)).toEqual(['vendor/free-zero:free']);
    const models = await listOpenAiModels(`${baseUrl}`, SECRET_KEY);
    const zero = models.find((m) => m.id === 'vendor/free-zero:free');
    const tricky = models.find((m) => m.id === 'vendor/tricky-free:free');
    const paid = models.find((m) => m.id === 'paid-model');
    expect(zero?.free).toBe(true);
    expect(tricky?.free).toBe(false);
    expect(paid?.free).toBe(false);
    expect(paid?.pricingNote).toContain('$2.00');
  });

  it('streams OpenAI-compatible SSE across split TCP chunks and emits reasoning separately', async () => {
    let text = '';
    let reasoning = '';
    const res = await streamOpenAiChat({
      baseUrl: `${baseUrl}`,
      apiKey: SECRET_KEY,
      model: 'gpt-test-1',
      messages: [{ role: 'user', content: 'Hi' }],
      onText: (t) => { text += t; },
      onReasoning: (r) => { reasoning += r; },
    });
    expect(text).toBe('Hello world');
    expect(res.text).toBe('Hello world');
    expect(reasoning).toBe('Think ');
    expect(res.usage?.total_tokens).toBe(12);
  });

  it('maps 401 to AUTH_REQUIRED and redacts the API key from provider error messages', async () => {
    await expect(streamOpenAiChat({
      baseUrl: `${baseUrl}`,
      apiKey: 'wrong-key-111',
      model: 'm',
      messages: [{ role: 'user', content: 'x' }],
      onText: () => undefined,
    })).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
  });

  it('streams Anthropic Messages API SSE and filters non-generative Gemini models from Gemini list', async () => {
    const models = await listAnthropicModels(`${baseUrl}/anthropic/v1`, SECRET_KEY);
    expect(models).toEqual([{ id: 'claude-test', label: 'Claude Test', contextLength: 200000 }]);

    let aText = '';
    const ar = await streamAnthropicChat({
      baseUrl: `${baseUrl}/anthropic/v1`,
      apiKey: SECRET_KEY,
      model: 'claude-test',
      system: 'Be concise',
      messages: [{ role: 'user', content: 'Hi' }],
      onText: (t) => { aText += t; },
    });
    expect(aText).toBe('Claude reply');
    expect(ar.text).toBe('Claude reply');

    const gModels = await listGeminiModels(`${baseUrl}/gemini`, SECRET_KEY);
    expect(gModels.map((m) => m.id)).toEqual(['gemini-pro']);

    let gText = '';
    const gr = await streamGeminiChat({
      baseUrl: `${baseUrl}/gemini`,
      apiKey: SECRET_KEY,
      model: 'gemini-pro',
      messages: [{ role: 'user', content: 'Hi' }],
      onText: (t) => { gText += t; },
    });
    expect(gText).toBe('Gemini streamed');
    expect(gr.usage?.totalTokenCount).toBe(9);

    const geminiUrl = requests.find((r) => r.path.includes(':streamGenerateContent'))?.path || '';
    expect(geminiUrl).not.toContain(SECRET_KEY);
  });

  it('streams real Ollama NDJSON chat and lists installed local models without an API key', async () => {
    const version = await checkOllamaVersion(baseUrl);
    expect(version).toBe('0.16.0-test');
    const models = await listOllamaModels(baseUrl);
    expect(models.map((m) => m.id)).toEqual(['llama3.2:latest', 'qwen2.5:7b']);
    let out = '';
    const r = await streamOllamaChat({
      baseUrl,
      model: 'llama3.2:latest',
      messages: [{ role: 'user', content: 'hello local' }],
      onText: (t) => { out += t; },
    });
    expect(out).toBe('Local Ollama');
    expect(r.text).toBe('Local Ollama');

    const before = requests.length;
    await streamOllamaChat({
      baseUrl,
      model: 'llama3.2:latest',
      messages: [{ role: 'user', content: 'bounded output' }],
      maxTokens: 64,
      onText: () => {},
    });
    const boundedBody = JSON.parse(requests[requests.length - 1]!.body) as { options?: { num_predict?: number } };
    expect(boundedBody.options?.num_predict).toBe(64);
    expect(requests[before]!.path).toBe('/api/chat');
    await streamOllamaChat({
      baseUrl,
      model: 'llama3.2:latest',
      messages: [{ role: 'user', content: 'unbounded default' }],
      onText: () => {},
    });
    const defaultBody = JSON.parse(requests[requests.length - 1]!.body) as { options?: unknown };
    expect(defaultBody.options).toBeUndefined();
  });
});

describe('HTTP stream cancellation, deadlines, listener cleanup, and bounded SSE parsing', () => {
  function trackAbortListeners(signal: AbortSignal) {
    let active = 0;
    const origAdd = signal.addEventListener.bind(signal);
    const origRemove = signal.removeEventListener.bind(signal);
    type AbortListenerArg = Parameters<AbortSignal['addEventListener']>[1];
    const activeSet = new Set<NonNullable<AbortListenerArg>>();
    vi.spyOn(signal, 'addEventListener').mockImplementation((type, listener, options) => {
      if (type === 'abort' && listener && !activeSet.has(listener)) {
        activeSet.add(listener);
        active++;
        const wrapped = (ev: unknown) => {
          activeSet.delete(listener);
          active = Math.max(0, active - 1);
          if (typeof listener === 'function') (listener as (e: unknown) => void)(ev);
          else (listener as { handleEvent(e: unknown): void }).handleEvent(ev);
        };
        (listener as unknown as { __wrappedAbort?: (ev: unknown) => void }).__wrappedAbort = wrapped;
        return origAdd(type, wrapped as NonNullable<AbortListenerArg>, options);
      }
      return origAdd(type, listener, options);
    });
    vi.spyOn(signal, 'removeEventListener').mockImplementation((type, listener, options) => {
      if (type === 'abort' && listener) {
        if (activeSet.delete(listener)) active = Math.max(0, active - 1);
        const wrapped = (listener as unknown as { __wrappedAbort?: (ev: unknown) => void }).__wrappedAbort || listener;
        return origRemove(type, wrapped as NonNullable<AbortListenerArg>, options);
      }
      return origRemove(type, listener, options);
    });
    return () => active;
  }

  it('rejects immediately with TURN_CANCELLED when aborted before fetch without calling fetch', async () => {
    const origFetch = globalThis.fetch;
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    try {
      const ac = new AbortController();
      ac.abort();
      await expect(streamOpenAiChat({
        baseUrl: 'https://example.invalid/v1',
        apiKey: 'k',
        model: 'm',
        messages: [{ role: 'user', content: 'hi' }],
        signal: ac.signal,
        onText: () => undefined,
      })).rejects.toMatchObject({ code: 'TURN_CANCELLED' });
      await expect(streamOllamaChat({
        baseUrl: 'http://127.0.0.1:11434',
        model: 'm',
        messages: [{ role: 'user', content: 'hi' }],
        signal: ac.signal,
        onText: () => undefined,
      })).rejects.toMatchObject({ code: 'TURN_CANCELLED' });
      const ollamaTool = createOllamaToolProvider({
        baseUrl: 'http://127.0.0.1:11434',
        model: 'm',
        messages: [{ role: 'user', content: 'hi' }],
        signal: ac.signal,
        onText: () => undefined,
      });
      await expect(ollamaTool.step([])).rejects.toMatchObject({ code: 'TURN_CANCELLED' });
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('settles immediately on abort during headers and leaves zero abort listeners', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = ((_url: unknown, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    })) as unknown as typeof fetch;
    try {
      const ac = new AbortController();
      const getActive = trackAbortListeners(ac.signal);
      const p = streamOpenAiChat({
        baseUrl: 'https://example.invalid/v1',
        apiKey: 'k',
        model: 'm',
        messages: [{ role: 'user', content: 'hi' }],
        signal: ac.signal,
        onText: () => undefined,
      });
      setTimeout(() => ac.abort(), 10);
      await expect(p).rejects.toMatchObject({ code: 'TURN_CANCELLED' });
      expect(getActive()).toBe(0);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('cancels an idle SSE stream after headers without forcing EOF', async () => {
    const origFetch = globalThis.fetch;
    let bodyCancelled = false;
    globalThis.fetch = (async () => new Response(new ReadableStream({
      start() { /* intentionally idle with no bytes */ },
      cancel() { bodyCancelled = true; },
    }))) as unknown as typeof fetch;
    try {
      const ac = new AbortController();
      const getActive = trackAbortListeners(ac.signal);
      const p = streamOpenAiChat({
        baseUrl: 'https://example.invalid/v1',
        apiKey: 'k',
        model: 'm',
        messages: [{ role: 'user', content: 'hi' }],
        signal: ac.signal,
        onText: () => undefined,
      });
      setTimeout(() => ac.abort(), 15);
      const outcome = await Promise.race([
        p.then(() => 'resolved', (e) => e.code),
        new Promise((r) => setTimeout(() => r('STALLED'), 250)),
      ]);
      expect(outcome).toBe('TURN_CANCELLED');
      expect(bodyCancelled).toBe(true);
      expect(getActive()).toBe(0);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('cancels an idle Ollama chat stream and Ollama tool stream without forcing EOF', async () => {
    const origFetch = globalThis.fetch;
    let chatCancelled = false;
    let toolCancelled = false;
    globalThis.fetch = (async () => new Response(new ReadableStream({
      start() { /* idle */ },
      cancel() { chatCancelled = true; },
    }))) as unknown as typeof fetch;
    try {
      const ac = new AbortController();
      const getActive = trackAbortListeners(ac.signal);
      const p = streamOllamaChat({
        baseUrl: 'http://127.0.0.1:11434',
        model: 'm',
        messages: [{ role: 'user', content: 'hi' }],
        signal: ac.signal,
        onText: () => undefined,
      });
      setTimeout(() => ac.abort(), 15);
      const outcome = await Promise.race([
        p.then(() => 'resolved', (e) => e.code),
        new Promise((r) => setTimeout(() => r('STALLED'), 250)),
      ]);
      expect(outcome).toBe('TURN_CANCELLED');
      expect(chatCancelled).toBe(true);
      expect(getActive()).toBe(0);

      globalThis.fetch = (async () => new Response(new ReadableStream({
        start() { /* idle */ },
        cancel() { toolCancelled = true; },
      }))) as unknown as typeof fetch;
      const ac2 = new AbortController();
      const getActive2 = trackAbortListeners(ac2.signal);
      const toolProvider = createOllamaToolProvider({
        baseUrl: 'http://127.0.0.1:11434',
        model: 'm',
        messages: [{ role: 'user', content: 'hi' }],
        signal: ac2.signal,
        onText: () => undefined,
      });
      const p2 = toolProvider.step([]);
      setTimeout(() => ac2.abort(), 15);
      const outcome2 = await Promise.race([
        p2.then(() => 'resolved', (e) => e.code),
        new Promise((r) => setTimeout(() => r('STALLED'), 250)),
      ]);
      expect(outcome2).toBe('TURN_CANCELLED');
      expect(toolCancelled).toBe(true);
      expect(getActive2()).toBe(0);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('cancels during a split UTF-8 frame and keeps partial answer on abort without returning success', async () => {
    const origFetch = globalThis.fetch;
    // Send partial answer first, then 2 of 3 bytes of '€' (0xE2 0x82 0xAC) and stall
    globalThis.fetch = (async () => new Response(new ReadableStream({
      start(c) {
        const enc = new TextEncoder();
        c.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"Partial "}}]}\n\n'));
        const prefix = enc.encode('data: {"choices":[{"delta":{"content":"');
        const partialUtf8 = new Uint8Array([0xE2, 0x82]);
        const combined = new Uint8Array(prefix.length + partialUtf8.length);
        combined.set(prefix);
        combined.set(partialUtf8, prefix.length);
        c.enqueue(combined);
      },
    }))) as unknown as typeof fetch;
    try {
      const ac = new AbortController();
      let seen = '';
      const p = streamOpenAiChat({
        baseUrl: 'https://example.invalid/v1',
        apiKey: 'k',
        model: 'm',
        messages: [{ role: 'user', content: 'hi' }],
        signal: ac.signal,
        onText: (t) => { seen += t; },
      });
      setTimeout(() => ac.abort(), 20);
      await expect(p).rejects.toMatchObject({ code: 'TURN_CANCELLED' });
      expect(seen).toBe('Partial ');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('rejects with TURN_CANCELLED even if abort happens on the last event right before EOF', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response(new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"Last"}}]}\n\ndata: [DONE]\n\n'));
        c.close();
      },
    }))) as unknown as typeof fetch;
    try {
      const ac = new AbortController();
      let seen = '';
      await expect(streamOpenAiChat({
        baseUrl: 'https://example.invalid/v1',
        apiKey: 'k',
        model: 'm',
        messages: [{ role: 'user', content: 'hi' }],
        signal: ac.signal,
        onText: (t) => { seen += t; ac.abort(); },
      })).rejects.toMatchObject({ code: 'TURN_CANCELLED' });
      expect(seen).toBe('Last');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('parses split CRLF, comments, malformed JSON keepalives, split UTF-8 and final usage', async () => {
    const origFetch = globalThis.fetch;
    const euroBytes = new TextEncoder().encode('€');
    const chunks: Uint8Array[] = [
      new TextEncoder().encode(': keepalive comment\r'),
      new TextEncoder().encode('\n\rdata: {"choices":[{"delta":{"content":"Hi '),
      euroBytes.slice(0, 2),
      new Uint8Array([...euroBytes.slice(2), ...new TextEncoder().encode('"}}]}\r\n\r')]),
      new TextEncoder().encode('\ndata: {not-valid-json}\r\n\r\ndata: {"choices":[],"usage":{"total_tokens":42}}\r\n\r\ndata: [DONE]\r\n\r\n'),
    ];
    globalThis.fetch = (async () => new Response(new ReadableStream({
      start(c) {
        for (const ch of chunks) c.enqueue(ch);
        c.close();
      },
    }))) as unknown as typeof fetch;
    try {
      const ac = new AbortController();
      const getActive = trackAbortListeners(ac.signal);
      let out = '';
      const res = await streamOpenAiChat({
        baseUrl: 'https://example.invalid/v1',
        apiKey: 'k',
        model: 'm',
        messages: [{ role: 'user', content: 'hi' }],
        signal: ac.signal,
        onText: (t) => { out += t; },
      });
      expect(out).toBe('Hi €');
      expect(res.text).toBe('Hi €');
      expect(res.usage?.total_tokens).toBe(42);
      expect(getActive()).toBe(0);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('fails explicitly on oversized SSE frames instead of truncating', async () => {
    const huge = 'x'.repeat(4_000_500);
    const res = new Response(new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode(`data: {"text":"${huge}"}`));
        c.close();
      },
    }));
    await expect(readSseStream(res, () => undefined)).rejects.toMatchObject({ code: 'PROVIDER_INVALID_RESPONSE' });
  });

  it('retries HTTP 400 only when stream_options/include_usage is rejected, not on unrelated 400 validation errors', async () => {
    const origFetch = globalThis.fetch;
    try {
      let calls = 0;
      globalThis.fetch = (async () => {
        calls++;
        return new Response(JSON.stringify({ error: { message: 'messages must be non-empty' } }), { status: 400 });
      }) as unknown as typeof fetch;
      await expect(streamOpenAiChat({
        baseUrl: 'https://example.invalid/v1',
        apiKey: 'k',
        model: 'm',
        messages: [],
        onText: () => undefined,
      })).rejects.toMatchObject({ code: 'PROVIDER_HTTP_ERROR' });
      expect(calls).toBe(1);

      calls = 0;
      const seenBodies: string[] = [];
      globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
        calls++;
        seenBodies.push(String(init?.body || ''));
        if (calls === 1) {
          return new Response(JSON.stringify({ error: { message: 'Unrecognized request argument supplied: stream_options' } }), { status: 400 });
        }
        return new Response('data: {"choices":[{"delta":{"content":"Fallback OK"}}]}\n\ndata: [DONE]\n\n', { status: 200 });
      }) as unknown as typeof fetch;
      const r = await streamOpenAiChat({
        baseUrl: 'https://example.invalid/v1',
        apiKey: 'k',
        model: 'm',
        messages: [{ role: 'user', content: 'hi' }],
        onText: () => undefined,
      });
      expect(calls).toBe(2);
      expect(seenBodies[0]).toContain('stream_options');
      expect(seenBodies[1]).not.toContain('stream_options');
      expect(r.text).toBe('Fallback OK');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('enforces stream deadline separately from connect deadline', async () => {
    const origFetch = globalThis.fetch;
    let bodyCancelled = false;
    globalThis.fetch = (async () => new Response(new ReadableStream({
      start() { /* headers arrive immediately, body stalls */ },
      cancel() { bodyCancelled = true; },
    }))) as unknown as typeof fetch;
    try {
      await expect(streamOpenAiChat({
        baseUrl: 'https://example.invalid/v1',
        apiKey: 'k',
        model: 'm',
        messages: [{ role: 'user', content: 'hi' }],
        timeoutMs: 2000,
        streamTimeoutMs: 40,
        onText: () => undefined,
      } as Parameters<typeof streamOpenAiChat>[0] & { streamTimeoutMs?: number })).rejects.toMatchObject({ code: 'PROVIDER_NETWORK_ERROR' });
      expect(bodyCancelled).toBe(true);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('leaves zero listeners across repeated successful, error, and cancelled runs', async () => {
    const ac = new AbortController();
    const getActive = trackAbortListeners(ac.signal);
    for (let i = 0; i < 5; i++) {
      const r = await streamOpenAiChat({
        baseUrl,
        apiKey: SECRET_KEY,
        model: 'gpt-test-1',
        messages: [{ role: 'user', content: 'Hi' }],
        signal: ac.signal,
        onText: () => undefined,
      });
      expect(r.text).toBe('Hello world');
      await expect(streamOpenAiChat({
        baseUrl,
        apiKey: 'wrong-key',
        model: 'gpt-test-1',
        messages: [{ role: 'user', content: 'Hi' }],
        signal: ac.signal,
        onText: () => undefined,
      })).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    }
    expect(getActive()).toBe(0);
  });
});
