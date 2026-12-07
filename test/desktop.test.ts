// The computer-use executor with a fake input driver: coordinate scaling,
// permission checks, key parsing, and one action at a time.

import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Button, Desktop, type InputDriver, imageScale, type Point, parseChord } from "../src/computer/desktop.ts";
import { macKeys } from "../src/computer/drivers/macos.ts";
import { HELPER_SOURCE, WindowsDriver, windowsKeys } from "../src/computer/drivers/windows.ts";
import { runTool } from "../src/computer/tools.ts";
import type { DesktopCapability } from "../src/shared/protocol.ts";

class FakeDriver implements InputDriver {
  log: string[] = [];
  cursor: Point = { x: 10, y: 20 };
  async capture() {
    this.log.push("capture");
    return "/tmp/shot.png";
  }
  async resize(path: string, w: number, h: number) {
    this.log.push(`resize ${path} ${w}x${h}`);
    return Buffer.from("png");
  }
  async crop(path: string, r: { x: number; y: number; w: number; h: number }, w: number, h: number) {
    this.log.push(`crop ${path} ${r.x},${r.y} ${r.w}x${r.h} -> ${w}x${h}`);
    return Buffer.from("png");
  }
  async cleanup(path: string) {
    this.log.push(`cleanup ${path}`);
  }
  async position() {
    return this.cursor;
  }
  async move(p: Point) {
    this.log.push(`move ${p.x},${p.y}`);
  }
  async click(p: Point, button: Button, count: number, modifiers: string[]) {
    this.log.push(`click ${button} x${count} ${p.x},${p.y}${modifiers.length ? ` +${modifiers.join("+")}` : ""}`);
  }
  async button(p: Point, button: Button, down: boolean) {
    this.log.push(`${button} ${down ? "down" : "up"} ${p.x},${p.y}`);
  }
  async drag(from: Point, to: Point) {
    this.log.push(`drag ${from.x},${from.y} -> ${to.x},${to.y}`);
  }
  async scroll(p: Point, dx: number, dy: number) {
    this.log.push(`scroll ${dx},${dy} at ${p.x},${p.y}`);
  }
  async type(text: string) {
    this.log.push(`type ${text}`);
  }
  async key(keys: string[], down: boolean | "press") {
    this.log.push(`key ${down === "press" ? "press" : down ? "down" : "up"} ${keys.join("+")}`);
  }
}

const RETINA: DesktopCapability = { driver: "macos", width: 1512, height: 982, scale: 2, screen: true, input: true };
const SMALL: DesktopCapability = { driver: "x11", width: 1280, height: 800, scale: 1, screen: true, input: true };

describe("scaling", () => {
  test("screenshots fit the image limits and keep the aspect ratio", () => {
    expect(imageScale(1280, 800)).toBe(1);
    const d = new Desktop(RETINA, new FakeDriver());
    const { width, height } = d.screenshotSize;
    expect(width * height).toBeLessThanOrEqual(1_150_000);
    expect(Math.max(width, height)).toBeLessThanOrEqual(1568);
    expect(width / height).toBeCloseTo(1512 / 982, 2);
    expect(new Desktop(null, null).screenshotSize).toEqual({ width: 1280, height: 800 });
  });

  test("model coordinates map back to logical screen points", async () => {
    const driver = new FakeDriver();
    const d = new Desktop(RETINA, driver);
    const { width, height } = d.screenshotSize;
    // The bottom-right of the screenshot is the bottom-right of the screen.
    expect(d.toScreen([width, height])).toEqual({ x: 1511, y: 981 });
    expect(() => d.toScreen([width + 5, 10])).toThrow("is outside the screenshot");
    await d.exec("left_click", { coordinate: [width / 2, height / 2] });
    const [x, y] = /click left x1 ([\d.]+),([\d.]+)/
      .exec(driver.log.at(-1) ?? "")!
      .slice(1)
      .map(Number);
    expect(Math.abs(x - 756)).toBeLessThan(1);
    expect(Math.abs(y - 491)).toBeLessThan(1);
    expect(() => d.toScreen("12,40")).toThrow("A coordinate must be [x, y].");
  });

  test("zoom crops physical pixels (twice the points on Retina)", async () => {
    const driver = new FakeDriver();
    const d = new Desktop(RETINA, driver);
    const f = imageScale(1512, 982);
    const r = await d.exec("zoom", { region: [0, 0, 100 * f, 50 * f] });
    expect(r.isError).toBe(false);
    expect(driver.log).toContain(`crop /tmp/shot.png 0,0 200x100 -> ${d.screenshotSize.width}x${Math.round(d.screenshotSize.width / 2)}`);
    expect(driver.log.at(-1)).toBe("cleanup /tmp/shot.png");
    expect((await d.exec("zoom", { region: [10, 10, 5, 50] })).isError).toBe(true);
  });

  test("cursor_position answers in screenshot pixels", async () => {
    const driver = new FakeDriver();
    driver.cursor = { x: 640, y: 400 };
    const r = await new Desktop(SMALL, driver).exec("cursor_position", {});
    expect(r.content).toEqual([{ type: "text", text: "X=640, Y=400" }]);
  });
});

