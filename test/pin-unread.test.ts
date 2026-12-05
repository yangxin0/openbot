// Pin and Mark as unread, from a bot's menu (the canvas's "Right-click on a bot" board): a
// Pinned group above everything but "Needs you", and a dot until the chat is opened. Both
// are kept on the server, so every device shows the same.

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
  if (chrome) browser = await chromium.launch({ executablePath: chrome.executable, headless: true });
});

afterAll(async () => {
  await browser?.close();
  await app.stop();
}, 15_000);

const call = (method: string, path: string, body?: unknown) =>
  fetch(app.url + path, {
    method,
    headers: { cookie, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).then((r) => (r.status === 204 ? null : r.json()));

/** A bot that has said one thing, which you have read. */
async function newBot(name: string): Promise<BotDTO> {
  const bot = (await call("POST", "/api/bots", { name })) as BotDTO;
  await call("POST", `/api/bots/${bot.id}/inbox`, { text: `/say ${name} is here.` });
  await app.runner.idle(bot.id);
  await call("PATCH", `/api/bots/${bot.id}`, { readAt: Date.now() });
  return bot;
}

async function open(botId: string): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ viewport: { width: 1040, height: 760 } });
  const [name, value] = cookie.split("=");
  await ctx.addCookies([{ name, value, url: app.url }]);
  const page = await ctx.newPage();
  await page.goto(`${app.url}/#/bots/${botId}`);
  await page.locator(".transcript").getByText("is here.").last().waitFor();
  return { ctx, page };
}

const row = (page: Page, name: string) => page.locator(".nav-row").filter({ hasText: name });
const menu = (page: Page) => page.getByRole("menu", { name: /^What you can do with / });
const entries = async (page: Page) => (await menu(page).getByRole("menuitem").allTextContents()).map((t) => t.trim());
const choose = async (page: Page, name: string, entry: string) => {
  await row(page, name).click({ button: "right" });
  await menu(page).getByRole("menuitem", { name: entry, exact: true }).click();
  await menu(page).waitFor({ state: "detached" });
};
/** The list as it reads from the top: each group's heading and the bots under it. */
const groups = (page: Page) =>
  page
    .locator(".nav-lists > section")
    .evaluateAll((sections) =>
      sections.map((s) => [
        (s.querySelector(".nav-head")?.firstChild?.textContent ?? "").trim(),
        ...[...s.querySelectorAll(".nav-name")].map((n) => n.textContent ?? ""),
      ]),
    );
const dot = (page: Page, name: string) => row(page, name).getByRole("img", { name: "Marked as unread" });
const bot = async (id: string) => (await call("GET", `/api/bots/${id}`)) as BotDTO;

