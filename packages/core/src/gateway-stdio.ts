import net from 'node:net';
import crypto from 'node:crypto';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { GATEWAY_TOOL_SPECS } from './gateway-tools.js';

const socketPath = process.env.KB_GATEWAY_SOCKET;
const sessionToken = process.env.KB_SESSION_TOKEN;
const enabledNames = new Set((process.env.KB_GATEWAY_TOOLS ?? '').split(',').map((s) => s.trim()).filter(Boolean));

if (!socketPath || !sessionToken) {
  process.stderr.write('kb-gateway: missing KB_GATEWAY_SOCKET or KB_SESSION_TOKEN\n');
  process.exit(2);
}

let sock: net.Socket | null = null;
let buffer = '';
const pending = new Map<string, { resolve: (v: { text: string; isError?: boolean }) => void; timer: NodeJS.Timeout }>();
let readyPromise: Promise<void> | null = null;

function connectOnce(): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const s = net.createConnection(socketPath!);
    const onErr = (err: Error) => {
      s.destroy();
      reject(err);
    };
    s.once('error', onErr);
    s.once('connect', () => {
      s.off('error', onErr);
      s.setEncoding('utf8');
      s.on('data', (chunk: string) => {
        buffer += chunk;
        let idx: number;
        while ((idx = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 1);
          try {
            const msg = JSON.parse(line) as { id: string; ok: boolean; result?: { text: string; isError?: boolean }; error?: string };
            const p = pending.get(msg.id);
            if (p) {
              pending.delete(msg.id);
              clearTimeout(p.timer);
              if (msg.ok && msg.result) p.resolve(msg.result);
              else p.resolve({ text: msg.error ?? 'Gateway error', isError: true });
            }
          } catch {
            // ignore malformed line from own trusted socket
          }
        }
      });
      s.on('close', () => {
        if (sock === s) sock = null;
        for (const [id, p] of pending) {
          clearTimeout(p.timer);
          p.resolve({ text: 'Gateway connection to Kimi Bot closed', isError: true });
          pending.delete(id);
        }
      });
      resolve(s);
    });
  });
}

async function ensureSocket(): Promise<net.Socket> {
  if (sock && !sock.destroyed) return sock;
  if (!readyPromise) {
    readyPromise = (async () => {
      let lastErr: unknown;
      for (let i = 0; i < 25; i++) {
        try {
          sock = await connectOnce();
          return;
        } catch (err) {
          lastErr = err;
          await new Promise((r) => setTimeout(r, 200));
        }
      }
      readyPromise = null;
      throw lastErr instanceof Error ? lastErr : new Error('Cannot connect to Kimi Bot gateway socket');
    })();
  }
  await readyPromise;
  return sock!;
}

async function callGateway(name: string, args: Record<string, unknown>): Promise<{ text: string; isError?: boolean }> {
  const s = await ensureSocket();
  const id = crypto.randomUUID();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      resolve({ text: 'Gateway tool call timed out', isError: true });
    }, 330_000);
    pending.set(id, { resolve, timer });
    s.write(JSON.stringify({ id, token: sessionToken, method: 'callTool', name, arguments: args }) + '\n');
  });
}

const specs = GATEWAY_TOOL_SPECS.filter((t) => enabledNames.has(t.name));

const server = new Server({ name: 'kimi-bot-teammate-gateway', version: '0.1.0' }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: specs.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema as never })),
}));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const name = req.params.name;
  if (!enabledNames.has(name)) {
    return { content: [{ type: 'text', text: `Tool '${name}' is disabled in this scope.` }], isError: true };
  }
  const result = await callGateway(name, (req.params.arguments ?? {}) as Record<string, unknown>);
  return {
    content: [{ type: 'text', text: result.text }],
    isError: Boolean(result.isError),
  };
});

const transport = new StdioServerTransport();
await server.connect(transport);
