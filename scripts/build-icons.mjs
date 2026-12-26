import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

function sips(args) {
  execFileSync('sips', args, { stdio: ['ignore', 'ignore', 'pipe'] });
}

function makeIconset(masterPng, outIcns) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kimia-iconset-'));
  try {
    const iconset = path.join(tmp, 'icon.iconset');
    fs.mkdirSync(iconset, { recursive: true });
    const sizes = [
      [16, 'icon_16x16.png'],
      [32, 'icon_16x16@2x.png'],
      [32, 'icon_32x32.png'],
      [64, 'icon_32x32@2x.png'],
      [128, 'icon_128x128.png'],
      [256, 'icon_128x128@2x.png'],
      [256, 'icon_256x256.png'],
      [512, 'icon_256x256@2x.png'],
      [512, 'icon_512x512.png'],
      [1024, 'icon_512x512@2x.png'],
    ];
    for (const [px, name] of sizes) {
      sips(['-s', 'format', 'png', '-z', String(px), String(px), masterPng, '--out', path.join(iconset, name)]);
    }
    fs.mkdirSync(path.dirname(outIcns), { recursive: true });
    execFileSync('iconutil', ['-c', 'icns', iconset, '-o', outIcns], { stdio: 'inherit' });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const sources = {
  dark: path.join(root, 'assets/brand/kimia-icon-dark.png'),
  light: path.join(root, 'assets/brand/kimia-icon-light.png'),
};
for (const [kind, src] of Object.entries(sources)) {
  if (!fs.existsSync(src)) throw new Error(`Missing approved master icon: ${src}`);
  const masterOut = path.join(root, `resources/icons/icon-${kind}.png`);
  sips(['-s', 'format', 'png', '-z', '1024', '1024', src, '--out', masterOut]);
  makeIconset(masterOut, path.join(root, `resources/icons/icon-${kind}.icns`));
  sips(['-s', 'format', 'png', '-z', '256', '256', masterOut, '--out', path.join(root, `apps/desktop/public/icons/icon-${kind}.png`)]);
}

fs.copyFileSync(path.join(root, 'resources/icons/icon-dark.png'), path.join(root, 'resources/icon.png'));
fs.copyFileSync(path.join(root, 'resources/icons/icon-dark.icns'), path.join(root, 'resources/icon.icns'));
console.log('Built Kimia icons (Dark default ICNS, Dark/Light ICNS + 1024/256 PNGs) from assets/brand masters.');
