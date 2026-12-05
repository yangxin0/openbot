// Sections in the list of bots, and bots hidden from it (the canvas's "Right-click on a bot"
// board, learned from Grok Bot): Move to, New section, a section's own menu, dragging a bot
// onto a section, and "Hidden bots" folded at the end. All of it is kept on the server.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Browser, type BrowserContext, chromium, type Page } from "playwright-core";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import { webRoutes } from "../src/server/web.ts";
import type { BotDTO, SectionDTO } from "../src/shared/api.ts";

const chrome = detectBrowser(null, realEnv());
let app: App;
let browser: Browser;
let cookie = "";
let writer: BotDTO;
let ops: BotDTO;
let scout: BotDTO;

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
  writer = await newBot("Writer");
  ops = await newBot("Ops");
  scout = await newBot("Scout");
  if (chrome) browser = await chromium.launch({ executablePath: chrome.executable, headless: true });
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await app.stop();
}, 15_000);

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
const head = (page: Page, name: string) => page.locator(".nav-head").filter({ hasText: name });
const botMenu = (page: Page) => page.getByRole("menu", { name: /^What you can do with / });
const moveMenu = (page: Page) => page.getByRole("menu", { name: /^Where to move / });
const anyMenu = (page: Page) => page.locator(".menu.context").first();
const items = async (menu: ReturnType<Page["getByRole"]>) =>
  (await menu.locator('> [role="menuitem"], > [role="menuitemradio"]').allTextContents()).map((t) => t.trim());
/** The list as it reads from the top: each group's heading and the bots under it. */
const groups = (page: Page) =>
  page
    .locator(".nav-lists > section")
    .evaluateAll((sections) =>
      sections.map((s) => [
        (s.querySelector(".nav-label")?.textContent ?? "").trim(),
        ...[...s.querySelectorAll(".nav-name")].map((n) => n.textContent ?? ""),
      ]),
    );
const until = async (page: Page, want: string[][]) => {
  for (let i = 0; i < 100; i++) {
    if (JSON.stringify(await groups(page)) === JSON.stringify(want)) break;
    await page.waitForTimeout(50);
  }
  expect(await groups(page)).toEqual(want);
};
const moveTo = async (page: Page, name: string, where: string) => {
  await row(page, name).click({ button: "right" });
  await botMenu(page).getByRole("menuitem", { name: "Move to" }).hover();
  await moveMenu(page).getByText(where, { exact: true }).click();
  await anyMenu(page).waitFor({ state: "detached" });
};
const sections = async () => (await call("GET", "/api/sections")) as SectionDTO[];
const bot = async (id: string) => (await call("GET", `/api/bots/${id}`)) as BotDTO;

