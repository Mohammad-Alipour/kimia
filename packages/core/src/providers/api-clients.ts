import { AppError } from '@kimi-bot/protocol';
import type { ProviderModelInfo } from '@kimi-bot/protocol';
import { redactSecretsInText } from '../mcp-secrets.js';

export interface ChatMessageInput {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface StreamCallbacks {
  onText(text: string): void;
  onReasoning?(text: string): void;
}

export interface StreamResult {
  text: string;
  model?: string;
  usage?: Record<string, unknown> | null;
}

function isLoopbackHost(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h.startsWith('127.');
}

export function validateProviderBaseUrl(rawUrl: string, opts?: { allowLoopbackHttp?: boolean }): string {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) throw new AppError('INVALID_BASE_URL', 'Base URL is required');
  let u: URL;
  try {
    u = new URL(trimmed);
  } catch {
    throw new AppError('INVALID_BASE_URL', 'Base URL is not a valid URL');
  }
  if (u.username || u.password) throw new AppError('INVALID_BASE_URL', 'Base URL must not contain embedded credentials');
  const loopback = isLoopbackHost(u.hostname);
  if (u.protocol !== 'https:') {
    if (u.protocol === 'http:' && loopback && (opts?.allowLoopbackHttp ?? true)) {
      // Local loopback HTTP is allowed for Ollama / LM Studio / local custom servers.
    } else {
      throw new AppError('INVALID_BASE_URL', 'Base URL must use HTTPS (HTTP is only allowed for local loopback addresses)');
    }
  }
  // Block link-local cloud metadata range for non-loopback addresses.
  if (!loopback && u.hostname.startsWith('169.254.')) throw new AppError('INVALID_BASE_URL', 'Link-local metadata addresses are not allowed');
  u.hash = '';
  u.search = '';
  return u.toString().replace(/\/+$/, '');
}

function requireHttpsForRemote(base: string): void {
  const u = new URL(base);
  if (u.protocol !== 'https:') throw new AppError('INVALID_BASE_URL', 'Remote API base URL must use HTTPS');
}

export async function readBoundedText(res: Response, maxChars = 2000, signal?: AbortSignal): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let out = '';
  const onAbort = () => { void reader.cancel().catch(() => undefined); };
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    while (out.length < maxChars) {
      if (signal?.aborted) break;
      const { done, value } = await reader.read();
      if (done || signal?.aborted) break;
      out += dec.decode(value, { stream: true });
      if (out.length > maxChars * 2) break;
    }
    return out.slice(0, maxChars);
  } catch {
    return '';
  } finally {
    signal?.removeEventListener('abort', onAbort);
    try { await reader.cancel(); } catch { /* ignore */ }
    try { reader.releaseLock(); } catch { /* ignore */ }
  }
}

async function fetchJsonOrThrow(url: string, init: RequestInit, secrets: string[], timeoutMs: number): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: init.signal ?? AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    if (init.signal?.aborted) throw new AppError('TURN_CANCELLED', 'Request was cancelled');
    const msg = (err as Error)?.message || String(err);
    throw new AppError('PROVIDER_NETWORK_ERROR', `Could not reach endpoint ${new URL(url).origin}: ${redactSecretsInText(msg, secrets).slice(0, 300) || 'network error'}`);
  }
  if (!res.ok) throw await httpErrorFromResponse(res, secrets, url);
  try {
    return await res.json();
  } catch {
    throw new AppError('PROVIDER_INVALID_RESPONSE', `Endpoint returned non-JSON response (${res.status})`);
  }
}

