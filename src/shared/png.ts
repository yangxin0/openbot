// Writes PNG files with nothing but zlib: the app's icons (scripts/app-icons.ts) and the
// pictures of a Linux screen that bots are shown (src/computer/picture.ts).

import { deflateSync } from "node:zlib";

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function crc32(bytes: Uint8Array): number {
  let c = -1;
  for (const b of bytes) c = (CRC[(c ^ b) & 0xff] as number) ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

/**
 * A PNG of pixels that lie row after row, three bytes each (red, green, blue) or four (with
 * how opaque). `level`: how hard it is packed, 1 (quick) to 9 (small).
 */
export function encodePng(pixels: Uint8Array, width: number, height: number, channels: 3 | 4, level = 9): Buffer {
  const line = width * channels;
  const raw = Buffer.alloc(height * (line + 1));
  for (let y = 0; y < height; y++) {
    // Each row starts with how it is filtered: not at all.
    raw.set(pixels.subarray(y * line, (y + 1) * line), y * (line + 1) + 1);
  }
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = channels === 3 ? 2 : 6; // RGB or RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
