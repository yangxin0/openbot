// A desktop as video, made by a hidden Chrome of the agent's own (src/computer/screen-video.ts),
// on a real screen: CI runs it under Xvfb. The viewer is a real browser page; what the owner's
// mouse and keyboard do is read back by a window of the test's own on that screen.
// (It never runs on a developer's own screen: that would film it.)

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Browser, chromium } from "playwright-core";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { X11Driver } from "../src/computer/drivers/x11.ts";
import { ScreenVideo } from "../src/computer/screen-video.ts";
import type { XEvent } from "../src/computer/x11.ts";
import { type VideoViewer, videoViewer } from "./fixtures/video-peer.ts";
import { watcher } from "./fixtures/x11-watcher.ts";

const named = process.env.OPENBOT_TEST_BROWSER;
const chrome = detectBrowser(named ? { browser: { executable: named } } : null, realEnv());
const enabled = process.env.OPENBOT_TEST_X11 === "1" && !!process.env.DISPLAY && chrome !== null;
const SANDBOX = process.getuid?.() !== 0;
const SCREEN = { width: 1280, height: 800, scale: 1 };

async function waitFor<T>(
  what: string,
  fn: () => Promise<T | undefined | null | false> | T | undefined | null | false,
  ms = 20_000,
): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await Bun.sleep(40);
  }
  throw new Error(`timed out waiting for ${what}`);
}

