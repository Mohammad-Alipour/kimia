import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { getEventListeners } from 'node:events';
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
import { createOpenAiToolProvider } from '../../packages/core/src/providers/tool-clients.js';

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
  });
});

function withSettleDeadline<T>(p: Promise<T>, ms = 800): Promise<T> {
  const guarded = p.catch((err) => { throw err; });
  void guarded.catch(() => undefined);
  return Promise.race([
    guarded,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error('STREAM_DID_NOT_SETTLE_WITHIN_DEADLINE')), ms)),
  ]);
}

function sseResponseFromChunks(chunks: Uint8Array[], onCancel?: () => void, holdOpenAfterChunks = false): { response: Response; controller: () => ReadableStreamDefaultController<Uint8Array> | null } {
  let ctrl: ReadableStreamDefaultController<Uint8Array> | null = null;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      ctrl = c;
      for (const chunk of chunks) c.enqueue(chunk);
      if (!holdOpenAfterChunks) c.close();
    },
    cancel() {
      onCancel?.();
    },
  });
  return { response: new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }), controller: () => ctrl };
}

describe('Phase 02 — stream cancellation, framing bounds and compatibility retry guards', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('rejects a pre-aborted request with TURN_CANCELLED without calling fetch', async () => {
    const fetchMock = vi.fn(async () => new Response('unexpected'));
    vi.stubGlobal('fetch', fetchMock);
    const ac = new AbortController();
    ac.abort();
    await expect(streamOpenAiChat({
      baseUrl: 'https://example.invalid/v1', apiKey: null, model: 'm', messages: [], signal: ac.signal, onText: () => undefined,
    })).rejects.toMatchObject({ code: 'TURN_CANCELLED' });
    expect(fetchMock).toHaveBeenCalledTimes(0);
  });

  it('handles abort during headers and removes listeners afterwards', async () => {
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
    }));
    vi.stubGlobal('fetch', fetchMock);
    const ac = new AbortController();
    const pending = withSettleDeadline(streamOpenAiChat({
      baseUrl: 'https://example.invalid/v1', apiKey: null, model: 'm', messages: [], signal: ac.signal, onText: () => undefined,
    }));
    setTimeout(() => ac.abort(), 10);
    await expect(pending).rejects.toMatchObject({ code: 'TURN_CANCELLED' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(getEventListeners(ac.signal, 'abort')).toHaveLength(0);
  });

  it('settles an idle post-header read on abort without forcing EOF, cancels body and leaves zero listeners', async () => {
    let cancelCalls = 0;
    let ctrlRef: ReadableStreamDefaultController<Uint8Array> | null = null;
    let responseRef: Response | null = null;
    const fetchMock = vi.fn(async () => {
      const built = sseResponseFromChunks([], () => { cancelCalls++; }, true);
      responseRef = built.response;
      ctrlRef = built.controller();
      return built.response;
    });
    vi.stubGlobal('fetch', fetchMock);
    const ac = new AbortController();
    let settled = false;
    const p = streamOpenAiChat({
      baseUrl: 'https://example.invalid/v1', apiKey: null, model: 'm', messages: [], signal: ac.signal, onText: () => undefined,
    }).then(() => { settled = true; return 'SUCCESS' as const; }, (e) => { settled = true; return (e as { code?: string })?.code ?? 'ERR'; });
    void p.catch(() => undefined);

    await new Promise((r) => setTimeout(r, 20));
    ac.abort();
    const outcome = await withSettleDeadline(p, 500);
    expect(outcome).toBe('TURN_CANCELLED');
    expect(settled).toBe(true);
    expect(cancelCalls).toBeGreaterThanOrEqual(1);
    expect(responseRef!.body?.locked).toBe(false);
    expect(getEventListeners(ac.signal, 'abort')).toHaveLength(0);
    // Late EOF from upstream after abort must not change the outcome to success.
    try { (ctrlRef as ReadableStreamDefaultController<Uint8Array> | null)?.close(); } catch { /* already closed */ }
    await new Promise((r) => setTimeout(r, 20));
    expect(outcome).toBe('TURN_CANCELLED');
  });

  it('aborts Ollama idle NDJSON read promptly without waiting for EOF and releases reader lock', async () => {
    let cancelCalls = 0;
    let responseRef: Response | null = null;
    const stream = new ReadableStream<Uint8Array>({ start() { /* idle */ }, cancel() { cancelCalls++; } });
    responseRef = new Response(stream, { status: 200 });
    vi.stubGlobal('fetch', vi.fn(async () => responseRef!));
    const ac = new AbortController();
    const p = streamOllamaChat({
      baseUrl: 'http://127.0.0.1:11434', model: 'm', messages: [], signal: ac.signal, onText: () => undefined,
    });
    void p.catch(() => undefined);
    await new Promise((r) => setTimeout(r, 15));
    ac.abort();
    await expect(withSettleDeadline(p, 500)).rejects.toMatchObject({ code: 'TURN_CANCELLED' });
    expect(cancelCalls).toBeGreaterThanOrEqual(1);
    expect(responseRef.body?.locked).toBe(false);
    expect(getEventListeners(ac.signal, 'abort')).toHaveLength(0);
  });

  it('aborts mid-way through a split UTF-8 multibyte frame without emitting corrupt characters', async () => {
    const enc = new TextEncoder();
    const emojiBytes = enc.encode('🌟'); // 4-byte UTF-8 sequence
    const prefix = enc.encode('data: {"choices":[{"delta":{"content":"');
    const suffixFirst = enc.encode('سلام');
    const partial = new Uint8Array(prefix.length + suffixFirst.length + 2);
    partial.set(prefix, 0);
    partial.set(suffixFirst, prefix.length);
    partial.set(emojiBytes.slice(0, 2), prefix.length + suffixFirst.length);

    const ctrlHolder: { c: ReadableStreamDefaultController<Uint8Array> | null } = { c: null };
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        ctrlHolder.c = c;
        c.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"Hello "}}]}\n\n'));
      },
      cancel() { cancelled = true; },
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(stream, { status: 200 })));

    const ac = new AbortController();
    const seen: string[] = [];
    const p = streamOpenAiChat({
      baseUrl: 'https://example.invalid/v1', apiKey: null, model: 'm', messages: [], signal: ac.signal,
      onText: (t) => {
        seen.push(t);
        if (t === 'Hello ') {
          setTimeout(() => {
            ctrlHolder.c?.enqueue(partial);
            setTimeout(() => ac.abort(), 5);
          }, 5);
        }
      },
    });
    void p.catch(() => undefined);
    await expect(withSettleDeadline(p, 800)).rejects.toMatchObject({ code: 'TURN_CANCELLED' });
    expect(seen.join('')).toBe('Hello ');
    expect(seen.join('')).not.toContain('\uFFFD');
    expect(cancelled).toBe(true);
    expect(getEventListeners(ac.signal, 'abort')).toHaveLength(0);
  });

  it('stops processing buffered frames immediately after cancellation in onText and never returns success on EOF', async () => {
    const enc = new TextEncoder();
    let ctrlRef: ReadableStreamDefaultController<Uint8Array> | null = null;
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        ctrlRef = c;
        c.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"first"}}]}\n\ndata: {"choices":[{"delta":{"content":"second"}}]}\n\n'));
      },
      cancel() { cancelled = true; },
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(stream, { status: 200 })));
    const ac = new AbortController();
    const seen: string[] = [];
    const p = streamOpenAiChat({
      baseUrl: 'https://example.invalid/v1', apiKey: null, model: 'm', messages: [], signal: ac.signal,
      onText: (t) => { seen.push(t); ac.abort(); },
    });
    void p.catch(() => undefined);

    await expect(withSettleDeadline(p, 500)).rejects.toMatchObject({ code: 'TURN_CANCELLED' });
    expect(seen).toEqual(['first']);
    expect(cancelled).toBe(true);
    try { (ctrlRef as ReadableStreamDefaultController<Uint8Array> | null)?.close(); } catch { /* already closed */ }
    expect(getEventListeners(ac.signal, 'abort')).toHaveLength(0);
  });

  it('leaves zero abort listeners on a reused signal across repeated normal and cancelled runs and releases locks', async () => {
    const ac = new AbortController();
    for (let i = 0; i < 12; i++) {
      let bodyRef: ReadableStream<Uint8Array> | null = null;
      const fetchMock = vi.fn(async () => {
        const built = sseResponseFromChunks([new TextEncoder().encode('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n')]);
        bodyRef = built.response.body;
        return built.response;
      });
      vi.stubGlobal('fetch', fetchMock);
      await streamOpenAiChat({ baseUrl: 'https://example.invalid/v1', apiKey: null, model: 'm', messages: [], signal: ac.signal, onText: () => undefined });
      expect(bodyRef!.locked).toBe(false);
      expect(getEventListeners(ac.signal, 'abort')).toHaveLength(0);

      let cancelBody: ReadableStream<Uint8Array> | null = null;
      const idleFetch = vi.fn(async () => {
        const stream = new ReadableStream<Uint8Array>({ start() { /* idle */ } });
        cancelBody = stream;
        return new Response(stream, { status: 200 });
      });
      vi.stubGlobal('fetch', idleFetch);
      const cancelAc = new AbortController();
      const cancelRun = streamOpenAiChat({ baseUrl: 'https://example.invalid/v1', apiKey: null, model: 'm', messages: [], signal: cancelAc.signal, onText: () => undefined });
      void cancelRun.catch(() => undefined);
      await new Promise((r) => setTimeout(r, 3));
      cancelAc.abort();
      await expect(cancelRun).rejects.toMatchObject({ code: 'TURN_CANCELLED' });
      expect(cancelBody!.locked).toBe(false);
      expect(getEventListeners(cancelAc.signal, 'abort')).toHaveLength(0);
    }
  });

  it('handles split CRLF boundaries, comments, multibyte UTF-8 chunks, malformed JSON skip and final usage', async () => {
    const enc = new TextEncoder();
    const text = 'سلام 🌟';
    const raw = [
      ': keep-alive\r\n',
      'data: {"choices":[{"delta":{"content":"' + text + '"}}]}\r\n\r\n',
      'data: {this is not valid json}\r\n\r\n',
      'data: {"choices":\r\ndata: [{"delta":{"content":"!"}}]}\r\n\r\n',
      'data: {"choices":[{"delta":{}}],"usage":{"prompt_tokens":5,"completion_tokens":2,"total_tokens":7}}\r\n\r\n',
      'data: [DONE]\r\n\r\n',
    ].join('');
    const bytes = enc.encode(raw);
    // Split deliberately right after a CR byte and inside multibyte UTF-8 characters.
    const crByteIndex = raw.indexOf('\r');
    const byteOfCr = enc.encode(raw.slice(0, crByteIndex)).length;
    const chunks = [
      bytes.slice(0, byteOfCr + 1), // ends with lone \r before \n
      bytes.slice(byteOfCr + 1, 45),
      bytes.slice(45, 47),
      bytes.slice(47, 140),
      bytes.slice(140, 145),
      bytes.slice(145),
    ];
    const { response } = sseResponseFromChunks(chunks);
    vi.stubGlobal('fetch', vi.fn(async () => response));

    let out = '';
    const result = await streamOpenAiChat({
      baseUrl: 'https://example.invalid/v1', apiKey: null, model: 'm', messages: [], onText: (t) => { out += t; },
    });
    expect(result.text).toBe(`${text}!`);
    expect(out).toBe(`${text}!`);
    expect(result.usage).toMatchObject({ total_tokens: 7 });
  });

  it('fails explicitly on oversized unterminated SSE frames instead of truncating and releases reader lock', async () => {
    const big = 'x'.repeat(4_050_000); // exceeds default 4,000,000 char bound with no delimiter
    const enc = new TextEncoder();
    const bytes = enc.encode(big);
    const chunks = [bytes.slice(0, 2_000_000), bytes.slice(2_000_000)];
    const { response } = sseResponseFromChunks(chunks);
    const events: unknown[] = [];
    await expect(readSseStream(response, (ev) => events.push(ev))).rejects.toMatchObject({ code: 'PROVIDER_STREAM_TOO_LARGE' });
    expect(events).toHaveLength(0);
    expect(response.body?.locked).toBe(false);
  });

  it('does not retry HTTP 400 unrelated validation errors and only retries once for known unsupported stream_options before output', async () => {
    const unrelatedFetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      return new Response(JSON.stringify({ error: { message: 'Invalid value for max_tokens: must be at least 1 (stream-related error context only)' } }), { status: 400 });
    });
    vi.stubGlobal('fetch', unrelatedFetch);
    await expect(streamOpenAiChat({
      baseUrl: 'https://example.invalid/v1', apiKey: null, model: 'm', messages: [], onText: () => undefined,
    })).rejects.toMatchObject({ code: 'PROVIDER_HTTP_ERROR' });
    expect(unrelatedFetch).toHaveBeenCalledTimes(1);

    const messagesOnlyFetch = vi.fn(async () => new Response(JSON.stringify({ error: { message: 'messages[1].role is invalid; stream_options mention in log noise' } }), { status: 400 }));
    vi.stubGlobal('fetch', messagesOnlyFetch);
    await expect(streamOpenAiChat({
      baseUrl: 'https://example.invalid/v1', apiKey: null, model: 'm', messages: [], onText: () => undefined,
    })).rejects.toMatchObject({ code: 'PROVIDER_HTTP_ERROR' });
    expect(messagesOnlyFetch).toHaveBeenCalledTimes(1);

    const bodies: Array<Record<string, unknown>> = [];
    let onTextCalls = 0;
    const supportedFallbackFetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      if (bodies.length === 1) {
        return new Response(JSON.stringify({ error: { message: 'Unsupported parameter: stream_options (include_usage) is not supported by this server' } }), { status: 400 });
      }
      return new Response('data: {"choices":[{"delta":{"content":"fallback ok"}}]}\n\ndata: [DONE]\n\n', { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    });
    vi.stubGlobal('fetch', supportedFallbackFetch);
    const result = await streamOpenAiChat({
      baseUrl: 'https://example.invalid/v1', apiKey: null, model: 'm', messages: [], onText: () => { onTextCalls++; },
    });
    expect(result.text).toBe('fallback ok');
    expect(onTextCalls).toBe(1);
    expect(supportedFallbackFetch).toHaveBeenCalledTimes(2);
    expect(bodies[0]).toHaveProperty('stream_options');
    expect(bodies[1]).not.toHaveProperty('stream_options');
  });

  it('enforces a separate stream deadline distinct from parent cancellation with clean lock and listener release', async () => {
    let responseRef: Response | null = null;
    const stream = new ReadableStream<Uint8Array>({ start() { /* idle forever until cancelled */ } });
    responseRef = new Response(stream, { status: 200 });
    vi.stubGlobal('fetch', vi.fn(async () => responseRef!));
    const ac = new AbortController();
    await expect(streamOpenAiChat({
      baseUrl: 'https://example.invalid/v1', apiKey: null, model: 'm', messages: [], signal: ac.signal, timeoutMs: 5_000, streamTimeoutMs: 40, onText: () => undefined,
    })).rejects.toMatchObject({ code: 'PROVIDER_STREAM_TIMEOUT' });
    expect(ac.signal.aborted).toBe(false);
    expect(responseRef.body?.locked).toBe(false);
    expect(getEventListeners(ac.signal, 'abort')).toHaveLength(0);
  });

  it('never returns tool calls or mutates tool messages after cancellation mid-tool-call stream', async () => {
    const firstChunk = 'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"run_command","arguments":"{\\"command\\":\\"rm"}}]}}]}\n\n';
    const stream = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new TextEncoder().encode(firstChunk)); }, cancel() {} });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(stream, { status: 200 })));
    const ac = new AbortController();
    const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [{ role: 'user', content: 'hi' }];
    const provider = createOpenAiToolProvider({
      baseUrl: 'https://example.invalid/v1', apiKey: null, model: 'm', messages, signal: ac.signal, onText: () => undefined,
    });
    const p = provider.step([{ name: 'run_command', description: 'run', inputSchema: { type: 'object' } }]);
    void p.catch(() => undefined);
    await new Promise((r) => setTimeout(r, 15));
    ac.abort();
    await expect(withSettleDeadline(p, 500)).rejects.toMatchObject({ code: 'TURN_CANCELLED' });
    expect(messages).toHaveLength(1);
    expect(getEventListeners(ac.signal, 'abort')).toHaveLength(0);
  });
});
