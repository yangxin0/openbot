// A bot's page is 1440 × 900, a size sites are made for (the canvas's "Watching a bot work"
// board): at 1280 × 800 a site made for a wider screen was cut off on the right. What the bot
// itself is shown stays a picture of 1280 × 800, small enough for every model to take whole,
// and the positions it points at count in that picture: a click lands on what the picture
// shows there. "zoom" shows a part of what is in view, also on a page that was scrolled (it
// returned a blank picture there).

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BrowserManager, PICTURE, VIEWPORT } from "../src/computer/browser.ts";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { jpegPixelsOf } from "./png.ts";

const cap = detectBrowser(null, realEnv());
let server: ReturnType<typeof Bun.serve>;
let browser: BrowserManager;
let dir: string;
let base = "";

type Colour = [number, number, number];
const RED: Colour = [255, 0, 0];
const GREEN: Colour = [0, 255, 0];
const BLUE: Colour = [0, 0, 255];
const YELLOW: Colour = [255, 255, 0];
const WHITE: Colour = [255, 255, 255];

const block = (left: number, top: number, color: string) =>
  `<div style="position:absolute;left:${left}px;top:${top}px;width:720px;height:450px;background:${color}"></div>`;
const PAGES: Record<string, string> = {
  // A site made for a screen 1400 wide.
  "/wide": `<!doctype html><title>Wide</title><body style="margin:0"><div style="min-width:1400px;height:80px;background:#ddd"></div></body>`,
  // Quarters of the first screenful and of the one a thousand pixels down, and a button near
  // the first one's bottom right corner. It writes down where the pointer goes.
  // Its scrollbars are styled, so Chrome draws them whatever the system's style (none with a trackpad on a Mac).
  "/grid": `<!doctype html><title>Grid</title><style>::-webkit-scrollbar{width:15px;height:15px}::-webkit-scrollbar-thumb{background:#888}</style><body style="margin:0;height:3000px;background:#fff">
    ${block(0, 0, "#f00")}${block(720, 450, "#00f")}${block(0, 1000, "#0f0")}${block(720, 1450, "#ff0")}
    <button style="position:absolute;left:1300px;top:820px;width:120px;height:60px" onclick="document.title = 'clicked'">Go</button>
    <script>
      window.seen = [];
      for (const kind of ["mousemove", "mousedown", "mouseup"]) addEventListener(kind, (e) => seen.push([kind, e.clientX, e.clientY]));
    </script></body>`,
};

beforeAll(() => {
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (req) => new Response(PAGES[new URL(req.url).pathname] ?? "not found", { headers: { "content-type": "text/html" } }),
  });
  base = `http://127.0.0.1:${server.port}`;
  dir = mkdtempSync(join(tmpdir(), "openbot-picture-"));
  browser = new BrowserManager(cap, dir);
});

afterAll(async () => {
  await browser.closeAll();
  server.stop(true);
  rmSync(dir, { recursive: true, force: true });
}, 15_000);

const picture = async (member: "screenshot" | "zoom", input: object = {}) => {
  const r = await browser.exec("bot", member, input);
  const image = r.content.find((c) => c.type === "image") as { data: string; mediaType: string } | undefined;
  if (!image) throw new Error(JSON.stringify(r.content).slice(0, 300));
  // JPEG: a page with a photo behind it was a 1.1 MB PNG, 31 s on a computer's link (PLAN 158).
  expect(image.mediaType).toBe("image/jpeg");
  return jpegPixelsOf(Buffer.from(image.data, "base64"));
};
const page = () => {
  const p = browser.pageOf("bot");
  if (!p) throw new Error("no page");
  return p;
};
const seen = () => page().evaluate(() => (window as unknown as { seen: [string, number, number][] }).seen);
const forget = () =>
  page().evaluate(() => {
    (window as unknown as { seen: unknown[] }).seen.length = 0;
  });

