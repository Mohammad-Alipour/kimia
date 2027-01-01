import { AppError } from '@kimi-bot/protocol';
import { randomUUID } from 'node:crypto';
import {
  openSsePost,
  readSseStream,
  httpErrorFromResponse,
  readNextChunk,
  MAX_STREAM_BUFFER_CHARS,
  DEFAULT_CONNECT_TIMEOUT_MS,
  type ChatMessageInput,
} from './api-clients.js';
import { redactSecretsInText } from '../mcp-secrets.js';

export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ToolCallItem {
  id: string;
  name: string;
  argumentsJson: string;
}

export interface ToolLoopProvider {
  step(tools: ToolSpec[]): Promise<{ text: string; toolCalls: ToolCallItem[]; usage?: Record<string, unknown> | null; model?: string }>;
  appendToolResult(call: ToolCallItem, resultText: string): void;
}

function isToolsUnsupportedError(err: unknown): boolean {
  if (!(err instanceof AppError)) return false;
  const msg = err.message || '';
  return err.code === 'PROVIDER_HTTP_ERROR' && /tool|function|unsupported/i.test(msg) && /tool|function/i.test(msg);
}

function parseJsonArgs(raw: string): unknown {
  try { return JSON.parse(raw || '{}'); } catch { return {}; }
}

export function createOpenAiToolProvider(opts: {
  baseUrl: string;
  apiKey: string | null;
  model: string;
  messages: ChatMessageInput[];
  onText: (t: string) => void;
  onReasoning?: (t: string) => void;
  signal?: AbortSignal;
}): ToolLoopProvider {
  const base = opts.baseUrl.replace(/\/+$/, '');
  const secrets = opts.apiKey ? [opts.apiKey] : [];
  const headers: Record<string, string> = {};
  if (opts.apiKey) headers.Authorization = `Bearer ${opts.apiKey}`;

  return {
    async step(tools: ToolSpec[]) {
      const res = await openSsePost(
        `${base}/chat/completions`,
        headers,
        {
          model: opts.model,
          messages: opts.messages,
          tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema } })),
          tool_choice: 'auto',
          stream: true,
          stream_options: { include_usage: true },
        },
        secrets,
        opts.signal,
        60_000,
      ).catch((err) => {
        if (isToolsUnsupportedError(err)) throw new AppError('TOOLS_UNSUPPORTED', err.message);
        throw err;
      });

      let text = '';
      let usage: Record<string, unknown> | null = null;
      let servedModel = opts.model;
      const calls = new Map<number, { id: string; name: string; args: string }>();
      await readSseStream(res, (ev) => {
        const data = ev.data.trim();
        if (!data || data === '[DONE]') return;
        let j: Record<string, unknown>;
        try { j = JSON.parse(data) as Record<string, unknown>; } catch { return; }
        if (typeof j.model === 'string' && j.model) servedModel = j.model;
        if (j.usage && typeof j.usage === 'object') usage = j.usage as Record<string, unknown>;
        if (j.error) {
          const em = typeof j.error === 'object' && j.error && typeof (j.error as Record<string, unknown>).message === 'string' ? String((j.error as Record<string, unknown>).message) : String(j.error);
          throw new AppError('PROVIDER_STREAM_ERROR', redactSecretsInText(em, secrets));
        }
        const choices = Array.isArray(j.choices) ? j.choices : [];
        const delta = ((choices[0] as Record<string, unknown> | undefined)?.delta || {}) as Record<string, unknown>;
        if (typeof delta.content === 'string' && delta.content) {
          text += delta.content;
          opts.onText(delta.content);
        }
        if (typeof delta.reasoning_content === 'string' && delta.reasoning_content && opts.onReasoning) opts.onReasoning(delta.reasoning_content);
        if (Array.isArray(delta.tool_calls)) {
          for (const rawTc of delta.tool_calls) {
            const tc = rawTc as Record<string, unknown>;
            const idx = typeof tc.index === 'number' ? tc.index : calls.size;
            const cur = calls.get(idx) || { id: '', name: '', args: '' };
            if (typeof tc.id === 'string' && tc.id) cur.id = tc.id;
            const fn = (tc.function && typeof tc.function === 'object' ? tc.function : {}) as Record<string, unknown>;
            if (typeof fn.name === 'string') cur.name += fn.name;
            if (typeof fn.arguments === 'string') cur.args += fn.arguments;
            calls.set(idx, cur);
          }
        }
      }, opts.signal);

      if (opts.signal?.aborted) {
        throw new AppError('TURN_CANCELLED', 'Streaming request cancelled');
      }

      const toolCalls: ToolCallItem[] = [...calls.values()]
        .filter((c) => c.name.trim())
        .map((c, i) => ({ id: c.id || `call_${i}_${randomUUID().slice(0, 8)}`, name: c.name.trim(), argumentsJson: c.args || '{}' }));

      const assistantMsg: Record<string, unknown> = { role: 'assistant', content: text || null };
      if (toolCalls.length) {
        assistantMsg.tool_calls = toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.argumentsJson } }));
      }
      (opts.messages as unknown as Array<Record<string, unknown>>).push(assistantMsg);

      return { text, toolCalls, usage, model: servedModel };
    },
    appendToolResult(call: ToolCallItem, resultText: string) {
      (opts.messages as unknown as Array<Record<string, unknown>>).push({ role: 'tool', tool_call_id: call.id, content: resultText.slice(0, 16000) });
    },
  };
}

