#!/usr/bin/env node
// TEST-ONLY minimal stdio MCP server exposing a deterministic harmless addition tool.
import fs from 'node:fs';

const logFile = process.env.FIXTURE_MCP_LOG;
if (logFile) fs.appendFileSync(logFile, 'server-started\n');

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => {
  buf += c;
  let i;
  while ((i = buf.indexOf('\n')) !== -1) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    if (msg.id === undefined) continue;
    const send = (result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\n');
    switch (msg.method) {
      case 'initialize':
        send({
          protocolVersion: msg.params?.protocolVersion ?? '2025-03-26',
          capabilities: { tools: {} },
          serverInfo: { name: 'fixture-math-mcp', version: '1.0.0' },
        });
        break;
      case 'ping':
        send({});
        break;
      case 'tools/list':
        send({
          tools: [
            {
              name: 'fixture_add',
              description: 'Add two numbers a and b and return their sum.',
              inputSchema: { type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' } }, required: ['a', 'b'] },
            },
            {
              name: 'fixture_echo',
              description: 'Echo input text back verbatim.',
              inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
            },
          ],
        });
        break;
      case 'tools/call': {
        const name = msg.params?.name;
        const a = msg.params?.arguments ?? {};
        if (logFile) fs.appendFileSync(logFile, JSON.stringify({ call: name, args: a }) + '\n');
        if (name === 'fixture_add') {
          const sum = Number(a.a) + Number(a.b);
          send({ content: [{ type: 'text', text: String(sum) }], structuredContent: { sum } });
        } else if (name === 'fixture_echo') {
          send({ content: [{ type: 'text', text: String(a.text ?? '') }] });
        } else {
          process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: 'Unknown tool' } }) + '\n');
        }
        break;
      }
      default:
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } }) + '\n');
    }
  }
});
process.stdin.on('end', () => process.exit(0));
