// The parts of the agent's own X11 code that need no screen: what a DISPLAY names, the
// cookie file, the names of keys, the keyboard's layout, a request's bytes, and pictures.
// (The driver on a real screen: test/desktop-x11.test.ts, run in CI under Xvfb.)

import { describe, expect, test } from "bun:test";
import { inflateSync } from "node:zlib";
import { crop, fromBgrx, scale, toPng } from "../src/computer/picture.ts";
import { cookieFor, displayNumber, Keys, keysymOf, X11, xRequest } from "../src/computer/x11.ts";

describe("which screen", () => {
  test("only a screen on this computer", () => {
    expect([":0", ":99", ":0.0", "unix:3"].map(displayNumber)).toEqual([0, 99, 0, 3]);
    // Another machine's screen, or nothing a screen is called.
    expect(["otherhost:0", "10.0.0.5:0", "", undefined, ":x", "wayland-0"].map(displayNumber)).toEqual([
      null,
      null,
      null,
      null,
      null,
      null,
    ]);
  });

  test("no screen: said with the reason, at once", async () => {
    // (Named as empty: left out, the agent takes the screen its own environment names.)
    await expect(X11.open("")).rejects.toThrow("No screen is set (DISPLAY).");
    await expect(X11.open("otherhost:0")).rejects.toThrow('Only a screen on this computer can be used, not "otherhost:0".');
    const t0 = Date.now();
    await expect(X11.open(":54321")).rejects.toThrow("There is no screen :54321 to connect to");
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  test("the cookie for a screen, from the file X programs keep them in", () => {
    const entry = (number: string, name: string, data: number[]) => {
      const field = (b: Buffer) => Buffer.concat([Buffer.from([b.length >> 8, b.length & 0xff]), b]);
      return Buffer.concat([
        Buffer.from([1, 0]),
        field(Buffer.from("host")),
        field(Buffer.from(number)),
        field(Buffer.from(name)),
        field(Buffer.from(data)),
      ]);
    };
    const file = Buffer.concat([
      entry("7", "MIT-MAGIC-COOKIE-1", [1, 2, 3]),
      entry("99", "OTHER", [9]),
      entry("99", "MIT-MAGIC-COOKIE-1", [4, 5, 6, 7]),
    ]);
    expect(cookieFor(file, 99)).toEqual(Buffer.from([4, 5, 6, 7]));
    expect(cookieFor(file, 7)).toEqual(Buffer.from([1, 2, 3]));
    expect(cookieFor(file, 8)).toBeNull();
    // A file cut off in the middle has no more to give, and ends nothing.
    expect(cookieFor(file.subarray(0, file.length - 3), 99)).toBeNull();
    expect(cookieFor(Buffer.alloc(0), 0)).toBeNull();
  });
});

describe("keys", () => {
  test("named keys, F keys, and one character of any script", () => {
    expect(["Return", "ctrl", "shift", "pagedown", "F5", "f12", "space"].map(keysymOf)).toEqual([
      0xff0d, 0xffe3, 0xffe1, 0xff56, 0xffc2, 0xffc9, 0x20,
    ]);
    expect(["a", "A", "?", "ü", "中", "😀", "\t"].map(keysymOf)).toEqual([0x61, 0x41, 0x3f, 0xfc, 0x01004e2d, 0x0101f600, 0xff09]);
    expect(["nosuchkey", "", "ab", "\u0001"].map(keysymOf)).toEqual([null, null, null, null]);
  });

  test("the layout says which key makes a character, with Shift or without; a key that makes nothing can be lent", () => {
    // Three keys from code 8 on, two characters each: "a A", "1 !", and one that makes nothing; then one that lists only "b".
    const keys = new Keys(8, 2, [0x61, 0x41, 0x31, 0x21, 0, 0, 0x62, 0]);
    expect(keys.find(0x61)).toEqual({ code: 8, shift: false });
    expect(keys.find(0x41)).toEqual({ code: 8, shift: true });
    expect(keys.find(0x21)).toEqual({ code: 9, shift: true });
    expect(keys.find(0x42)).toEqual({ code: 11, shift: true });
    expect(keys.find(0xfc)).toBeNull();
    expect(keys.spares()[0]).toBe(10);
    expect(new Keys(8, 2, [0x61, 0x41]).spares()).toEqual([]);
  });

  test("a request is its number, one byte, its length in words, and its body filled to whole words", () => {
    expect([...xRequest(43, 0)]).toEqual([43, 0, 1, 0]);
    expect([...xRequest(98, 0, Buffer.from([5, 0, 0, 0, 0x58, 0x54, 0x45, 0x53, 0x54]))]).toEqual([
      98, 0, 4, 0, 5, 0, 0, 0, 0x58, 0x54, 0x45, 0x53, 0x54, 0, 0, 0,
    ]);
  });
});

describe("pictures", () => {
  /** The pixels of a PNG as this code writes them (rows that start with a zero). */
  const read = (png: Buffer) => {
    const [w, h] = [png.readUInt32BE(16), png.readUInt32BE(20)];
    const idat = png.subarray(png.indexOf("IDAT") + 4, png.indexOf("IEND") - 8);
    const raw = inflateSync(idat);
    const rows: number[][] = [];
    for (let y = 0; y < h; y++) rows.push([...raw.subarray(y * (w * 3 + 1) + 1, (y + 1) * (w * 3 + 1))]);
    return { w, h, rows };
  };

  test("the screen's bytes become red, green, blue; a part is cut out; a PNG holds what went in", () => {
    // Two pixels by two, as an X server sends them: blue, green, red and a byte that says nothing.
    const p = fromBgrx(Uint8Array.from([3, 2, 1, 0, 6, 5, 4, 0, 9, 8, 7, 0, 12, 11, 10, 0]), 2, 2);
    expect([...p.rgb]).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect([...crop(p, 1, 0, 1, 2).rgb]).toEqual([4, 5, 6, 10, 11, 12]);
    // A part that reaches outside the picture is what lies inside.
    expect(crop(p, 1, 1, 50, 50)).toEqual({ width: 1, height: 1, rgb: Uint8Array.from([10, 11, 12]) });
    expect(read(toPng(p))).toEqual({
      w: 2,
      h: 2,
      rows: [
        [1, 2, 3, 4, 5, 6],
        [7, 8, 9, 10, 11, 12],
      ],
    });
  });

  test("smaller: the average of what a pixel covers; bigger: a blend; the same size: untouched", () => {
    const p = { width: 2, height: 2, rgb: Uint8Array.from([0, 0, 0, 100, 100, 100, 100, 100, 100, 200, 200, 200]) };
    expect([...scale(p, 1, 1).rgb]).toEqual([100, 100, 100]);
    expect(scale(p, 2, 2)).toBe(p);
    const big = scale({ width: 2, height: 1, rgb: Uint8Array.from([0, 0, 0, 200, 200, 200]) }, 4, 1);
    expect([...big.rgb].filter((_, i) => i % 3 === 0)).toEqual([0, 50, 150, 200]);
  });
});
