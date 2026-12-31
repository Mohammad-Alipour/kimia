import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { scanLocalAiTools, defaultCliSearchDirs } from '../../packages/core/src/providers/discovery.js';

let tmpRoot = '';
let appsDir = '';
let binDir = '';
let localServer: http.Server;
let localUrl = '';

function writePlist(appName: string, bundleId: string, version: string) {
  const contents = path.join(appsDir, `${appName}.app`, 'Contents');
  fs.mkdirSync(contents, { recursive: true });
  fs.writeFileSync(path.join(contents, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>${bundleId}</string>
<key>CFBundleShortVersionString</key><string>${version}</string>
</dict></plist>`, 'utf8');
}

function writeFakeCli(name: string, scriptBody: string) {
  const p = path.join(binDir, name);
  fs.writeFileSync(p, `#!/usr/bin/env node\n${scriptBody}\n`, { mode: 0o755 });
  fs.chmodSync(p, 0o755);
}

beforeAll(async () => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-prov-disc-'));
  appsDir = path.join(tmpRoot, 'Applications');
  binDir = path.join(tmpRoot, 'bin');
  fs.mkdirSync(appsDir, { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });

  writePlist('ChatGPT', 'com.openai.chat', '1.2026.1');
  writePlist('Claude', 'com.anthropic.claudefordesktop', '4.5.0');
  writePlist('Cursor', 'com.todesktop.230313mzl4w4u92', '2.1.0');
  writePlist('OpenCode', 'ai.opencode.desktop', '2.6.6');
  writePlist('Antigravity', 'com.google.antigravity', '2.43.1');
  writePlist('Ollama', 'com.electron.ollama', '0.15.0');
  // Non-AI app should not be reported
  writePlist('Calculator', 'com.apple.calculator', '10.0');

  const bundledDir = path.join(appsDir, 'OpenCode.app', 'Contents', 'Resources');
  fs.mkdirSync(bundledDir, { recursive: true });
  fs.writeFileSync(path.join(bundledDir, 'opencode-cli'), '#!/bin/sh\necho "opencode v9.9.9-fixture"\n', { mode: 0o755 });
  fs.chmodSync(path.join(bundledDir, 'opencode-cli'), 0o755);

  writeFakeCli('codex', `const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('codex-cli 0.999.0'); process.exit(0); }
if (args[0] === 'login' && args[1] === 'status') { console.log('Logged in using ChatGPT'); process.exit(0); }
console.log('unknown');`);
  writeFakeCli('claude', `const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('2.99.0 (Claude Code)'); process.exit(0); }
if (args[0] === 'auth' && args[1] === 'status') { console.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: 'personal@private-domain.invalid' })); process.exit(0); }
console.log('{}');`);
  writeFakeCli('cursor-agent', `const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('2026.99.0-fixture'); process.exit(0); }
if (args[0] === 'status') { console.log('Logged in as someone@example.com'); process.exit(0); }
console.log('ok');`);

  localServer = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (req.url === '/api/version') { res.end(JSON.stringify({ version: '0.99.0-localtest' })); return; }
    if (req.url === '/api/tags') { res.end(JSON.stringify({ models: [{ name: 'local-model-a' }, { name: 'local-model-b' }] })); return; }
    res.end(JSON.stringify({ data: [{ id: 'lms-model-1' }] }));
  });
  await new Promise<void>((r) => localServer.listen(0, '127.0.0.1', () => r()));
  localUrl = `http://127.0.0.1:${(localServer.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((r) => localServer.close(() => r()));
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

describe('Non-invasive macOS AI Discovery', () => {
  it('detects desktop apps by bundle metadata, real executable CLIs with versions/auth status (no email leakage) and local servers', async () => {
    const tools = await scanLocalAiTools({
      appDirectories: [appsDir],
      cliSearchDirs: [binDir],
      skipBundleIds: ['com.google.antigravity'],
      skipAppNames: ['Antigravity'],
      skipCliNames: ['agy'],
      ollamaProbeUrl: localUrl,
      lmStudioProbeUrl: `${localUrl}/v1`,
      probeLocalServers: true,
      checkCliAuth: true,
    });

    expect(tools.some((t) => (t.shortLabel || '').includes('Antigravity'))).toBe(false);
    expect(tools.some((t) => t.name === 'Calculator')).toBe(false);

    const chatgpt = tools.find((t) => t.kind === 'desktop' && t.name === 'ChatGPT');
    expect(chatgpt?.bundleId).toBe('com.openai.chat');
    expect(chatgpt?.version).toBe('1.2026.1');
    expect(chatgpt?.status).toBe('detected');

    const codex = tools.find((t) => t.kind === 'cli' && t.path?.endsWith('/codex'));
    expect(codex?.version).toContain('0.999.0');
    expect(codex?.status).toBe('connected');
    expect(codex?.detail).toContain('ChatGPT');

    const claude = tools.find((t) => t.kind === 'cli' && t.path?.endsWith('/claude'));
    expect(claude?.status).toBe('connected');
    expect(JSON.stringify(claude)).not.toContain('private-domain.invalid');
    expect(JSON.stringify(claude)).not.toContain('personal@');

    const cursor = tools.find((t) => t.kind === 'cli' && t.path?.endsWith('/cursor-agent'));
    expect(JSON.stringify(cursor)).not.toContain('someone@example.com');
    expect(cursor?.status).toBe('not_connected');

    const bundledOpenCode = tools.find((t) => t.kind === 'cli' && t.path?.endsWith('Resources/opencode-cli'));
    expect(bundledOpenCode?.version).toContain('9.9.9');
    expect(bundledOpenCode?.suggestedMethods).toContain('acp');

    const localOllama = tools.find((t) => t.kind === 'local-server' && t.providerId === 'ollama');
    expect(localOllama?.status).toBe('ready');
    expect(localOllama?.running).toBe(true);
    expect(localOllama?.detail).toContain('2 model(s) installed');
    expect(localOllama?.version).toBe('0.99.0-localtest');
  });

  it('reports auth_required truthfully for CLIs whose official status command says not logged in', async () => {
    writeFakeCli('codex', `if (process.argv.includes('--version')) { console.log('codex-cli 0.999.0'); process.exit(0); } console.error('Not logged in'); process.exit(1);`);
    const tools = await scanLocalAiTools({
      appDirectories: [],
      cliSearchDirs: [binDir],
      probeLocalServers: false,
      checkCliAuth: true,
    });
    const codex = tools.find((t) => t.kind === 'cli' && t.providerId === 'openai');
    expect(codex?.status).toBe('auth_required');
  });

  it('handles unreachable local servers gracefully without throwing or inventing availability', async () => {
    const tools = await scanLocalAiTools({
      appDirectories: [],
      cliSearchDirs: [],
      ollamaProbeUrl: 'http://127.0.0.1:1',
      lmStudioProbeUrl: 'http://127.0.0.1:2',
      probeLocalServers: true,
      checkCliAuth: false,
    });
    expect(tools.filter((t) => t.kind === 'local-server')).toEqual([]);
    expect(defaultCliSearchDirs().length).toBeGreaterThan(4);
  });
});