export async function httpErrorFromResponse(res: Response, secrets: string[], url: string, signal?: AbortSignal): Promise<AppError> {
  const body = redactSecretsInText(await readBoundedText(res, 2500, signal), secrets);
  let msg = body || `HTTP ${res.status}`;
  try {
    const j = JSON.parse(body) as { error?: { message?: string } | string; message?: string };
    if (j && typeof j === 'object') {
      if (typeof j.error === 'object' && j.error?.message) msg = String(j.error.message);
      else if (typeof j.error === 'string') msg = j.error;
      else if (typeof j.message === 'string') msg = j.message;
    }
  } catch {
    // plain text body
  }
  msg = redactSecretsInText(msg, secrets).slice(0, 600);
  const origin = new URL(url).origin;
  if (res.status === 401 || res.status === 403) {
    return new AppError('AUTH_REQUIRED', `Authentication rejected by provider (${res.status}) at ${origin}: ${msg}`);
  }
  if (res.status === 429) return new AppError('RATE_LIMITED', `Provider rate limit or quota exceeded (429): ${msg}`);
  if (res.status === 404) return new AppError('PROVIDER_NOT_FOUND', `Endpoint or model not found (404) at ${url}: ${msg}`);
  return new AppError('PROVIDER_HTTP_ERROR', `Provider request failed (HTTP ${res.status}): ${msg}`);
}

export interface SseEventBlock {
  event: string | null;
  data: string;
}

export const MAX_SSE_FRAME_CHARS = 4_000_000;
const DEFAULT_STREAM_TIMEOUT_MS = 30 * 60_000;

interface SseFetchSession {
  controller: AbortController;
  detachParent: () => void;
}

const sseFetchSessions = new WeakMap<Response, SseFetchSession>();

export async function readSseStream(
  res: Response,
  onEvent: (ev: SseEventBlock) => void,
  signal?: AbortSignal,
  opts?: { streamTimeoutMs?: number; maxFrameChars?: number },
): Promise<void> {
  if (signal?.aborted) throw new AppError('TURN_CANCELLED', 'Streaming request cancelled');
  if (!res.body) throw new AppError('PROVIDER_INVALID_RESPONSE', 'Streaming response has no body');
  const reader = res.body.getReader();
  const session = sseFetchSessions.get(res);
  const maxFrameChars = opts?.maxFrameChars && opts.maxFrameChars > 0 ? opts.maxFrameChars : MAX_SSE_FRAME_CHARS;
  const streamTimeoutMs = opts?.streamTimeoutMs && opts.streamTimeoutMs > 0 ? opts.streamTimeoutMs : DEFAULT_STREAM_TIMEOUT_MS;
  const dec = new TextDecoder();
  let buffer = '';
  let streamTimedOut = false;
  let completedNormally = false;

  const stopBody = () => {
    try { session?.controller.abort(); } catch { /* ignore */ }
    void reader.cancel().catch(() => undefined);
  };
  const onSignalAbort = () => stopBody();
  const throwIfStopped = () => {
    if (signal?.aborted) throw new AppError('TURN_CANCELLED', 'Streaming request cancelled');
    if (streamTimedOut) throw new AppError('PROVIDER_STREAM_TIMEOUT', 'Provider stream exceeded maximum stream duration');
  };
  const streamTimer = setTimeout(() => { streamTimedOut = true; stopBody(); }, streamTimeoutMs);
  signal?.addEventListener('abort', onSignalAbort, { once: true });

  const flushBlock = (rawBlock: string) => {
    const lines = rawBlock.split('\n');
    let eventName: string | null = null;
    const dataLines: string[] = [];
    for (const rawLine of lines) {
      const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
      if (!line || line.startsWith(':')) continue;
      if (line.startsWith('event:')) eventName = line.slice(6).trim();
      else if (line.startsWith('data:')) {
        let d = line.slice(5);
        if (d.startsWith(' ')) d = d.slice(1);
        dataLines.push(d);
      }
    }
    if (dataLines.length) onEvent({ event: eventName, data: dataLines.join('\n') });
  };

  try {
    while (true) {
      throwIfStopped();
      const { done, value } = await reader.read();
      throwIfStopped();
      if (done) {
        buffer += dec.decode();
        break;
      }
      buffer += dec.decode(value, { stream: true });
      buffer = buffer.replace(/\r\n/g, '\n');
      let idx: number;
      while ((idx = buffer.indexOf('\n\n')) !== -1) {
        const block = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        if (block.length > maxFrameChars) throw new AppError('PROVIDER_STREAM_TOO_LARGE', `SSE frame exceeded maximum allowed size (${maxFrameChars} characters)`);
        flushBlock(block);
        throwIfStopped();
      }
      if (buffer.length > maxFrameChars) throw new AppError('PROVIDER_STREAM_TOO_LARGE', `SSE frame exceeded maximum allowed size (${maxFrameChars} characters)`);
    }
    throwIfStopped();
    if (buffer.trim()) {
      if (buffer.length > maxFrameChars) throw new AppError('PROVIDER_STREAM_TOO_LARGE', `SSE frame exceeded maximum allowed size (${maxFrameChars} characters)`);
      flushBlock(buffer);
    }
    throwIfStopped();
    completedNormally = true;
  } catch (err) {
    stopBody();
    throwIfStopped();
    throw err;
  } finally {
    clearTimeout(streamTimer);
    signal?.removeEventListener('abort', onSignalAbort);
    session?.detachParent();
    sseFetchSessions.delete(res);
    if (!completedNormally) {
      try { await reader.cancel(); } catch { /* ignore */ }
    }
    try { reader.releaseLock(); } catch { /* ignore */ }
  }
}

