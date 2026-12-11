// The Mac app has no title bar: the page's top rows move the window, and macOS gives a click
// there to the window even when something lies over the row (the Settings close button once
// worked only at its bottom edge). Playwright's clicks skip macOS, so this works out, as
// Electron does, which points move the window: in page order, the last area there wins, and
// open dialogs come last. Every control must be out of those areas.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Browser, chromium, type Page } from "playwright-core";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import { webRoutes } from "../src/server/web.ts";
import type { BotDTO } from "../src/shared/api.ts";

const chrome = detectBrowser(null, realEnv());
let app: App;
let browser: Browser;
let page: Page;
let bot: BotDTO;
let cookie = "";

async function api(method: string, path: string, body?: unknown) {
  const res = await fetch(app.url + path, {
    method,
    headers: { "content-type": "application/json", cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const sc = res.headers.get("set-cookie");
  if (sc) cookie = sc.split(";")[0];
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

/** The controls you see of which some point moves the window, and how many controls there are. */
const blocked = () =>
  page.evaluate(() => {
    const areas: { region: string; r: DOMRect }[] = [];
    const add = (el: Element) => {
      const region = getComputedStyle(el).getPropertyValue("-webkit-app-region");
      const r = el.getBoundingClientRect();
      if ((region === "drag" || region === "no-drag") && r.width > 0) areas.push({ region, r });
    };
    const all = [...document.querySelectorAll("body, body *")];
    for (const el of all) if (!el.closest("dialog[open]")) add(el);
    for (const el of all) if (el.closest("dialog[open]")) add(el);
    const moves = (x: number, y: number) =>
      areas.filter(({ r }) => x >= r.left && x < r.right && y >= r.top && y < r.bottom).at(-1)?.region === "drag";
    const bad = new Set<string>();
    let controls = 0;
    for (const el of document.querySelectorAll("button, a, input, select, textarea, summary")) {
      const r = el.getBoundingClientRect();
      let seen = false;
      for (const fx of [0.2, 0.5, 0.8]) {
        for (const fy of [0.15, 0.5, 0.85]) {
          const x = r.left + r.width * fx;
          const y = r.top + r.height * fy;
          const top = document.elementFromPoint(x, y);
          if (!top || !el.contains(top)) continue;
          seen = true;
          if (moves(x, y)) bad.add(el.getAttribute("aria-label") ?? el.textContent ?? el.className);
        }
      }
      if (seen) controls++;
    }
    return { bad: [...bad], controls, rows: areas.filter((a) => a.region === "drag").length };
  });

/** Whose window it is: the Mac's (its lights at the left) or Windows's (its buttons at the right). */
let system: "titlebar-mac" | "titlebar-win" = "titlebar-mac";

async function open(width: number, height = 760) {
  await page.setViewportSize({ width, height });
  await page.goto("about:blank");
  await page.goto(`${app.url}/#/bots/${bot.id}`);
  await page.locator(".composer textarea").waitFor();
  await page.evaluate((cls) => document.documentElement.classList.add("titlebar-hidden", cls), system);
  await page.addStyleTag({ content: "* { transition: none !important; animation: none !important; }" });
}

/** The bot's details: its name in a chat's top row, or the bot floating at a phone's top (a narrow window). */
const openDetails = () => page.locator(".nameplate, .bot-pill").first().click();

async function expectAllClickable() {
  const found = await blocked();
  expect(found.bad).toEqual([]);
  expect(found.controls).toBeGreaterThan(1);
}

beforeAll(async () => {
  if (!chrome) return;
  app = await startApp(
    { ...loadConfig({}), port: 0, host: "127.0.0.1", dbPath: ":memory:", mockModel: true, defaultModel: "mock/scripted" },
    { routes: await webRoutes() },
  );
  await api("POST", "/api/users", { username: "owner", password: "password123" });
  bot = await api("POST", "/api/bots", { name: "Ops" });
  browser = await chromium.launch({ executablePath: chrome.executable, headless: true });
  const context = await browser.newContext();
  const [name, value] = cookie.split("=");
  await context.addCookies([{ name, value, url: app.url }]);
  page = await context.newPage();
}, 60_000);

afterAll(async () => {
  if (!chrome) return;
  await browser?.close();
  await app.stop();
}, 15_000);

describe.skipIf(!chrome)("the Mac window without a title bar", () => {
  for (const width of [1400, 1040, 600]) {
    test(`every control can be clicked in a window ${width} px wide`, async () => {
      await open(width);
      await expectAllClickable();
      expect((await blocked()).rows).toBeGreaterThan(0);

      await openDetails();
      await page.locator(".side-panel").waitFor();
      await expectAllClickable();

      await open(width);
      await page.evaluate(() => {
        location.hash = "#/settings/vault";
      });
      // A phone's section (a narrow window) has a way back to you instead.
      await page.getByLabel(/^(Close settings|Back to you)$/).waitFor();
      await expectAllClickable();
      await page.getByRole("button", { name: "Add to the vault" }).click();
      await page.locator("dialog.modal").waitFor();
      await expectAllClickable();
    }, 60_000);
  }

  test("a picture's buttons can be clicked, and the row beside them moves the window", async () => {
    const png = await page.evaluate(() => {
      const c = document.createElement("canvas");
      c.width = 300;
      c.height = 200;
      return c.toDataURL("image/png").split(",")[1];
    });
    const image = { mediaType: "image/png", data: png };
    await api("POST", `/api/bots/${bot.id}/inbox`, { text: "look", images: [image, image] });
    for (const width of [1400, 600]) {
      await open(width);
      await page.locator(".user-pictures button").first().click();
      await page.locator(".picture-count").waitFor();
      await expectAllClickable();
      // Room for the traffic lights, which the caption leaves free.
      const left = (await page.locator(".picture-caption").boundingBox())?.x ?? 0;
      expect(left).toBeGreaterThan(80);
    }
  }, 60_000);

  test("an opened file's buttons can be clicked, and its name leaves room for the traffic lights", async () => {
    await api("POST", `/api/bots/${bot.id}/inbox`, { text: "read this", files: [{ name: "notes.md", text: "# Notes\n" }] });
    for (const width of [1400, 600]) {
      await open(width);
      await page.locator(".user-files .file-card").first().click();
      await page.locator(".file-dialog .file-sheet").waitFor();
      await expectAllClickable();
      const left = (await page.locator(".file-dialog .picture-caption").boundingBox())?.x ?? 0;
      expect(left).toBeGreaterThan(80);
    }
  }, 60_000);

  test("a narrow window shows your bots as one screen, as a phone does: every control can be clicked, and its top moves the window", async () => {
    await open(600);
    await page.getByLabel("Back to your bots").click();
    await page.getByLabel("Search bots").waitFor();
    await expectAllClickable();
    expect((await blocked()).rows).toBeGreaterThan(0);
  }, 60_000);

  test("a bot's own window: every control can be clicked, and its top row moves the window", async () => {
    for (const width of [520, 900]) {
      await page.setViewportSize({ width, height: 760 });
      await page.goto("about:blank");
      await page.goto(`${app.url}/?window=bot#/bots/${bot.id}`);
      await page.locator(".nameplate").waitFor();
      await page.evaluate(() => document.documentElement.classList.add("titlebar-hidden", "titlebar-mac"));
      await page.addStyleTag({ content: "* { transition: none !important; animation: none !important; }" });
      await expectAllClickable();
      expect((await blocked()).rows).toBeGreaterThan(0);
      // Room for the traffic lights, which no list of bots holds here.
      expect((await page.locator(".nameplate").boundingBox())?.x ?? 0).toBeGreaterThan(80);
      await page.locator(".nameplate").click();
      await page.locator(".side-panel").waitFor();
      await expectAllClickable();
    }
  }, 60_000);

  test("a bot's menu can be used where it lies over the top rows", async () => {
    // A low window: the menu of a bot does not fit under the pointer and moves up, over the rows
    // that move the window.
    await open(1040, 260);
    await page
      .locator(".nav-row")
      .first()
      .click({ button: "right", position: { x: 200, y: 20 } });
    const menu = page.getByRole("menu", { name: /^What you can do with / });
    await menu.waitFor();
    const top = (await menu.boundingBox())?.y ?? 999;
    expect(top).toBeLessThan(50);
    await expectAllClickable();
    await page.keyboard.press("Escape");
  }, 60_000);
});

// The same rows move the Windows app's window (its buttons are at the right, drawn by the system: window-buttons.test.ts).
describe.skipIf(!chrome)("the Windows window without a title bar", () => {
  beforeAll(() => {
    system = "titlebar-win";
  });
  afterAll(() => {
    system = "titlebar-mac";
  });

  for (const width of [1040, 600]) {
    test(`every control can be clicked in a window ${width} px wide`, async () => {
      await open(width);
      await expectAllClickable();
      expect((await blocked()).rows).toBeGreaterThan(0);

      await openDetails();
      await page.locator(".side-panel").waitFor();
      await expectAllClickable();

      await open(width);
      await page.evaluate(() => {
        location.hash = "#/settings/vault";
      });
      // A phone's section (a narrow window) has a way back to you instead.
      await page.getByLabel(/^(Close settings|Back to you)$/).waitFor();
      await expectAllClickable();

      await open(width);
      await page.locator(".user-pictures button").first().click();
      await page.locator(".picture-count, .picture-top").first().waitFor();
      await expectAllClickable();
    }, 60_000);
  }
});
