// Your bots on a phone (PLAN 159b, the canvas's Phone page): a screen of its own instead of a drawer, you and +
// floating at the top, Search at the bottom; a bot's chat takes the whole screen, with a way back; a finger held
// on a bot opens its menu (a phone has no right-click). A wide window keeps the list beside the chat.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Browser, chromium, type Page } from "playwright-core";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { webRoutes } from "../src/server/web.ts";
import type { BotDTO } from "../src/shared/api.ts";
import { type FakeComputer, fakeComputer, waitFor } from "./fixtures/fake-computer.ts";

const chrome = detectBrowser(null, realEnv());

describe.skipIf(!chrome)("your bots on a phone", () => {
  let f: FakeComputer;
  let browser: Browser;
  let writer: BotDTO;

  /** A page as a phone (or a wide window) shows it, signed in. */
  const open = async (width: number, hash = "") => {
    const ctx = await browser.newContext({ viewport: { width, height: 874 }, isMobile: width < 600, hasTouch: width < 600 });
    const [name, value] = f.cookie().split("=");
    await ctx.addCookies([{ name, value, url: f.app.url }]);
    const page = await ctx.newPage();
    await page.goto(`${f.app.url}/${hash}`);
    return page;
  };
  /** A finger on the screen at (x, y) for `ms`. */
  const touch = async (page: Page, x: number, y: number, ms: number) => {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    await page.waitForTimeout(ms);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };

  beforeAll(async () => {
    f = await fakeComputer({ routes: await webRoutes() });
    writer = await f.bot("Writer");
    await f.bot("Planner");
    // A long last line: a preview never makes the screen wider.
    await f.api("POST", `/api/bots/${writer.id}/inbox`, { text: `/say ${"A long answer that goes on and on ".repeat(8)}` });
    browser = await chromium.launch({ executablePath: chrome?.executable, headless: true });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    await f?.stop();
  });

  test("the first screen is your bots, the whole width; you and + at the top, Search at the bottom", async () => {
    const page = await open(402);
    try {
      await page.locator(".phone-list .nav-row").first().waitFor();
      // No chat opens by itself, and there is no drawer and no menu button.
      await page.waitForTimeout(500);
      expect(await page.evaluate(() => location.hash)).toBe("");
      expect(await page.locator("main").count()).toBe(0);
      const list = (await page.locator(".phone-list").boundingBox())!;
      expect([list.x, list.width]).toEqual([0, 402]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(402);
      // You (Settings) at the top left, + at the top right.
      const you = page.getByRole("link", { name: "You: settings" });
      expect(await you.getAttribute("href")).toBe("#/settings");
      const plus = page.getByRole("button", { name: "New bot" });
      expect((await plus.boundingBox())!.x).toBeGreaterThan(300);
      await plus.click();
      expect((await page.getByRole("menuitem").allTextContents()).map((t) => t.trim())).toEqual(["Create a bot", "Browse templates"]);
      await page.keyboard.press("Escape");
      // Search at the bottom finds a bot by its name.
      const search = page.getByLabel("Search bots");
      expect((await search.boundingBox())!.y).toBeGreaterThan(780);
      await search.fill("plan");
      await waitFor(async () => (await page.locator(".phone-list .nav-row").count()) === 1);
      expect(await page.locator(".phone-list .nav-name").allTextContents()).toEqual(["Planner"]);
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test("a bot's chat takes the whole screen, and the round button goes back to your bots", async () => {
    const page = await open(402);
    try {
      await page.locator(".phone-list .nav-row", { hasText: "Writer" }).click();
      await page.locator(".composer textarea").waitFor();
      expect(await page.locator("nav.sidebar").count()).toBe(0);
      await page.getByRole("link", { name: "Back to your bots" }).click();
      await page.locator(".phone-list .nav-row").first().waitFor();
      expect(await page.evaluate(() => location.hash)).toBe("#/");
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test("a finger held on a bot opens its menu; a quick tap opens its chat", async () => {
    const page = await open(402);
    try {
      const row = page.locator(".phone-list .nav-row", { hasText: "Planner" });
      await row.waitFor();
      const box = (await row.boundingBox())!;
      await touch(page, box.x + 60, box.y + box.height / 2, 800);
      // It stays open after the finger is lifted.
      await page.waitForTimeout(300);
      await page.getByRole("menu").waitFor();
      expect(await page.getByRole("menuitem", { name: /Pin/ }).count()).toBe(1);
      // The tap that ended the hold opened no chat.
      expect(await page.evaluate(() => location.hash)).toBe("");
      await page.keyboard.press("Escape");
      await page.getByRole("menu").waitFor({ state: "detached" });
      await row.tap();
      await page.locator(".composer textarea").waitFor();
      expect(await page.getByRole("menu").count()).toBe(0);
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test("a wide window keeps your bots beside the chat, and opens the first bot", async () => {
    const page = await open(1200);
    try {
      await page.locator(".composer textarea").waitFor();
      expect(await page.locator("nav.sidebar").count()).toBe(1);
      expect(await page.locator(".phone-list, .phone-bar").count()).toBe(0);
      expect(await page.evaluate(() => location.hash)).toMatch(/^#\/bots\//);
    } finally {
      await page.context().close();
    }
  }, 60_000);
});