export async function openSsePost(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  secrets: string[],
  signal: AbortSignal | undefined,
  timeoutMs: number,
  onHeaders?: (headers: Headers) => void,
): Promise<Response> {
  if (signal?.aborted) throw new AppError('TURN_CANCELLED', 'Request was cancelled');
  const controller = new AbortController();
  let connectTimedOut = false;
  const timer = setTimeout(() => { connectTimedOut = true; controller.abort(); }, timeoutMs);
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  const detachParent = () => signal?.removeEventListener('abort', onAbort);
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', ...headers },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (err) {
    clearTimeout(timer);
    detachParent();
    if (signal?.aborted) throw new AppError('TURN_CANCELLED', 'Request was cancelled');
    if (connectTimedOut) throw new AppError('PROVIDER_TIMEOUT', 'Provider connection timed out before response headers arrived');
    throw new AppError('PROVIDER_NETWORK_ERROR', `Could not connect to ${new URL(url).origin}: ${redactSecretsInText((err as Error)?.message || String(err), secrets)}`);
  }
  clearTimeout(timer);
  if (!res.ok) {
    try {
      const httpErr = await httpErrorFromResponse(res, secrets, url, signal);
      if (signal?.aborted) throw new AppError('TURN_CANCELLED', 'Request was cancelled');
      throw httpErr;
    } finally {
      detachParent();
      try { controller.abort(); } catch { /* ignore */ }
    }
  }
  if (signal?.aborted) {
    detachParent();
    try { controller.abort(); } catch { /* ignore */ }
    throw new AppError('TURN_CANCELLED', 'Request was cancelled');
  }
  if (onHeaders) {
    try { onHeaders(res.headers); } catch { /* never fail stream on header telemetry */ }
  }
  sseFetchSessions.set(res, { controller, detachParent });
  return res;
}

function isUnsupportedStreamOptionsError(err: unknown): boolean {
  if (!(err instanceof AppError) || err.code !== 'PROVIDER_HTTP_ERROR') return false;
  const msg = err.message || '';
  if (!/HTTP 400\b/i.test(msg)) return false;
  if (!/stream_options|include_usage/i.test(msg)) return false;
  return /unsupported|not support|unrecognized|unknown (parameter|field|option|argument)|unexpected (keyword|field|parameter|argument)|extra (inputs?|fields?|keys?|properties|forbidden)|not permitted|invalid (parameter|field|option).*(stream_options|include_usage)|(stream_options|include_usage).*(unsupported|unknown|unrecognized|not permitted)/i.test(msg);
}

function extractDeltaContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((p) => (p && typeof p === 'object' && typeof (p as { text?: unknown }).text === 'string' ? String((p as { text: string }).text) : ''))
      .join('');
  }
  return '';
}

export async function listOpenAiModels(baseUrlRaw: string, apiKey: string | null, opts?: { allowLoopbackHttp?: boolean }): Promise<ProviderModelInfo[]> {
  const base = validateProviderBaseUrl(baseUrlRaw, opts);
  const isOpenRouter = new URL(base).hostname === 'openrouter.ai';
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const secrets = apiKey ? [apiKey] : [];
  const json = (await fetchJsonOrThrow(`${base}/models`, { method: 'GET', headers }, secrets, 20_000)) as { data?: Array<Record<string, unknown>> } | Array<Record<string, unknown>>;
  const arr = Array.isArray(json) ? json : Array.isArray(json?.data) ? json.data : [];
  return arr
    .map((m) => {
      const id = String(m.id ?? '').trim();
      if (!id) return null;
      let free: boolean | undefined;
      let pricingNote: string | null = null;
      if (isOpenRouter || m.pricing) {
        const p = (m.pricing && typeof m.pricing === 'object' ? m.pricing : null) as Record<string, unknown> | null;
        if (p && p.prompt !== undefined && p.completion !== undefined) {
          const promptPerToken = Number(p.prompt);
          const completionPerToken = Number(p.completion);
          if (Number.isFinite(promptPerToken) && Number.isFinite(completionPerToken)) {
            free = promptPerToken === 0 && completionPerToken === 0;
            pricingNote = free
              ? 'Listed at $0 input/output on OpenRouter catalog; free-tier rate limits apply'
              : `$${(promptPerToken * 1_000_000).toFixed(2)} / 1M input · $${(completionPerToken * 1_000_000).toFixed(2)} / 1M output`;
          }
        }
      }
      const contextLength = typeof m.context_length === 'number' ? m.context_length : typeof m.max_context_length === 'number' ? m.max_context_length : null;
      const out: ProviderModelInfo = { id, label: typeof m.name === 'string' && m.name.trim() ? m.name.trim() : id, pricingNote, contextLength };
      if (Array.isArray(m.supported_parameters)) out.supportsTools = m.supported_parameters.includes('tools');
      if (free !== undefined) out.free = free;
      return out;
    })
    .filter((x): x is ProviderModelInfo => x !== null)
    .sort((a, b) => Number(Boolean(b.free)) - Number(Boolean(a.free)) || a.id.localeCompare(b.id));
}

export async function listOpenRouterFreeModels(baseUrl = 'https://openrouter.ai/api/v1'): Promise<ProviderModelInfo[]> {
  const all = await listOpenAiModels(baseUrl, null);
  return all.filter((m) => m.free === true);
}

