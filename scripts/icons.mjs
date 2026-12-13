// The P and its four-point counter are drawn on a 128-unit grid. Supersampling
// the same geometry at toolbar sizes keeps the star and stem on whole pixels.
import png from 'upng-js';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

export function icon(size) {
  const rgba = new Uint8Array(size * size * 4);
  const aa = 8;
  for (let y = 0, offset = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let opaque = 0, white = 0;
    for (let i = 0; i < aa; i++) for (let j = 0; j < aa; j++) {
      const u = (x + (i + .5) / aa) * 128 / size;
      const v = (y + (j + .5) / aa) * 128 / size;
      const dx = Math.max(Math.abs(u - 64) - 32, 0);
      const dy = Math.max(Math.abs(v - 64) - 32, 0);
      if (dx * dx + dy * dy > 32 * 32) continue;
      opaque++;
      const a = Math.abs(u - 66), b = Math.abs(v - 55);
      const bowl = a * a + b * b < 37 * 37;
      const stem = u >= 29 && u < 47 && v >= 55 && v < 108;
      const ray = size === 16 ? 25 : 22;
      const star = a < ray && b < ray && (ray - a) ** 2 + (ray - b) ** 2 > ray ** 2;
      if ((bowl || stem) && !star) white++;
    }
    const coverage = count => Math.round(count * 7 / (aa * aa)) / 7;
    const mix = coverage(white);
    for (const base of [8, 107, 220]) rgba[offset++] = Math.round(base + mix * (255 - base));
    rgba[offset++] = Math.round(coverage(opaque) * 255);
  }
  return Buffer.from(png.encode([rgba.buffer], size, size, 0));
}

if (resolve(process.argv[1]) === import.meta.filename) {
  for (const size of [16,48,128]) {
    const file = new URL(`../icons/icon${size}.png`, import.meta.url);
    const data = icon(size);
    if (process.argv.includes('--check')) {
      if (!data.equals(readFileSync(file))) throw new Error('Regenerate ' + file.pathname);
    } else writeFileSync(file, data);
  }
}
