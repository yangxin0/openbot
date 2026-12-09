// Opening a picture of a chat in a real browser: it shows over the chat, never as a page of its
// own (browsers open no `data:` address as a page: it was blank).

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { UserMessage } from "@earendil-works/pi-ai";
import { type Browser, type BrowserContext, chromium, type Page } from "playwright-core";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { webRoutes } from "../src/server/web.ts";
import type { BotDTO } from "../src/shared/api.ts";
import { type FakeComputer, fakeComputer, waitFor } from "./fixtures/fake-computer.ts";
import { storeChat } from "./fixtures/messages.ts";

const chrome = detectBrowser(null, realEnv());
let f: FakeComputer;
let browser: Browser;
let ctx: BrowserContext;
let page: Page;
let bot: BotDTO;
let tall = "";
let small = "";

const view = () => page.locator(".picture-dialog");
const shown = () => page.locator(".picture-area img");
const thumb = (n: number) => page.locator(".user-pictures").first().locator("button").nth(n);
/** The picture's size and its place in the window. */
const box = async () => {
  const b = await shown().boundingBox();
  if (!b) throw new Error("no picture");
  return { x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) };
};
const sized = (width: number, height: number) =>
  waitFor(async () => {
    // Until its size is known it is there, but not to be seen.
    if (!(await shown().isVisible())) return false;
    const b = await shown().boundingBox();
    return !!b && Math.abs(b.width - width) <= 1 && Math.abs(b.height - height) <= 1;
  });
const gone = () => waitFor(async () => (await view().count()) === 0);
const send = (text: string, images: string[]) =>
  f.api("POST", `/api/bots/${bot.id}/inbox`, { text, images: images.map((data) => ({ mediaType: "image/png", data })) });

/** A picture of stripes, as PNG. */
const draw = (width: number, height: number) =>
  page.evaluate(
    ([w, h]) => {
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      const g = c.getContext("2d") as CanvasRenderingContext2D;
      for (let y = 0; y < h; y += 20) {
        g.fillStyle = `hsl(${(y / h) * 300} 70% 60%)`;
        g.fillRect(0, y, w, 20);
      }
      return c.toDataURL("image/png").split(",")[1];
    },
    [width, height] as const,
  );

beforeAll(async () => {
  if (!chrome) return;
  f = await fakeComputer({ routes: await webRoutes() });
  bot = await f.bot("Pal", { permissions: { shell: "allow", write: "allow", browser: "allow", desktop: "allow" } });
  browser = await chromium.launch({ executablePath: chrome.executable, headless: true });
  ctx = await browser.newContext({ viewport: { width: 1200, height: 800 } });
  const [name, value] = f.cookie().split("=");
  await ctx.addCookies([{ name, value, url: f.app.url }]);
  page = await ctx.newPage();
  tall = await draw(700, 1480);
  small = await draw(200, 100);
  expect((await send("look", [tall, small])).status).toBe(202);
  await page.goto(`${f.app.url}/#/bots/${bot.id}`);
  await page.locator(".user-pictures img").nth(1).waitFor();
}, 60_000);

afterAll(async () => {
  if (!chrome) return;
  await browser?.close();
  await f.stop();
}, 15_000);

