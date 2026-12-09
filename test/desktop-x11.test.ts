// The Linux driver on a real X screen: CI runs it under Xvfb with nothing else installed
// (no xdotool, no ImageMagick). What the driver sends is read back by a window of the test's
// own, the way any program on that screen would get it.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { detectBrowser, detectCapabilities, realEnv } from "../src/computer/capabilities.ts";
import { Desktop } from "../src/computer/desktop.ts";
import { X11Driver } from "../src/computer/drivers/x11.ts";
import { Keys, type XEvent } from "../src/computer/x11.ts";
import { watcher } from "./fixtures/x11-watcher.ts";

const enabled = process.env.OPENBOT_TEST_X11 === "1" && !!process.env.DISPLAY;

/** Width and height from a PNG header. */
function pngSize(data: string): [number, number] {
  const b = Buffer.from(data, "base64");
  expect(b.subarray(1, 4).toString()).toBe("PNG");
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}

describe.skipIf(!enabled)("the Linux driver on a real screen", () => {
  let w: Awaited<ReturnType<typeof watcher>>;
  let driver: X11Driver;
  let d: Desktop;

  beforeAll(async () => {
    w = await watcher();
    driver = new X11Driver();
    d = new Desktop((await detectCapabilities(null)).desktop, driver);
  });
  afterAll(async () => {
    w?.x.close();
    await driver?.close();
  });

  const run = async (member: string, input: Record<string, unknown>) => {
    const r = await d.exec(member, input);
    expect({ member, ...r }).toEqual({ member, isError: false, content: [{ type: "text", text: "OK" }] });
    return w.take();
  };
  const buttons = (l: XEvent[]) =>
    l.filter((e) => e.type === 4 || e.type === 5).map((e) => `${e.type === 4 ? "down" : "up"}${e.detail}@${e.x},${e.y}`);
  const keys = (l: (XEvent & { means?: string })[]) =>
    l.filter((e) => e.type === 2 || e.type === 3).map((e) => `${e.type === 2 ? "+" : "-"}${e.means}`);

  test("the screen is found by asking it, with nothing else installed", async () => {
    const caps = await detectCapabilities(null);
    expect(caps.desktop).toEqual({ driver: "x11", width: 1280, height: 800, scale: 1, screen: true, input: true });
    expect(caps.tools).toContain("screenshot");
  });

  test("a picture of the screen, a part of it bigger, and what is really on it", async () => {
    const shot = await d.exec("screenshot", {});
    expect(shot.isError).toBe(false);
    expect(pngSize((shot.content[0] as { data: string }).data)).toEqual([1280, 800]);
    const zoom = await d.exec("zoom", { region: [0, 0, 320, 200] });
    expect(zoom.isError).toBe(false);
    expect(pngSize((zoom.content[0] as { data: string }).data)).toEqual([1280, 800]);
    // The test's window is on it, in its own colour (blue, green, red, as the screen holds them).
    const px = await w.x.image(300, 300, 1, 1);
    expect([px[2], px[1], px[0]]).toEqual([0x33, 0x66, 0xcc]);
  });

  test("the pointer goes where it is sent, and says where it is", async () => {
    await w.take();
    const seen = await run("mouse_move", { coordinate: [300, 200] });
    expect(seen.at(-1)).toMatchObject({ type: 6, x: 300, y: 200 });
    expect((await d.exec("cursor_position", {})).content[0]).toEqual({ type: "text", text: "X=300, Y=200" });
  });

  test("clicks: one, with Shift held, two, three, the right button", async () => {
    expect(buttons(await run("left_click", { coordinate: [200, 200] }))).toEqual(["down1@200,200", "up1@200,200"]);
    const shifted = await run("left_click", { coordinate: [210, 200], text: "shift" });
    expect(keys(shifted)).toEqual(["+<shift>", "-<shift>"]);
    expect(shifted.find((e) => e.type === 4)).toMatchObject({ detail: 1, state: 1 });
    expect(buttons(await run("double_click", { coordinate: [220, 200] }))).toEqual([
      "down1@220,200",
      "up1@220,200",
      "down1@220,200",
      "up1@220,200",
    ]);
    expect(buttons(await run("triple_click", { coordinate: [220, 200] }))).toHaveLength(6);
    expect(buttons(await run("right_click", { coordinate: [230, 200] }))).toEqual(["down3@230,200", "up3@230,200"]);
  });

  test("a button pressed and let go later, with the pointer moved in between; a drag", async () => {
    await run("mouse_move", { coordinate: [150, 150] });
    expect(buttons(await run("left_mouse_down", {}))).toEqual(["down1@150,150"]);
    const moved = await run("mouse_move", { coordinate: [400, 300] });
    // The button is held while it moves (0x100 in what is held).
    expect(moved.at(-1)).toMatchObject({ type: 6, x: 400, y: 300, state: 0x100 });
    expect(buttons(await run("left_mouse_up", {}))).toEqual(["up1@400,300"]);
    const drag = await run("left_click_drag", { start_coordinate: [160, 160], coordinate: [500, 400] });
    expect(buttons(drag)).toEqual(["down1@160,160", "up1@500,400"]);
    expect(drag.filter((e) => e.type === 6 && e.state & 0x100).length).toBeGreaterThanOrEqual(12);
  });

  test("a button goes down at the place that is named, wherever the pointer was", async () => {
    await run("mouse_move", { coordinate: [150, 150] });
    await driver.button({ x: 250, y: 260 }, "left", true);
    await driver.button({ x: 255, y: 265 }, "left", false);
    expect(buttons(await w.take())).toEqual(["down1@250,260", "up1@255,265"]);
  });

  test("the wheel", async () => {
    const down = await run("scroll", { coordinate: [300, 300], scroll_direction: "down", scroll_amount: 2 });
    expect(buttons(down)).toEqual(["down5@300,300", "up5@300,300", "down5@300,300", "up5@300,300"]);
    expect(buttons(await run("scroll", { coordinate: [300, 300], scroll_direction: "up", scroll_amount: 1 }))).toEqual([
      "down4@300,300",
      "up4@300,300",
    ]);
    expect(buttons(await run("scroll", { coordinate: [300, 300], scroll_direction: "right", scroll_amount: 1 }))).toEqual([
      "down7@300,300",
      "up7@300,300",
    ]);
  });

  test("text in any script, and the keyboard as it was afterwards", async () => {
    const before = await w.x.keyboard();
    const typed = await run("type", { text: "hello\nWorld ü中😀?" });
    const text = keys(typed)
      .filter((k) => k.startsWith("+") && k !== "+<shift>")
      .map((k) => (k === "+<return>" ? "\n" : k.slice(1)))
      .join("");
    expect(text).toBe("hello\nWorld ü中😀?");
    // A key that was lent a character is given back.
    expect(await w.x.keyboard()).toEqual(before);
  }, 20_000);

  test("a long text in Chinese arrives whole in a program that learns of a changed key a moment late", async () => {
    // Measured in Chrome on a screen in memory: with one key lent again for each character and
    // pressed at once, seven of twenty such texts arrived with a character wrong ("气气" for
    // "气很"): the program still took the key for what it had made before. The text has more
    // different characters than the keyboard has free keys, so keys are lent a second time in
    // the middle; and the last character before that is one whose key is lent again at once,
    // as the very last one is the last to be given back.
    const pool = [..."今天的气很好我们一起去公园散步吧你吃饭了吗明见晚上来家里喝茶聊书画琴棋诗酒花春夏秋冬"];
    const layout = await w.x.keyboard();
    const free = new Keys(w.x.minKeycode, layout.per, layout.syms).spares().length;
    expect(free).toBeGreaterThan(2);
    expect(pool.length).toBeGreaterThan(free + 6);
    const text = `${pool.slice(0, free).join("")}${pool[0]}${pool.slice(free, free + 6).join("")}, Grüße! 😀`;
    const before = await w.x.keyboard();
    const typedInto = (l: (XEvent & { means?: string })[]) =>
      keys(l)
        .filter((k) => k.startsWith("+") && k !== "+<shift>")
        .map((k) => k.slice(1))
        .join("");
    // A program that looks a key up a moment after it was pressed: the key must still make it then.
    expect(typedInto(await run("type", { text }))).toBe(text);
    // And one that keeps what keys make, and reads a change a moment after it is told.
    const late = await watcher({ keeps: true });
    try {
      await driver.move({ x: 300, y: 300 });
      const r = await d.exec("type", { text });
      expect(r.isError).toBe(false);
      expect(typedInto(await late.take())).toBe(text);
    } finally {
      late.x.close();
    }
    await w.take();
    // Every key that was lent a character is given back.
    expect(await w.x.keyboard()).toEqual(before);
  }, 30_000);

  test("keys: a shortcut, a key that needs Shift, a key held", async () => {
    expect(keys(await run("key", { text: "ctrl+a" }))).toEqual(["+<ctrl>", "+a", "-a", "-<ctrl>"]);
    expect(keys(await run("key", { text: "ctrl+A" }))).toEqual(["+<shift>", "+<ctrl>", "+A", "-A", "-<ctrl>", "-<shift>"]);
    expect(keys(await run("key", { text: "Delete", repeat: 2 }))).toEqual(["+<delete>", "-<delete>", "+<delete>", "-<delete>"]);
    const t0 = Date.now();
    expect(keys(await run("hold_key", { text: "shift", duration: 0.3 }))).toEqual(["+<shift>", "-<shift>"]);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(300);
    const none = await d.exec("key", { text: "ctrl+nosuchkey" });
    expect(none).toEqual({ isError: true, content: [{ type: "text", text: 'Error: "nosuchkey" is no key on this keyboard.' }] });
  });

  // A real browser on the screen, where the two faults of 7 Dec 2026 were measured: the watcher
  // windows above stand in for it, and this is the thing itself. (The tests' own Chrome, or the
  // one a test run names; a Chrome that has GTK, as every installed one has.)
  const chrome = process.env.OPENBOT_TEST_BROWSER ?? detectBrowser(null, realEnv())?.executable;
  test.skipIf(!chrome)(
    "in a real browser: the wheel turns as many notches as it is told, and a text in Chinese arrives whole",
    async () => {
      const browser = await chromium.launch({
        executablePath: chrome,
        headless: false,
        args: ["--window-position=0,0", "--window-size=700,600"],
      });
      try {
        const page = await (await browser.newContext({ viewport: null })).newPage();
        // A page that listens to the wheel, as pages do: such a page took quick notches for one.
        await page.setContent(
          `<body style="margin:0"><div id="s" style="position:fixed;inset:60px 0 0 0;overflow:auto"><div style="height:30000px"></div></div>
<input id="t" style="position:fixed;left:10px;top:10px;width:660px;font-size:16px">
<script>addEventListener("wheel", () => {}, true)</script>`,
        );
        await Bun.sleep(700);
        const top = async () => (await page.evaluate("document.getElementById('s').scrollTop")) as number;
        const turned = async (notches: number) => {
          const before = await top();
          await driver.scroll({ x: 350, y: 400 }, 0, notches, []);
          await Bun.sleep(1200);
          return (await top()) - before;
        };
        // DIAGNOSTIC (a draft pull request, never merged): what the page and the screen show around the first notch.
        const diag = process.env.OPENBOT_DIAG_DIR;
        if (diag)
          await page.evaluate(
            "window.__wheels = []; window.__mouse = []; addEventListener('wheel', (e) => __wheels.push([e.deltaY, e.clientX, e.clientY, e.target.id || e.target.tagName, Math.round(performance.now())]), { capture: true, passive: true }); for (const k of ['mousemove', 'mouseover', 'pointerover']) addEventListener(k, (e) => __mouse.push([k, e.clientX, e.clientY, Math.round(performance.now())]), { capture: true, passive: true })",
          );
        const sentAt = diag ? ((await page.evaluate("Math.round(performance.now())")) as number) : 0;
        // Which window the X server has under the pointer, and every window in stacking order (bottom first).
        const xsays = () =>
          Bun.spawnSync([
            "sh",
            "-c",
            "xdotool getmouselocation --shell 2>&1 | tr '\\n' ' '; echo; xwininfo -root -children 2>&1 | grep -E '^ +0x' | cut -c1-120",
          ]).stdout.toString();
        const one = await turned(1);
        // Asked while Chrome's page still gets nothing: the pointer is where the notch was sent.
        const xAtFirst = diag ? xsays() : "";
        if (diag) {
          mkdirSync(diag, { recursive: true });
          const facts = await page.evaluate(
            "({ screenX, screenY, outerWidth, outerHeight, innerWidth, innerHeight, dpr: devicePixelRatio, wheels: window.__wheels, under: (() => { const e = document.elementFromPoint(350 - screenX, 400 - screenY - (outerHeight - innerHeight)); return e && (e.id || e.tagName); })(), focus: document.hasFocus(), visibility: document.visibilityState, ua: navigator.userAgent })",
          );
          // Does a lost first notch arrive late, and does a second one arrive?
          let lateAfter: number | null = null;
          if (one === 0) {
            const from = Date.now();
            while (Date.now() - from < 5000) {
              if (((await page.evaluate("window.__wheels.length")) as number) > 0) {
                lateAfter = Date.now() - from;
                break;
              }
              await Bun.sleep(100);
            }
          }
          const xAtSecond = xsays();
          const second = await turned(1);
          const after = await page.evaluate("window.__wheels");
          const pointer = await driver.position();
          const mouse = await page.evaluate("window.__mouse");
          const report = { sentAt, one, lateAfter, second, after, mouse, xAtFirst, xAtSecond, pointer, version: browser.version(), facts };
          writeFileSync(join(diag, "wheel.json"), JSON.stringify(report, null, 2));
          writeFileSync(join(diag, "wheel-screen.png"), await driver.resize(await driver.capture(), 1280, 800));
          console.log("DIAG wheel", JSON.stringify(report));
        }
        expect(one).toBeGreaterThan(0);
        // One notch scrolls what the driver says it does: a viewer's wheel is turned into notches by it.
        expect(Math.abs(one - driver.wheelPixels)).toBeLessThanOrEqual(2);
        for (const notches of [5, 10, 3]) expect(await turned(notches)).toBe(notches * one);
        // The text, three times: before, about one in three arrived with a character wrong.
        const text = "今天的天气很好，我们一起去公园散步吧！Grüße 你吃饭了吗？明天见 😀";
        for (let i = 0; i < 3; i++) {
          await page.evaluate("(() => { const t = document.getElementById('t'); t.value = ''; t.focus(); })()");
          await driver.click({ x: 300, y: (await page.evaluate("screenY + (outerHeight - innerHeight) + 22")) as number }, "left", 1, []);
          await Bun.sleep(200);
          await driver.type(text);
          await Bun.sleep(400);
          expect(await page.evaluate("document.getElementById('t').value")).toBe(text);
        }
      } finally {
        await browser.close();
      }
    },
    90_000,
  );
});
