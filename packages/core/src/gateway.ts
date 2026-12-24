import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export interface GatewayIdentity {
  token: string;
  engineSessionKey: string;
  projectId: string;
  agentId: string;
  conversationId: string;
  taskId: string | null;
  rootTaskId: string | null;
  depth: number;
  maxFanOut: number;
  scope: {
    allowDelegation: boolean;
    allowBrowser: boolean;
    allowMemoryWrite: boolean;
    maxDelegationDepth: number;
    maxFanOut: number;
  };
  enabledTools: string[];
}

export type GatewayToolHandler = (identity: GatewayIdentity, toolName: string, args: Record<string, unknown>) => Promise<{ text: string; isError?: boolean }>;

export class GatewayBridgeServer {
  private server: net.Server | null = null;
  private tokens = new Map<string, GatewayIdentity>();
  private sockets = new Set<net.Socket>();
  readonly socketPath: string;
  private handler: GatewayToolHandler | null = null;

  constructor(private runDir: string, socketFileName = `gateway-${process.pid}.sock`) {
    fs.mkdirSync(runDir, { recursive: true, mode: 0o700 });
    fs.chmodSync(runDir, 0o700);
    this.socketPath = path.join(runDir, socketFileName.slice(0, 60));
  }

  onToolCall(handler: GatewayToolHandler): void {
    this.handler = handler;
  }

  async start(): Promise<void> {
    if (this.server) return;
    try {
      if (fs.existsSync(this.socketPath)) fs.unlinkSync(this.socketPath);
    } catch {
      // ignore
    }
    this.server = net.createServer((sock) => this.handleSocket(sock));
    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(this.socketPath, () => resolve());
    });
    fs.chmodSync(this.socketPath, 0o600);
  }

  private handleSocket(sock: net.Socket): void {
    this.sockets.add(sock);
    sock.setEncoding('utf8');
    let buf = '';
    sock.on('data', (chunk: string) => {
      buf += chunk;
      if (buf.length > 8 * 1024 * 1024) {
        sock.destroy();
        return;
      }
      let idx: number;
      while ((idx = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 1);
        if (!line.trim()) continue;
        void this.processLine(sock, line);
      }
    });
    sock.on('close', () => this.sockets.delete(sock));
    sock.on('error', () => this.sockets.delete(sock));
  }

  private async processLine(sock: net.Socket, line: string): Promise<void> {
    let msg: { id?: string; token?: string; method?: string; name?: string; arguments?: Record<string, unknown> };
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    const respond = (payload: Record<string, unknown>) => {
      if (!sock.destroyed) sock.write(JSON.stringify({ id: msg.id ?? '', ...payload }) + '\n');
    };
    const identity = msg.token ? this.tokens.get(msg.token) : undefined;
    if (!identity) {
      respond({ ok: false, error: 'Unauthorized session token' });
      return;
    }
    if (msg.method === 'heartbeat') {
      respond({ ok: true, result: { ok: true } });
      return;
    }
    if (msg.method !== 'callTool' || !msg.name) {
      respond({ ok: false, error: 'Unsupported method' });
      return;
    }
    if (!identity.enabledTools.includes(msg.name)) {
      respond({ ok: true, result: { text: `Tool '${msg.name}' is not enabled in this session scope.`, isError: true } });
      return;
    }
    if (!this.handler) {
      respond({ ok: false, error: 'Gateway handler not ready' });
      return;
    }
    try {
      const result = await this.handler(identity, msg.name, msg.arguments ?? {});
      respond({ ok: true, result });
    } catch (err) {
      const e = err as { code?: string; message?: string };
      respond({ ok: true, result: { text: `${e.code ? `[${e.code}] ` : ''}${e.message ?? String(err)}`, isError: true } });
    }
  }

  registerSession(identity: Omit<GatewayIdentity, 'token'>): { token: string; revoke: () => void } {
    const token = crypto.randomBytes(24).toString('hex');
    this.tokens.set(token, { ...identity, token });
    return {
      token,
      revoke: () => {
        this.tokens.delete(token);
      },
    };
  }

  activeTokenCount(): number {
    return this.tokens.size;
  }

  async close(): Promise<void> {
    this.tokens.clear();
    for (const s of this.sockets) s.destroy();
    this.sockets.clear();
    if (this.server) {
      await new Promise<void>((resolve) => this.server!.close(() => resolve()));
      this.server = null;
    }
    try {
      if (fs.existsSync(this.socketPath)) fs.unlinkSync(this.socketPath);
    } catch {
      // ignore
    }
  }
}
