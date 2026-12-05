// A right-click on a bot in the list opens a menu where you clicked (the canvas's "Right-click
// on a bot" board), learned from Grok Bot. Before, the Mac app showed no menu at all, so the
// click only selected the row's text.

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

async function open(botId: string, viewport = { width: 1040, height: 760 }): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ viewport, permissions: ["clipboard-read", "clipboard-write"] });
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
const selected = (page: Page) => page.evaluate(() => String(getSelection()));

describe.skipIf(!chrome)("a right-click on a bot", () => {
  test("opens a menu where you clicked; nothing is selected and the chat stays", async () => {
    const first = await newBot("Writer");
    const second = await newBot("Ops");
    const { ctx, page } = await open(first.id);
    try {
      const box = (await row(page, "Ops").boundingBox())!;
      const at = { x: Math.round(box.x + 120), y: Math.round(box.y + 30) };
      await page.mouse.click(at.x, at.y, { button: "right" });
      await menu(page).waitFor();
      expect(await entries(page)).toEqual([
        "Pin",
        "Move to",
        "Mark as unread",
        "Rename",
        "Bot settings",
        "Copy ID",
        "Hide from sidebar",
        "Clear chat…",
        "Delete bot…",
      ]);
      expect(await menu(page).getAttribute("aria-label")).toBe("What you can do with Ops");

      // At the pointer (once it has finished coming in).
      await page.waitForTimeout(300);
      const m = (await menu(page).boundingBox())!;
      expect(Math.abs(m.x - at.x)).toBeLessThan(3);
      expect(Math.abs(m.y - at.y)).toBeLessThan(3);
      // Nothing is selected, the bot you clicked is marked, and the chat you were in is still open.
      expect(await selected(page)).toBe("");
      expect(await row(page, "Ops").evaluate((el) => el.classList.contains("menu-open"))).toBe(true);
      expect(new URL(page.url()).hash).toBe(`#/bots/${first.id}`);
      await page.locator(".transcript").getByText("Writer is here.").last().waitFor();

      // Escape closes it, and so does a click elsewhere.
      await page.keyboard.press("Escape");
      await menu(page).waitFor({ state: "detached" });
      expect(await row(page, "Ops").evaluate((el) => el.classList.contains("menu-open"))).toBe(false);
      await page.mouse.click(at.x, at.y, { button: "right" });
      await menu(page).waitFor();
      await page.locator(".transcript").click({ position: { x: 300, y: 200 } });
      await menu(page).waitFor({ state: "detached" });
      expect(new URL(page.url()).hash).toBe(`#/bots/${first.id}`);

      // The list's words are not text to select: even asked to, the page selects none of them.
      expect(
        await row(page, "Ops")
          .locator(".nav-name")
          .evaluate((el) => getComputedStyle(el).userSelect),
      ).toBe("none");
      const forced = await row(page, "Ops").evaluate((el) => {
        getSelection()?.selectAllChildren(el);
        const text = String(getSelection());
        getSelection()?.removeAllRanges();
        return text;
      });
      expect(forced).toBe("");
      // Dragging over the list selects nothing either.
      await page.mouse.move(box.x + 60, box.y + 20);
      await page.mouse.down();
      await page.mouse.move(box.x + 220, box.y + 48, { steps: 6 });
      await page.mouse.up();
      expect(await selected(page)).toBe("");
      expect(second.id).not.toBe(first.id);
    } finally {
      await ctx.close();
    }
  }, 60_000);

  test("stays inside the window", async () => {
    const bot = await newBot("Low");
    const { ctx, page } = await open(bot.id, { width: 1040, height: 320 });
    try {
      const box = (await row(page, "Low").boundingBox())!;
      // To the right in its row, which is near the bottom of this low window.
      await page.mouse.click(box.x + box.width - 24, box.y + 20, { button: "right" });
      await menu(page).waitFor();
      await page.waitForTimeout(300);
      const m = (await menu(page).boundingBox())!;
      expect(m.y).toBeGreaterThanOrEqual(0);
      expect(m.y + m.height).toBeLessThanOrEqual(320);
      expect(m.x + m.width).toBeLessThanOrEqual(1040);
      // A window lower than the menu: its last entry is reached by scrolling the menu.
      await menu(page).getByRole("menuitem", { name: "Delete bot…" }).scrollIntoViewIfNeeded();
      const last = (await menu(page).getByRole("menuitem", { name: "Delete bot…" }).boundingBox())!;
      expect(last.y + last.height).toBeLessThanOrEqual(320);
    } finally {
      await ctx.close();
    }
  }, 60_000);

  test("Rename: the name becomes a field in the list; Enter keeps it, Escape leaves it", async () => {
    const bot = await newBot("Draft");
    const { ctx, page } = await open(bot.id);
    try {
      await row(page, "Draft").click({ button: "right" });
      await menu(page).getByRole("menuitem", { name: "Rename" }).click();
      const field = page.getByRole("textbox", { name: "Name of Draft" });
      await field.waitFor();
      // The field has the name, selected, and the keyboard.
      expect(await field.inputValue()).toBe("Draft");
      expect(
        await field.evaluate(
          (el: HTMLInputElement) => document.activeElement === el && el.selectionStart === 0 && el.selectionEnd === el.value.length,
        ),
      ).toBe(true);
      await page.keyboard.type("Sketch");
      await page.keyboard.press("Escape");
      await field.waitFor({ state: "detached" });
      await row(page, "Draft").waitFor();
      expect(((await call("GET", `/api/bots/${bot.id}`)) as BotDTO).name).toBe("Draft");

      // A click elsewhere leaves the name as it was, too.
      await row(page, "Draft").click({ button: "right" });
      await menu(page).getByRole("menuitem", { name: "Rename" }).click();
      await field.waitFor();
      expect(await field.evaluate((el) => getComputedStyle(el).userSelect)).toBe("text");
      await page.keyboard.type("Outline");
      await page.locator(".transcript").click({ position: { x: 300, y: 200 } });
      await field.waitFor({ state: "detached" });
      await row(page, "Draft").waitFor();
      expect(((await call("GET", `/api/bots/${bot.id}`)) as BotDTO).name).toBe("Draft");

      // Enter while a word is still being put together (an input method) does not keep it.
      await row(page, "Draft").click({ button: "right" });
      await menu(page).getByRole("menuitem", { name: "Rename" }).click();
      await field.waitFor();
      await page.keyboard.type("草稿");
      await field.evaluate((el) => el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, isComposing: true })));
      await page.waitForTimeout(200);
      expect(await field.count()).toBe(1);
      await page.keyboard.press("Enter");
      await field.waitFor({ state: "detached" });
      await row(page, "草稿").waitFor();
      expect(((await call("GET", `/api/bots/${bot.id}`)) as BotDTO).name).toBe("草稿");
      // Still the same chat.
      expect(new URL(page.url()).hash).toBe(`#/bots/${bot.id}`);
    } finally {
      await ctx.close();
    }
  }, 60_000);

  test("Bot settings opens them; Copy ID puts the id on the clipboard and says so", async () => {
    const first = await newBot("Here");
    const other = await newBot("There");
    const { ctx, page } = await open(first.id);
    try {
      await row(page, "There").click({ button: "right" });
      await menu(page).getByRole("menuitem", { name: "Copy ID" }).click();
      await page.locator(".toast").getByText("ID copied.").waitFor();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(other.id);
      expect(await menu(page).count()).toBe(0);

      await row(page, "There").click({ button: "right" });
      await menu(page).getByRole("menuitem", { name: "Bot settings" }).click();
      await page.waitForFunction((id) => location.hash === `#/bots/${id}/settings`, other.id);
    } finally {
      await ctx.close();
    }
  }, 60_000);

  test("Clear chat and Delete bot ask first", async () => {
    const first = await newBot("Keeper");
    const other = await newBot("Goner");
    const { ctx, page } = await open(first.id);
    try {
      const asked: string[] = [];
      let answer = false;
      page.on("dialog", (d) => {
        asked.push(d.message());
        void (answer ? d.accept() : d.dismiss());
      });
      /** Chooses an entry and waits for its question, which comes once the menu is gone. */
      const choose = async (name: string, entry: string) => {
        const before = asked.length;
        await row(page, name).click({ button: "right" });
        await menu(page).getByRole("menuitem", { name: entry }).click();
        await menu(page).waitFor({ state: "detached" });
        for (let i = 0; i < 100 && asked.length === before; i++) await page.waitForTimeout(20);
      };
      const messages = async (id: string) => ((await call("GET", `/api/bots/${id}/messages`)) as { messages: unknown[] }).messages.length;

      // "No" changes nothing.
      await choose("Goner", "Clear chat…");
      await choose("Goner", "Delete bot…");
      expect(asked).toEqual([
        "Clear the conversation with Goner? Memories and routines stay.",
        "Delete Goner with its conversation, memories and routines?",
      ]);
      expect(await messages(other.id)).toBeGreaterThan(0);
      await row(page, "Goner").waitFor();

      // "Yes" does it; the chat you are in stays open.
      answer = true;
      await choose("Goner", "Clear chat…");
      await page.waitForFunction(() => !document.querySelector(".nav-row.menu-open"));
      for (let i = 0; i < 50 && (await messages(other.id)) > 0; i++) await page.waitForTimeout(100);
      expect(await messages(other.id)).toBe(0);
      await choose("Goner", "Delete bot…");
      await row(page, "Goner").waitFor({ state: "detached" });
      expect(new URL(page.url()).hash).toBe(`#/bots/${first.id}`);

      // Deleting the bot whose chat is open leaves that chat.
      await choose("Keeper", "Delete bot…");
      await row(page, "Keeper").waitFor({ state: "detached" });
      await page.waitForFunction((id) => !location.hash.includes(id), first.id);
    } finally {
      await ctx.close();
    }
  }, 60_000);

  test("the folded sidebar has the same menu on a bot's picture", async () => {
    const bot = await newBot("Rail");
    const { ctx, page } = await open(bot.id);
    try {
      await page.getByRole("button", { name: "Hide the sidebar" }).click();
      const picture = page
        .locator(".rail-item")
        .filter({ has: page.locator(`[aria-label="Rail"], [title="Rail"]`) })
        .or(page.locator('.rail-item[title="Rail"]'));
      await picture.first().click({ button: "right" });
      await menu(page).waitFor();
      expect((await entries(page)).slice(0, 4)).toEqual(["Pin", "Move to", "Mark as unread", "Rename"]);
      // Rename needs the list: the sidebar opens with the field in it.
      await menu(page).getByRole("menuitem", { name: "Rename" }).click();
      await page.getByRole("textbox", { name: "Name of Rail" }).waitFor();
      await page.keyboard.press("Escape");
      await row(page, "Rail").waitFor();
    } finally {
      await ctx.close();
    }
  }, 60_000);
});
