// The Windows app's window has no title bar and no row of menus (the canvas's "The Windows app's window" board):
// Windows draws the window's three buttons over the page's top right corner. This goes through the real web app
// as that app shows it, state by state: nothing that can be clicked lies under the buttons, the top rows move the
// window, and the app is told the colours of what lies under them. (The window itself: apps/desktop.)

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Browser, chromium, type Page } from "playwright-core";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import { webRoutes } from "../src/server/web.ts";
import type { BotDTO } from "../src/shared/api.ts";
import { BUTTONS } from "../src/web/window-buttons.ts";

const chrome = detectBrowser(null, realEnv());
let app: App;
let browser: Browser;
let bot: BotDTO;
let cookie = "";

async function api(method: string, path: string, body?: unknown) {
  const res = await fetch(app.url + path, {
    method,
    headers: { "content-type": "application/json", cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const sc = res.headers.get("set-cookie");
  if (sc) cookie = sc.split(";")[0] as string;
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

/** The web app as the Windows app shows it: the bridge says that the window's buttons lie over the page. */
async function open(
  route: string,
  o: { width?: number; theme?: "dark" | "light"; query?: string; signedIn?: boolean } = {},
): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: o.width ?? 1040, height: 760 }, colorScheme: o.theme ?? "dark" });
  if (o.signedIn !== false)
    await ctx.addCookies([{ name: cookie.split("=")[0] as string, value: cookie.split("=")[1] as string, url: app.url }]);
  await ctx.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    w.said = [];
    w.openbotDesktop = {
      platform: "win32",
      titleBar: "buttons",
      setWaiting() {},
      setTray() {},
      setWindowButtons: (c: unknown) => (w.said as unknown[]).push(c),
    };
  });
  const page = await ctx.newPage();
  await page.goto(`${app.url}/${o.query ?? ""}#/${route}`);
  await page.addStyleTag({ content: "* { transition: none !important; animation: none !important; }" });
  return page;
}

/** What can be clicked and reaches into the buttons' place, by name. */
const underButtons = (page: Page) =>
  page.evaluate(
    ([width, height]) => {
      const left = innerWidth - width;
      return [...document.querySelectorAll("button, a, input, select, textarea, summary, [role=button]")]
        .filter((el) => {
          const r = el.getBoundingClientRect();
          if (r.width === 0 || r.right <= left || r.top >= height || r.bottom <= 0) return false;
          const top = document.elementFromPoint(
            Math.min(innerWidth - 1, Math.max(r.left, left) + 1),
            Math.min(height - 1, Math.max(r.top, 0) + 1),
          );
          return !!top && (el.contains(top) || top.contains(el));
        })
        .map((el) => (el.getAttribute("aria-label") ?? el.textContent ?? el.className).trim().slice(0, 40));
    },
    [BUTTONS.width, BUTTONS.height] as const,
  );

/** What the app was last told lies under the buttons. */
const told = async (page: Page) => {
  await page.waitForTimeout(700);
  return page.evaluate(() => (window as unknown as { said: { color: string; symbol: string }[] }).said.at(-1));
};

/** Whether the point moves the window, worked out as Electron does (window-drag.test.ts). */
const moves = (page: Page, x: number, y: number) =>
  page.evaluate(
    ([px, py]) => {
      const areas: { region: string; r: DOMRect }[] = [];
      const add = (el: Element) => {
        const region = getComputedStyle(el).getPropertyValue("-webkit-app-region");
        const r = el.getBoundingClientRect();
        if ((region === "drag" || region === "no-drag") && r.width > 0) areas.push({ region, r });
      };
      const all = [...document.querySelectorAll("body, body *")];
      for (const el of all) if (!el.closest("dialog[open]")) add(el);
      for (const el of all) if (el.closest("dialog[open]")) add(el);
      return areas.filter(({ r }) => px >= r.left && px < r.right && py >= r.top && py < r.bottom).at(-1)?.region === "drag";
    },
    [x, y] as const,
  );

beforeAll(async () => {
  if (!chrome) return;
  app = await startApp(
    { ...loadConfig({}), port: 0, host: "127.0.0.1", dbPath: ":memory:", mockModel: true, defaultModel: "mock/scripted" },
    { routes: await webRoutes() },
  );
  await api("POST", "/api/users", { username: "owner", password: "password123" });
  bot = await api("POST", "/api/bots", { name: "Writer" });
  browser = await chromium.launch({ executablePath: chrome.executable, headless: true });
  const p = await browser.newPage();
  const png = await p.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 300;
    c.height = 200;
    return c.toDataURL("image/png").split(",")[1];
  });
  await p.close();
  await api("POST", `/api/bots/${bot.id}/inbox`, {
    text: "look",
    images: [{ mediaType: "image/png", data: png }],
    files: [{ name: "notes.md", text: "# Notes\n" }],
  });
}, 60_000);

