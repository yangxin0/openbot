// A bot's page on a phone (PLAN 159d, the canvas's Phone page): from its name in a chat, close and ⋯ at the top,
// its picture, name and Edit; rows for its computer, memory and conversations, and for its model, permissions,
// routines and channels, each opening that part in place or its place in the bot's settings. A wide window keeps
// its details panel.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Browser, chromium } from "playwright-core";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { webRoutes } from "../src/server/web.ts";
import type { BotDTO } from "../src/shared/api.ts";
import { type FakeComputer, fakeComputer, waitFor } from "./fixtures/fake-computer.ts";

const chrome = detectBrowser(null, realEnv());

describe.skipIf(!chrome)("a bot's page on a phone", () => {
  let f: FakeComputer;
  let browser: Browser;
  let writer: BotDTO;

  const open = async (width: number, hash: string) => {
    const ctx = await browser.newContext({ viewport: { width, height: 874 }, isMobile: width < 600, hasTouch: width < 600 });
    const [name, value] = f.cookie().split("=");
    await ctx.addCookies([{ name, value, url: f.app.url }]);
    const page = await ctx.newPage();
    await page.goto(`${f.app.url}/${hash}`);
    return page;
  };

  beforeAll(async () => {
    f = await fakeComputer({ routes: await webRoutes() });
    await f.connect();
    writer = await f.bot("Writer", { computerId: f.computerId });
    browser = await chromium.launch({ executablePath: chrome?.executable, headless: true });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    await f?.stop();
  });

  test("its name opens its page: Edit and the rows of the board, each to its part or its place in the settings", async () => {
    const page = await open(402, `#/bots/${writer.id}`);
    try {
      await page.getByRole("button", { name: "Writer's page" }).click();
      const sheet = page.getByRole("complementary", { name: "Writer's page" });
      await sheet.waitFor();
      expect(await sheet.getByRole("link", { name: "Edit" }).getAttribute("href")).toBe(`#/bots/${writer.id}/settings`);
      expect((await sheet.locator(".row-line-label").allTextContents()).map((t) => t.trim())).toEqual([
        "Computer",
        "Memory",
        "Model",
        "Permissions",
        "Routines",
        "Channels",
      ]);
      expect(await sheet.getByRole("link", { name: /Channels/ }).getAttribute("href")).toBe(`#/bots/${writer.id}/settings/channels`);
      // Its computer opens here, with Watch and the rest of its card, and a way back.
      await sheet.getByRole("button", { name: /Computer/ }).click();
      await page.getByRole("complementary", { name: "Writer: Computer" }).waitFor();
      expect(await page.locator(".phone-page .parts-card, .phone-page .computer-card").count()).toBeGreaterThan(0);
      await page.getByRole("button", { name: "Back to Writer's page" }).click();
      await sheet.waitFor();
      // Close goes back to the chat.
      await sheet.getByRole("button", { name: "Close" }).click();
      await sheet.waitFor({ state: "detached" });
      await page.locator(".composer textarea").waitFor();
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test("⋯ holds what the bot's menu does: pin, mark, hide, copy its ID, save as a template, clear, delete", async () => {
    const page = await open(402, `#/bots/${writer.id}`);
    try {
      await page.getByRole("button", { name: "Writer's page" }).click();
      await page.getByRole("button", { name: "More for Writer" }).click();
      expect((await page.getByRole("menuitem").allTextContents()).map((t) => t.trim())).toEqual([
        "Pin",
        "Mark as unread",
        "Hide from the list",
        "Copy ID",
        "Save as template",
        "Clear chat…",
        "Delete bot…",
      ]);
      await page.getByRole("menuitem", { name: "Pin" }).click();
      await waitFor(async () => (await f.api("GET", `/api/bots/${writer.id}`)).body.pinned === true);
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test("the settings' Channels tab has its own address", async () => {
    const page = await open(402, `#/bots/${writer.id}/settings/channels`);
    try {
      await page.getByRole("tab", { name: "Channels", selected: true }).waitFor();
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test("a wide window keeps the details panel, with its tabs", async () => {
    const page = await open(1200, `#/bots/${writer.id}`);
    try {
      await page.locator(".nameplate").click();
      await page.getByRole("complementary", { name: "Writer details" }).waitFor();
      expect(await page.getByRole("tab", { name: "Activity" }).count()).toBe(1);
      expect(await page.locator(".phone-page").count()).toBe(0);
    } finally {
      await page.context().close();
    }
  }, 60_000);
});