describe.skipIf(!cap)("a bot's page and the picture of it", () => {
  test("the page is 1440 × 900: a site made for a wide screen is not cut off", async () => {
    expect(VIEWPORT).toEqual({ width: 1440, height: 900 });
    await browser.exec("bot", "navigate", { url: `${base}/wide` });
    const size = await page().evaluate(() => ({
      width: innerWidth,
      height: innerHeight,
      needs: document.documentElement.scrollWidth,
      ratio: devicePixelRatio,
    }));
    expect(size).toEqual({ width: 1440, height: 900, needs: 1440, ratio: 1 });
  }, 60_000);

  test("the bot is shown the whole page as a picture of 1280 × 800", async () => {
    expect(PICTURE).toEqual({ width: 1280, height: 800 });
    await browser.exec("bot", "navigate", { url: `${base}/grid` });
    const shot = await picture("screenshot");
    expect([shot.width, shot.height]).toEqual([1280, 800]);
    // The quarters are where the whole page, made smaller, puts them (not where a cut-out would).
    expect(shot.at(100, 100)).toEqual(RED);
    expect(shot.at(630, 390)).toEqual(RED);
    expect(shot.at(650, 395)).toEqual(WHITE);
    expect(shot.at(660, 420)).toEqual(BLUE);
    expect(shot.at(1140, 780)).toEqual(BLUE);
    expect(shot.at(1200, 100)).toEqual(WHITE);
    // The page's scrollbars, 15 of its points (Playwright hid them all): along the right edge, and along the
    // bottom too, since the quarters fill 1440 points and the scrollbar takes 15 of them.
    expect(shot.at(1275, 420)).not.toEqual(BLUE);
    expect(shot.at(1000, 795)).not.toEqual(BLUE);
  }, 60_000);

  test("a position the bot points at counts in that picture: a click lands on what it shows there", async () => {
    await browser.exec("bot", "navigate", { url: `${base}/grid` });
    // The button is at 1300 to 1420 across and 820 to 880 down the page: in the picture, around (1209, 756).
    const r = await browser.exec("bot", "left_click", { target: { type: "coordinate", x: 1209, y: 756 } });
    expect(JSON.stringify(r.content)).toContain("Clicked at (1209, 756).");
    expect(await page().title()).toBe("clicked");
  }, 60_000);

  test("pointing, dragging and scrolling use the picture's positions too", async () => {
    await browser.exec("bot", "navigate", { url: `${base}/grid` });
    const near = (got: [string, number, number] | undefined, kind: string, x: number, y: number) => {
      expect(got?.[0]).toBe(kind);
      expect(Math.abs((got?.[1] ?? -99) - x)).toBeLessThanOrEqual(1);
      expect(Math.abs((got?.[2] ?? -99) - y)).toBeLessThanOrEqual(1);
    };
    await forget();
    await browser.exec("bot", "hover", { target: { type: "coordinate", x: 640, y: 400 } });
    near((await seen()).at(-1), "mousemove", 720, 450);
    await forget();
    await browser.exec("bot", "left_click_drag", { from: { x: 128, y: 80 }, target: { x: 1152, y: 720 } });
    near(
      (await seen()).find((e) => e[0] === "mousedown"),
      "mousedown",
      144,
      90,
    );
    near(
      (await seen()).find((e) => e[0] === "mouseup"),
      "mouseup",
      1296,
      810,
    );
    // Scrolling without a place puts the pointer in the middle of the page.
    await forget();
    await browser.exec("bot", "scroll", { scroll_direction: "down", scroll_amount: 1 });
    near(
      (await seen()).find((e) => e[0] === "mousemove"),
      "mousemove",
      720,
      450,
    );
    expect(await page().evaluate(() => scrollY)).toBeGreaterThan(0);
  }, 60_000);

  test("on a scrolled page the picture and zoom show what is in view", async () => {
    await browser.exec("bot", "navigate", { url: `${base}/grid` });
    await page().evaluate(() => scrollTo(0, 1000));
    const shot = await picture("screenshot");
    expect([shot.width, shot.height]).toEqual([1280, 800]);
    expect(shot.at(100, 100)).toEqual(GREEN);
    expect(shot.at(660, 420)).toEqual(YELLOW);
    // The lower right quarter of the picture, made as large as a picture may be.
    const zoom = await picture("zoom", { region: [640, 400, 1280, 800] });
    expect([zoom.width, zoom.height]).toEqual([1280, 800]);
    for (const [x, y] of [
      [20, 20],
      [640, 400],
      [1240, 760],
    ])
      expect(zoom.at(x, y)).toEqual(YELLOW);
    // A small part: four times as large at most, and of what is in view, not of the page's top.
    const part = await picture("zoom", { region: [0, 0, 160, 100] });
    expect([part.width, part.height]).toEqual([720, 450]);
    expect(part.at(360, 225)).toEqual(GREEN);
  }, 60_000);
});