describe("actions", () => {
  test("screenshot captures, resizes, cleans up and returns a PNG", async () => {
    const driver = new FakeDriver();
    const r = await new Desktop(SMALL, driver).exec("screenshot", {});
    expect(r).toEqual({
      isError: false,
      content: [{ type: "image", mediaType: "image/png", data: Buffer.from("png").toString("base64") }],
    });
    expect(driver.log).toEqual(["capture", "resize /tmp/shot.png 1280x800", "cleanup /tmp/shot.png"]);
  });

  test("clicks, drags, scrolls and keys reach the driver", async () => {
    const driver = new FakeDriver();
    const d = new Desktop(SMALL, driver);
    await d.exec("double_click", { coordinate: [100, 200], text: "shift" });
    await d.exec("right_click", {});
    await d.exec("left_click_drag", { start_coordinate: [1, 2], coordinate: [30, 40] });
    await d.exec("scroll", { coordinate: [5, 6], scroll_direction: "up", scroll_amount: 4 });
    await d.exec("left_mouse_down", {});
    await d.exec("key", { text: "ctrl+Shift+T", repeat: 2 });
    await d.exec("type", { text: "one\ntwo" });
    expect(driver.log).toEqual([
      "click left x2 100,200 +shift",
      "click right x1 10,20",
      "drag 1,2 -> 30,40",
      "scroll 0,-4 at 5,6",
      "left down 10,20",
      "key press ctrl+shift+T",
      "key press ctrl+shift+T",
      "type one",
      "key press return",
      "type two",
    ]);
  });

  test("hold_key releases the keys afterwards", async () => {
    const driver = new FakeDriver();
    await new Desktop(SMALL, driver).exec("hold_key", { text: "shift", duration: 0.01 });
    expect(driver.log).toEqual(["key down shift", "key up shift"]);
  });

  test("missing permissions and desktops fail with a clear message", async () => {
    const noScreen = new Desktop({ ...RETINA, screen: false }, new FakeDriver());
    expect((await noScreen.exec("screenshot", {})).content[0]).toMatchObject({ text: expect.stringContaining("Screen Recording") });
    const noInput = new Desktop({ ...RETINA, input: false }, new FakeDriver());
    expect((await noInput.exec("type", { text: "x" })).content[0]).toMatchObject({ text: expect.stringContaining("Accessibility") });
    expect((await noInput.exec("cursor_position", {})).isError).toBe(false);
    expect((await new Desktop(null, null).exec("screenshot", {})).isError).toBe(true);
    expect((await new Desktop(SMALL, new FakeDriver()).exec("teleport", {})).content[0]).toMatchObject({
      text: 'Unknown computer action "teleport".',
    });
  });

  test("a driver error becomes a failed result", async () => {
    const driver = new FakeDriver();
    driver.click = async () => {
      throw new Error("There is no screen :0 to connect to (ENOENT).");
    };
    const r = await new Desktop(SMALL, driver).exec("left_click", { coordinate: [1, 1] });
    expect(r).toEqual({ isError: true, content: [{ type: "text", text: "Error: There is no screen :0 to connect to (ENOENT)." }] });
  });

  test("actions from several bots run one at a time", async () => {
    const driver = new FakeDriver();
    driver.type = async (text) => {
      driver.log.push(`start ${text}`);
      await Bun.sleep(20);
      driver.log.push(`end ${text}`);
    };
    const d = new Desktop(SMALL, driver);
    await Promise.all([d.exec("type", { text: "a" }), d.exec("type", { text: "b" })]);
    expect(driver.log).toEqual(["start a", "end a", "start b", "end b"]);
  });

  test("the computer tool runs desktop actions", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "openbot-desktop-"));
    try {
      const driver = new FakeDriver();
      const context = { botId: "b1", botName: "Bot", workspace };
      const r = await runTool({
        tool: "computer",
        input: { member: "mouse_move", input: { coordinate: [7, 8] } },
        context,
        timeoutSeconds: 10,
        signal: new AbortController().signal,
        onOutput: () => {},
        desktop: new Desktop(SMALL, driver),
      });
      expect(r.isError).toBe(false);
      expect(driver.log).toEqual(["move 7,8"]);
      const none = await runTool({
        tool: "computer",
        input: { member: "screenshot", input: {} },
        context,
        timeoutSeconds: 10,
        signal: new AbortController().signal,
        onOutput: () => {},
      });
      expect(none.isError).toBe(true);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });
});