export async function streamOpenAiChat(opts: {
  baseUrl: string;
  apiKey: string | null;
  model: string;
  messages: ChatMessageInput[];
  signal?: AbortSignal;
  timeoutMs?: number;
  maxTokens?: number;
  streamTimeoutMs?: number;
  onHeaders?: (headers: Headers) => void;
} & StreamCallbacks): Promise<StreamResult> {
  const base = validateProviderBaseUrl(opts.baseUrl);
  if (!base.startsWith('https://') && !isLoopbackHost(new URL(base).hostname)) requireHttpsForRemote(base);
  const headers: Record<string, string> = {};
  if (opts.apiKey) headers.Authorization = `Bearer ${opts.apiKey}`;
  const secrets = opts.apiKey ? [opts.apiKey] : [];
  const bodyPayload: Record<string, unknown> = {
    model: opts.model,
    messages: opts.messages,
    stream: true,
    stream_options: { include_usage: true },
    ...(opts.maxTokens ? { max_tokens: opts.maxTokens } : {}),
  };
  let res: Response;
  try {
    res = await openSsePost(`${base}/chat/completions`, headers, bodyPayload, secrets, opts.signal, opts.timeoutMs ?? 60_000, opts.onHeaders);
  } catch (err) {
    // Only retry a known unsupported stream_options rejection; never after output or while cancelled.
    if (!opts.signal?.aborted && isUnsupportedStreamOptionsError(err)) {
      delete bodyPayload.stream_options;
      res = await openSsePost(`${base}/chat/completions`, headers, bodyPayload, secrets, opts.signal, opts.timeoutMs ?? 60_000, opts.onHeaders);
    } else {
      throw err;
    }
  }
  let full = '';
  let modelName = opts.model;
  let usage: Record<string, unknown> | null = null;
  await readSseStream(res, (ev) => {
    const data = ev.data.trim();
    if (!data || data === '[DONE]') return;
    try {
      const j = JSON.parse(data) as Record<string, unknown>;
      if (typeof j.model === 'string' && j.model) modelName = j.model;
      if (j.usage && typeof j.usage === 'object') usage = j.usage as Record<string, unknown>;
      if (j.error) {
        const em = typeof j.error === 'object' && j.error && typeof (j.error as Record<string, unknown>).message === 'string' ? String((j.error as Record<string, unknown>).message) : String(j.error);
        throw new AppError('PROVIDER_STREAM_ERROR', redactSecretsInText(em, secrets));
      }
      const choices = Array.isArray(j.choices) ? j.choices : [];
      const first = (choices[0] || {}) as Record<string, unknown>;
      const delta = (first.delta || {}) as Record<string, unknown>;
      const textPiece = extractDeltaContent(delta.content);
      const reasonPiece = typeof delta.reasoning_content === 'string' ? delta.reasoning_content : typeof delta.reasoning === 'string' ? delta.reasoning : '';
      if (reasonPiece && opts.onReasoning) opts.onReasoning(reasonPiece);
      if (textPiece) {
        full += textPiece;
        opts.onText(textPiece);
      }
    } catch (err) {
      if (err instanceof AppError) throw err;
      // Ignore non-JSON keepalive chunks.
    }
  }, opts.signal, { streamTimeoutMs: opts.streamTimeoutMs });
  if (opts.signal?.aborted) throw new AppError('TURN_CANCELLED', 'Request was cancelled');
  if (!full.trim() && !opts.signal?.aborted) {
    throw new AppError('PROVIDER_EMPTY_RESPONSE', 'Provider returned an empty completion');
  }
  return { text: full, model: modelName, usage };
}

function ollamaNativeBase(baseRaw: string): string {
  const b = validateProviderBaseUrl(baseRaw);
  return b.replace(/\/v1$/, '');
}

export async function listOllamaModels(baseUrlRaw: string): Promise<ProviderModelInfo[]> {
  const base = ollamaNativeBase(baseUrlRaw);
  const json = (await fetchJsonOrThrow(`${base}/api/tags`, { method: 'GET' }, [], 12_000)) as { models?: Array<Record<string, unknown>> };
  const arr = Array.isArray(json?.models) ? json.models : [];
  return arr
    .map((m) => {
      const id = String(m.name ?? m.model ?? '').trim();
      if (!id) return null;
      const sizeGb = typeof m.size === 'number' ? (m.size / 1e9).toFixed(1) + ' GB local' : null;
      return { id, label: id, free: undefined, pricingNote: sizeGb ? `Local model · ${sizeGb} download size · no API token fee` : 'Local model · no API token fee' } as ProviderModelInfo;
    })
    .filter((x): x is ProviderModelInfo => x !== null);
}

export async function checkOllamaVersion(baseUrlRaw: string): Promise<string | null> {
  const base = ollamaNativeBase(baseUrlRaw);
  try {
    const j = (await fetchJsonOrThrow(`${base}/api/version`, { method: 'GET' }, [], 5000)) as { version?: string };
    return typeof j?.version === 'string' ? j.version : 'unknown';
  } catch (err) {
    if (err instanceof AppError && err.code === 'PROVIDER_NETWORK_ERROR') return null;
    throw err;
  }
}

