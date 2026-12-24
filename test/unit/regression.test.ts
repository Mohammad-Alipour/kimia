import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { inspectGitRepo } from '@kimi-bot/tools';
import { parseFrontmatter } from '@kimi-bot/tools';
import { GatewayBridgeServer } from '@kimi-bot/core';

describe('Regression and negative security checks', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });
  const tmp = () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-reg-'));
    dirs.push(d);
    return d;
  };

  it('inspectGitRepo succeeds on a fresh git init with zero commits (unborn HEAD)', async () => {
    const dir = tmp();
    execFileSync('git', ['init', '-b', 'main'], { cwd: dir });
    const info = await inspectGitRepo(dir);
    expect(info.isGit).toBe(true);
    expect(info.branch).toBe('main');
    expect(info.baseCommit).toBeNull();
  });

  it('frontmatter parser folds YAML >- block scalars and literal | blocks', () => {
    const text = '---\nname: skill-x\ndescription: >-\n  Design beautiful, accessible web apps\n  with strong typography.\n---\nBody';
    const { frontmatter } = parseFrontmatter(text);
    expect(frontmatter.description).toBe('Design beautiful, accessible web apps with strong typography.');
  });

  it('GatewayBridgeServer rejects missing/wrong tokens and tools outside enabledTools', async () => {
    const dir = tmp();
    const srv = new GatewayBridgeServer(dir, 'sec-test.sock');
    await srv.start();
    srv.onToolCall(async (_id, tool) => ({ text: `ok:${tool}` }));
    const reg = srv.registerSession({
      engineSessionKey: 'k',
      projectId: 'p',
      agentId: 'a',
      conversationId: 'c',
      taskId: null,
      rootTaskId: null,
      depth: 0,
      maxFanOut: 2,
      scope: { allowDelegation: false, allowBrowser: false, allowMemoryWrite: true, maxDelegationDepth: 1, maxFanOut: 2 },
      enabledTools: ['propose_memory'],
    });

    const send = (msg: Record<string, unknown>) =>
      new Promise<any>((resolve, reject) => {
        const s = net.createConnection(srv.socketPath);
        let buf = '';
        s.setEncoding('utf8');
        s.on('connect', () => s.write(JSON.stringify(msg) + '\n'));
        s.on('data', (d) => {
          buf += d;
          const i = buf.indexOf('\n');
          if (i !== -1) {
            s.destroy();
            resolve(JSON.parse(buf.slice(0, i)));
          }
        });
        s.on('error', reject);
      });

    try {
      const badToken = await send({ id: '1', token: 'forged-token', method: 'callTool', name: 'propose_memory', arguments: {} });
      expect(badToken.ok).toBe(false);

      const disabledTool = await send({ id: '2', token: reg.token, method: 'callTool', name: 'delegate_task', arguments: { agentId: 'x', brief: 'y' } });
      expect(disabledTool.ok).toBe(true);
      expect(disabledTool.result.isError).toBe(true);

      const socketStat = fs.statSync(srv.socketPath);
      expect(socketStat.mode & 0o077).toBe(0); // owner-only 0600 socket
    } finally {
      await srv.close();
    }
  });
});
