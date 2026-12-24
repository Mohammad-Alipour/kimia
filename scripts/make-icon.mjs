import zlib from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const resDir = path.join(root, 'resources');
fs.mkdirSync(resDir, { recursive: true });

const CRC_TABLE = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])));
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(rgba, width, height) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

function hexRgb(hex) {
  return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
}

function blend(dst, src, a) {
  dst[0] = dst[0] * (1 - a) + src[0] * a;
  dst[1] = dst[1] * (1 - a) + src[1] * a;
  dst[2] = dst[2] * (1 - a) + src[2] * a;
}

function renderIcon(size, mode = 'full') {
  const rgba = Buffer.alloc(size * size * 4);
  const S = size;
  const bg1 = hexRgb('#13242b');
  const bg2 = hexRgb('#1d3b42');
  const teal = hexRgb('#4ec5b1');
  const tealDeep = hexRgb('#2d9a8e');
  const violet = hexRgb('#8582e8');
  const ivory = hexRgb('#f4efe5');

  // Shapes in normalized 1024 coordinate space
  const shapes = [
    { cx: 482, cy: 496, r: 228, startDeg: -135, endDeg: -25, width: 62, color: ivory },
    { cx: 528, cy: 520, r: 300, startDeg: 12, endDeg: 125, width: 62, color: teal },
    { cx: 504, cy: 486, r: 372, startDeg: 158, endDeg: 258, width: 62, color: violet },
  ];
  const dot = { x: 512, y: 512, r: 74 };

  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      // 2x2 supersampling
      const acc = [0, 0, 0, 0];
      for (const [ox, oy] of [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]) {
        const px = ((x + ox) / S) * 1024;
        const py = ((y + oy) / S) * 1024;
        let out = [0, 0, 0];
        let alpha = 1;

        if (mode === 'full') {
          // macOS-like squircle superellipse
          const nx = (px - 512) / 452;
          const ny = (py - 512) / 452;
          const sd = Math.pow(Math.pow(Math.abs(nx), 4.6) + Math.pow(Math.abs(ny), 4.6), 1 / 4.6) - 1;
          const edge = Math.max(-0.004, Math.min(0.004, sd)) / 0.004;
          alpha = 1 - Math.max(0, Math.min(1, (sd + 0.003) / 0.006));
          out = [bg1[0] + (bg2[0] - bg1[0]) * (py / 1024), bg1[1] + (bg2[1] - bg1[1]) * (py / 1024), bg1[2] + (bg2[2] - bg1[2]) * (py / 1024)];
          void edge;
        }

        for (const s of shapes) {
          const dx = px - s.cx;
          const dy = py - s.cy;
          const dist = Math.hypot(dx, dy);
          let ang = (Math.atan2(dy, dx) * 180) / Math.PI;
          if (ang < 0) ang += 360;
          const start = ((s.startDeg % 360) + 360) % 360;
          const end = ((s.endDeg % 360) + 360) % 360;
          let inArc = false;
          if (start <= end) inArc = ang >= start && ang <= end;
          else inArc = ang >= start || ang <= end;
          if (inArc && Math.abs(dist - s.r) <= s.width / 2) {
            blend(out, s.color, mode === 'template' ? 1 : 1);
          }
        }

        // Dot with cutout halo
        const dDot = Math.hypot(px - dot.x, py - dot.y);
        if (dDot < dot.r + 22) blend(out, mode === 'template' ? [0, 0, 0] : bg2, dDot < dot.r + 22 ? 1 : 0);
        if (dDot < dot.r) blend(out, mode === 'template' ? [0, 0, 0] : tealDeep, 1);
        if (dDot < dot.r * 0.72) blend(out, ivory, mode === 'template' ? 1 : 1);
        if (mode === 'template') {
          // template uses opaque black shapes only on transparent bg
          out = [0, 0, 0];
        }

        acc[0] += out[0];
        acc[1] += out[1];
        acc[2] += out[2];
        acc[3] += mode === 'template' ? alpha : alpha;
      }

      const idx = (y * S + x) * 4;
      rgba[idx] = Math.round(acc[0] / 4);
      rgba[idx + 1] = Math.round(acc[1] / 4);
      rgba[idx + 2] = Math.round(acc[2] / 4);
      rgba[idx + 3] = Math.max(0, Math.min(255, Math.round((acc[3] / 4) * 255)));
    }
  }
  return encodePng(rgba, size, size);
}

fs.writeFileSync(path.join(resDir, 'icon.png'), renderIcon(1024));
fs.writeFileSync(path.join(resDir, 'trayTemplate.png'), renderIcon(22, 'template'));
fs.writeFileSync(path.join(resDir, 'trayTemplate@2x.png'), renderIcon(44, 'template'));

const iconset = path.join(resDir, 'icon.iconset');
fs.rmSync(iconset, { recursive: true, force: true });
fs.mkdirSync(iconset, { recursive: true });
const mapping = [
  ['icon_16x16.png', 16],
  ['icon_16x16@2x.png', 32],
  ['icon_32x32.png', 32],
  ['icon_32x32@2x.png', 64],
  ['icon_128x128.png', 128],
  ['icon_128x128@2x.png', 256],
  ['icon_256x256.png', 256],
  ['icon_256x256@2x.png', 512],
  ['icon_512x512.png', 512],
  ['icon_512x512@2x.png', 1024],
];
for (const [name, sz] of mapping) {
  const out = path.join(iconset, name);
  fs.copyFileSync(path.join(resDir, 'icon.png'), out);
  execFileSync('/usr/bin/sips', ['-z', String(sz), String(sz), out, '--out', out], { stdio: 'ignore' });
}
execFileSync('/usr/bin/iconutil', ['-c', 'icns', iconset, '-o', path.join(resDir, 'icon.icns')]);
fs.rmSync(iconset, { recursive: true, force: true });
console.log('Generated resources/icon.icns, icon.png and tray template icons');