export async function streamOllamaChat(opts: {
  baseUrl: string;
  model: string;
  messages: ChatMessageInput[];
  signal?: AbortSignal;
  timeoutMs?: number;
  streamTimeoutMs?: number;
} & StreamCallbacks): Promise<StreamResult> {
  const base = ollamaNativeBase(opts.baseUrl);
  if (opts.signal?.aborted) throw new AppError('TURN_CANCELLED', 'Ollama request cancelled');
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  opts.signal?.addEventListener('abort', onAbort, { once: true });
  const connectTimer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 60_000);
  let res: Response;
  try {
    res = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: opts.model, messages: opts.messages, stream: true }),
      signal: controller.signal,
    });
  } catch {
    clearTimeout(connectTimer);
    opts.signal?.removeEventListener('abort', onAbort);
    if (opts.signal?.aborted) throw new AppError('TURN_CANCELLED', 'Ollama request cancelled');
    throw new AppError('PROVIDER_NETWORK_ERROR', `Cannot reach Ollama at ${new URL(base).origin}. Make sure Ollama is running (open Ollama or run \`ollama serve\`).`);
  }
  clearTimeout(connectTimer);
  if (!res.ok) {
    try {
      throw await httpErrorFromResponse(res, [], `${base}/api/chat`, opts.signal);
    } finally {
      opts.signal?.removeEventListener('abort', onAbort);
      try { controller.abort(); } catch { /* ignore */ }
    }
  }
  let full = '';
  const usage: Record<string, unknown> = {};
  const handleLine = (line: string) => {
    const t = line.trim();
    if (!t) return;
    try {
      const j = JSON.parse(t) as Record<string, unknown>;
      if (j.error) throw new AppError('PROVIDER_STREAM_ERROR', String(j.error).slice(0, 400));
      const msg = (j.message && typeof j.message === 'object' ? j.message : {}) as Record<string, unknown>;
      if (typeof msg.content === 'string' && msg.content) {
        full += msg.content;
        opts.onText(msg.content);
      }
      if (j.done === true) {
        usage.prompt_eval_count = j.prompt_eval_count;
        usage.eval_count = j.eval_count;
      }
    } catch (err) {
      if (err instanceof AppError) throw err;
    }
  };
  let streamTimedOut = false;
  try {
    if (!res.body) throw new AppError('PROVIDER_INVALID_RESPONSE', 'Ollama stream has no body');
    const activeReader = res.body.getReader();
    const onBodyAbort = () => { void activeReader.cancel().catch(() => undefined); };
    opts.signal?.addEventListener('abort', onBodyAbort, { once: true });
    const streamTimer = setTimeout(() => { streamTimedOut = true; controller.abort(); onBodyAbort(); }, opts.streamTimeoutMs ?? 10 * 60_000);
    const dec = new TextDecoder();
    let buf = '';
    const throwIfStopped = () => {
      if (opts.signal?.aborted) throw new AppError('TURN_CANCELLED', 'Ollama stream cancelled');
      if (streamTimedOut) throw new AppError('PROVIDER_STREAM_TIMEOUT', 'Ollama stream exceeded maximum stream duration');
    };
    try {
      while (true) {
        throwIfStopped();
        const { done, value } = await activeReader.read();
        throwIfStopped();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          handleLine(line);
          throwIfStopped();
        }
        if (buf.length > MAX_SSE_FRAME_CHARS) throw new AppError('PROVIDER_STREAM_TOO_LARGE', 'Ollama NDJSON line exceeded maximum allowed size');
      }
      throwIfStopped();
      handleLine(buf);
      throwIfStopped();
    } catch (err) {
      try { await activeReader.cancel(); } catch { /* ignore */ }
      throwIfStopped();
      throw err;
    } finally {
      clearTimeout(streamTimer);
      opts.signal?.removeEventListener('abort', onBodyAbort);
      try { activeReader.releaseLock(); } catch { /* ignore */ }
    }
  } finally {
    opts.signal?.removeEventListener('abort', onAbort);
  }
  if (opts.signal?.aborted) throw new AppError('TURN_CANCELLED', 'Ollama request cancelled');
  if (!full.trim() && !opts.signal?.aborted) throw new AppError('PROVIDER_EMPTY_RESPONSE', 'Ollama returned an empty response (check that the model is pulled locally)');
  return { text: full, usage };
}

