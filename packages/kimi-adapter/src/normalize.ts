import type { InitializeResponse, McpServer, SessionUpdate } from '@agentclientprotocol/sdk';
import type { McpServerDef, ProviderCapabilitiesSummary, SessionConfigOption } from '@kimi-bot/protocol';

const SENSITIVE_KEY = /(token|secret|password|authorization|api[_-]?key|cookie|credential|private[_-]?key)/i;

export function redactValue(value: unknown, depth = 0): unknown {
  if (depth > 8) return '[max-depth]';
  if (typeof value === 'string') {
    return value.length > 1200 ? `${value.slice(0, 1200)}…[${value.length - 1200} more chars]` : value;
  }
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => redactValue(v, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY.test(k)) out[k] = '[REDACTED]';
      else out[k] = redactValue(v, depth + 1);
    }
    return out;
  }
  return value;
}

export function safeJson(value: unknown, maxChars = 4000): string {
  try {
    const s = JSON.stringify(redactValue(value));
    return s.length > maxChars ? `${s.slice(0, maxChars)}…` : s;
  } catch {
    return String(value).slice(0, maxChars);
  }
}

export function contentText(content: unknown): string {
  if (!content) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(contentText).filter(Boolean).join('\n');
  if (typeof content === 'object') {
    const c = content as Record<string, unknown>;
    if (c.type === 'content' && c.content) return contentText(c.content);
    if (typeof c.text === 'string') return c.text;
    if (c.type === 'diff' || typeof c.path === 'string') {
      const path = typeof c.path === 'string' ? c.path : '';
      if (typeof c.newText === 'string') {
        return `[diff ${path}]\n${c.newText.slice(0, 4000)}`;
      }
      return `[file ${path}]`;
    }
    if (c.type === 'terminal') return `[terminal ${String(c.terminalId ?? '')}]`;
  }
  return '';
}

export function mapConfigOptions(raw: unknown): SessionConfigOption[] {
  if (!Array.isArray(raw)) return [];
  const out: SessionConfigOption[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const o = item as Record<string, unknown>;
    if (typeof o.id !== 'string') continue;
    out.push({
      type: typeof o.type === 'string' ? o.type : 'select',
      id: o.id,
      name: typeof o.name === 'string' ? o.name : o.id,
      category: typeof o.category === 'string' ? o.category : undefined,
      currentValue: typeof o.currentValue === 'string' || typeof o.currentValue === 'boolean' ? o.currentValue : undefined,
      options: Array.isArray(o.options)
        ? (o.options as Array<Record<string, unknown>>).map((opt) => {
            if (opt && Array.isArray(opt.options)) {
              return {
                group: String(opt.group ?? opt.name ?? ''),
                name: String(opt.name ?? opt.group ?? ''),
                options: (opt.options as Array<Record<string, unknown>>).map((sub) => ({
                  value: String(sub.value ?? ''),
                  name: String(sub.name ?? sub.value ?? ''),
                  description: sub.description ? String(sub.description) : undefined,
                })),
              };
            }
            return {
              value: String(opt?.value ?? ''),
              name: String(opt?.name ?? opt?.value ?? ''),
              description: opt?.description ? String(opt.description) : undefined,
            };
          })
        : undefined,
    });
  }
  return out;
}

export function optionValues(option: SessionConfigOption | undefined): string[] {
  if (!option?.options) return [];
  const vals: string[] = [];
  for (const o of option.options) {
    if ('options' in o && Array.isArray(o.options)) vals.push(...o.options.map((s) => s.value));
    else if ('value' in o) vals.push(o.value);
  }
  return vals;
}

export function summarizeCapabilities(init: InitializeResponse): ProviderCapabilitiesSummary {
  const caps = init.agentCapabilities as Record<string, unknown> | undefined;
  const sc = (caps?.sessionCapabilities ?? {}) as Record<string, unknown>;
  const pc = (caps?.promptCapabilities ?? {}) as Record<string, unknown>;
  const mc = (caps?.mcpCapabilities ?? {}) as Record<string, unknown>;
  const meta = (init as Record<string, unknown>)._meta as Record<string, unknown> | undefined;
  const steeringMeta = meta?.steering as Record<string, unknown> | undefined;
  return {
    loadSession: caps?.loadSession === true,
    resumeSession: Boolean(sc.resume && typeof sc.resume === 'object'),
    closeSession: Boolean(sc.close && typeof sc.close === 'object'),
    listSessions: Boolean(sc.list && typeof sc.list === 'object'),
    forkSession: Boolean(sc.fork && typeof sc.fork === 'object'),
    additionalDirectories: Boolean(sc.additionalDirectories && typeof sc.additionalDirectories === 'object'),
    deleteSession: Boolean(sc.delete && typeof sc.delete === 'object'),
    imagePrompt: pc.image === true,
    audioPrompt: pc.audio === true,
    embeddedContext: pc.embeddedContext === true,
    mcpHttp: mc.http === true,
    mcpSse: mc.sse === true,
    mcpStdio: true,
    steering: steeringMeta?.supported === true || (init as Record<string, unknown>).steeringSupported === true,
    notices: true,
    elicitationForm: true,
  };
}

export function classifyOperation(toolKind: string | null, title: string, rawInput: unknown): { actionClass: string; risk: 'low' | 'medium' | 'high' } {
  const input = (rawInput && typeof rawInput === 'object' ? rawInput : {}) as Record<string, unknown>;
  const cmd = typeof input.command === 'string' ? input.command : '';
  const hay = `${toolKind ?? ''} ${title} ${cmd}`.toLowerCase();
  if (/\bgit\s+(push|merge|rebase|reset\s+--hard)\b/.test(hay)) return { actionClass: 'git_disruptive', risk: 'high' };
  if (/\brm\s+(-[a-z]*f|-r|--recursive)|\bsudo\b|\bdd\s+if=|\bmkfs\b|shutdown|reboot/.test(hay)) return { actionClass: 'destructive_shell', risk: 'high' };
  if (toolKind === 'execute' || toolKind === 'bash' || /\bbash\b|\bterminal\b|\bcommand\b/.test(hay)) return { actionClass: 'shell_execute', risk: 'medium' };
  if (toolKind === 'edit' || toolKind === 'delete' || toolKind === 'move' || /\bedit\b|\bwrite\b|apply_patch/.test(hay)) return { actionClass: 'file_write', risk: 'medium' };
  if (toolKind === 'fetch' || toolKind === 'web' || /\bfetch\b|websearch|http/.test(hay)) return { actionClass: 'network_read', risk: 'low' };
  if (toolKind === 'read' || toolKind === 'search' || toolKind === 'think') return { actionClass: 'read_only', risk: 'low' };
  if (toolKind === 'other' && hay.includes('kb_')) return { actionClass: 'orchestration_tool', risk: 'low' };
  return { actionClass: 'tool_other', risk: 'low' };
}

export function mcpDefsToAcp(defs: McpServerDef[]): McpServer[] {
  const out: McpServer[] = [];
  for (const d of defs) {
    if (!d.enabled || !d.trusted) continue;
    if (d.transport.type === 'stdio') {
      out.push({
        name: d.name,
        command: d.transport.command,
        args: d.transport.args,
        env: Object.entries(d.transport.env).map(([name, value]) => ({ name, value })),
      });
    } else {
      out.push({
        type: 'http',
        name: d.name,
        url: d.transport.url,
        headers: Object.entries(d.transport.headers).map(([name, value]) => ({ name, value })),
      });
    }
  }
  return out;
}

export function updateKind(update: SessionUpdate): string {
  return (update as unknown as Record<string, unknown>).sessionUpdate as string;
}