interface AnthropicBlockState { type: 'text' | 'tool_use'; id: string; name: string; text: string; json: string }

export function createAnthropicToolProvider(opts: {
  baseUrl: string;
  apiKey: string;
  model: string;
  system: string;
  messages: Array<{ role: 'user' | 'assistant'; content: unknown }>;
  onText: (t: string) => void;
  signal?: AbortSignal;
}): ToolLoopProvider {
  const base = opts.baseUrl.replace(/\/+$/, '');
  const secrets = [opts.apiKey];

  return {
    async step(tools: ToolSpec[]) {
      const res = await openSsePost(
        `${base}/messages`,
        { 'x-api-key': opts.apiKey, 'anthropic-version': '2023-06-01' },
        {
          model: opts.model,
          max_tokens: 8192,
          ...(opts.system ? { system: opts.system } : {}),
          messages: opts.messages,
          tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema })),
          stream: true,
        },
        secrets,
        opts.signal,
        60_000,
      ).catch((err) => {
        if (isToolsUnsupportedError(err)) throw new AppError('TOOLS_UNSUPPORTED', err.message);
        throw err;
      });

      const blocks = new Map<number, AnthropicBlockState>();
      await readSseStream(res, (ev) => {
        const data = ev.data.trim();
        if (!data) return;
        let j: Record<string, unknown>;
        try { j = JSON.parse(data) as Record<string, unknown>; } catch { return; }
        const idx = typeof j.index === 'number' ? j.index : blocks.size;
        if (j.type === 'content_block_start') {
          const cb = (j.content_block || {}) as Record<string, unknown>;
          const type = cb.type === 'tool_use' ? 'tool_use' : 'text';
          blocks.set(idx, { type, id: String(cb.id || randomUUID()), name: String(cb.name || ''), text: typeof cb.text === 'string' ? cb.text : '', json: '' });
          if (cb.type === 'text' && typeof cb.text === 'string' && cb.text) opts.onText(cb.text);
        } else if (j.type === 'content_block_delta') {
          const b = blocks.get(idx);
          const d = (j.delta || {}) as Record<string, unknown>;
          if (b && d.type === 'text_delta' && typeof d.text === 'string') { b.text += d.text; opts.onText(d.text); }
          else if (b && b.type === 'tool_use' && d.type === 'input_json_delta' && typeof d.partial_json === 'string') b.json += d.partial_json;
        } else if (j.type === 'error' && j.error) {
          throw new AppError('PROVIDER_STREAM_ERROR', redactSecretsInText(String((j.error as Record<string, unknown>).message || 'Anthropic stream error'), secrets));
        }
      }, opts.signal);

      if (opts.signal?.aborted) {
        throw new AppError('TURN_CANCELLED', 'Streaming request cancelled');
      }

      const assistantContent: Array<Record<string, unknown>> = [];
      const toolCalls: ToolCallItem[] = [];
      for (const key of [...blocks.keys()].sort((a, b) => a - b)) {
        const b = blocks.get(key)!;
        if (b.type === 'text' && b.text) assistantContent.push({ type: 'text', text: b.text });
        if (b.type === 'tool_use' && b.name) {
          assistantContent.push({ type: 'tool_use', id: b.id, name: b.name, input: parseJsonArgs(b.json) });
          toolCalls.push({ id: b.id, name: b.name, argumentsJson: b.json || '{}' });
        }
      }
      const fullText = assistantContent.filter((x) => x.type === 'text').map((x) => String(x.text)).join('');
      opts.messages.push({ role: 'assistant', content: assistantContent });
      return { text: fullText, toolCalls };
    },
    appendToolResult(call: ToolCallItem, resultText: string) {
      const last = opts.messages[opts.messages.length - 1];
      if (last && last.role === 'user' && Array.isArray(last.content) && (last.content[0] as Record<string, unknown> | undefined)?.type === 'tool_result') {
        (last.content as Array<Record<string, unknown>>).push({ type: 'tool_result', tool_use_id: call.id, content: resultText.slice(0, 16000) });
      } else {
        opts.messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: call.id, content: resultText.slice(0, 16000) }] });
      }
    },
  };
}

