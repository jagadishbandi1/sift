// Generates Sift toolbar icons (16/48/128) as PNGs — a dark rounded square
// with a light filter-funnel glyph. No external deps; hand-rolled PNG encoder.

import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ICONS_DIR = join(__dirname, '..', 'icons');

// --- CRC32 ---
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePNG(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  // 10,11,12 = 0 (compression/filter/interlace)

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride);
  }
  const idat = deflateSync(raw, { level: 9 });

  return Buffer.concat([
    sig,
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// Point-in-polygon (even-odd).
function inPoly(px, py, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1];
    const xj = poly[j][0], yj = poly[j][1];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function drawIcon(N) {
  const rgba = Buffer.alloc(N * N * 4);
  const r = N * 0.22; // corner radius
  const funnel = [
    [0.20, 0.26], [0.80, 0.26], [0.57, 0.52],
    [0.57, 0.80], [0.43, 0.86], [0.43, 0.52],
  ].map(([x, y]) => [x * N, y * N]);

  const bg = [27, 27, 29];
  const fg = [236, 236, 238];

  // Supersample 3x for soft edges.
  const SS = 3;
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      let bgHits = 0;
      let fgHits = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const px = x + (sx + 0.5) / SS;
          const py = y + (sy + 0.5) / SS;
          if (inRoundedRect(px, py, N, r)) {
            bgHits++;
            if (inPoly(px, py, funnel)) fgHits++;
          }
        }
      }
      const total = SS * SS;
      const i = (y * N + x) * 4;
      const a = bgHits / total;
      if (a === 0) continue;
      const fgA = fgHits / total;
      // Composite funnel over background.
      rgba[i] = Math.round(bg[0] * (1 - fgA) + fg[0] * fgA);
      rgba[i + 1] = Math.round(bg[1] * (1 - fgA) + fg[1] * fgA);
      rgba[i + 2] = Math.round(bg[2] * (1 - fgA) + fg[2] * fgA);
      rgba[i + 3] = Math.round(255 * a);
    }
  }
  return encodePNG(N, N, rgba);
}

function inRoundedRect(px, py, N, r) {
  const minX = r, maxX = N - r, minY = r, maxY = N - r;
  if (px >= minX && px <= maxX) return py >= 0 && py <= N;
  if (py >= minY && py <= maxY) return px >= 0 && px <= N;
  const cx = px < minX ? minX : maxX;
  const cy = py < minY ? minY : maxY;
  return (px - cx) ** 2 + (py - cy) ** 2 <= r * r;
}

mkdirSync(ICONS_DIR, { recursive: true });
for (const size of [16, 48, 128]) {
  writeFileSync(join(ICONS_DIR, `icon-${size}.png`), drawIcon(size));
  console.log(`wrote icons/icon-${size}.png`);
}
