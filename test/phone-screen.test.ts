// The phone's screen and keyboard (PLAN 159a). An iPhone slid the whole page up under its keyboard (the top
// row went out of sight), stayed zoomed in after it (the composer cut off at the right) and showed a light
// band in dark mode. On a phone the web app runs in its browser or from the Home Screen (the phone app is
// apps/mobile); here, its viewport, its ground, and how it fits what the keyboard leaves.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Browser, type BrowserContext, chromium, type Page } from "playwright-core";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { webRoutes } from "../src/server/web.ts";
import { fitToViewport } from "../src/web/viewport.ts";
import { type FakeComputer, fakeComputer, waitFor } from "./fixtures/fake-computer.ts";

describe("what the keyboard leaves", () => {
  /** A visual viewport and a window as a phone reports them; `set` changes them as the keyboard does. */
  const phone = () => {
    const listeners: Record<string, (() => void)[]> = {};
    const on = (type: string, f: () => void) => {
      listeners[type] = [...(listeners[type] ?? []), f];
    };
    const vv = { height: 874, scale: 1, addEventListener: on, removeEventListener: () => {} };
    const win = {
      innerHeight: 874,
      scrollX: 0,
      scrollY: 0,
      scrollTo: (x: number, y: number) => Object.assign(win, { scrollX: x, scrollY: y }),
      addEventListener: on,
      removeEventListener: () => {},
    };
    const props: Record<string, string> = {};
    const root = {
      style: {
        setProperty: (k: string, v: string) => {
          props[k] = v;
        },
      },
    };
    const fire = () => {
      for (const f of [...(listeners.resize ?? []), ...(listeners.scroll ?? [])]) f();
    };
    return { vv, win, root, props, fire };
  };
  const start = (p: ReturnType<typeof phone>) => {
    const was = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = p.win;
    try {
      fitToViewport(p.vv as unknown as VisualViewport, p.root as unknown as HTMLElement);
    } finally {
      (globalThis as { window?: unknown }).window = was;
    }
    // Later events reach the page as on a phone.
    return () => {
      (globalThis as { window?: unknown }).window = p.win;
      try {
        p.fire();
      } finally {
        (globalThis as { window?: unknown }).window = was;
      }
    };
  };

  test("Safari's keyboard: the visual viewport gets smaller, and the page with it", () => {
    const p = phone();
    const fire = start(p);
    expect(p.props["--app-height"]).toBe("874px");
    p.vv.height = 538;
    fire();
    expect(p.props["--app-height"]).toBe("538px");
  });

  test("the iPhone app's keyboard: the window gets smaller and the visual viewport says it is zoomed", () => {
    const p = phone();
    const fire = start(p);
    Object.assign(p.win, { innerHeight: 819 });
    Object.assign(p.vv, { height: 819, scale: 874 / 819 });
    fire();
    expect(p.props["--app-height"]).toBe("819px");
  });

  test("a pinch zoom keeps the page as it is; a page that was slid comes back to the top", () => {
    const p = phone();
    const fire = start(p);
    Object.assign(p.vv, { height: 437, scale: 2 });
    Object.assign(p.win, { scrollY: 120 });
    fire();
    expect(p.props["--app-height"]).toBe("874px");
    expect(p.win.scrollY).toBe(0);
  });
});

const chrome = detectBrowser(null, realEnv());

describe.skipIf(!chrome)("the page on a phone", () => {
  let f: FakeComputer;
  let browser: Browser;
  let ctx: BrowserContext;
  let page: Page;

  beforeAll(async () => {
    f = await fakeComputer({ routes: await webRoutes() });
    const bot = await f.bot("Writer");
    for (let i = 0; i < 6; i++)
      await f.api("POST", `/api/bots/${bot.id}/inbox`, { text: `/say Answer number ${i}, ${"with a few more words ".repeat(6)}` });
    browser = await chromium.launch({ executablePath: chrome?.executable, headless: true });
    ctx = await browser.newContext({ viewport: { width: 402, height: 874 }, isMobile: true, hasTouch: true, colorScheme: "dark" });
    const [name, value] = f.cookie().split("=");
    await ctx.addCookies([{ name, value, url: f.app.url }]);
    page = await ctx.newPage();
    await page.goto(`${f.app.url}/#/bots/${bot.id}`);
    await page.locator(".composer textarea").waitFor();
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    await f?.stop();
  });

  test("the page knows the notch and the home bar, and is never zoomed", async () => {
    const viewport = await page.locator('meta[name="viewport"]').getAttribute("content");
    for (const part of ["width=device-width", "maximum-scale=1", "viewport-fit=cover", "interactive-widget=resizes-content"]) {
      expect(viewport).toContain(part);
    }
  });

  test("the ground behind the page is the theme's: dark in dark mode", async () => {
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor)).toBe("rgb(14, 14, 14)");
  });

  test("the status bar takes the page's colour; the system's light or dark changes it, and changes no theme chosen in the app", async () => {
    const color = () => page.locator('meta[name="theme-color"]').getAttribute("content");
    expect(await color()).toBe("#121212");
    await page.emulateMedia({ colorScheme: "light" });
    await waitFor(async () => (await color()) === "#ffffff");
    // Dark chosen in the app: the system turning light leaves it, and the status bar, dark.
    await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
    // One change at a time: the page hears each.
    await page.emulateMedia({ colorScheme: "dark" });
    await page.waitForTimeout(200);
    await page.emulateMedia({ colorScheme: "light" });
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe("dark");
    expect(await color()).toBe("#121212");
    await page.evaluate(() => document.documentElement.removeAttribute("data-theme"));
    await page.emulateMedia({ colorScheme: "dark" });
  });

  test("with less of the screen left (a keyboard), the composer stays in it and nothing is wider than the screen", async () => {
    await page.setViewportSize({ width: 402, height: 500 });
    await page.waitForFunction(() => document.documentElement.style.getPropertyValue("--app-height") === "500px");
    const at = await page.evaluate(() => {
      const box = document.querySelector(".composer")?.getBoundingClientRect();
      return {
        bottom: box?.bottom ?? -1,
        wide: document.documentElement.scrollWidth,
        width: document.documentElement.clientWidth,
        scrolled: window.scrollY,
      };
    });
    expect(at.bottom).toBeGreaterThan(400);
    expect(at.bottom).toBeLessThanOrEqual(500);
    expect(at.wide).toBeLessThanOrEqual(at.width);
    expect(at.scrolled).toBe(0);
    await page.setViewportSize({ width: 402, height: 874 });
  });

  test("Safari's keyboard leaves the window tall: the page keeps to what the keyboard leaves", async () => {
    await page.waitForFunction(() => document.documentElement.style.getPropertyValue("--app-height") === "874px");
    // What fitToViewport sets when the visual viewport gets smaller and the window does not (Chrome cannot do that).
    await page.evaluate(() => document.documentElement.style.setProperty("--app-height", "538px"));
    const bottom = await page.evaluate(() => document.querySelector(".composer")?.getBoundingClientRect().bottom ?? -1);
    expect(bottom).toBeGreaterThan(438);
    expect(bottom).toBeLessThanOrEqual(538);
    await page.evaluate(() => document.documentElement.style.setProperty("--app-height", "874px"));
  });
});
