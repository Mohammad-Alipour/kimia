#!/usr/bin/env node
import http from 'node:http';
import fs from 'node:fs';

const portIdx = process.argv.indexOf('--port');
const port = Number(portIdx !== -1 ? process.argv[portIdx + 1] : 0);
const storePath = process.env.KIMI_BOT_PLUGIN_TEST_STORE || '';
const token = `fixture-token-${Math.random().toString(36).slice(2, 12)}`;

let state = { market: [], installed: [] };
if (storePath && fs.existsSync(storePath)) {
  state = JSON.parse(fs.readFileSync(storePath, 'utf8'));
}

function save() {
  if (!storePath) return;
  const tmp = `${storePath}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, storePath);
}

function readBody(req) {
  return new Promise((resolve) => {
    let b = '';
    req.on('data', (c) => { b += c; if (b.length > 2_000_000) req.destroy(); });
    req.on('end', () => {
      try { resolve(b ? JSON.parse(b) : {}); } catch { resolve({}); }
    });
  });
}

function summaryOf(p) {
  const { skills = [], mcp_servers = [], diagnostics = [], ...rest } = p;
  return rest;
}

const server = http.createServer(async (req, res) => {
  const send = (status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  if (req.headers.authorization !== `Bearer ${token}`) {
    return send(401, { code: 40100, msg: 'unauthorized', data: null });
  }
  const u = new URL(req.url || '/', 'http://127.0.0.1');
  const path = u.pathname.replace(/^\/api\/v1/, '');
  const body = req.method === 'POST' ? await readBody(req) : {};

  if (req.method === 'GET' && path === '/plugins/marketplace') {
    const entries = state.market.map((m) => ({
      ...m,
      installed: (() => {
        const f = state.installed.find((p) => p.id === m.id);
        return f ? { enabled: f.enabled, version: f.version } : null;
      })(),
    }));
    return send(200, { code: 0, msg: 'success', data: { entries } });
  }

  if (req.method === 'GET' && path === '/plugins') {
    return send(200, { code: 0, msg: 'success', data: { plugins: state.installed.map(summaryOf) } });
  }

  if (req.method === 'POST' && path === '/plugins/preview') {
    const entry = state.market.find((m) => m.id === body.marketplace_id);
    if (!entry) return send(200, { code: 40401, msg: `Plugin ${body.marketplace_id} not found`, data: null });
    if (entry.sha256sum && body.expected_sha256 !== entry.sha256sum) {
      return send(200, { code: 40001, msg: 'SHA-256 digest mismatch or missing', data: null });
    }
    const seed = entry.details || { skills: [], mcp_servers: [], diagnostics: [] };
    return send(200, { code: 0, msg: 'success', data: { skills: seed.skills || [], mcp_servers: seed.mcp_servers || [] } });
  }

  if (req.method === 'POST' && path === '/plugins') {
    if (String(body.source || '').includes('fail-install')) {
      return send(200, { code: 41010, msg: 'Failed to download plugin source: network unreachable', data: null });
    }
    const srcId = body.marketplace_id
      ? body.marketplace_id
      : 'custom-' + String(body.source || '').split('/').filter(Boolean).pop().replace(/\.git$/, '').replace(/[^A-Za-z0-9_-]/g, '-');
    const entry = state.market.find((m) => m.id === srcId);
    const detailSeed = entry?.details || body.details || { skills: [{ name: 'custom-skill', description: 'Skill from custom plugin' }], mcp_servers: [], diagnostics: [] };
    const item = {
      id: srcId,
      display_name: entry?.display_name || detailSeed.display_name || srcId,
      short_description: entry?.short_description || 'Custom installed plugin',
      description: entry?.description || 'Custom installed plugin',
      long_description: entry?.long_description || entry?.description || '',
      version: entry?.version || '0.1.0',
      enabled: true,
      state: 'ok',
      skill_count: (detailSeed.skills || []).length,
      mcp_server_count: (detailSeed.mcp_servers || []).length,
      enabled_mcp_server_count: (detailSeed.mcp_servers || []).filter((s) => s.enabled !== false).length,
      hook_count: detailSeed.hook_count ?? 0,
      command_count: detailSeed.command_count ?? 0,
      has_errors: false,
      source: body.marketplace_id ? 'zip-url' : 'local-path',
      origin: 'marketplace',
      catalog_id: body.marketplace_id || null,
      installed_at: new Date().toISOString(),
      original_source: entry?.source || body.source || null,
      root: detailSeed.root || null,
      updated_at: new Date().toISOString(),
      skills: detailSeed.skills || [],
      mcp_servers: detailSeed.mcp_servers || [],
      diagnostics: detailSeed.diagnostics || [],
    };
    state.installed = state.installed.filter((p) => p.id !== item.id);
    state.installed.push(item);
    save();
    return send(200, { code: 0, msg: 'success', data: summaryOf(item) });
  }

  const actionMatch = path.match(/^\/plugins\/([^:]+):(enable|disable|remove)$/);
  if (req.method === 'POST' && actionMatch) {
    const id = decodeURIComponent(actionMatch[1]);
    const action = actionMatch[2];
    const idx = state.installed.findIndex((p) => p.id === id);
    if (idx === -1) return send(200, { code: 40402, msg: `Plugin '${id}' not installed`, data: null });
    if (action === 'remove') state.installed.splice(idx, 1);
    else state.installed[idx].enabled = action === 'enable';
    save();
    return send(200, { code: 0, msg: 'success', data: { ok: true } });
  }

  if (req.method === 'GET' && path.startsWith('/plugins/')) {
    const id = decodeURIComponent(path.slice('/plugins/'.length).split('?')[0]);
    const item = state.installed.find((p) => p.id === id);
    if (!item) return send(200, { code: 40402, msg: `Plugin '${id}' not installed`, data: null });
    return send(200, { code: 0, msg: 'success', data: item });
  }

  return send(404, { code: 40400, msg: 'not found', data: null });
});

server.listen(port, '127.0.0.1', () => {
  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  process.stdout.write(JSON.stringify({ origin: `http://127.0.0.1:${actualPort}`, token }) + '\n');
});

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => { try { server.closeAllConnections?.(); } catch {} server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 300); });
}
