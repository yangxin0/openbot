// The top of the app's window on each system (src/window-chrome.ts): who draws it, and what the page may say of
// the place under the window's buttons on Windows.

import { describe, expect, test } from "bun:test";
import { BUTTONS_HEIGHT, buttonColors, firstColors, titleBarOf, windowChrome } from "../src/window-chrome.ts";

describe("the top of the window", () => {
  test("a Mac and Windows have no title bar of the system's; Linux keeps it", () => {
    expect(titleBarOf("darwin")).toBe("hidden");
    expect(titleBarOf("win32")).toBe("buttons");
    expect(titleBarOf("linux")).toBe("native");
    expect(windowChrome("darwin", firstColors(true))).toEqual({ titleBarStyle: "hidden", trafficLightPosition: { x: 18, y: 23 } });
    expect(windowChrome("linux", firstColors(true))).toEqual({});
  });

  test("on Windows the system draws the window's buttons over the page, as tall as a top row, in the colours of what lies under them", () => {
    expect(windowChrome("win32", { color: "#0d1117", symbol: "#f2f2f2" })).toEqual({
      titleBarStyle: "hidden",
      titleBarOverlay: { color: "#0d1117", symbolColor: "#f2f2f2", height: BUTTONS_HEIGHT },
    });
    expect(BUTTONS_HEIGHT).toBe(58);
    // Before the page has said anything: its own ground, dark or light.
    expect(firstColors(true)).toEqual({ color: "#1e1e1e", symbol: "#f2f2f2" });
    expect(firstColors(false)).toEqual({ color: "#ffffff", symbol: "#161616" });
  });

  test("what a page says of that place is two colours and nothing else", () => {
    expect(buttonColors({ color: "#1e1e1e", symbol: "#f2f2f2" })).toEqual({ color: "#1e1e1e", symbol: "#f2f2f2" });
    expect(buttonColors({ color: "#1e1e1e", symbol: "#f2f2f2", height: 4000 })).toEqual({ color: "#1e1e1e", symbol: "#f2f2f2" });
    for (const bad of [
      null,
      "red",
      {},
      { color: "#1e1e1e" },
      { color: "red", symbol: "#f2f2f2" },
      { color: "#1E1E1E", symbol: "#f2f2f2" },
      { color: "#1e1e1e", symbol: "url(x)" },
      { color: 1, symbol: 2 },
    ])
      expect(buttonColors(bad)).toBeNull();
  });
});
