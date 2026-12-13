// The Watch dialog in a real browser, on a bot's browser, with the test playing the computer:
// the page is video that comes from the computer's end itself; what you type, press and
// scroll while in control goes back on the video's own connection, and none of it through
// the server; Escape stays a key for the other screen. (A desktop: desktop-video-page.test.ts.)

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Browser, chromium, type Page } from "playwright-core";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import { webRoutes } from "../src/server/web.ts";
import { PROTOCOL_VERSION, type ServerToComputer } from "../src/shared/protocol.ts";
import { KEYS_CHANNEL, POINTER_CHANNEL } from "../src/shared/view-input.ts";
import { browserInputs, playBrowser, type VideoPeer, videoPeer } from "./fixtures/video-peer.ts";

const chrome = detectBrowser(null, realEnv());
let app: App;
let browser: Browser;
let page: Page;
let computer: WebSocket;
let peer: VideoPeer;
const toComputer: ServerToComputer[] = [];

async function waitFor<T>(fn: () => T | undefined | null | false | Promise<T | undefined | null | false>, ms = 8000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await Bun.sleep(20);
  }
  throw new Error("timed out");
}

const starts = () => toComputer.filter((m) => m.t === "view.start") as Extract<ServerToComputer, { t: "view.start" }>[];
/** What your mouse and keyboard said, as the computer's end of the video got it (places in the picture's 1280 × 800). */
const inputs = () => browserInputs(peer);
/** The view opened after `before` others shows its video. */
async function picturedView(before: number) {
  const start = await waitFor(() => starts()[before]);
  await page.locator(".live-screen video:not(.stale)").waitFor({ timeout: 20_000 });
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
  // Loopback addresses are left out of WebRTC unless asked for, and a test machine may have no other.
  browser = await chromium.launch({
    executablePath: chrome.executable,
    headless: true,
    args: ["--allow-loopback-in-peer-connection", "--autoplay-policy=no-user-gesture-required"],
  });
  // The computer's end of the video: where the bot's own browser would be.
  peer = await videoPeer(browser);
  computer = new WebSocket(`${app.url.replace("http", "ws")}/api/computer/ws`, {
    headers: { authorization: `Bearer ${enrolled.token}` },
  } as any);
  const play = playBrowser(peer, (m) => computer.send(JSON.stringify(m)));
  computer.onmessage = (ev) => {
    const msg = JSON.parse(String(ev.data)) as ServerToComputer;
    toComputer.push(msg);
    void play(msg);
  };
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
  test("in control, typing, keys, scrolling and clicks reach the computer with the video, as they should", async () => {
    await picturedView(0);
    await page.locator(".live-pill button", { hasText: "Take control" }).click();
    await page.locator(".live-screen.controlling").waitFor();
    // What you type goes to the screen at once, without a click on the picture first.
    expect(await page.evaluate(() => document.activeElement?.className)).toBe("live-keys");

    // Characters arrive as text, whatever keys made them; so does what an input method writes.
    await page.keyboard.type("me@x");
    await page.keyboard.insertText("你好");
    await waitFor(async () => (await inputs()).filter((i) => i.kind === "type").length >= 5);
    expect((await inputs()).map((i) => (i.kind === "type" ? i.text : "")).join("")).toBe("me@x你好");

    // Named keys go as keys and keep Shift; Escape is for the other screen, not this dialog.
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");
    await waitFor(async () => (await inputs()).filter((i) => i.kind === "key").length >= 3);
    expect((await inputs()).flatMap((i) => (i.kind === "key" ? [i.key] : []))).toEqual(["Shift+Tab", "Enter", "Escape"]);
    expect(await page.locator("dialog.live-dialog[open]").count()).toBe(1);

    // The mouse goes to the other screen as it happens. A click is a press and a release
    // where the picture was clicked, in the picture's own coordinates.
    const box = (await page.locator(".live-screen video").boundingBox())!;
    const on = (fx: number, fy: number) => [box.x + box.width * fx, box.y + box.height * fy] as const;
    const mouse = async (from: number) => (await inputs()).slice(from).flatMap((i) => (i.kind === "down" || i.kind === "up" ? [i] : []));
    const near = (got: number, want: number) => expect(Math.abs(got - want)).toBeLessThanOrEqual(2);
    let from = (await inputs()).length;
    await page.mouse.click(...on(0.5, 0.25));
    await waitFor(async () => (await mouse(from)).length === 2);
    expect((await mouse(from)).map((i) => `${i.kind} ${i.button ?? "left"}`)).toEqual(["down left", "up left"]);
    near((await mouse(from))[0]!.x, 640);
    near((await mouse(from))[0]!.y, 200);

    // Twice quickly: the second press is counted. The right button is the other screen's.
    from = (await inputs()).length;
    await page.mouse.dblclick(...on(0.5, 0.25));
    await page.mouse.click(...on(0.5, 0.25), { button: "right" });
    await waitFor(async () => (await mouse(from)).length === 6);
    expect((await mouse(from)).map((i) => `${i.kind} ${i.button ?? "left"}${i.count ? ` x${i.count}` : ""}`)).toEqual([
      "down left",
      "up left",
      "down left x2",
      "up left x2",
      "down right",
      "up right",
    ]);

    // Shift held with a click goes along (to extend a selection, say).
    from = (await inputs()).length;
    await page.keyboard.down("Shift");
    await page.mouse.click(...on(0.5, 0.25));
    await page.keyboard.up("Shift");
    await waitFor(async () => (await mouse(from)).length === 2);
    expect((await mouse(from))[0]).toMatchObject({ kind: "down", mods: ["Shift"] });

    // A drag (a slider, a puzzle piece): the press where it started, the way the pointer
    // took, the release where it ended, also when it is let go outside the picture.
    from = (await inputs()).length;
    await page.mouse.move(...on(0.25, 0.5));
    await page.mouse.down();
    await page.mouse.move(...on(0.5, 0.5), { steps: 8 });
    await page.mouse.move(box.x + box.width + 40, box.y + box.height / 2, { steps: 4 });
    await page.mouse.up();
    await waitFor(async () => (await mouse(from)).length === 2);
    const [pressed, released] = await mouse(from);
    near(pressed!.x, 320);
    near(pressed!.y, 400);
    expect(released!.x).toBe(1280); // let go right of the picture: it ends at its edge
    near(released!.y, 400);
    // Every place is said with the size of the picture it counts in: the video may arrive smaller than the page.
    const places = (await peer.arrived()).map(([, , data]) => JSON.parse(String(data)) as { x?: number; w?: number; h?: number });
    expect(places.filter((p) => p.x !== undefined).length).toBeGreaterThan(10);
    expect(places.filter((p) => p.x !== undefined).every((p) => p.w === 1280 && p.h === 800)).toBe(true);
    expect(places.filter((p) => p.x === undefined).every((p) => p.w === undefined || p.w === 1280)).toBe(true);
    // Where the pointer is goes on the channel that may lose it; presses, keys and text on the one that may not.
    const ways = (await peer.arrived()).map(([, channel, data]) => [channel, JSON.parse(String(data)).kind as string] as const);
    expect(ways.some(([channel, kind]) => kind === "move" && channel === POINTER_CHANNEL)).toBe(true);
    expect(ways.every(([channel, kind]) => (kind === "move") === (channel === POINTER_CHANNEL))).toBe(true);
    expect(ways.filter(([, kind]) => kind !== "move").every(([channel]) => channel === KEYS_CHANNEL)).toBe(true);

    // A trackpad gesture is a burst of small steps: they go out added up, not one message each.
    from = (await inputs()).length;
    await page.locator(".live-screen video").evaluate((el) => {
      const r = el.getBoundingClientRect();
      for (let i = 0; i < 40; i++) {
        el.dispatchEvent(
          new WheelEvent("wheel", { deltaY: 3, bubbles: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }),
        );
      }
    });
    await waitFor(async () => (await inputs()).slice(from).some((i) => i.kind === "scroll"));
    await Bun.sleep(300);
    const scrolls = (await inputs()).slice(from).flatMap((i) => (i.kind === "scroll" ? [i] : []));
    expect(scrolls.reduce((sum, i) => sum + i.dy, 0)).toBe(120);
    expect(scrolls.length).toBeLessThanOrEqual(3);

    // None of it went through the server: the computer's own socket got no mouse and no key.
    expect(toComputer.some((m) => (m.t as string) === "view.input")).toBe(false);
    expect(toComputer.filter((m) => m.t === "stream.control")).toEqual([{ t: "stream.control", id: expect.any(String), on: true }]);
  }, 90_000);

  test("a page that does not answer, or asks something, sends no picture and says so: the view stays on what it says", async () => {
    const view = starts().at(-1) as Extract<ServerToComputer, { t: "view.start" }>;
    const offers = () => toComputer.filter((m) => m.t === "stream.offer").length;
    const live = page.locator(".live-screen video:not(.stale)");
    await live.waitFor({ timeout: 20_000 });
    const before = { views: starts().length, offers: offers() };
    try {
      // The page is stuck: the computer says so, and has no picture to send while it is.
      computer.send(JSON.stringify({ t: "view.state", id: view.id, state: "not-responding" }));
      await peer.pace(0);
      await page.getByText("The page is not responding.").waitFor();
      // Much longer than a live view may go without a picture.
      await Bun.sleep(9000);
      expect(await page.locator(".live-note, .live-empty").allTextContents()).toEqual(["The page is not responding."]);
      // The page asks something: no picture either, and the question in its place.
      computer.send(JSON.stringify({ t: "view.state", id: view.id, state: "dialog", dialog: { type: "confirm", message: "Delete it?" } }));
      await page.getByText("Delete it?").waitFor();
      await Bun.sleep(9000);
      expect(await page.getByText("Delete it?").count()).toBe(1);
      expect(await page.getByText("Trying again").count()).toBe(0);
      // All that time it was one view and one video: nothing was started anew, on the computer or here.
      expect({ views: starts().length, offers: offers() }).toEqual(before);
      // The page answers again: pictures, and live, with the video it had.
      await peer.pace(33);
      computer.send(JSON.stringify({ t: "view.state", id: view.id, state: "live" }));
      await live.waitFor({ timeout: 20_000 });
      expect({ views: starts().length, offers: offers() }).toEqual(before);

      // Said to be live, a picture that stops is a lost connection here as for a desktop.
      await peer.pace(0);
      await page.locator(".live-screen video.stale").waitFor({ timeout: 12_000 });
      expect(await page.locator(".live-note").textContent()).toBe("Connection lost. Trying again…");
    } finally {
      await peer.pace(33);
    }
    await waitFor(() => starts().length > before.views, 20_000);
    await picturedView(before.views);
  }, 120_000);

  test("the bot's browser closes and opens again: the view says so, and its video comes back by itself", async () => {
    const view = starts().at(-1) as Extract<ServerToComputer, { t: "view.start" }>;
    const offers = () => toComputer.filter((m) => m.t === "stream.offer").length;
    const before = offers();
    computer.send(JSON.stringify({ t: "view.state", id: view.id, state: "no-browser" }));
    // No picture of a browser that is not there, and the reason in its place; the view stays open.
    await page.getByText("Pal's browser is not open. The picture starts when Pal opens it.").waitFor();
    expect(await page.locator(".live-screen video").count()).toBe(0);
    expect(await page.locator("dialog.live-dialog[open]").count()).toBe(1);
    // Its video went with it: the computer is told that this viewer's is over.
    await waitFor(() => toComputer.some((m) => m.t === "stream.end"));
    await Bun.sleep(300);
    expect(offers()).toBe(before);

    // It is open again: the view is asked for a new offer, and the picture is back without a click.
    computer.send(JSON.stringify({ t: "view.state", id: view.id, state: "live" }));
    await waitFor(() => offers() === before + 1);
    await page.locator(".live-screen video:not(.stale)").waitFor({ timeout: 20_000 });
    expect(await page.locator(".live-note, .live-empty").count()).toBe(0);
  }, 60_000);

  test("someone else in control: the pill says so, and offers nothing to press", async () => {
    // Another window of the same sign-in is someone else, as far as control goes.
    await page.locator(".live-screen video:not(.stale)").waitFor({ timeout: 20_000 });
    const take = page.locator(".live-pill button", { hasText: "Take control" });
    if (await take.count()) await take.click();
    await page.locator(".live-state", { hasText: "You're in control" }).waitFor();
    const other = await page.context().newPage();
    try {
      await other.goto(page.url());
      await other.locator(".nameplate").click();
      await other.locator(".side-panel button", { hasText: "Watch" }).click();
      await other.locator(".live-state", { hasText: "Someone else is in control" }).waitFor({ timeout: 20_000 });
      expect(await other.locator(".live-pill button").count()).toBe(0);
    } finally {
      await other.close();
    }
    await page.locator(".live-pill button", { hasText: "Stop" }).click();
    await page.locator(".live-state", { hasText: "Watching" }).waitFor();
  }, 60_000);

  test("the view looks as the board draws it: Grok Bot's greys, the picture in a panel of 29, one pill, no title line", async () => {
    // Measured in Grok Bot's own view at 1040 x 760 (the canvas's "The live view, after Grok Bot's" board).
    await page.locator(".live-screen video:not(.stale)").waitFor({ timeout: 20_000 });
    const look = await page.evaluate(() => {
      const css = (sel: string) => getComputedStyle(document.querySelector(sel) as Element);
      const box = (sel: string) => (document.querySelector(sel) as Element).getBoundingClientRect();
      const [dialog, panel, pill, act] = [".live-dialog", ".live-screen", ".live-pill", ".live-act"].map(box) as DOMRect[];
      return {
        ground: css(".live-dialog").backgroundColor,
        panel: css(".live-screen").backgroundColor,
        edge: css(".live-screen").boxShadow,
        corners: css(".live-screen").borderTopLeftRadius,
        pictureCorners: css(".live-screen video").borderTopLeftRadius,
        sides: [panel.left - dialog.left, dialog.right - panel.right],
        under: dialog.bottom - panel.bottom,
        pill: css(".live-pill").backgroundColor,
        pillHeight: pill.height,
        buttonHeight: act.height,
        words: css(".live-state").color,
        pills: document.querySelectorAll(".live-pill").length,
        titles: document.querySelectorAll(".live-status").length,
        // What to watch, each a small pill of words (the board's strip: 13.5, 5 and 10 around them).
        tabs: [...document.querySelectorAll(".live-switch button")].map((b) => Math.round(b.getBoundingClientRect().height)),
      };
    });
    expect(look).toEqual({
      ground: "rgb(20, 20, 20)",
      panel: "rgb(29, 29, 29)",
      edge: "rgb(52, 52, 52) 0px 0px 0px 0.5px inset",
      corners: "6px",
      // The panel's corners hold the picture.
      pictureCorners: "0px",
      sides: [8, 8],
      under: 64,
      pill: "rgb(31, 31, 31)",
      pillHeight: 38,
      buttonHeight: 26,
      // Grey while you watch.
      words: "rgb(172, 172, 172)",
      pills: 1,
      titles: 0,
      tabs: [26, 26, 26],
    });
    // Watching: the pill says so and offers one step.
    expect(await page.locator(".live-state").textContent()).toBe("Watching");
    expect(await page.locator(".live-pill button").allTextContents()).toEqual(["Take control"]);
    // In control the words are white.
    await page.locator(".live-pill button", { hasText: "Take control" }).click();
    await page.locator(".live-state", { hasText: "You're in control" }).waitFor();
    expect(await page.locator(".live-state").evaluate((el) => getComputedStyle(el).color)).toBe("rgb(245, 245, 245)");
    await page.locator(".live-pill button", { hasText: "Stop" }).click();
    await page.locator(".live-state", { hasText: "Watching" }).waitFor();
  }, 60_000);

  test("at a phone's width the top row is the phone board's: tabs of 29 and the close button in a circle of its own", async () => {
    // The canvas's "Watching on a phone": the phone app shows this view alone, in a web view.
    await page.setViewportSize({ width: 390, height: 844 });
    try {
      // A button's colours ease in (120 ms): read them once they rest.
      await page.waitForTimeout(500);
      const top = await page.evaluate(() => {
        const tabs = [...document.querySelectorAll(".live-switch button")];
        const close = document.querySelector('.live-top button[aria-label="Close"]') as Element;
        const box = close.getBoundingClientRect();
        const css = getComputedStyle(close);
        return {
          tabs: tabs.map((b) => Math.round(b.getBoundingClientRect().height)),
          words: [getComputedStyle(tabs[0] as Element).fontSize, getComputedStyle(tabs[0] as Element).fontWeight],
          close: [box.width, box.height, css.borderTopLeftRadius, css.backgroundColor, css.color],
          row: (document.querySelector(".live-top") as Element).getBoundingClientRect().height,
        };
      });
      expect(top).toEqual({
        // The row is as high as its buttons' place, 44, with nothing over or under it.
        row: 44,
        tabs: [29, 29, 29],
        words: ["14px", "400"],
        close: [36, 36, "18px", "rgb(31, 31, 31)", "rgb(242, 242, 242)"],
      });
    } finally {
      await page.setViewportSize({ width: 1040, height: 760 });
    }
  }, 60_000);

  test("in the Mac app the Watch dialog's top row leaves room for the window's buttons", async () => {
    // In the Mac app (no title bar) the switch starts right of the traffic lights.
    expect(await page.locator(".live-switch").evaluate((el) => getComputedStyle(el).marginLeft)).toBe("0px");
    await page.evaluate(() => document.documentElement.classList.add("titlebar-hidden", "titlebar-mac"));
    expect(await page.locator(".live-switch").evaluate((el) => getComputedStyle(el).marginLeft)).toBe("72px");
    expect((await page.locator(".live-switch").boundingBox())!.x).toBe(88);
  }, 60_000);

  test("in the Windows app the Watch dialog's top row ends before the window's buttons, which are at its right", async () => {
    await page.evaluate(() => {
      document.documentElement.classList.remove("titlebar-mac");
      document.documentElement.classList.add("titlebar-hidden", "titlebar-win");
    });
    // Nothing of the Mac's: the switch starts at the row's own edge.
    expect(await page.locator(".live-switch").evaluate((el) => getComputedStyle(el).marginLeft)).toBe("0px");
    const width = page.viewportSize()?.width ?? 0;
    const last = await page
      .locator(".live-top")
      .evaluate((row) => Math.max(...[...row.querySelectorAll("button")].map((b) => b.getBoundingClientRect().right)));
    expect(last).toBeLessThanOrEqual(width - 138);
    expect(await page.locator(".live-top").evaluate((el) => getComputedStyle(el).getPropertyValue("-webkit-app-region"))).toBe("drag");
  }, 60_000);
});
