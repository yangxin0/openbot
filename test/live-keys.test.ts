// The keyboard in a live view you control: what goes as a key, and what is left to the
// hidden text field to arrive as text.

import { describe, expect, test } from "bun:test";
import { type KeyPress, sentKey } from "../src/web/live-keys.ts";

const press = (key: string, held: Partial<KeyPress> = {}): KeyPress => ({
  key,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  altGraph: false,
  ...held,
});

describe("keys in control", () => {
  test("characters are left to the text field", () => {
    for (const mac of [true, false]) {
      expect(sentKey(press("a"), mac)).toBeNull();
      expect(sentKey(press("A", { shiftKey: true }), mac)).toBeNull();
      expect(sentKey(press(" "), mac)).toBeNull();
    }
  });

  test('"@" and other characters made with Option (Mac) or AltGr arrive as text', () => {
    // German Mac: Option+L.
    expect(sentKey(press("@", { altKey: true }), true)).toBeNull();
    // German Windows: AltGr+Q, which reports Control and Alt.
    expect(sentKey(press("@", { ctrlKey: true, altKey: true, altGraph: true }), false)).toBeNull();
  });

  test("named keys go as keys, and keep Shift", () => {
    expect(sentKey(press("Enter"))).toBe("Enter");
    expect(sentKey(press("Tab", { shiftKey: true }))).toBe("Shift+Tab");
    expect(sentKey(press("ArrowLeft", { shiftKey: true, altKey: true }), true)).toBe("Alt+Shift+ArrowLeft");
    expect(sentKey(press("Escape"))).toBe("Escape");
  });

  test("shortcuts go as keys; Alt is a shortcut only where it makes no characters", () => {
    expect(sentKey(press("a", { metaKey: true }), true)).toBe("Meta+a");
    expect(sentKey(press("T", { ctrlKey: true, shiftKey: true }), false)).toBe("Control+Shift+T");
    expect(sentKey(press("/", { ctrlKey: true }), false)).toBe("Control+/");
    expect(sentKey(press("f", { altKey: true }), false)).toBe("Alt+f");
  });

  test("paste is left to the page: this device's clipboard is typed", () => {
    expect(sentKey(press("v", { metaKey: true }), true)).toBeNull();
    expect(sentKey(press("V", { ctrlKey: true }), false)).toBeNull();
    expect(sentKey(press("c", { metaKey: true }), true)).toBe("Meta+c");
  });
});