interface GeminiContent { role: 'user' | 'model'; parts: Array<Record<string, unknown>> }

export function createGeminiToolProvider(opts: {
  baseUrl: string;
  apiKey: string;
  model: string;
  system: string;
  messages: ChatMessageInput[];
  onText: (t: string) => void;
  signal?: AbortSignal;
}): ToolLoopProvider {
  const base = opts.baseUrl.replace(/\/+$/, '');
  const modelId = opts.model.replace(/^models\//, '');
  const url = `${base}/models/${encodeURIComponent(modelId)}:streamGenerateContent?alt=sse`;
  const secrets = [opts.apiKey];
  const contents: GeminiContent[] = [
    ...mergeGeminiContents(opts.messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user' as const, parts: [{ text: m.content }] }))),
  ];

  return {
    async step(tools: ToolSpec[]) {
      const body: Record<string, unknown> = {
        contents,
        tools: [{ functionDeclarations: tools.map((t) => ({ name: t.name, description: t.description, parameters: t.inputSchema })) }],
      };
      if (opts.system) body.systemInstruction = { parts: [{ text: opts.system }] };
      const res = await openSsePost(url, { 'x-goog-api-key': opts.apiKey }, body, secrets, opts.signal, 60_000).catch((err) => {
        if (isToolsUnsupportedError(err)) throw new AppError('TOOLS_UNSUPPORTED', err.message);
        throw err;
      });

      let text = '';
      const calls: Array<{ id: string; name: string; args: unknown; argumentsJson: string }> = [];
      await readSseStream(res, (ev) => {
        const data = ev.data.trim();
        if (!data || data === '[DONE]') return;
        let j: Record<string, unknown>;
        try { j = JSON.parse(data) as Record<string, unknown>; } catch { return; }
        const candidates = Array.isArray(j.candidates) ? j.candidates : [];
        for (const c of candidates) {
          const content = ((c as Record<string, unknown>).content || {}) as Record<string, unknown>;
          for (const p of (Array.isArray(content.parts) ? content.parts : [])) {
            const part = p as Record<string, unknown>;
            if (part.functionCall && typeof part.functionCall === 'object') {
              const fc = part.functionCall as Record<string, unknown>;
              const args = fc.args && typeof fc.args === 'object' ? fc.args : {};
              calls.push({ id: `call_${randomUUID().slice(0, 10)}`, name: String(fc.name || 'tool'), args, argumentsJson: JSON.stringify(args) });
            } else if (typeof part.text === 'string' && part.text && part.thought !== true) {
              text += part.text;
              opts.onText(part.text);
            }
          }
        }
      }, opts.signal);

      if (opts.signal?.aborted) {
        throw new AppError('TURN_CANCELLED', 'Streaming request cancelled');
      }

      const parts: Array<Record<string, unknown>> = [];
      if (text) parts.push({ text });
      for (const c of calls) parts.push({ functionCall: { name: c.name, args: c.args } });
      contents.push({ role: 'model', parts });
      return { text, toolCalls: calls.map(({ id, name, argumentsJson }) => ({ id, name, argumentsJson })) };
    },
    appendToolResult(call: ToolCallItem, resultText: string) {
      const part = { functionResponse: { name: call.name, response: { result: resultText.slice(0, 16000) } } };
      const last = contents[contents.length - 1];
      if (last && last.role === 'user' && last.parts[0]?.functionResponse) last.parts.push(part);
      else contents.push({ role: 'user', parts: [part] });
    },
  };
}

function mergeGeminiContents(list: GeminiContent[]): GeminiContent[] {
  const out: GeminiContent[] = [];
  for (const item of list) {
    const prev = out[out.length - 1];
    if (prev && prev.role === item.role) prev.parts.push(...item.parts);
    else out.push({ role: item.role, parts: [...item.parts] });
  }
  return out;
}

export function createOllamaToolProvider(opts: {
  baseUrl: string;
  model: string;
  messages: Array<Record<string, unknown>>;
  onText: (t: string) => void;
  signal?: AbortSignal;
}): ToolLoopProvider {
  const base = opts.baseUrl.replace(/\/+$/, '').replace(/\/v1$/, '');

  return {
    async step(tools: ToolSpec[]) {
      if (opts.signal?.aborted) {
        throw new AppError('TURN_CANCELLED', 'Ollama turn cancelled');
      }
      const controller = new AbortController();
      const onAbort = () => controller.abort();
      opts.signal?.addEventListener('abort', onAbort, { once: true });
      let connectTimedOut = false;
      const connectTimer = setTimeout(() => {
        connectTimedOut = true;
        controller.abort();
      }, DEFAULT_CONNECT_TIMEOUT_MS);
      let res: Response;
      try {
        res = await fetch(`${base}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: opts.model,
            messages: opts.messages,
            tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema } })),
            stream: true,
          }),
          signal: controller.signal,
        });
      } catch {
        clearTimeout(connectTimer);
        opts.signal?.removeEventListener('abort', onAbort);
        if (opts.signal?.aborted) throw new AppError('TURN_CANCELLED', 'Ollama turn cancelled');
        if (connectTimedOut) throw new AppError('PROVIDER_NETWORK_ERROR', `Timed out connecting to Ollama at ${base}`);
        throw new AppError('PROVIDER_NETWORK_ERROR', `Cannot reach Ollama at ${base}`);
      }
      clearTimeout(connectTimer);
      if (opts.signal?.aborted) {
        opts.signal.removeEventListener('abort', onAbort);
        try { await res.body?.cancel(); } catch { /* ignore */ }
        throw new AppError('TURN_CANCELLED', 'Ollama turn cancelled');
      }
      if (!res.ok) {
        try {
          const err = await httpErrorFromResponse(res, [], `${base}/api/chat`, opts.signal);
          if (err.code === 'PROVIDER_HTTP_ERROR' && /tool/i.test(err.message)) throw new AppError('TOOLS_UNSUPPORTED', err.message);
          throw err;
        } finally {
          opts.signal?.removeEventListener('abort', onAbort);
        }
      }
      if (!res.body) {
        opts.signal?.removeEventListener('abort', onAbort);
        throw new AppError('PROVIDER_INVALID_RESPONSE', 'Ollama stream has no body');
      }

      let fullText = '';
      const collectedCalls: Array<{ id: string; name: string; argumentsJson: string }> = [];
      const rawToolCalls: Array<Record<string, unknown>> = [];

      const handleObj = (j: Record<string, unknown>) => {
        if (j.error) throw new AppError('PROVIDER_STREAM_ERROR', String(j.error).slice(0, 400));
        const msg = (j.message && typeof j.message === 'object' ? j.message : {}) as Record<string, unknown>;
        const piece = typeof msg.content === 'string' ? msg.content : '';
        if (piece) {
          fullText += piece;
          opts.onText(piece);
        }
        if (Array.isArray(msg.tool_calls)) {
          for (const c of msg.tool_calls) {
            const fn = (((c as Record<string, unknown>).function || {}) as Record<string, unknown>);
            const name = String(fn.name || 'tool');
            const args = fn.arguments && typeof fn.arguments === 'object' ? fn.arguments : {};
            rawToolCalls.push(c as Record<string, unknown>);
            collectedCalls.push({ id: `call_${randomUUID().slice(0, 10)}`, name, argumentsJson: JSON.stringify(args) });
          }
        }
      };

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let lineBuf = '';
      let rawAll = '';
      let ndjsonLines = 0;
      const deadlineAt = Date.now() + 10 * 60_000;
      try {
        while (true) {
          const { done, value } = await readNextChunk(
            reader,
            opts.signal,
            deadlineAt,
            'Ollama turn cancelled',
            'Ollama stream timed out',
          );
          if (done) {
            const tailChunk = decoder.decode();
            lineBuf += tailChunk;
            rawAll += tailChunk;
            break;
          }
          const chunk = decoder.decode(value, { stream: true });
          lineBuf += chunk;
          rawAll += chunk;
          let nl = lineBuf.indexOf('\n');
          while (nl !== -1) {
            const line = lineBuf.slice(0, nl).trim();
            lineBuf = lineBuf.slice(nl + 1);
            if (line) {
              try {
                handleObj(JSON.parse(line) as Record<string, unknown>);
                ndjsonLines++;
              } catch (e) {
                if (e instanceof SyntaxError) {
                  // Buffer partial or non-NDJSON single-JSON payload below.
                  lineBuf = line + '\n' + lineBuf;
                  break;
                }
                throw e;
              }
            }
            if (opts.signal?.aborted) {
              await reader.cancel().catch(() => undefined);
              throw new AppError('TURN_CANCELLED', 'Ollama turn cancelled');
            }
            nl = lineBuf.indexOf('\n');
          }
          if (lineBuf.length > MAX_STREAM_BUFFER_CHARS || rawAll.length > MAX_STREAM_BUFFER_CHARS) {
            throw new AppError('PROVIDER_INVALID_RESPONSE', 'Ollama stream frame exceeded maximum buffer size');
          }
        }
        if (opts.signal?.aborted) {
          throw new AppError('TURN_CANCELLED', 'Ollama turn cancelled');
        }
        const tail = lineBuf.trim();
        if (tail) {
          try {
            handleObj(JSON.parse(tail) as Record<string, unknown>);
            ndjsonLines++;
          } catch (e) {
            if (!(e instanceof SyntaxError)) throw e;
          }
        }
        if (ndjsonLines === 0 && rawAll.trim()) {
          handleObj(JSON.parse(rawAll.trim()) as Record<string, unknown>);
        }
        if (opts.signal?.aborted) {
          throw new AppError('TURN_CANCELLED', 'Ollama turn cancelled');
        }
      } catch (err) {
        await reader.cancel().catch(() => undefined);
        throw err;
      } finally {
        try { reader.releaseLock(); } catch { /* ignore */ }
        opts.signal?.removeEventListener('abort', onAbort);
      }

      const toolCalls: ToolCallItem[] = collectedCalls;
      opts.messages.push({ role: 'assistant', content: fullText, ...(rawToolCalls.length ? { tool_calls: rawToolCalls } : {}) });
      return { text: fullText, toolCalls };
    },
    appendToolResult(call: ToolCallItem, resultText: string) {
      opts.messages.push({ role: 'tool', content: resultText.slice(0, 16000), tool_name: call.name });
    },
  };
}
