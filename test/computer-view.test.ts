// Live view on the computer: Chrome's screencast of a bot's tab (following
// tab switches), desktop captures, pacing (at most two unacknowledged
// frames, newest wins), and ending with a reason.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BrowserManager } from "../src/computer/browser.ts";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { type Button, Desktop, type InputDriver, type Point } from "../src/computer/desktop.ts";
import { ViewManager } from "../src/computer/view.ts";
import type { ComputerToServer } from "../src/shared/protocol.ts";

const chrome = detectBrowser(null, realEnv(), false);

async function waitFor<T>(fn: () => T | undefined | null | false, ms = 8000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = fn();
    if (v) return v;
    await Bun.sleep(20);
  }
  throw new Error("timed out");
}

describe.skipIf(!chrome)("browser view", () => {
  let dir: string;
  let bm: BrowserManager;
  const site = Bun.serve({
    port: 0,
    fetch: (req) =>
      new Response(
        new URL(req.url).pathname === "/other"
          ? "<!doctype html><title>Other</title><h1 style='color:red'>Other tab</h1>"
          : `<!doctype html><title>Counter</title><p id="n">0</p><button onclick="n.textContent=+n.textContent+1">Add</button>`,
        { headers: { "content-type": "text/html" } },
      ),
  });

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "openbot-view-"));
    bm = new BrowserManager(chrome, dir, { headless: true });
  });
  afterAll(async () => {
    await bm.closeAll();
    site.stop(true);
    rmSync(dir, { recursive: true, force: true });
  }, 15_000);

  test("a bot without an open browser has nothing to show", async () => {
    const sent: ComputerToServer[] = [];
    const views = new ViewManager(
      (m) => sent.push(m),
      () => bm,
      () => undefined,
    );
    views.start({ t: "view.start", id: "v0", botId: "nobody", source: "browser", maxWidth: 800, fps: 2 });
    expect(await waitFor(() => sent[0])).toEqual({ t: "view.end", id: "v0", reason: "The bot has not opened its browser yet." });
  });

  test("screencast frames, at most two unacknowledged, following the active tab", async () => {
    await bm.exec("b1", "navigate", { url: `http://127.0.0.1:${site.port}/` });
    const sent: ComputerToServer[] = [];
    const views = new ViewManager(
      (m) => sent.push(m),
      () => bm,
      () => undefined,
    );
    views.start({ t: "view.start", id: "v1", botId: "b1", source: "browser", maxWidth: 800, fps: 4 });
    const frames = () => sent.filter((m) => m.t === "view.frame") as Extract<ComputerToServer, { t: "view.frame" }>[];
    const first = await waitFor(() => frames()[0]);
    expect(first).toMatchObject({ id: "v1", seq: 1, mime: "image/jpeg" });
    expect(first.width).toBeGreaterThan(0);
    expect(first.data.startsWith("/9j/")).toBe(true);

    // Without acknowledgements, changes on the page send no more than two frames.
    for (let i = 0; i < 6; i++) {
      await bm.activePage("b1")!.click("button");
      await Bun.sleep(120);
    }
    expect(frames().length).toBeLessThanOrEqual(2);
    views.ack("v1", 2);
    await waitFor(() => frames().length >= 3);

    // The bot switches to a new tab: the view follows.
    const before = frames().length;
    views.ack("v1", frames().length);
    await bm.exec("b1", "new_tab", { url: `http://127.0.0.1:${site.port}/other` });
    await waitFor(() => frames().length > before);
    // A settled frame has the page's viewport as its size (the coordinates input uses).
    expect(frames().at(-1)).toMatchObject({ width: 1280, height: 800 });

    // The owner takes over: a click at the button's place in the picture presses it.
    await bm.exec("b1", "switch_tab", { tab_id: "tab-1" });
    const page = bm.activePage("b1")!;
    const box = (await page.locator("button").boundingBox())!;
    await views.input("v1", { kind: "click", x: box.x + box.width / 2, y: box.y + box.height / 2 });
    await waitFor(async () => (await page.locator("#n").textContent()) !== "0" || null);
    expect(Number(await page.locator("#n").textContent())).toBeGreaterThan(0);

    views.stop("v1");
    const after = frames().length;
    await bm.exec("b1", "navigate", { url: `http://127.0.0.1:${site.port}/` });
    await Bun.sleep(500);
    expect(frames().length).toBe(after);
  }, 30_000);
});

