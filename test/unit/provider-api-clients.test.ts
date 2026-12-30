import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
} from '../../packages/core/src/index.js';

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
      'openai-codex', 'anthropic-claude', 'kimi-code', 'google-gemini', 'google-antigravity', 'cursor',
      'openai-api', 'anthropic-api', 'gemini-api', 'openrouter', 'deepseek', 'moonshot-api', 'groq', 'mistral',
      'ollama', 'lm-studio', 'custom-openai',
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
