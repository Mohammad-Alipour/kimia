import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { Orchestrator } from '../../packages/core/src/orchestrator.js';
import { streamOpenAiChat } from '../../packages/core/src/providers/api-clients.js';
import { usdStringToNusd } from '../../packages/core/src/insights/pricing.js';
import type { PricingRule } from '@kimi-bot/protocol';

const tmpDirs: string[] = [];
const servers: http.Server[] = [];

afterEach(async () => {
  for (const s of servers.splice(0)) await new Promise((r) => s.close(r));
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function tmpDir(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-bench-guard-'));
  tmpDirs.push(d);
  return d;
}

describe('Phase 04 — Orchestrator benchmark wiring with real stored connections', () => {
  it('rejects mismatched provider, missing connection, unsupported transport and malformed budget before any run row or request', async () => {
    const orch = new Orchestrator({
      appDataDir: tmpDir(),
      appVersion: '0.7.0-test',
      gatewayScriptPath: path.join(tmpDir(), 'gateway.mjs'),
      ptyHelperPath: path.resolve(process.cwd(), 'resources/native/kb-pty'),
      cuHelperPath: path.resolve(process.cwd(), 'resources/native/kb-cu-helper'),
      secretCipher: {
        kind: 't', isAvailable: () => true,
        encrypt: (s: string) => 't:' + Buffer.from(s).toString('base64'),
        decrypt: (s: string) => Buffer.from(s.slice(2), 'base64').toString('utf8'),
      },
    });
    await orch.init({ autoProbeEngine: false, startRoutines: false });
    try {
      const openaiConn = await orch.providers.createConnection({
        providerId: 'openai',
        methodOptionId: 'openai-api-key',
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'test-fake-key',
        defaultModel: 'gpt-test',
      });
      const fakeCli = path.join(tmpDir(), 'fake-acp-agent.mjs');
      fs.writeFileSync(fakeCli, '#!/usr/bin/env node\nprocess.exit(0);\n');
      fs.chmodSync(fakeCli, 0o755);
      const cliConn = await orch.providers.createConnection({ providerId: 'google', methodOptionId: 'google-gemini-cli-acp', binaryPath: fakeCli });
      const storedCli = orch.providers.getStoredInternal(cliConn.id);
      expect(storedCli && storedCli.transportKind !== 'api' && storedCli.transportKind !== 'local').toBe(true);

      const runCount = () => orch.insights.listBenchmarkRuns().length;
      const beforeRows = runCount();
      let spyCalls = 0;
      const spy = async () => { spyCalls++; return { text: '11', usage: null, durationMs: 5 }; };

      await expect(orch.insights.createAndRunBenchmark({
        targets: [{ connectionId: openaiConn.id, providerId: 'anthropic', modelId: 'gpt-test' }],
        categories: ['mathematics'],
        trials: 1,
        maxBudgetNusd: '1000000000',
        maxRequests: 5,
        maxTotalTokens: 10000,
        timeoutMs: 10000,
        concurrency: 1,
        temperature: 0,
        reasoningEffort: null,
        judgeConnectionId: null,
        judgeModelId: null,
        confirmedCost: true,
      }, spy)).rejects.toThrow(/does not match/i);

      await expect(orch.insights.createAndRunBenchmark({
        targets: [{ connectionId: cliConn.id, providerId: cliConn.providerId, modelId: storedCli!.defaultModel || 'gemini-test' }],
        categories: ['mathematics'],
        trials: 1,
        maxBudgetNusd: null,
        maxRequests: 5,
        maxTotalTokens: 10000,
        timeoutMs: 10000,
        concurrency: 1,
        temperature: 0,
        reasoningEffort: null,
        judgeConnectionId: null,
        judgeModelId: null,
        confirmedCost: true,
      }, spy)).rejects.toThrow(/transport|not available/i);

      await expect(orch.insights.createAndRunBenchmark({
        targets: [{ connectionId: openaiConn.id, providerId: 'openai', modelId: 'gpt-test' }],
        categories: ['mathematics'],
        trials: 1,
        maxBudgetNusd: '0',
        maxRequests: 5,
        maxTotalTokens: 10000,
        timeoutMs: 10000,
        concurrency: 1,
        temperature: 0,
        reasoningEffort: null,
        judgeConnectionId: null,
        judgeModelId: null,
        confirmedCost: true,
      }, spy)).rejects.toThrow(/maxBudgetNusd/i);

      expect(runCount()).toBe(beforeRows);
      expect(spyCalls).toBe(0);
    } finally {
      await orch.close();
    }
  });

  it('stops before first HTTP request when token/budget reserve does not fit and dispatches bounded OpenAI requests over loopback when it fits', async () => {
    const orch = new Orchestrator({
      appDataDir: tmpDir(),
      appVersion: '0.7.0-test',
      gatewayScriptPath: path.join(tmpDir(), 'gateway.mjs'),
      ptyHelperPath: path.resolve(process.cwd(), 'resources/native/kb-pty'),
      cuHelperPath: path.resolve(process.cwd(), 'resources/native/kb-cu-helper'),
      secretCipher: {
        kind: 't', isAvailable: () => true,
        encrypt: (s: string) => 't:' + Buffer.from(s).toString('base64'),
        decrypt: (s: string) => Buffer.from(s.slice(2), 'base64').toString('utf8'),
      },
    });
    await orch.init({ autoProbeEngine: false, startRoutines: false });

    let httpHits = 0;
    const seenMaxTokens: unknown[] = [];
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += String(c); });
      req.on('end', () => {
        if (!req.url?.includes('/chat/completions')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ data: [{ id: 'gpt-test' }] }));
          return;
        }
        httpHits++;
        seenMaxTokens.push((JSON.parse(body || '{}') as { max_tokens?: number }).max_tokens);
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end('data: {"choices":[{"delta":{"content":"11"}}],"usage":{"prompt_tokens":60,"completion_tokens":2}}\n\ndata: [DONE]\n\n');
      });
    });
    servers.push(server);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;

    try {
      const openaiConn = await orch.providers.createConnection({
        providerId: 'openai',
        methodOptionId: 'openai-api-key',
        baseUrl,
        apiKey: 'loopback-key',
        defaultModel: 'gpt-test',
      });
      const rule: PricingRule = {
        id: 'openai:gpt-test:bench', version: 'bench-v1', providerId: 'openai', modelId: 'gpt-test', modelVersion: null,
        billingModel: 'pay_as_you_go', currency: 'USD', inputNusdPer1M: usdStringToNusd('1')!, outputNusdPer1M: usdStringToNusd('4')!,
        cachedInputNusdPer1M: null, cacheWriteNusdPer1M: null, reasoningNusdPer1M: null,
        contextThresholdTokens: null, longContextInputNusdPer1M: null, longContextOutputNusdPer1M: null,
        isFreeTier: false, effectiveFrom: '2026-01-01T00:00:00.000Z', source: 'test', sourceUrl: null, lastVerified: '2027-01-01T00:00:00.000Z',
      };
      orch.insights.upsertPricingRule(rule);

      const execute = async (target: { modelId: string }, prompt: string, signal: AbortSignal, maxOutputTokens?: number) => {
        const sr = await streamOpenAiChat({
          baseUrl, apiKey: 'loopback-key', model: target.modelId, maxTokens: maxOutputTokens,
          messages: [{ role: 'user', content: prompt }], signal, onText: () => {},
        });
        return { text: sr.text, usage: sr.usage ?? null, durationMs: 10 };
      };

      const baseCfg = {
        targets: [{ connectionId: openaiConn.id, providerId: 'openai', modelId: 'gpt-test' }],
        categories: ['mathematics'] as Array<'mathematics'>, trials: 1, maxRequests: 5, concurrency: 1,
        temperature: 0, reasoningEffort: null, judgeConnectionId: null, judgeModelId: null, confirmedCost: true,
      };
      const blocked = await orch.insights.createAndRunBenchmark({ ...baseCfg, maxBudgetNusd: '379999', maxTotalTokens: 10000, timeoutMs: 10000 }, execute);
      expect(blocked.status).toBe('budget_stopped');
      expect(httpHits).toBe(0);

      const okRun = await orch.insights.createAndRunBenchmark({ ...baseCfg, maxBudgetNusd: '380000', maxTotalTokens: 140, timeoutMs: 10000 }, execute);
      expect(okRun.status).toBe('completed');
      expect(okRun.passedCases).toBe(1);
      expect(httpHits).toBe(1);
      expect(seenMaxTokens).toEqual([80]); // math-01 estimatedMaxOutputTokens forwarded to API max_tokens
    } finally {
      await orch.close();
    }
  });
});
