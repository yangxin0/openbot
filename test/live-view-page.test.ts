// The Watch dialog in a real browser, with the test playing the computer: what you type,
// press and scroll while in control reaches the computer as it should, Escape stays a key
// for the other screen, and a desktop that takes no input can only be watched.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Browser, chromium, type Page } from "playwright-core";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import { webRoutes } from "../src/server/web.ts";
import { PROTOCOL_VERSION, type ServerToComputer } from "../src/shared/protocol.ts";

const chrome = detectBrowser(null, realEnv());
let app: App;
let browser: Browser;
let page: Page;
let computer: WebSocket;
let picture = "";
const toComputer: ServerToComputer[] = [];

async function waitFor<T>(fn: () => T | undefined | null | false, ms = 8000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = fn();
    if (v) return v;
    await Bun.sleep(20);
  }
  throw new Error("timed out");
}

const starts = () => toComputer.filter((m) => m.t === "view.start") as Extract<ServerToComputer, { t: "view.start" }>[];
const inputs = () =>
  (toComputer.filter((m) => m.t === "view.input") as Extract<ServerToComputer, { t: "view.input" }>[]).map((m) => m.input);
/** The computer answers the view opened after `before` others with one picture. */
async function picturedView(before: number) {
  const start = await waitFor(() => starts()[before]);
  computer.send(JSON.stringify({ t: "view.frame", id: start.id, seq: 1, mime: "image/jpeg", data: picture, width: 1280, height: 800 }));
  await page.locator(".live-screen img:not(.stale)").waitFor();
  return start;
}

beforeAll(async () => {
  if (!chrome) return;
  app = await startApp(
    { ...loadConfig({}), port: 0, host: "127.0.0.1", dbPath: ":memory:", mockModel: true, defaultModel: "mock/scripted" },
    { routes: await webRoutes() },
  );
  let cookie = "";
  const api = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(app.url + path, {
      method,
      headers: { "content-type": "application/json", cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const sc = res.headers.get("set-cookie");
    if (sc) cookie = sc.split(";")[0];
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  };
  await api("POST", "/api/users", { username: "owner", password: "password123" });
  const { code } = await api("POST", "/api/pairing-codes", {});
  const enrolled = await api("POST", "/api/computers", { code });
  computer = new WebSocket(`${app.url.replace("http", "ws")}/api/computer/ws`, {
    headers: { authorization: `Bearer ${enrolled.token}` },
  } as any);
  computer.onmessage = (ev) => toComputer.push(JSON.parse(String(ev.data)));
  await new Promise((r) => (computer.onopen = r));
  computer.send(
    JSON.stringify({
      t: "hello",
      protocol: PROTOCOL_VERSION,
      info: {
        hostname: "box",
        platform: "darwin",
        arch: "arm64",
        release: "25",
        username: "u",
        homedir: "/Users/u",
        shell: "/bin/zsh",
        agentVersion: "t",
      },
      capabilities: {
        tools: ["shell"],
        acp: [],
        browser: { engine: "chrome", executable: "/x" },
        // A screen OpenBot may see but not touch.
        desktop: { driver: "macos", width: 1512, height: 982, scale: 2, screen: true, input: false },
        view: true,
      },
    }),
  );
  await waitFor(() => toComputer.some((m) => m.t === "welcome"));
  const bot = await api("POST", "/api/bots", { name: "Pal", computerId: enrolled.computerId });

  browser = await chromium.launch({ executablePath: chrome.executable, headless: true });
  const blank = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  picture = (await blank.screenshot({ type: "jpeg", quality: 50 })).toString("base64");
  await blank.close();
  const ctx = await browser.newContext({ viewport: { width: 1040, height: 760 } });
  await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=")[1], url: app.url }]);
  page = await ctx.newPage();
  await page.goto(`${app.url}/#/bots/${bot.id}`);
  await page.locator(".nameplate").click();
  await page.locator(".side-panel button", { hasText: "Watch" }).click();
}, 60_000);

afterAll(async () => {
  if (!chrome) return;
  await browser?.close();
  computer?.close();
  await app.stop();
}, 15_000);

describe.skipIf(!chrome)("the Watch dialog", () => {
  test("in control, typing, keys, scrolling and clicks reach the computer as they should", async () => {
    await picturedView(0);
    await page.locator(".live-control button", { hasText: "Take control" }).click();
    await page.locator(".live-screen.controlling").waitFor();
    // What you type goes to the screen at once, without a click on the picture first.
    expect(await page.evaluate(() => document.activeElement?.className)).toBe("live-keys");

    // Characters arrive as text, whatever keys made them; so does what an input method writes.
    await page.keyboard.type("me@x");
    await page.keyboard.insertText("你好");
    await waitFor(() => inputs().filter((i) => i.kind === "type").length >= 5);
    expect(
      inputs()
        .map((i) => (i.kind === "type" ? i.text : ""))
        .join(""),
    ).toBe("me@x你好");

    // Named keys go as keys and keep Shift; Escape is for the other screen, not this dialog.
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");
    await waitFor(() => inputs().filter((i) => i.kind === "key").length >= 3);
    expect(inputs().flatMap((i) => (i.kind === "key" ? [i.key] : []))).toEqual(["Shift+Tab", "Enter", "Escape"]);
    expect(await page.locator("dialog.live-dialog[open]").count()).toBe(1);

    // A click lands where the picture was clicked, in the page's own coordinates.
    const box = (await page.locator(".live-screen img").boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 4);
    const click = await waitFor(() => inputs().find((i) => i.kind === "click"));
    expect(click).toMatchObject({ kind: "click", button: "left" });
    expect(Math.abs((click as { x: number }).x - 640)).toBeLessThanOrEqual(2);
    expect(Math.abs((click as { y: number }).y - 200)).toBeLessThanOrEqual(2);

    // A trackpad gesture is a burst of small steps: they go out added up, not one message each.
    await page.locator(".live-screen img").evaluate((img) => {
      const r = img.getBoundingClientRect();
      for (let i = 0; i < 40; i++) {
        img.dispatchEvent(
          new WheelEvent("wheel", { deltaY: 3, bubbles: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }),
        );
      }
    });
    await Bun.sleep(300);
    const scrolls = inputs().flatMap((i) => (i.kind === "scroll" ? [i] : []));
    expect(scrolls).toHaveLength(1);
    expect(scrolls[0]).toMatchObject({ dx: 0, dy: 120 });
  }, 60_000);

  test("a desktop that takes no input can be watched, not controlled; the Mac window's buttons get room", async () => {
    const before = starts().length;
    await page.locator(".live-switch button", { hasText: "Desktop" }).click();
    await picturedView(before);
    const take = page.locator(".live-control button", { hasText: "Take control" });
    expect(await take.isDisabled()).toBe(true);
    expect(await page.locator(".live-hint").textContent()).toBe("This computer does not let OpenBot use its mouse and keyboard.");

    // In the Mac app (no title bar) the switch starts right of the traffic lights.
    expect(await page.locator(".live-switch").evaluate((el) => getComputedStyle(el).marginLeft)).toBe("0px");
    await page.evaluate(() => document.documentElement.classList.add("titlebar-hidden"));
    expect(await page.locator(".live-switch").evaluate((el) => getComputedStyle(el).marginLeft)).toBe("72px");
    expect((await page.locator(".live-switch").boundingBox())!.x).toBe(88);
  }, 60_000);
});
