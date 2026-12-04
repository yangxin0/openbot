// The tray glyph's states, its colours on Windows and Linux, and what the page may send.

import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { addDot, glyphOf, LOOK_FRAMES, namesText, parseSummary, TRAY_GLYPHS, type TrayGlyph, tint } from "../src/tray.ts";

describe("the tray glyph", () => {
  test("off beats working; working glances unless motion is unwelcome", () => {
    expect(glyphOf({ computerOn: false, working: true, still: false }, 2)).toBe("off");
    expect(glyphOf({ computerOn: true, working: false, still: false }, 2)).toBe("ready");
    expect(glyphOf({ computerOn: true, working: true, still: true }, 2)).toBe("ready");
    expect(LOOK_FRAMES.map((_, i) => glyphOf({ computerOn: true, working: true, still: false }, i))).toEqual(LOOK_FRAMES);
  });

  test("every glyph has its template images", () => {
    for (const g of new Set([...LOOK_FRAMES, "off"])) {
      for (const f of [`${g}Template.png`, `${g}Template@2x.png`])
        expect(existsSync(join(import.meta.dir, "..", "assets", "tray", f))).toBe(true);
    }
  });

  test("tint keeps the shape and changes the colour (premultiplied BGRA)", () => {
    const black = new Uint8Array([0, 0, 0, 255, 0, 0, 0, 128, 0, 0, 0, 0]);
    expect([...tint(black, [255, 255, 255])]).toEqual([255, 255, 255, 255, 128, 128, 128, 128, 0, 0, 0, 0]);
    expect([...tint(black, [0, 0, 0])]).toEqual([...black]);
  });

  test("the amber dot sits at the top right with a clear ring; the rest is untouched", () => {
    const size = 36;
    const full = new Uint8Array(size * size * 4).fill(255);
    const out = addDot(full, size, size);
    const px = (x: number, y: number) => [...out.subarray((y * size + x) * 4, (y * size + x) * 4 + 4)];
    // The dot's centre: amber (B, G, R, A).
    expect(px(28, 7)).toEqual([0x3b, 0xa9, 0xf2, 255]);
    // Just outside the dot: cleared.
    expect(px(28, 7 + 9)[3]).toBe(0);
    // Far away: as before.
    expect(px(4, 30)).toEqual([255, 255, 255, 255]);
  });
});

describe("what the page sends", () => {
  test("bots are checked and trimmed; anything else is dropped", () => {
    const icon = `data:image/png;base64,${"A".repeat(100)}`;
    const s = parseSummary({
      needs: [
        { id: "b1", name: " Ops ", what: "Run a command\n now", icon },
        { id: "../x", name: "Bad" },
        { id: "b2", name: "Writer", what: "Asks for github-token", icon: "javascript:alert(1)" },
      ],
      working: Array.from({ length: 12 }, (_, i) => ({ id: `w${i}`, name: `Bot ${i}`, what: "Working" })),
      here: ["Writer", 3, "Scout"],
    });
    expect(s.needs).toEqual([
      { id: "b1", name: "Ops", what: "Run a command now", icon, needs: true },
      { id: "b2", name: "Writer", what: "Asks for github-token", icon: null, needs: true },
    ]);
    expect(s.working.length).toBe(8);
    expect(s.here).toEqual(["Writer", "Scout"]);
    // An older page sends no recent list: those that need you, then those at work.
    expect(s.recent.map((b) => b.id)).toEqual(["b1", "b2", "w0", "w1", "w2", "w3", "w4", "w5"]);
    expect(parseSummary("nonsense")).toEqual({ glyph: null, message: null, recent: [], needs: [], working: [], here: [] });
  });

  test("the bot that wrote to you is checked like the others", () => {
    const icon = `data:image/png;base64,${"A".repeat(100)}`;
    expect(parseSummary({ message: { id: "b1", name: "Ops", icon, needs: true } }).message).toEqual({
      id: "b1",
      name: "Ops",
      what: "",
      icon,
      needs: false,
    });
    expect(parseSummary({ message: { id: "../x", name: "Bad", icon } }).message).toBeNull();
    expect(parseSummary({ message: { id: "b1", name: "Ops", icon: "https://example.com/x.png" } }).message?.icon).toBeNull();
    expect(parseSummary({ message: "b1" }).message).toBeNull();
  });

  test("the bot you chose as the icon comes with all six glyphs, or the drop shows", () => {
    const png = `data:image/png;base64,${"A".repeat(100)}`;
    const all = Object.fromEntries(TRAY_GLYPHS.map((g) => [g, png]));
    expect(parseSummary({ glyph: all }).glyph).toEqual(all as Record<TrayGlyph, string>);
    const { look3: _, ...missing } = all;
    expect(parseSummary({ glyph: missing }).glyph).toBeNull();
    expect(parseSummary({ glyph: { ...all, off: "data:image/svg+xml,<svg/>" } }).glyph).toBeNull();
    expect(parseSummary({ glyph: { ...all, ready: `data:image/png;base64,${"A".repeat(30_000)}` } }).glyph).toBeNull();
    expect(parseSummary({ glyph: "ready" }).glyph).toBeNull();
  });

  test("the recent list keeps its order and who needs you", () => {
    const s = parseSummary({
      recent: [
        { id: "b1", name: "Ops", what: "Run a command", icon: null, needs: true },
        { id: "b2", name: "Writer", what: "", icon: null, needs: false },
        { id: "b3", name: "Scout", what: "", icon: null, needs: "yes" },
      ],
    });
    expect(s.recent.map((b) => [b.name, b.needs])).toEqual([
      ["Ops", true],
      ["Writer", false],
      ["Scout", false],
    ]);
  });

  test("names read as a list", () => {
    expect(namesText(["Writer"])).toBe("Writer");
    expect(namesText(["Writer", "Scout"])).toBe("Writer and Scout");
    expect(namesText(["Writer", "Scout", "Ops"])).toBe("Writer, Scout and Ops");
    expect(namesText(["Writer", "Scout", "Ops", "Pi"])).toBe("Writer, Scout and 2 more");
  });
});
