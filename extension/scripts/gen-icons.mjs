#!/usr/bin/env node
/**
 * Volt — Icon generator (PNG placeholders)
 *
 * Tries to use `sharp` to rasterize src/assets/logo/volt-mark.svg into
 * public/icons/{16,48,128}.png. If `sharp` is unavailable, falls back to
 * writing solid-color PNG placeholders built with a minimal zlib+CRC32
 * pipeline — no native deps, no network.
 *
 * Usage:  npm run gen:icons
 */

import { createRequire } from 'node:module';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SVG_PATH = path.join(ROOT, 'src/assets/logo/volt-mark.svg');
const OUT_DIR = path.join(ROOT, 'public/icons');
const SIZES = [16, 48, 128];

// Volt Orange (#fb700b) — color for placeholder PNGs and currentColor fill
const VOLT_ORANGE_HEX = '#fb700b';
const PLACEHOLDER_RGBA = [0xfb, 0x70, 0x0b, 0xff];

async function ensureOutDir() {
  await fs.mkdir(OUT_DIR, { recursive: true });
}

function crc32(buf) {
  let c;
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = (crc >>> 8) ^ table[(crc ^ buf[i]) & 0xff];
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function makeSolidPng(size, [r, g, b, a]) {
  // PNG signature
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  // IHDR
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type: RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  // IDAT — raw scanlines (filter byte 0 + RGBA per pixel)
  const rowLen = 1 + size * 4;
  const raw = Buffer.alloc(rowLen * size);
  for (let y = 0; y < size; y++) {
    const rowStart = y * rowLen;
    raw[rowStart] = 0; // filter: None
    for (let x = 0; x < size; x++) {
      const p = rowStart + 1 + x * 4;
      raw[p] = r;
      raw[p + 1] = g;
      raw[p + 2] = b;
      raw[p + 3] = a;
    }
  }
  const idat = zlib.deflateSync(raw);

  return Buffer.concat([
    sig,
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

async function renderWithSharp(size) {
  let sharp;
  try {
    sharp = require('sharp');
  } catch {
    return null;
  }
  // O mark.svg usa fill=currentColor (flexível pra UI). Substituímos por
  // VOLT_ORANGE_HEX antes de rasterizar pra ícone do Chrome ficar laranja.
  let svgText = (await fs.readFile(SVG_PATH, 'utf8')).replace(
    /fill="currentColor"/g,
    `fill="${VOLT_ORANGE_HEX}"`,
  );
  return sharp(Buffer.from(svgText)).resize(size, size).png().toBuffer();
}

async function main() {
  await ensureOutDir();
  const sharpAvailable = (() => {
    try {
      require.resolve('sharp');
      return true;
    } catch {
      return false;
    }
  })();

  for (const size of SIZES) {
    const outPath = path.join(OUT_DIR, `${size}.png`);
    let png;
    if (sharpAvailable) {
      png = await renderWithSharp(size);
    }
    if (!png) {
      png = makeSolidPng(size, PLACEHOLDER_RGBA);
    }
    await fs.writeFile(outPath, png);
    console.log(`[icons] wrote ${path.relative(ROOT, outPath)} (${png.length} bytes)`);
  }
  if (!sharpAvailable) {
    console.log(
      '[icons] sharp not installed — produced solid-color PNG placeholders.\n' +
        '         install sharp (`npm i -D sharp`) for proper SVG rasterization.'
    );
  }
}

main().catch((err) => {
  console.error('[icons] failed:', err);
  process.exit(1);
});
