// "New window" in a bot's menu (the canvas's "Right-click on a bot" board): in the desktop
// app, a bot's chat in a window of its own. The window is the same web app, told by its
// address (?window=bot) to draw the chat alone. The desktop app's side is in
// apps/desktop/test/smoke.e2e.mts; here the bridge is a stand-in that writes down what it is asked.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Browser, type BrowserContext, chromium, type Page } from "playwright-core";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import { webRoutes } from "../src/server/web.ts";
import type { BotDTO } from "../src/shared/api.ts";

const chrome = detectBrowser(null, realEnv());
let app: App;
let browser: Browser;
let cookie = "";
let ops: BotDTO;
let scout: BotDTO;

const call = (method: string, path: string, body?: unknown) =>
  fetch(app.url + path, {
    method,
    headers: { cookie, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).then((r) => (r.status === 204 ? null : r.json()));

async function newBot(name: string): Promise<BotDTO> {
  const bot = (await call("POST", "/api/bots", { name })) as BotDTO;
  await call("POST", `/api/bots/${bot.id}/inbox`, { text: `/say ${name} is here.` });
  await app.runner.idle(bot.id);
  await call("PATCH", `/api/bots/${bot.id}`, { readAt: Date.now() });
  return bot;
}

beforeAll(async () => {
  app = await startApp(
    { ...loadConfig({}), port: 0, host: "127.0.0.1", dbPath: ":memory:", mockModel: true, defaultModel: "mock/scripted" },
    { routes: await webRoutes() },
  );
  const signup = await fetch(`${app.url}/api/users`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "owner", password: "password123" }),
  });
  cookie = (signup.headers.get("set-cookie") ?? "").split(";")[0];
  ops = await newBot("Ops");
  scout = await newBot("Scout");
  if (chrome) browser = await chromium.launch({ executablePath: chrome.executable, headless: true });
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await app.stop();
}, 15_000);

interface Asked {
  openBot: string[];
  showMain: string[];
  waiting: number;
  tray: number;
  notified: number;
  closed: number;
}

/** The app in a stand-in for the desktop app: a bridge that writes down what the page asks of it. */
async function open(
  path: string,
  viewport: { width: number; height: number },
  windows = true,
): Promise<{ ctx: BrowserContext; page: Page; asked: () => Promise<Asked> }> {
  const ctx = await browser.newContext({ viewport });
  const [name, value] = cookie.split("=");
  await ctx.addCookies([{ name, value, url: app.url }]);
  const page = await ctx.newPage();
  await page.addInitScript((canOpen) => {
    const asked = { openBot: [] as string[], showMain: [] as string[], waiting: 0, tray: 0, notified: 0, closed: 0 };
    const w = window as unknown as Record<string, unknown>;
    w.asked = asked;
    w.openbotDesktop = {
      platform: "darwin",
      titleBar: "hidden",
      notify: () => asked.notified++,
      setWaiting: () => asked.waiting++,
      setTray: () => asked.tray++,
      ...(canOpen ? { openBot: (id: string) => asked.openBot.push(id), showMain: (route: string) => asked.showMain.push(route) } : {}),
    };
    window.close = () => {
      asked.closed++;
    };
  }, windows);
  await page.goto(`${app.url}/${path}`);
  await page.locator(".transcript").getByText("is here.").last().waitFor();
  return { ctx, page, asked: () => page.evaluate(() => (window as unknown as { asked: Asked }).asked) };
}