describe("keys", () => {
  test("chords use common names", () => {
    expect(parseChord("ctrl+Shift+T")).toEqual(["ctrl", "shift", "T"]);
    expect(parseChord("cmd+Return")).toEqual(["super", "return"]);
    expect(parseChord("Page_Down")).toEqual(["pagedown"]);
    expect(parseChord("Escape")).toEqual(["escape"]);
  });

  test("macOS: modifiers become flags, a capital letter adds shift", () => {
    expect(macKeys(["super", "c"])).toEqual({ flags: 0x100000, codes: [0x08], text: null });
    expect(macKeys(["ctrl", "A"])).toEqual({ flags: 0x40000 | 0x20000, codes: [0x00], text: null });
    expect(macKeys(["shift"])).toEqual({ flags: 0x20000, codes: [0x38], text: null });
    expect(macKeys(["é"])).toEqual({ flags: 0, codes: [], text: "é" });
  });

  test("Windows names", () => {
    expect(windowsKeys(["ctrl", "return", "f5", "a"])).toEqual(["17", "13", "116", "c:a"]);
  });

  test("the Windows helper counts in real pixels before it does anything", () => {
    // Where text is shown larger (125 % on a laptop), Windows gives a program that has not said
    // so a smaller, made-up screen: it captured only the top left part of the real one, and a
    // bot clicked beside what it saw. Seen on a real laptop; no test can have such a screen, so
    // this holds the one line that mends it in its place: first in the program, before the
    // screen is asked for anything.
    const main = HELPER_SOURCE.slice(HELPER_SOURCE.indexOf("static int Main("));
    const told = main.indexOf("SetProcessDPIAware();");
    expect(told).toBeGreaterThan(0);
    for (const use of ["Cursor.Position", "SetCursorPos(", "Screen.PrimaryScreen", "CopyFromScreen("]) {
      expect(main.indexOf(use)).toBeGreaterThan(told);
    }
    expect(HELPER_SOURCE).toContain('[DllImport("user32.dll")] static extern bool SetProcessDPIAware();');
  });

  test("the Windows wheel: a notch is a message of its own, a moment after the one before", () => {
    // Measured in Chrome on a real laptop: several notches said in one message scrolled a page at
    // most (five moved 300 points, not 500), and notches with no time between them were taken as
    // one by a page that listens to the wheel. One notch scrolls 100 of a page's points there,
    // which is what turns the pixels a viewer's wheel says into notches.
    const scroll = HELPER_SOURCE.slice(HELPER_SOURCE.indexOf('case "scroll"'), HELPER_SOURCE.indexOf('case "key"'));
    expect(scroll).toContain("for (int n = 0; n < Math.Abs(dy); n++) { if (n > 0) Thread.Sleep(20); Mouse(0x800,");
    expect(scroll).toContain("for (int n = 0; n < Math.Abs(dx); n++) { if (n > 0) Thread.Sleep(20); Mouse(0x1000,");
    // Never the turn's whole amount in one message.
    expect(scroll).not.toMatch(/d[xy] \* 120/);
    expect(new WindowsDriver("/nowhere").wheelPixels).toBe(100);
  });
});
