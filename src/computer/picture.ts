// A picture of a screen as plain pixels, and the little that is done with one before a bot
// sees it: a part cut out, made smaller or bigger, written as PNG. In the agent's own code,
// so that a Linux computer needs no ImageMagick (src/computer/drivers/x11.ts).

import { encodePng } from "../shared/png.ts";

export interface Pixels {
  width: number;
  height: number;
  /** Row after row; red, green and blue for each pixel. */
  rgb: Uint8Array;
}

/** From what an X server sends: for each pixel blue, green, red and a byte that says nothing. */
export function fromBgrx(data: Uint8Array, width: number, height: number): Pixels {
  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0, o = 0; o < rgb.length; i += 4, o += 3) {
    rgb[o] = data[i + 2] as number;
    rgb[o + 1] = data[i + 1] as number;
    rgb[o + 2] = data[i] as number;
  }
  return { width, height, rgb };
}

/** A part of a picture; what lies outside the picture is left out. */
export function crop(p: Pixels, x: number, y: number, w: number, h: number): Pixels {
  const x0 = Math.max(0, Math.min(p.width - 1, Math.round(x)));
  const y0 = Math.max(0, Math.min(p.height - 1, Math.round(y)));
  const width = Math.max(1, Math.min(p.width - x0, Math.round(w)));
  const height = Math.max(1, Math.min(p.height - y0, Math.round(h)));
  const rgb = new Uint8Array(width * height * 3);
  for (let row = 0; row < height; row++) {
    const from = ((y0 + row) * p.width + x0) * 3;
    rgb.set(p.rgb.subarray(from, from + width * 3), row * width * 3);
  }
  return { width, height, rgb };
}

/** The picture at another size. Smaller: each new pixel is the average of those it covers. Bigger: a blend of its neighbours. */
export function scale(p: Pixels, width: number, height: number): Pixels {
  if (width === p.width && height === p.height) return p;
  const rgb = new Uint8Array(width * height * 3);
  if (width <= p.width && height <= p.height) {
    for (let y = 0; y < height; y++) {
      const y0 = Math.floor((y * p.height) / height);
      const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * p.height) / height));
      for (let x = 0; x < width; x++) {
        const x0 = Math.floor((x * p.width) / width);
        const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * p.width) / width));
        let r = 0;
        let g = 0;
        let b = 0;
        for (let sy = y0; sy < y1; sy++) {
          let at = (sy * p.width + x0) * 3;
          for (let sx = x0; sx < x1; sx++, at += 3) {
            r += p.rgb[at] as number;
            g += p.rgb[at + 1] as number;
            b += p.rgb[at + 2] as number;
          }
        }
        const n = (y1 - y0) * (x1 - x0);
        const o = (y * width + x) * 3;
        rgb[o] = Math.round(r / n);
        rgb[o + 1] = Math.round(g / n);
        rgb[o + 2] = Math.round(b / n);
      }
    }
    return { width, height, rgb };
  }
  for (let y = 0; y < height; y++) {
    const fy = Math.max(0, Math.min(p.height - 1, ((y + 0.5) * p.height) / height - 0.5));
    const y0 = Math.floor(fy);
    const y1 = Math.min(p.height - 1, y0 + 1);
    const wy = fy - y0;
    for (let x = 0; x < width; x++) {
      const fx = Math.max(0, Math.min(p.width - 1, ((x + 0.5) * p.width) / width - 0.5));
      const x0 = Math.floor(fx);
      const x1 = Math.min(p.width - 1, x0 + 1);
      const wx = fx - x0;
      const o = (y * width + x) * 3;
      for (let c = 0; c < 3; c++) {
        const top = (p.rgb[(y0 * p.width + x0) * 3 + c] as number) * (1 - wx) + (p.rgb[(y0 * p.width + x1) * 3 + c] as number) * wx;
        const bottom = (p.rgb[(y1 * p.width + x0) * 3 + c] as number) * (1 - wx) + (p.rgb[(y1 * p.width + x1) * 3 + c] as number) * wx;
        rgb[o + c] = Math.round(top * (1 - wy) + bottom * wy);
      }
    }
  }
  return { width, height, rgb };
}

/** The picture as a PNG file. Packed quickly rather than small: a bot waits for it. */
export function toPng(p: Pixels): Buffer {
  return encodePng(p.rgb, p.width, p.height, 3, 3);
}