describe("desktop view", () => {
  class Driver implements InputDriver {
    resized: string[] = [];
    async capture() {
      return "/tmp/shot.png";
    }
    async resize(_p: string, w: number, h: number, format: "png" | "jpeg" = "png") {
      this.resized.push(`${w}x${h} ${format}`);
      return Buffer.from([0xff, 0xd8, 0xff]);
    }
    async crop() {
      return Buffer.alloc(0);
    }
    async cleanup() {}
    async position(): Promise<Point> {
      return { x: 0, y: 0 };
    }
    async move() {}
    async click(_p: Point, _b: Button) {}
    async button() {}
    async drag() {}
    async scroll(_p: Point, _dx: number, _dy: number, _m: string[]) {}
    async type(_t: string) {}
    async key(_k: string[], _d: boolean | "press") {}
  }

  test("captures as JPEG at the view's width, with the screen size for input", async () => {
    const driver = new Driver();
    const desktop = new Desktop({ driver: "macos", width: 1512, height: 982, scale: 2, screen: true, input: true }, driver);
    const sent: ComputerToServer[] = [];
    const views = new ViewManager(
      (m) => sent.push(m),
      () => undefined,
      () => desktop,
    );
    views.start({ t: "view.start", id: "d1", botId: "b1", source: "desktop", maxWidth: 756, fps: 2 });
    const f = await waitFor(() => sent.find((m) => m.t === "view.frame"));
    expect(f).toMatchObject({ mime: "image/jpeg", width: 1512, height: 982, data: Buffer.from([0xff, 0xd8, 0xff]).toString("base64") });
    expect(driver.resized[0]).toBe("756x491 jpeg");
    // No acknowledgements: it stops at two.
    await Bun.sleep(1600);
    expect(sent.filter((m) => m.t === "view.frame").length).toBe(2);
    views.stopAll();
  });

  test("taking over the desktop: clicks, scrolling in lines, keys by name", async () => {
    const log: string[] = [];
    const driver = new Driver();
    driver.click = async (p: Point, b: Button) => {
      log.push(`click ${b} ${p.x},${p.y}`);
    };
    driver.scroll = async (p: Point, dx: number, dy: number) => {
      log.push(`scroll ${dx},${dy} at ${p.x},${p.y}`);
    };
    driver.key = async (keys: string[]) => {
      log.push(`key ${keys.join("+")}`);
    };
    driver.type = async (t: string) => {
      log.push(`type ${t}`);
    };
    const desktop = new Desktop({ driver: "macos", width: 1512, height: 982, scale: 2, screen: true, input: true }, driver);
    const views = new ViewManager(
      () => {},
      () => undefined,
      () => desktop,
    );
    views.start({ t: "view.start", id: "d3", botId: "b", source: "desktop", maxWidth: 800, fps: 1 });
    await views.input("d3", { kind: "click", x: 700, y: 400, button: "right" });
    await views.input("d3", { kind: "scroll", x: 10, y: 10, dx: 0, dy: 250 });
    await views.input("d3", { kind: "key", key: "Control+a" });
    await views.input("d3", { kind: "type", text: "hi" });
    views.stopAll();
    expect(log).toEqual(["click right 700,400", "scroll 0,3 at 10,10", "key ctrl+a", "type hi"]);
  });

  test("a screen the agent may not see ends the view", async () => {
    const desktop = new Desktop({ driver: "macos", width: 1512, height: 982, scale: 2, screen: false, input: true }, new Driver());
    const sent: ComputerToServer[] = [];
    new ViewManager(
      (m) => sent.push(m),
      () => undefined,
      () => desktop,
    ).start({ t: "view.start", id: "d2", botId: "b", source: "desktop", maxWidth: 800, fps: 1 });
    expect(await waitFor(() => sent[0])).toEqual({ t: "view.end", id: "d2", reason: "This computer does not let OpenBot see its screen." });
  });
});
