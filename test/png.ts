// Pictures for tests.

import { deflateSync } from "node:zlib";

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, Bun.hash.crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/**
 * A PNG of random pixels, three bytes each: it cannot be made smaller on the way, so its
 * size on a link is its size (240 × 140 is about 100 KB, a screenshot's weight).
 */
export function noisePng(width: number, height: number): Uint8Array {
  const row = 1 + width * 3;
  const raw = new Uint8Array(row * height);
  // Random bytes come 65536 at a time.
  for (let at = 0; at < raw.length; at += 65_536) crypto.getRandomValues(raw.subarray(at, Math.min(raw.length, at + 65_536)));
  for (let y = 0; y < height; y++) raw[y * row] = 0;
  const head = new Uint8Array(13);
  const view = new DataView(head.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", head),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", new Uint8Array(0)),
  ]);
}

export const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

/** The pixels of a PNG as Chrome writes one (8 bits a colour, with or without transparency, not interlaced). */
export function pixelsOf(png: Uint8Array): { width: number; height: number; at(x: number, y: number): [number, number, number] } {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  let width = 0;
  let height = 0;
  let channels = 3;
  const parts: Uint8Array[] = [];
  for (let at = 8; at < png.length; ) {
    const length = view.getUint32(at);
    const type = String.fromCharCode(...png.subarray(at + 4, at + 8));
    const data = png.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") {
      width = view.getUint32(at + 8);
      height = view.getUint32(at + 12);
      if (data[8] !== 8 || (data[9] !== 2 && data[9] !== 6) || data[12] !== 0) throw new Error("A kind of PNG this reader does not read.");
      channels = data[9] === 6 ? 4 : 3;
    } else if (type === "IDAT") parts.push(data);
    at += 12 + length;
  }
  const raw = Bun.inflateSync(Buffer.concat(parts).subarray(2)); // without zlib's two leading bytes
  const stride = width * channels;
  const out = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) {
      const left = i >= channels ? out[y * stride + i - channels] : 0;
      const up = y > 0 ? out[(y - 1) * stride + i] : 0;
      const corner = y > 0 && i >= channels ? out[(y - 1) * stride + i - channels] : 0;
      let add = 0;
      if (filter === 1) add = left;
      else if (filter === 2) add = up;
      else if (filter === 3) add = (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - corner;
        const [a, b, c] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - corner)];
        add = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      out[y * stride + i] = (line[i] + add) & 255;
    }
  }
  return {
    width,
    height,
    at: (x, y) => [out[y * stride + x * channels], out[y * stride + x * channels + 1], out[y * stride + x * channels + 2]],
  };
}

/**
 * The pixels of a JPEG (a bot's browser pictures are JPEG: PLAN 158), read by the decoder Playwright ships. A
 * JPEG's colours come back near what was drawn, not exactly: `at` snaps each channel within 56 of 0 or 255 to
 * it, so a flat colour reads as itself and anything between stays as it was.
 */
export async function jpegPixelsOf(
  jpeg: Uint8Array,
): Promise<{ width: number; height: number; at(x: number, y: number): [number, number, number] }> {
  // Playwright's bundle has no types of its own: named by a variable, it is read as what this says it is.
  const bundle = "playwright-core/lib/utilsBundle";
  const { jpegjs } = (await import(bundle)) as {
    jpegjs: { decode(data: Uint8Array, opts: { useTArray: true }): { width: number; height: number; data: Uint8Array } };
  };
  const { width, height, data } = jpegjs.decode(jpeg, { useTArray: true });
  const snap = (v: number) => (v >= 200 ? 255 : v <= 55 ? 0 : v);
  return {
    width,
    height,
    at: (x, y) => {
      const i = (y * width + x) * 4;
      return [snap(data[i]), snap(data[i + 1]), snap(data[i + 2])];
    },
  };
}
