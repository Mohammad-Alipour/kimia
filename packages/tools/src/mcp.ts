import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { McpServerDef, McpTransport } from '@kimi-bot/protocol';
import { minimalChildEnv } from '@kimi-bot/kimi-adapter';

export interface McpTestResult {
  ok: boolean;
  tools: McpServerDef['tools'];
  serverInfo?: { name: string; version: string };
  error: string | null;
  durationMs: number;
}

export async function testMcpConnection(transport: McpTransport, timeoutMs = 12000): Promise<McpTestResult> {
  const started = Date.now();
  const client = new Client({ name: 'kimi-bot-mcp-inspector', version: '0.1.0' }, { capabilities: {} });
  let timer: NodeJS.Timeout | undefined;
  let clientTransport: StdioClientTransport | StreamableHTTPClientTransport | undefined;
  const closeBounded = async (fn: () => Promise<unknown>) => {
    let closeTimer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        fn(),
        new Promise<void>((resolve) => { closeTimer = setTimeout(resolve, 2000); }),
      ]);
    } catch {
      // ignore close failure
    } finally {
      if (closeTimer) clearTimeout(closeTimer);
    }
  };
  try {
    const env: Record<string, string> = {};
    if (transport.type === 'stdio') {
      for (const [k, v] of Object.entries(transport.env)) {
        // Only allow non-secret-looking keys from config or explicit placeholders; never forward ambient secrets.
        if (/token|secret|password|key/i.test(k)) continue;
        env[k] = v;
      }
      clientTransport = new StdioClientTransport({
        command: transport.command,
        args: transport.args,
        env: { ...minimalChildEnv(env), ...transport.env } as Record<string, string>,
        stderr: 'pipe',
      });
      await Promise.race([
        client.connect(clientTransport),
        new Promise<never>((_, rej) => {
          timer = setTimeout(() => rej(new Error(`MCP connect timed out after ${timeoutMs}ms`)), timeoutMs);
        }),
      ]);
    } else {
      const url = new URL(transport.url);
      if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Only HTTP/HTTPS MCP URLs are allowed');
      clientTransport = new StreamableHTTPClientTransport(url, { requestInit: { headers: transport.headers } });
      await Promise.race([
        client.connect(clientTransport),
        new Promise<never>((_, rej) => {
          timer = setTimeout(() => rej(new Error(`MCP connect timed out after ${timeoutMs}ms`)), timeoutMs);
        }),
      ]);
    }
    const res = await client.listTools(undefined, { timeout: 8000 });
    const tools: McpServerDef['tools'] = (res.tools ?? []).slice(0, 200).map((t) => ({
      name: t.name,
      description: (t.description ?? '').slice(0, 500),
      inputSchema: (t.inputSchema ?? {}) as Record<string, unknown>,
    }));
    const serverInfo = client.getServerVersion();
    return {
      ok: true,
      tools,
      serverInfo: serverInfo ? { name: serverInfo.name, version: serverInfo.version } : undefined,
      error: null,
      durationMs: Date.now() - started,
    };
  } catch (err) {
    return { ok: false, tools: [], error: (err as Error).message.slice(0, 600), durationMs: Date.now() - started };
  } finally {
    if (timer) clearTimeout(timer);
    await closeBounded(() => client.close());
    if (clientTransport) await closeBounded(() => clientTransport!.close());
  }
}
