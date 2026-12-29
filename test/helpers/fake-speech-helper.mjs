#!/usr/bin/env node
import readline from 'node:readline';

const args = process.argv.slice(2);
if (args[0] === 'status') {
  process.stdout.write(JSON.stringify({
    event: 'status', localeSupported: true, available: true, onDeviceSupported: false,
    speechAuth: 'authorized', micAuth: 'authorized', locale: args[1] || 'en-US',
  }) + '\n');
  process.exit(0);
}

const continuous = args.includes('1') && args.includes('--continuous');
let stopped = false;
const timers = [];

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  let cmd = line.trim();
  try { cmd = JSON.parse(line).cmd || cmd; } catch { /* plain text */ }
  if (cmd === 'stop') {
    stopped = true;
    timers.forEach(clearTimeout);
    process.stdout.write(JSON.stringify({ event: 'stopping' }) + '\n');
    setTimeout(() => {
      process.stdout.write(JSON.stringify({ event: 'done', text: 'Voice draft hello world final' }) + '\n');
      process.exit(0);
    }, 40);
  } else if (cmd === 'cancel') {
    stopped = true;
    timers.forEach(clearTimeout);
    process.stdout.write(JSON.stringify({ event: 'cancelled' }) + '\n');
    process.exit(0);
  }
});
process.stdin.on('end', () => { if (!stopped) { process.stdout.write(JSON.stringify({ event: 'cancelled' }) + '\n'); process.exit(0); } });

timers.push(setTimeout(() => { if (!stopped) process.stdout.write(JSON.stringify({ event: 'ready', continuous, locale: 'en-US', onDevice: false }) + '\n'); }, 40));
timers.push(setTimeout(() => { if (!stopped) process.stdout.write(JSON.stringify({ event: 'level', level: 0.62 }) + '\n'); }, 80));
timers.push(setTimeout(() => { if (!stopped) process.stdout.write(JSON.stringify({ event: 'partial', text: 'Voice draft hello' }) + '\n'); }, 110));
timers.push(setTimeout(() => { if (!stopped) process.stdout.write(JSON.stringify({ event: 'partial', text: 'Voice draft hello world' }) + '\n'); }, 180));