describe.skipIf(!chrome)("pin and mark as unread", () => {
  test("Pin puts a bot under Pinned on every device; Unpin puts it back", async () => {
    const one = await newBot("One");
    const two = await newBot("Two");
    const three = await newBot("Three");
    const a = await open(one.id);
    const b = await open(one.id);
    try {
      expect(await groups(a.page)).toEqual([["Bots", "One", "Two", "Three"]]);
      await row(a.page, "Three").click({ button: "right" });
      expect(await entries(a.page)).toEqual(["Pin", "Mark as unread", "Rename", "Bot settings", "Copy ID", "Clear chat…", "Delete bot…"]);
      await a.page.keyboard.press("Escape");

      await choose(a.page, "Three", "Pin");
      await a.page.locator(".nav-head").getByText("Pinned").waitFor();
      expect(await groups(a.page)).toEqual([
        ["Pinned", "Three"],
        ["Bots", "One", "Two"],
      ]);
      await b.page.locator(".nav-head").getByText("Pinned").waitFor();
      expect(await groups(b.page)).toEqual([
        ["Pinned", "Three"],
        ["Bots", "One", "Two"],
      ]);
      expect((await bot(three.id)).pinned).toBe(true);

      // Pinned bots keep the order they have in the list.
      await choose(a.page, "One", "Pin");
      await a.page.waitForFunction(() => document.querySelectorAll(".nav-lists > section:first-child .nav-name").length === 2);
      expect(await groups(a.page)).toEqual([
        ["Pinned", "One", "Three"],
        ["Bots", "Two"],
      ]);

      // On a pinned bot the entry says Unpin.
      await row(a.page, "Three").click({ button: "right" });
      expect((await entries(a.page))[0]).toBe("Unpin");
      await menu(a.page).getByRole("menuitem", { name: "Unpin" }).click();
      await choose(a.page, "One", "Unpin");
      await a.page.locator(".nav-head").getByText("Pinned").waitFor({ state: "detached" });
      expect(await groups(a.page)).toEqual([["Bots", "One", "Two", "Three"]]);
      await b.page.locator(".nav-head").getByText("Pinned").waitFor({ state: "detached" });
      expect(two.id).not.toBe(one.id);
    } finally {
      await a.ctx.close();
      await b.ctx.close();
    }
  }, 60_000);

  test("Mark as unread shows a dot on every device until the chat is opened", async () => {
    const here = await newBot("Here");
    const later = await newBot("Later");
    const a = await open(here.id);
    const b = await open(here.id);
    try {
      expect(await dot(a.page, "Later").count()).toBe(0);
      await choose(a.page, "Later", "Mark as unread");
      await dot(a.page, "Later").waitFor();
      await dot(b.page, "Later").waitFor();
      expect((await bot(later.id)).markedUnread).toBe(true);
      // Nothing else says so: its picture is not that of a bot with a new reply.
      expect(await row(a.page, "Later").locator(".badge.unread").textContent()).toBe("");
      expect(await row(a.page, "Later").locator(".mood-done").count()).toBe(0);

      // The entry now offers the opposite.
      await row(a.page, "Later").click({ button: "right" });
      expect((await entries(a.page))[1]).toBe("Mark as read");
      await a.page.keyboard.press("Escape");

      // Opening the chat, on any device, takes the dot away on all.
      await row(b.page, "Later").click();
      await b.page.locator(".transcript").getByText("Later is here.").last().waitFor();
      await dot(b.page, "Later").waitFor({ state: "detached" });
      await dot(a.page, "Later").waitFor({ state: "detached" });
      expect((await bot(later.id)).markedUnread).toBe(false);
    } finally {
      await a.ctx.close();
      await b.ctx.close();
    }
  }, 60_000);

  test("marking the chat you are in keeps the dot until you come back to it", async () => {
    const mine = await newBot("Mine");
    const other = await newBot("Other");
    const a = await open(mine.id);
    try {
      await choose(a.page, "Mine", "Mark as unread");
      await dot(a.page, "Mine").waitFor();
      await a.page.waitForTimeout(500);
      expect(await dot(a.page, "Mine").count()).toBe(1);
      expect((await bot(mine.id)).markedUnread).toBe(true);
      await row(a.page, "Other").click();
      await a.page.locator(".transcript").getByText("Other is here.").last().waitFor();
      expect(await dot(a.page, "Mine").count()).toBe(1);
      await row(a.page, "Mine").click();
      await dot(a.page, "Mine").waitFor({ state: "detached" });
      expect(other.id).not.toBe(mine.id);
    } finally {
      await a.ctx.close();
    }
  }, 60_000);

  test("a bot with replies you have not read offers Mark as read", async () => {
    const here = await newBot("Stay");
    const news = await newBot("News");
    const a = await open(here.id);
    try {
      await call("POST", `/api/bots/${news.id}/inbox`, { text: "/say Something new." });
      await app.runner.idle(news.id);
      const count = row(a.page, "News").getByRole("img", { name: "1 unread" });
      await count.waitFor();
      await row(a.page, "News").click({ button: "right" });
      expect((await entries(a.page))[1]).toBe("Mark as read");
      await menu(a.page).getByRole("menuitem", { name: "Mark as read" }).click();
      await count.waitFor({ state: "detached" });
      expect(await dot(a.page, "News").count()).toBe(0);
      const now = await bot(news.id);
      expect(now.readAt ?? 0).toBeGreaterThanOrEqual(now.recentReplies[0]);
      // You never opened its chat.
      expect(new URL(a.page.url()).hash).toBe(`#/bots/${here.id}`);
    } finally {
      await a.ctx.close();
    }
  }, 60_000);

  test("a choice shows at once, and a refusal puts it back and says so", async () => {
    const here = await newBot("Base");
    const slow = await newBot("Slow");
    const a = await open(here.id);
    try {
      let release = () => {};
      const held = new Promise<void>((r) => {
        release = r;
      });
      await a.page.route(`**/api/bots/${slow.id}`, async (route) => {
        if (route.request().method() !== "PATCH") return route.continue();
        await held;
        await route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ error: "Not now." }) });
      });
      await choose(a.page, "Slow", "Pin");
      // Before the server has answered.
      await a.page.locator(".nav-head").getByText("Pinned").waitFor({ timeout: 2000 });
      release();
      await a.page.locator(".toast").getByText("Not now.").waitFor();
      await a.page.locator(".nav-head").getByText("Pinned").waitFor({ state: "detached" });
    } finally {
      await a.ctx.close();
    }
  }, 60_000);

  test("the folded sidebar shows pinned bots first and a dot on a marked one", async () => {
    const first = await newBot("Alpha");
    const last = await newBot("Omega");
    await call("PATCH", `/api/bots/${last.id}`, { pinned: true, unread: true });
    const a = await open(first.id);
    try {
      await a.page.getByRole("button", { name: "Hide the sidebar" }).click();
      await a.page.locator('.rail-item[title="Omega"] .dot.unread').waitFor();
      const titles = await a.page.locator(".rail-item").evaluateAll((els) => els.map((e) => e.getAttribute("title")));
      expect(titles.indexOf("Omega")).toBeLessThan(titles.indexOf("Alpha"));
    } finally {
      await a.ctx.close();
      await call("PATCH", `/api/bots/${last.id}`, { pinned: false, unread: false });
    }
  }, 60_000);
});