describe.skipIf(!chrome)("sections and hidden bots", () => {
  test("Move to, New section: a section with the bot in it, its name ready to type over", async () => {
    const a = await open(writer.id);
    const b = await open(writer.id);
    try {
      expect(await groups(a.page)).toEqual([["Bots", "Writer", "Ops", "Scout"]]);
      await row(a.page, "Scout").click({ button: "right" });
      expect(await items(botMenu(a.page))).toEqual([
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
      // Pointing at "Move to" opens your sections beside it: none yet.
      await botMenu(a.page).getByRole("menuitem", { name: "Move to" }).hover();
      await moveMenu(a.page).waitFor();
      expect(await items(moveMenu(a.page))).toEqual(["Other bots", "New section…"]);
      expect(await moveMenu(a.page).getByRole("menuitemradio", { name: "Other bots" }).getAttribute("aria-checked")).toBe("true");
      await moveMenu(a.page).getByRole("menuitem", { name: "New section…" }).click();
      await anyMenu(a.page).waitFor({ state: "detached" });

      // The section is there with the bot in it, and its name is a field, selected.
      const field = a.page.getByRole("textbox", { name: "Name of the section" });
      await field.waitFor();
      expect(await field.inputValue()).toBe("New section");
      expect(
        await field.evaluate(
          (el: HTMLInputElement) => document.activeElement === el && el.selectionStart === 0 && el.selectionEnd === el.value.length,
        ),
      ).toBe(true);
      expect((await groups(a.page)).map((g) => g.slice(1))).toEqual([["Scout"], ["Writer", "Ops"]]);
      await a.page.keyboard.type("Launch");
      await a.page.keyboard.press("Enter");
      await field.waitFor({ state: "detached" });
      const want = [
        ["Launch", "Scout"],
        ["Other bots", "Writer", "Ops"],
      ];
      await until(a.page, want);
      // The same on your other device, and on the server.
      await until(b.page, want);
      const [launch] = await sections();
      expect(launch.name).toBe("Launch");
      expect((await bot(scout.id)).sectionId).toBe(launch.id);

      // Move to now lists it, with a tick on the section the bot is in.
      await row(a.page, "Scout").click({ button: "right" });
      await botMenu(a.page).getByRole("menuitem", { name: "Move to" }).hover();
      expect(await items(moveMenu(a.page))).toEqual(["Launch", "Other bots", "New section…"]);
      expect(await moveMenu(a.page).getByRole("menuitemradio", { name: "Launch" }).getAttribute("aria-checked")).toBe("true");
      expect(await moveMenu(a.page).getByRole("menuitemradio", { name: "Other bots" }).getAttribute("aria-checked")).toBe("false");
      await a.page.keyboard.press("Escape");
      await anyMenu(a.page).waitFor({ state: "detached" });

      // A click on "Move to" opens the sections too (a touch screen has no pointing), and
      // pointing at another entry closes them again; the menu stays.
      await row(a.page, "Scout").click({ button: "right" });
      await botMenu(a.page).getByRole("menuitem", { name: "Move to" }).click();
      await moveMenu(a.page).waitFor();
      await botMenu(a.page).getByRole("menuitem", { name: "Rename" }).hover();
      await moveMenu(a.page).waitFor({ state: "detached" });
      expect(await botMenu(a.page).count()).toBe(1);
      await a.page.keyboard.press("Escape");
      await anyMenu(a.page).waitFor({ state: "detached" });

      // Another bot into it, and out again: bots keep the order they have in the list.
      await moveTo(a.page, "Writer", "Launch");
      await until(a.page, [
        ["Launch", "Writer", "Scout"],
        ["Other bots", "Ops"],
      ]);
      await moveTo(a.page, "Writer", "Other bots");
      await until(a.page, want);
      await until(b.page, want);
    } finally {
      await a.ctx.close();
      await b.ctx.close();
    }
  }, 90_000);

  test("an empty section stays and says how to fill it; a bot can be dragged onto a section", async () => {
    const servers = (await call("POST", "/api/sections", { name: "Servers" })) as SectionDTO;
    const a = await open(writer.id);
    try {
      await head(a.page, "Servers").waitFor();
      const empty = a.page.locator(".nav-lists > section").filter({ has: head(a.page, "Servers") });
      await empty.getByText("Drag bots here").waitFor();
      await row(a.page, "Ops").dragTo(empty);
      await until(a.page, [
        ["Launch", "Scout"],
        ["Servers", "Ops"],
        ["Other bots", "Writer"],
      ]);
      expect((await bot(ops.id)).sectionId).toBe(servers.id);
      // And out of it again, onto the bots that are in no section.
      await row(a.page, "Ops").dragTo(a.page.locator(".nav-lists > section").filter({ has: head(a.page, "Other bots") }));
      await until(a.page, [["Launch", "Scout"], ["Servers"], ["Other bots", "Writer", "Ops"]]);
      // Dragging opened no chat.
      expect(new URL(a.page.url()).hash).toBe(`#/bots/${writer.id}`);
    } finally {
      await a.ctx.close();
    }
  }, 90_000);

  test("a right-click on the empty part of the list offers Create section", async () => {
    const a = await open(writer.id);
    try {
      const list = (await a.page.locator(".nav-lists").boundingBox())!;
      const menu = a.page.getByRole("menu", { name: "Your list of bots" });
      // A heading that is no section of yours is not the empty part.
      await head(a.page, "Other bots").click({ button: "right" });
      await a.page.waitForTimeout(200);
      expect(await anyMenu(a.page).count()).toBe(0);
      await a.page.mouse.click(list.x + 60, list.y + list.height - 30, { button: "right" });
      await menu.waitFor();
      expect(await items(menu)).toEqual(["Create section"]);
      await menu.getByRole("menuitem", { name: "Create section" }).click();
      const field = a.page.getByRole("textbox", { name: "Name of the section" });
      await field.waitFor();
      // Escape leaves the name it came with.
      await a.page.keyboard.press("Escape");
      await field.waitFor({ state: "detached" });
      await until(a.page, [["Launch", "Scout"], ["Servers"], ["New section"], ["Other bots", "Writer", "Ops"]]);
      expect((await sections()).map((s) => s.name)).toEqual(["Launch", "Servers", "New section"]);
    } finally {
      await a.ctx.close();
    }
  }, 90_000);

  test("a section's own menu: Rename, Move up, Move down, Delete section", async () => {
    const a = await open(writer.id);
    try {
      const asked: string[] = [];
      let answer = false;
      a.page.on("dialog", (d) => {
        asked.push(d.message());
        void (answer ? d.accept() : d.dismiss());
      });
      const menu = a.page.getByRole("menu", { name: /^What you can do with the section / });
      const choose = async (section: string, entry: string) => {
        await head(a.page, section).click({ button: "right" });
        await menu.getByRole("menuitem", { name: entry }).click();
        await menu.waitFor({ state: "detached" });
      };
      await head(a.page, "Servers").click({ button: "right" });
      await menu.waitFor();
      expect(await items(menu)).toEqual(["Rename", "Move up", "Move down", "Delete section…"]);
      await a.page.keyboard.press("Escape");
      // The first cannot go up, the last cannot go down.
      await head(a.page, "Launch").click({ button: "right" });
      expect(await menu.getByRole("menuitem", { name: "Move up" }).isDisabled()).toBe(true);
      expect(await menu.getByRole("menuitem", { name: "Move down" }).isDisabled()).toBe(false);
      await a.page.keyboard.press("Escape");

      await choose("Servers", "Move up");
      await until(a.page, [["Servers"], ["Launch", "Scout"], ["New section"], ["Other bots", "Writer", "Ops"]]);
      await choose("Servers", "Move down");
      await until(a.page, [["Launch", "Scout"], ["Servers"], ["New section"], ["Other bots", "Writer", "Ops"]]);
      expect((await sections()).map((s) => s.name)).toEqual(["Launch", "Servers", "New section"]);

      await choose("New section", "Rename");
      const field = a.page.getByRole("textbox", { name: "Name of the section" });
      await field.waitFor();
      await a.page.keyboard.type("Home");
      await a.page.keyboard.press("Enter");
      await head(a.page, "Home").waitFor();
      expect((await sections()).map((s) => s.name)).toEqual(["Launch", "Servers", "Home"]);

      // Deleting asks first, and deletes no bot.
      await choose("Launch", "Delete section…");
      for (let i = 0; i < 100 && asked.length === 0; i++) await a.page.waitForTimeout(20);
      expect(asked).toEqual(["Delete the section Launch? Its bots stay in your list."]);
      await head(a.page, "Launch").waitFor();
      answer = true;
      await choose("Launch", "Delete section…");
      await until(a.page, [["Servers"], ["Home"], ["Other bots", "Writer", "Ops", "Scout"]]);
      expect((await bot(scout.id)).sectionId).toBeNull();
      await choose("Servers", "Delete section…");
      await choose("Home", "Delete section…");
      // Without sections the list is what it was.
      await until(a.page, [["Bots", "Writer", "Ops", "Scout"]]);
    } finally {
      await a.ctx.close();
    }
  }, 90_000);

  test("Hide from sidebar: the bot goes behind one line at the end of the list", async () => {
    const a = await open(writer.id);
    const b = await open(writer.id);
    try {
      const pick = async (page: Page, name: string, entry: string) => {
        await row(page, name).click({ button: "right" });
        await botMenu(page).getByRole("menuitem", { name: entry, exact: true }).click();
        await botMenu(page).waitFor({ state: "detached" });
      };
      const fold = (page: Page) => page.getByRole("button", { name: /^Hidden bots/ });
      await pick(a.page, "Ops", "Hide from sidebar");
      await row(a.page, "Ops").waitFor({ state: "detached" });
      await fold(a.page).waitFor();
      expect(await fold(a.page).getAttribute("aria-expanded")).toBe("false");
      expect((await fold(a.page).textContent())?.replace(/\s+/g, " ").trim()).toBe("Hidden bots 1");
      expect(await groups(a.page)).toEqual([["Bots", "Writer", "Scout"], ["Hidden bots"]]);
      await fold(b.page).waitFor();
      expect((await bot(ops.id)).hidden).toBe(true);

      // A click unfolds it; there the entry says Show in sidebar.
      await fold(a.page).click();
      await row(a.page, "Ops").waitFor();
      expect(await fold(a.page).getAttribute("aria-expanded")).toBe("true");
      await row(a.page, "Ops").click({ button: "right" });
      expect((await items(botMenu(a.page)))[6]).toBe("Show in sidebar");
      await a.page.keyboard.press("Escape");

      // It is open by itself while you are in a hidden bot's chat, and search finds a hidden bot.
      await fold(a.page).click();
      await row(a.page, "Ops").waitFor({ state: "detached" });
      await a.page.getByRole("button", { name: "Search" }).click();
      await a.page.getByRole("textbox", { name: "Search bots" }).fill("op");
      await row(a.page, "Ops").waitFor();
      await row(a.page, "Ops").click();
      await a.page.locator(".transcript").getByText("Ops is here.").last().waitFor();
      await a.page.getByRole("button", { name: "Search" }).click();
      await row(a.page, "Ops").waitFor();
      expect(await fold(a.page).getAttribute("aria-expanded")).toBe("true");

      await pick(a.page, "Ops", "Show in sidebar");
      await until(a.page, [["Bots", "Writer", "Ops", "Scout"]]);
      await until(b.page, [["Bots", "Writer", "Ops", "Scout"]]);
      expect(await fold(a.page).count()).toBe(0);
    } finally {
      await a.ctx.close();
      await b.ctx.close();
    }
  }, 90_000);

  test("the folded sidebar follows the list and leaves hidden bots out", async () => {
    const first = (await call("POST", "/api/sections", { name: "First" })) as SectionDTO;
    await call("PATCH", `/api/bots/${scout.id}`, { sectionId: first.id });
    await call("PATCH", `/api/bots/${ops.id}`, { hidden: true });
    const a = await open(writer.id);
    try {
      await a.page.getByRole("button", { name: "Hide the sidebar" }).click();
      await a.page.locator('.rail-item[title="Scout"]').waitFor();
      expect(await a.page.locator(".rail-item").evaluateAll((els) => els.map((e) => e.getAttribute("title")))).toEqual(["Scout", "Writer"]);
    } finally {
      await a.ctx.close();
      await call("PATCH", `/api/bots/${ops.id}`, { hidden: false });
      await call("DELETE", `/api/sections/${first.id}`);
    }
  }, 90_000);
});