export async function listAnthropicModels(baseUrlRaw: string, apiKey: string): Promise<ProviderModelInfo[]> {
  const base = validateProviderBaseUrl(baseUrlRaw);
  const secrets = [apiKey];
  const json = (await fetchJsonOrThrow(`${base}/models?limit=1000`, { method: 'GET', headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' } }, secrets, 20_000)) as { data?: Array<Record<string, unknown>> };
  const arr = Array.isArray(json?.data) ? json.data : [];
  return arr
    .map((m) => {
      const id = String(m.id ?? '').trim();
      if (!id) return null;
      return { id, label: typeof m.display_name === 'string' && m.display_name ? m.display_name : id, contextLength: typeof m.max_input_tokens === 'number' ? m.max_input_tokens : null } as ProviderModelInfo;
    })
    .filter((x): x is ProviderModelInfo => x !== null);
}

export async function streamAnthropicChat(opts: {
  baseUrl: string;
  apiKey: string;
  model: string;
  system?: string;
  messages: ChatMessageInput[];
  signal?: AbortSignal;
  maxTokens?: number;
  streamTimeoutMs?: number;
  onHeaders?: (headers: Headers) => void;
} & StreamCallbacks): Promise<StreamResult> {
  const base = validateProviderBaseUrl(opts.baseUrl);
  const secrets = [opts.apiKey];
  const conv = opts.messages.filter((m) => m.role !== 'system').map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content }));
  const res = await openSsePost(
    `${base}/messages`,
    { 'x-api-key': opts.apiKey, 'anthropic-version': '2023-06-01' },
    { model: opts.model, max_tokens: opts.maxTokens ?? 8192, ...(opts.system ? { system: opts.system } : {}), messages: conv, stream: true },
    secrets,
    opts.signal,
    60_000,
    opts.onHeaders,
  );
  let full = '';
  let servedModel = opts.model;
  let usage: Record<string, unknown> | null = null;
  await readSseStream(res, (ev) => {
    const data = ev.data.trim();
    if (!data) return;
    try {
      const j = JSON.parse(data) as Record<string, unknown>;
      if (j.type === 'message_start' && j.message && typeof j.message === 'object') {
        const msgObj = j.message as Record<string, unknown>;
        if (typeof msgObj.model === 'string' && msgObj.model) servedModel = msgObj.model;
        if (msgObj.usage && typeof msgObj.usage === 'object') {
          usage = { ...(usage || {}), ...(msgObj.usage as Record<string, unknown>) };
        }
      } else if (j.type === 'content_block_delta') {
        const delta = (j.delta || {}) as Record<string, unknown>;
        if (delta.type === 'text_delta' && typeof delta.text === 'string' && delta.text) {
          full += delta.text;
          opts.onText(delta.text);
        } else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string' && delta.thinking && opts.onReasoning) {
          opts.onReasoning(delta.thinking);
        }
      } else if (j.type === 'error' && j.error) {
        const errObj = j.error as Record<string, unknown>;
        throw new AppError('PROVIDER_STREAM_ERROR', redactSecretsInText(String(errObj.message ?? 'Anthropic stream error'), secrets));
      } else if (j.type === 'message_delta' && j.usage && typeof j.usage === 'object') {
        usage = { ...(usage || {}), ...(j.usage as Record<string, unknown>) };
      }
    } catch (err) {
      if (err instanceof AppError) throw err;
    }
  }, opts.signal, { streamTimeoutMs: opts.streamTimeoutMs });
  if (opts.signal?.aborted) throw new AppError('TURN_CANCELLED', 'Anthropic request cancelled');
  if (!full.trim() && !opts.signal?.aborted) throw new AppError('PROVIDER_EMPTY_RESPONSE', 'Anthropic returned an empty response');
  return { text: full, model: servedModel, usage };
}