describe.skipIf(!chrome)("opening a picture", () => {
  test("all of it first, over the chat, in no page of its own", async () => {
    await thumb(0).click();
    // 800 high: 60 for the top row, 24 under it.
    await sized(339, 716);
    expect(ctx.pages()).toHaveLength(1);
    expect(page.url()).toBe(`${f.app.url}/#/bots/${bot.id}`);
    expect(await page.locator(".picture-caption").textContent()).toStartWith("You sent this, Today ");
    const b = await box();
    expect(b.y).toBe(60);
    expect(Math.abs(b.x + b.width / 2 - 600)).toBeLessThanOrEqual(1);
    // The live view's neutral greys, never a palette of its own (the canvas's "Opening a picture" board).
    const look = await page.evaluate(() => {
      const css = (sel: string) => getComputedStyle(document.querySelector(sel) as Element);
      return { ground: css(".picture-dialog").backgroundColor, words: css(".picture-dialog").color, top: css(".picture-top").color };
    });
    expect(look).toEqual({ ground: "rgb(20, 20, 20)", words: "rgb(242, 242, 242)", top: "rgb(163, 163, 163)" });
  }, 30_000);

  test("a click shows its full size at that spot, another fits it again", async () => {
    const before = await box();
    const spot = { x: before.x + before.width * 0.5, y: before.y + before.height * 0.75 };
    await page.mouse.click(spot.x, spot.y);
    await sized(700, 1480);
    const now = await box();
    // What was clicked is in the middle of the room under the top row.
    expect(Math.abs(now.y + 1480 * 0.75 - (60 + 740 / 2))).toBeLessThanOrEqual(2);
    await page.mouse.wheel(0, -2000);
    await waitFor(async () => (await box()).y === 60);
    await page.getByRole("button", { name: "Fit it in the window" }).click();
    await sized(339, 716);
  }, 30_000);

  test("a picture wider than the window is all there at full size", async () => {
    await page.setViewportSize({ width: 500, height: 400 });
    await sized(149, 316);
    await page.getByRole("button", { name: "Show it at full size" }).click({ position: { x: 6, y: 6 } });
    await sized(700, 1480);
    const b = await box();
    expect([b.x, b.y]).toEqual([0, 60]);
    await page.keyboard.press("Enter");
    await page.setViewportSize({ width: 1200, height: 800 });
    await sized(339, 716);
  }, 30_000);

  test("the arrows, and the arrow keys, go through the message's pictures", async () => {
    const count = () => page.locator(".picture-count > span").textContent();
    expect(await count()).toBe("1 of 2");
    await page.getByLabel("Next picture").click();
    // A small one is never blown up, and does not react to a click.
    await sized(200, 100);
    expect(await count()).toBe("2 of 2");
    const b = await box();
    await page.mouse.click(b.x + 20, b.y + 20);
    await page.waitForTimeout(100);
    expect(await box()).toEqual(b);
    await page.keyboard.press("ArrowRight");
    await sized(339, 716);
    expect(await count()).toBe("1 of 2");
    await page.keyboard.press("ArrowLeft");
    await sized(200, 100);
  }, 30_000);

  test("the ways out: Escape, the button, a click beside the picture", async () => {
    await page.keyboard.press("Escape");
    await gone();
    for (const out of [() => page.getByLabel("Close").click(), () => page.mouse.click(40, 400)]) {
      await thumb(1).focus();
      await page.keyboard.press("Enter");
      await sized(200, 100);
      await out();
      await gone();
    }
    expect(await page.evaluate(() => document.activeElement?.className)).toBe("picture-button");
  }, 30_000);

  test("saving it", async () => {
    await thumb(1).click();
    await sized(200, 100);
    const wait = page.waitForEvent("download");
    await page.getByLabel("Save").click();
    const file = await wait;
    expect(file.suggestedFilename()).toMatch(/^picture-\d{4}-\d\d-\d\d-2\.png$/);
    expect(readFileSync(await file.path()).toString("base64")).toBe(small);
    await page.keyboard.press("Escape");
    await gone();
  }, 30_000);

  test("a broken picture says so", async () => {
    // A stored picture that cannot be shown (pi itself leaves out one it cannot read, so it is written here).
    const broken = Buffer.from(Buffer.from(small, "base64").subarray(0, 40)).toString("base64");
    const said: UserMessage = {
      role: "user",
      content: [
        { type: "text", text: "and this" },
        { type: "image", data: broken, mimeType: "image/png" },
      ],
      timestamp: Date.now(),
    };
    for (const row of storeChat(f.app.store, bot.id, [said])) f.app.runner.tell(row);
    const it = page.locator(".user-pictures").nth(1).locator("button");
    await it.waitFor();
    await it.focus();
    await page.keyboard.press("Enter");
    await page.getByText("This picture can’t be shown.").waitFor();
    expect(await page.getByLabel("Save").count()).toBe(0);
    expect(await page.locator(".picture-count").count()).toBe(0);
    await page.keyboard.press("Escape");
    await gone();
  }, 30_000);

  test("pictures not sent yet", async () => {
    await page.locator(".composer input[type=file]").setInputFiles([
      { name: "a.png", mimeType: "image/png", buffer: Buffer.from(tall, "base64") },
      { name: "note.txt", mimeType: "text/plain", buffer: Buffer.from("hi") },
      { name: "b.png", mimeType: "image/png", buffer: Buffer.from(small, "base64") },
    ]);
    await page.locator(".attachment img[alt='b.png']").click();
    await sized(200, 100);
    expect(await page.locator(".picture-count > span").textContent()).toBe("2 of 2");
    expect(await page.locator(".picture-caption").textContent()).toBe("Not sent yet");
    await page.keyboard.press("Escape");
    await gone();
    // Taking one away again is still its own button.
    await page.getByLabel("Remove b.png").click();
    expect(await view().count()).toBe(0);
    await page.getByLabel("Remove a.png").click();
    await page.getByLabel("Remove note.txt").click();
  }, 30_000);

  test("a screenshot in a bot's steps stays open when the steps fold", async () => {
    let finish = () => {};
    f.onCall = (call) => {
      if (call.tool !== "shell") return { text: "seen", picture: tall };
      finish = () => f.send({ t: "tool.result", id: call.id, isError: false, content: [{ type: "text", text: "done" }] });
      return undefined;
    };
    await send("/desktop screenshot {}", []);
    const fold = page.locator(".steps-toggle").last();
    await fold.click();
    const step = page.locator(".step-list details").last();
    await step.locator("summary").click();
    await step.locator(".tool-image").click();
    await sized(339, 716);
    expect(await page.locator(".picture-caption").textContent()).toStartWith("Pal: ");
    await send("/sh sleep", []);
    await waitFor(() => f.got.some((m) => m.t === "tool.call" && m.tool === "shell"));
    finish();
    await waitFor(async () => (await f.api("GET", `/api/bots/${bot.id}`)).body.state === "idle");
    await sized(339, 716);
    await page.keyboard.press("Escape");
    await gone();
  }, 30_000);

  test("on a phone: less room beside it, and a swipe for the next", async () => {
    const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const [name, value] = f.cookie().split("=");
    await phone.addCookies([{ name, value, url: f.app.url }]);
    const before = page;
    page = await phone.newPage();
    try {
      await page.goto(`${f.app.url}/#/bots/${bot.id}`);
      await thumb(0).tap();
      await sized(360, 760);
      // What the page is told of fingers, for when this fails on a system that is not at hand.
      await page.evaluate(() => {
        const log: string[] = [];
        Object.assign(window, { touchLog: log });
        for (const t of ["pointerdown", "pointerup", "pointercancel", "touchstart", "touchend", "touchcancel", "click"])
          document.addEventListener(t, (e) => log.push(`${t} ${(e.target as Element).closest("button")?.ariaLabel}`), true);
      });
      const cdp = await phone.newCDPSession(page);
      const at = (x: number) => [{ x, y: 400 }];
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at(300) });
      for (const x of [260, 220, 160, 100]) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: at(x) });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await sized(200, 100);
      expect(await page.locator(".picture-count > span").textContent()).toBe("2 of 2");
      // The tap right after it counts: Chrome on Linux, Windows and Android ignores one that stops a glide.
      await page.getByLabel("Previous picture").tap();
      await sized(360, 760).catch(async () => {
        const seen = await page.evaluate(() => [
          document.querySelector(".picture-count")?.textContent,
          document.querySelector(".picture-area img")?.getAttribute("style"),
          ...(window as unknown as { touchLog: string[] }).touchLog,
        ]);
        throw new Error(`The tap after a swipe: ${seen.join(", ")}`);
      });
      await shown().tap();
      await sized(700, 1480);
    } finally {
      page = before;
      await phone.close();
    }
  }, 30_000);
});