describe.skipIf(!enabled)("a desktop as video", () => {
  let w: Awaited<ReturnType<typeof watcher>>;
  let driver: X11Driver;
  let video: ScreenVideo;
  let browser: Browser;
  const ended: { ids: string[]; reason: string }[] = [];
  const say = (v: VideoViewer, input: object, channel: "keys" | "pointer" = "keys") =>
    v.says(JSON.stringify({ w: 1280, h: 800, ...input }), channel);
  const buttons = (l: XEvent[]) =>
    l.filter((e) => e.type === 4 || e.type === 5).map((e) => `${e.type === 4 ? "down" : "up"}${e.detail}@${e.x},${e.y}`);
  /** A viewer whose offer the computer answered, with pictures arriving. */
  const watch = async (id: string) => {
    const v = await videoViewer(browser);
    await v.answer(await video.offer(id, v.offer, []));
    await waitFor("pictures", async () => (await v.seen()) > 3);
    return v;
  };

  beforeAll(async () => {
    w = await watcher();
    driver = new X11Driver();
    video = new ScreenVideo({
      home: mkdtempSync(join(tmpdir(), "openbot-screen-video-")),
      executable: () => chrome?.executable ?? null,
      screen: () => SCREEN,
      driver: () => driver,
      onEnded: (ids, reason) => ended.push({ ids, reason }),
      idleMs: 400,
      sandbox: SANDBOX,
    });
    browser = await chromium.launch({
      executablePath: chrome?.executable,
      headless: true,
      chromiumSandbox: SANDBOX,
      args: ["--autoplay-policy=no-user-gesture-required", "--allow-loopback-in-peer-connection"],
    });
  }, 30_000);
  afterAll(async () => {
    await video?.stopAll();
    await browser?.close();
    w?.x.close();
    await driver?.close();
  }, 15_000);

  let one: VideoViewer;

  test("the screen arrives as video at its own size, with what is on it, and keeps arriving", async () => {
    expect(video.active).toBe(false);
    // (The pointer is in the video too: it is put where the test does not look.)
    await driver.move({ x: 900, y: 120 });
    one = await watch("one");
    expect(video.active).toBe(true);
    // The test's own window is on the screen in blue; beside it the screen is dark.
    expect(await one.look(300, 300)).toEqual({ width: 1280, height: 800, colour: "blue" });
    expect((await one.look(1000, 700))?.colour).toBe("dark");
    const before = await one.seen();
    await waitFor("more pictures", async () => (await one.seen()) > before + 20, 5000);
  }, 40_000);

  test("mouse and keyboard reach the desktop only from whoever is in control", async () => {
    await w.take();
    // Not in control: what this viewer's hand does goes nowhere.
    await say(one, { kind: "move", x: 300, y: 200 }, "pointer");
    await say(one, { kind: "down", x: 300, y: 200 });
    await say(one, { kind: "up", x: 300, y: 200 });
    await say(one, { kind: "type", text: "no" });
    await Bun.sleep(400);
    expect(await w.take()).toEqual([]);

    video.control("one", true);
    await say(one, { kind: "move", x: 300, y: 200 }, "pointer");
    await waitFor("the pointer", async () => (await driver.position()).x === 300);
    expect(await driver.position()).toEqual({ x: 300, y: 200 });
    // A place is said with the size of the picture it counts in: half the size, half the numbers.
    await say(one, { kind: "move", x: 200, y: 150, w: 640, h: 400 }, "pointer");
    await waitFor("the pointer", async () => (await driver.position()).x === 400);
    expect(await driver.position()).toEqual({ x: 400, y: 300 });
    await w.take();

    // A press and its release are two things, as on one's own screen; a Shift click holds Shift around them.
    await say(one, { kind: "down", x: 320, y: 220, mods: ["Shift"] });
    await say(one, { kind: "move", x: 360, y: 240 }, "pointer");
    await say(one, { kind: "up", x: 400, y: 260 });
    await waitFor("the release", () => w.seen.some((e) => e.type === 5));
    let seen = await w.take();
    expect(buttons(seen)).toEqual(["down1@320,220", "up1@400,260"]);
    expect(seen.find((e) => e.type === 4)?.state).toBe(1);
    expect(seen.filter((e) => e.type === 2 || e.type === 3).map((e) => `${e.type === 2 ? "+" : "-"}${e.means}`)).toEqual([
      "+<shift>",
      "-<shift>",
    ]);

    // Text in any script, a named key and a shortcut.
    await say(one, { kind: "type", text: "hé中" });
    await say(one, { kind: "key", key: "Enter" });
    await say(one, { kind: "key", key: "Control+a" });
    await waitFor("the keys", () => w.seen.filter((e) => e.type === 3).length >= 6);
    seen = await w.take();
    expect(seen.filter((e) => e.type === 2).map((e) => e.means)).toEqual(["h", "é", "中", "<return>", "<ctrl>", "a"]);

    // The wheel: said in pixels, turned in whole notches, and what is left over is kept for the next
    // turn. (A notch is 120 of a page's points on this system: 90, 180 and 270 make none, one, two.)
    await say(one, { kind: "scroll", x: 300, y: 300, dx: 0, dy: 90 });
    await say(one, { kind: "scroll", x: 300, y: 300, dx: 0, dy: 90 });
    await say(one, { kind: "scroll", x: 300, y: 300, dx: 0, dy: 90 });
    await Bun.sleep(400);
    expect(buttons(await w.take())).toEqual(["down5@300,300", "up5@300,300", "down5@300,300", "up5@300,300"]);

    // What is not input is not applied, and ends nothing.
    await one.says("not words at all");
    await say(one, { kind: "nonsense" });
    await say(one, { kind: "click", x: 310, y: 310 });
    await waitFor("the click", async () => w.seen.some((e) => e.type === 5));
    expect(buttons(await w.take())).toEqual(["down1@310,310", "up1@310,310"]);
  }, 40_000);

  test("when control ends, what was held is let go on the computer", async () => {
    await say(one, { kind: "down", x: 330, y: 330 });
    await waitFor("the press", async () => w.seen.some((e) => e.type === 4));
    await w.take();
    video.control("one", false);
    await waitFor("the release", async () => w.seen.some((e) => e.type === 5));
    expect(buttons(await w.take())).toEqual(["up1@330,330"]);
    // And from then on this viewer's hand does nothing again.
    await say(one, { kind: "click", x: 340, y: 340 });
    await Bun.sleep(300);
    expect(await w.take()).toEqual([]);
  }, 20_000);

  test("each viewer has a video of their own; one that leaves ends nobody else's; with none left the hidden Chrome goes", async () => {
    const two = await watch("two");
    expect((await two.look(300, 300))?.colour).toBe("blue");
    await video.end("one");
    const before = await two.seen();
    await waitFor("pictures for the other", async () => (await two.seen()) > before + 10, 5000);
    // And whoever comes now still finds the screen being taken.
    const late = await watch("late");
    expect((await late.look(300, 300))?.colour).toBe("blue");
    // A viewer who leaves while in control: what they held is let go, as when control is taken from them.
    video.control("two", true);
    await w.take();
    await say(two, { kind: "down", x: 350, y: 350 });
    await waitFor("the press", () => w.seen.some((e) => e.type === 4));
    await w.take();
    await video.end("two");
    await waitFor("the release", () => w.seen.some((e) => e.type === 5));
    expect(buttons(await w.take())).toEqual(["up1@350,350"]);
    await video.end("late");
    await waitFor("the hidden Chrome to go", () => !video.active, 5000);
    expect(ended).toEqual([]);
    // Asked again, it starts again.
    const three = await watch("three");
    expect((await three.look(300, 300))?.colour).toBe("blue");
    await video.stopAll();
    expect(video.active).toBe(false);
  }, 60_000);
});