export async function listGeminiModels(baseUrlRaw: string, apiKey: string): Promise<ProviderModelInfo[]> {
  const base = validateProviderBaseUrl(baseUrlRaw);
  const secrets = [apiKey];
  const out: ProviderModelInfo[] = [];
  let pageToken = '';
  for (let page = 0; page < 5; page++) {
    const url = `${base}/models?pageSize=200${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
    const json = (await fetchJsonOrThrow(url, { method: 'GET', headers: { 'x-goog-api-key': apiKey } }, secrets, 20_000)) as {
      models?: Array<Record<string, unknown>>;
      nextPageToken?: string;
    };
    for (const m of json?.models || []) {
      const methods = Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods.map(String) : [];
      if (!methods.includes('generateContent')) continue;
      const rawName = String(m.name ?? '').replace(/^models\//, '');
      if (!rawName) continue;
      out.push({ id: rawName, label: typeof m.displayName === 'string' && m.displayName ? m.displayName : rawName, contextLength: typeof m.inputTokenLimit === 'number' ? m.inputTokenLimit : null });
    }
    if (!json?.nextPageToken) break;
    pageToken = json.nextPageToken;
  }
  return out;
}

export async function streamGeminiChat(opts: {
  baseUrl: string;
  apiKey: string;
  model: string;
  system?: string;
  messages: ChatMessageInput[];
  signal?: AbortSignal;
  maxTokens?: number;
  streamTimeoutMs?: number;
} & StreamCallbacks): Promise<StreamResult> {
  const base = validateProviderBaseUrl(opts.baseUrl);
  const modelId = opts.model.replace(/^models\//, '');
  const secrets = [opts.apiKey];
  const url = `${base}/models/${encodeURIComponent(modelId)}:streamGenerateContent?alt=sse`;
  const contents = opts.messages
    .filter((m) => m.role !== 'system')
    .map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] }));
  const body: Record<string, unknown> = { contents };
  if (opts.system) body.systemInstruction = { parts: [{ text: opts.system }] };
  if (opts.maxTokens) body.generationConfig = { maxOutputTokens: opts.maxTokens };
  const res = await openSsePost(url, { 'x-goog-api-key': opts.apiKey }, body, secrets, opts.signal, 60_000);
  let full = '';
  let usage: Record<string, unknown> | null = null;
  await readSseStream(res, (ev) => {
    const data = ev.data.trim();
    if (!data || data === '[DONE]') return;
    try {
      const j = JSON.parse(data) as Record<string, unknown>;
      if (j.usageMetadata && typeof j.usageMetadata === 'object') usage = j.usageMetadata as Record<string, unknown>;
      const candidates = Array.isArray(j.candidates) ? j.candidates : [];
      for (const c of candidates) {
        const content = ((c as Record<string, unknown>).content || {}) as Record<string, unknown>;
        const parts = Array.isArray(content.parts) ? content.parts : [];
        for (const p of parts) {
          const part = p as Record<string, unknown>;
          if (typeof part.text === 'string' && part.text) {
            if (part.thought === true) {
              if (opts.onReasoning) opts.onReasoning(part.text);
            } else {
              full += part.text;
              opts.onText(part.text);
            }
          }
        }
      }
    } catch (err) {
      if (err instanceof AppError) throw err;
    }
  }, opts.signal, { streamTimeoutMs: opts.streamTimeoutMs });
  if (opts.signal?.aborted) throw new AppError('TURN_CANCELLED', 'Gemini request cancelled');
  if (!full.trim() && !opts.signal?.aborted) throw new AppError('PROVIDER_EMPTY_RESPONSE', 'Gemini returned an empty response');
  return { text: full, usage };
}
