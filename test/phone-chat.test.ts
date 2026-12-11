// A chat on a phone (PLAN 159c, the canvas's Phone page): back (with how many other chats wait unread), the bot
// (its page) and ⋯ (the model) float over the messages; Watch floats above the composer while the bot works;
// opening a chat does not bring up the keyboard. A bot's own window keeps its row, with no way to the list.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Browser, chromium } from "playwright-core";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { webRoutes } from "../src/server/web.ts";
import type { BotDTO } from "../src/shared/api.ts";
import { type FakeComputer, fakeComputer, waitFor } from "./fixtures/fake-computer.ts";

const chrome = detectBrowser(null, realEnv());

describe.skipIf(!chrome)("a chat on a phone", () => {
  let f: FakeComputer;
  let browser: Browser;
  let writer: BotDTO;

  const open = async (width: number, hash: string) => {
    const ctx = await browser.newContext({ viewport: { width, height: 874 }, isMobile: width < 600, hasTouch: width < 600 });
    const [name, value] = f.cookie().split("=");
    await ctx.addCookies([{ name, value, url: f.app.url }]);
    const page = await ctx.newPage();
    await page.goto(`${f.app.url}/${hash}`);
    await page.locator(".composer textarea").waitFor();
    return page;
  };

  beforeAll(async () => {
    f = await fakeComputer({ routes: await webRoutes() });
    await f.connect();
    writer = await f.bot("Writer", { computerId: f.computerId, permissions: { shell: "allow" } });
    // Another bot's reply that nobody has read yet.
    const planner = await f.bot("Planner");
    await f.api("POST", `/api/bots/${planner.id}/inbox`, { text: "/say Your week is planned." });
    await waitFor(async () => (await f.api("GET", `/api/bots/${planner.id}`)).body.state === "idle");
    browser = await chromium.launch({ executablePath: chrome?.executable, headless: true });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    await f?.stop();
  });

  test("back (with the other chat that waits unread), the bot and ⋯ float over the chat; nothing else is at its top", async () => {
    const page = await open(402, `#/bots/${writer.id}`);
    try {
      const back = page.getByRole("link", { name: "Back to your bots, 1 unread" });
      expect(await back.getAttribute("href")).toBe("#/");
      // The top floats: the messages begin under it and scroll under it.
      expect(await page.locator(".phone-head").evaluate((el) => getComputedStyle(el).position)).toBe("absolute");
      // Its computer, the Details button and the model's pill are not in a phone's top row.
      expect(await page.locator(".chat-head .computer-chip, .chat-head .pill").count()).toBe(0);
      expect(await page.getByRole("button", { name: "Details" }).count()).toBe(0);
      // ⋯ holds the model.
      await page.getByRole("button", { name: /^The model: / }).click();
      expect(await page.getByRole("menuitemradio").count()).toBeGreaterThan(0);
      await page.keyboard.press("Escape");
      // The bot opens its page.
      await page.getByRole("button", { name: "Writer's page" }).click();
      await page.locator(".side-panel").waitFor();
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test("opening a chat on a phone does not bring up the keyboard; a wide window still puts the cursor in the composer", async () => {
    const focused = () => (document.activeElement as HTMLElement | null)?.tagName;
    const phone = await open(402, `#/bots/${writer.id}`);
    try {
      await phone.waitForTimeout(500);
      expect(await phone.evaluate(focused)).not.toBe("TEXTAREA");
    } finally {
      await phone.context().close();
    }
    const wide = await open(1200, `#/bots/${writer.id}`);
    try {
      await waitFor(async () => (await wide.evaluate(focused)) === "TEXTAREA");
    } finally {
      await wide.context().close();
    }
  }, 60_000);

  test("while the bot works, Watch floats above the composer", async () => {
    // A command that does not end: the bot keeps working.
    f.onCall = () => undefined;
    await f.api("POST", `/api/bots/${writer.id}/inbox`, { text: "/sh sleep 600" });
    await waitFor(async () => (await f.api("GET", `/api/bots/${writer.id}`)).body.state === "running");
    const page = await open(402, `#/bots/${writer.id}`);
    try {
      const watch = page.locator(".watch-float");
      await watch.waitFor();
      const at = (await watch.boundingBox())!;
      const composer = (await page.locator(".composer-box").boundingBox())!;
      expect(at.y + at.height).toBeLessThanOrEqual(composer.y);
      expect(await page.locator(".chat-head", { hasText: "Watch" }).count()).toBe(0);
    } finally {
      await page.context().close();
    }
  }, 60_000);
});