describe.skipIf(!chrome)("a bot's chat in a window of its own", () => {
  test("the menu offers New window in the desktop app, and asks it for that bot's window", async () => {
    const a = await open(`#/bots/${ops.id}`, { width: 1040, height: 760 });
    try {
      await a.page.locator(".nav-row").filter({ hasText: "Scout" }).click({ button: "right" });
      const menu = a.page.getByRole("menu", { name: "What you can do with Scout" });
      const entries = (await menu.locator('> [role="menuitem"]').allTextContents()).map((t) => t.trim());
      expect(entries.slice(0, 5)).toEqual(["Pin", "Move to", "Mark as unread", "New window", "Rename"]);
      await menu.getByRole("menuitem", { name: "New window" }).click();
      await menu.waitFor({ state: "detached" });
      expect((await a.asked()).openBot).toEqual([scout.id]);
      // The chat in this window stays.
      expect(new URL(a.page.url()).hash).toBe(`#/bots/${ops.id}`);
    } finally {
      await a.ctx.close();
    }
    // A desktop app that cannot open such windows (an older one) is not offered it.
    const old = await open(`#/bots/${ops.id}`, { width: 1040, height: 760 }, false);
    try {
      await old.page.locator(".nav-row").filter({ hasText: "Scout" }).click({ button: "right" });
      await old.page.getByRole("menu").getByRole("menuitem", { name: "Rename" }).waitFor();
      expect(await old.page.getByRole("menuitem", { name: "New window" }).count()).toBe(0);
    } finally {
      await old.ctx.close();
    }
  }, 60_000);

  test("the window shows the chat alone, and leaves room for the window's buttons", async () => {
    const a = await open(`?window=bot#/bots/${ops.id}`, { width: 520, height: 760 });
    try {
      // No list of bots, and no button that would open one.
      expect(await a.page.locator("nav.sidebar").count()).toBe(0);
      expect(await a.page.locator(".phone-bar").count()).toBe(0);
      expect(await a.page.getByRole("button", { name: "Open the menu" }).count()).toBe(0);
      // The chat fills the window; its top row moves the window and starts right of the buttons.
      const head = a.page.locator(".chat-head");
      const box = (await head.boundingBox())!;
      expect(box.x).toBe(0);
      expect(box.width).toBe(520);
      // One row, also in a window this narrow: names shorten before anything moves down.
      expect(box.height).toBeLessThan(64);
      const details = (await a.page.getByRole("button", { name: "Details", exact: true }).boundingBox())!;
      expect(details.y + details.height).toBeLessThanOrEqual(box.y + box.height);
      expect(details.x + details.width).toBeLessThanOrEqual(520);
      expect(await head.evaluate((el) => getComputedStyle(el).getPropertyValue("-webkit-app-region"))).toBe("drag");
      expect((await a.page.locator(".nameplate").boundingBox())!.x).toBeGreaterThanOrEqual(84);
      expect(await a.page.locator(".nameplate").evaluate((el) => getComputedStyle(el).getPropertyValue("-webkit-app-region"))).toBe(
        "no-drag",
      );

      // Where the window has a title bar of its own (Windows, Linux), the row starts at its edge:
      // no room is kept for a button that opens a list.
      await a.page.evaluate(() => document.documentElement.classList.remove("titlebar-hidden", "titlebar-mac"));
      expect((await a.page.locator(".nameplate").boundingBox())!.x).toBeLessThan(30);
      await a.page.evaluate(() => document.documentElement.classList.add("titlebar-hidden", "titlebar-mac"));

      // It is a chat like any other: you can write, and the bot's name opens its details.
      await a.page.locator(".composer textarea").fill("/say Still here.");
      await a.page.keyboard.press("Enter");
      await a.page.locator(".transcript .bubble.bot").getByText("Still here.").waitFor();
      await a.page.locator(".nameplate").click();
      await a.page.locator(".side-panel").waitFor();

      // The tray and notifications are the main window's business: this page reports neither.
      await a.page.waitForTimeout(600);
      const asked = await a.asked();
      expect(asked.waiting).toBe(0);
      expect(asked.tray).toBe(0);
    } finally {
      await a.ctx.close();
    }
    // The main window's page does report them.
    const main = await open(`#/bots/${ops.id}`, { width: 1040, height: 760 });
    try {
      for (let i = 0; i < 50 && (await main.asked()).waiting === 0; i++) await main.page.waitForTimeout(50);
      expect((await main.asked()).waiting).toBeGreaterThan(0);
    } finally {
      await main.ctx.close();
    }
  }, 60_000);

  test("a wider bot window also has no list, and other pages go to the main window", async () => {
    const a = await open(`?window=bot#/bots/${ops.id}`, { width: 900, height: 700 });
    try {
      expect(await a.page.locator("nav.sidebar").count()).toBe(0);
      expect((await a.page.locator(".chat-head").boundingBox())!.width).toBe(900);
      expect((await a.page.locator(".nameplate").boundingBox())!.x).toBeGreaterThanOrEqual(84);

      // Another bot's chat is asked for (a link in a message, say): the main window shows it.
      await a.page.evaluate((id) => {
        location.hash = `#/bots/${id}`;
      }, scout.id);
      await a.page.waitForFunction((id) => location.hash === `#/bots/${id}`, ops.id);
      expect((await a.asked()).showMain).toEqual([`bots/${scout.id}`]);
      await a.page.locator(".transcript").getByText("Ops is here.").last().waitFor();
      // Its own settings open in it.
      await a.page.evaluate((id) => {
        location.hash = `#/bots/${id}/settings`;
      }, ops.id);
      await a.page.getByRole("tablist", { name: "Ops settings" }).waitFor();
      expect((await a.asked()).showMain.length).toBe(1);
    } finally {
      await a.ctx.close();
    }
  }, 60_000);

  test("the window closes when its bot is deleted", async () => {
    const gone = await newBot("Gone");
    const a = await open(`?window=bot#/bots/${gone.id}`, { width: 520, height: 760 });
    try {
      expect((await a.asked()).closed).toBe(0);
      await call("DELETE", `/api/bots/${gone.id}`);
      for (let i = 0; i < 100 && (await a.asked()).closed === 0; i++) await a.page.waitForTimeout(50);
      expect((await a.asked()).closed).toBeGreaterThan(0);
    } finally {
      await a.ctx.close();
    }
  }, 60_000);
});