afterAll(async () => {
  if (!chrome) return;
  await browser?.close();
  await app.stop();
}, 15_000);

describe.skipIf(!chrome)("the Windows window without a title bar", () => {
  test("a chat's top row ends before the window's buttons, at every width, and moves the window", async () => {
    for (const [width, query] of [
      [1400, ""],
      [1040, ""],
      [600, ""],
      [520, "?window=bot"],
    ] as const) {
      const page = await open(`bots/${bot.id}`, { width, query });
      await page.locator(".nameplate").waitFor();
      expect(await underButtons(page)).toEqual([]);
      // The row's own last control ends where their room begins, or before.
      const last = await page
        .locator(".chat-head")
        .evaluate((row) => Math.max(...[...row.querySelectorAll("button")].map((b) => b.getBoundingClientRect().right)));
      expect(last).toBeLessThanOrEqual(width - BUTTONS.width);
      // The row moves the window, also in the room it leaves them; nothing of the Mac's is there.
      expect(await moves(page, width - BUTTONS.width - 150, 6)).toBe(true);
      expect(
        await page
          .locator(".sidebar-top, .chat-head")
          .first()
          .evaluate((el) => getComputedStyle(el).paddingLeft),
      ).not.toBe("88px");
      await page.context().close();
    }
  }, 90_000);

  test("whatever opens at that corner leaves the buttons their room: details, a picture, a file", async () => {
    const page = await open(`bots/${bot.id}`);
    await page.locator(".nameplate").click();
    await page.locator(".side-panel").waitFor();
    expect(await underButtons(page)).toEqual([]);
    expect((await page.getByLabel("Close details").boundingBox())!.x).toBeLessThan(1040 - BUTTONS.width);
    // Its close is a round button, and a thin line marks where the window's buttons begin, level with them (the
    // canvas's "The Windows app's window" board, "The details panel's corner").
    const corner = await page.evaluate(() => {
      const close = document.querySelector("[aria-label='Close details']") as Element;
      const c = close.getBoundingClientRect();
      const top = document.querySelector(".side-top") as Element;
      const t = top.getBoundingClientRect();
      const line = getComputedStyle(top, "::after");
      const right = t.right - Number.parseFloat(line.right);
      const lineTop = t.top + Number.parseFloat(line.top);
      return {
        round: getComputedStyle(close).borderRadius,
        size: [c.width, c.height],
        ground: getComputedStyle(close).backgroundColor,
        // A pseudo-element without content is not drawn, whatever its size says.
        drawn: line.content,
        line: [line.width, line.height, line.backgroundColor],
        lineAt: right,
        lineMiddle: lineTop + Number.parseFloat(line.height) / 2,
        closeMiddle: c.top + c.height / 2,
        closeBeforeLine: c.right < right,
      };
    });
    expect(corner).toMatchObject({
      round: "50%",
      size: [30, 30],
      // Dark (this page's theme): circles of 31 on the panel's 14, the line 47.
      ground: "rgb(31, 31, 31)",
      drawn: '""',
      line: ["1px", "20px", "rgb(47, 47, 47)"],
      lineAt: 1040 - BUTTONS.width,
      lineMiddle: BUTTONS.height / 2,
      closeBeforeLine: true,
    });
    expect(Math.abs(corner.closeMiddle - BUTTONS.height / 2)).toBeLessThanOrEqual(1);
    await page.getByLabel("Close details").click();

    await page.locator(".user-pictures button").first().click();
    await page.locator(".picture-top").waitFor();
    expect(await underButtons(page)).toEqual([]);
    await page.keyboard.press("Escape");

    await page.locator(".user-files .file-card").first().click();
    await page.locator(".file-dialog .file-sheet").waitFor();
    expect(await underButtons(page)).toEqual([]);
    await page.context().close();
  }, 60_000);

  test("pages with a heading of their own begin under the buttons' row, and Settings keeps clear of it", async () => {
    for (const route of [`bots/${bot.id}/settings`, "templates", "server"]) {
      const page = await open(route);
      await page.locator("h1, h2").first().waitFor();
      expect(await underButtons(page)).toEqual([]);
      await page.context().close();
    }
    for (const width of [1040, 600]) {
      const page = await open("settings/general", { width });
      await page.getByLabel("Close settings").waitFor();
      expect(await underButtons(page)).toEqual([]);
      expect((await page.locator(".settings-dialog").boundingBox())!.y).toBeGreaterThanOrEqual(BUTTONS.height);
      await page.context().close();
    }
    const signIn = await open("", { signedIn: false });
    await signIn.locator("form").first().waitFor();
    expect(await underButtons(signIn)).toEqual([]);
    await signIn.context().close();
  }, 90_000);

  test("the app is told what lies under the buttons: the page's ground, a view that covers the window, a dialog's dimming", async () => {
    const dark = await open(`bots/${bot.id}`);
    await dark.locator(".nameplate").waitFor();
    const ground = await told(dark);
    expect(ground).toEqual({ color: "#121212", symbol: "#f2f2f2" });
    // An opened picture covers the window with a ground of its own.
    await dark.locator(".user-pictures button").first().click();
    await dark.locator(".picture-top").waitFor();
    const picture = await told(dark);
    expect(picture?.symbol).toBe("#f2f2f2");
    expect(picture?.color).not.toBe(ground?.color);
    await dark.keyboard.press("Escape");
    expect(await told(dark)).toEqual(ground);
    await dark.context().close();

    const light = await open(`bots/${bot.id}`, { theme: "light" });
    await light.locator(".nameplate").waitFor();
    expect(await told(light)).toEqual({ color: "#ffffff", symbol: "#161616" });
    // Settings does not reach the corner, and dims the page there: a darker ground, the page's own under it.
    await light.evaluate(() => {
      location.hash = "#/settings/general";
    });
    await light.getByLabel("Close settings").waitFor();
    const dimmed = await told(light);
    expect(dimmed?.color).not.toBe("#ffffff");
    expect(Number.parseInt(dimmed?.color.slice(1, 3) ?? "0", 16)).toBeGreaterThan(120);
    expect(dimmed?.symbol).toBe("#161616");
    await light.context().close();

    // The same with the page dark under it: a dimmed dark ground is not taken for a light one.
    const settings = await open("settings/general");
    await settings.getByLabel("Close settings").waitFor();
    const dimmedDark = await told(settings);
    expect(dimmedDark?.symbol).toBe("#f2f2f2");
    expect(Number.parseInt(dimmedDark?.color.slice(1, 3) ?? "ff", 16)).toBeLessThan(0x30);
    await settings.context().close();
  }, 90_000);

  test("a browser is told nothing of this, and the Mac app keeps its own room, at the left", async () => {
    const ctx = await browser.newContext({ viewport: { width: 1040, height: 760 } });
    await ctx.addCookies([{ name: cookie.split("=")[0] as string, value: cookie.split("=")[1] as string, url: app.url }]);
    const page = await ctx.newPage();
    await page.goto(`${app.url}/#/bots/${bot.id}`);
    await page.locator(".nameplate").waitFor();
    expect(await page.evaluate(() => document.documentElement.className)).toBe("");
    expect(await page.locator(".chat-head").evaluate((el) => getComputedStyle(el).paddingRight)).toBe("12px");
    await ctx.close();

    // The Mac app says "hidden": the traffic lights' room in the sidebar's top row, none at the right, and no colours asked for.
    const mac = await browser.newContext({ viewport: { width: 1040, height: 760 } });
    await mac.addCookies([{ name: cookie.split("=")[0] as string, value: cookie.split("=")[1] as string, url: app.url }]);
    await mac.addInitScript(() => {
      const w = window as unknown as Record<string, unknown>;
      w.said = [];
      w.openbotDesktop = {
        platform: "darwin",
        titleBar: "hidden",
        setWaiting() {},
        setTray() {},
        setWindowButtons: (c: unknown) => (w.said as unknown[]).push(c),
      };
    });
    const m = await mac.newPage();
    await m.goto(`${app.url}/#/bots/${bot.id}`);
    await m.locator(".nameplate").waitFor();
    expect(await m.evaluate(() => document.documentElement.className)).toBe("titlebar-hidden titlebar-mac");
    expect(await m.locator(".sidebar-top").evaluate((el) => getComputedStyle(el).paddingLeft)).toBe("88px");
    expect(await m.locator(".chat-head").evaluate((el) => getComputedStyle(el).paddingRight)).toBe("12px");
    expect(await told(m)).toBeUndefined();
    await mac.close();
  }, 60_000);
});
