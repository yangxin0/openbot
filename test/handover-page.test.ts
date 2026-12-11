// What you see when a bot needs your hands, in a real browser with the test playing the
// computer: the card of a step it handed over, and its screen, yours at once.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Browser, chromium, type Page } from "playwright-core";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import { webRoutes } from "../src/server/web.ts";
import type { BotDTO, MessageDTO } from "../src/shared/api.ts";
import { PROTOCOL_VERSION, type ServerToComputer } from "../src/shared/protocol.ts";
import { browserInputs, playBrowser, type VideoPeer, videoPeer } from "./fixtures/video-peer.ts";

const chrome = detectBrowser(null, realEnv());
let app: App;
let browser: Browser;
let page: Page;
let computer: WebSocket;
let bot: BotDTO;
let cookie = "";
/** The computer's end of each viewer's video: where the bot's own browser would be. */
let peer: VideoPeer;
const toComputer: ServerToComputer[] = [];

async function waitFor<T>(fn: () => Promise<T | undefined | null | false> | T | undefined | null | false, ms = 8000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await Bun.sleep(20);
  }
  throw new Error("timed out");
}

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

const starts = () => toComputer.filter((m) => m.t === "view.start") as Extract<ServerToComputer, { t: "view.start" }>[];
const results = async () =>
  ((await api("GET", `/api/bots/${bot.id}/messages`)).messages as MessageDTO[]).filter((m) => m.role === "toolResult") as any[];
/** The view opened after `before` others shows its video. */
async function pictured(before: number) {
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
  await api("POST", "/api/users", { username: "owner", password: "password123" });
  const { code } = await api("POST", "/api/pairing-codes", {});
  const enrolled = await api("POST", "/api/computers", { code });
  // Loopback addresses are left out of WebRTC unless asked for, and a test machine may have no other.
  browser = await chromium.launch({
    executablePath: chrome.executable,
    headless: true,
    args: ["--allow-loopback-in-peer-connection", "--autoplay-policy=no-user-gesture-required"],
  });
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
      capabilities: { tools: ["shell"], acp: [], browser: { engine: "chrome", executable: "/x" }, desktop: null, view: true },
    }),
  );
  await waitFor(() => toComputer.some((m) => m.t === "welcome"));
  bot = await api("POST", "/api/bots", { name: "Pal", computerId: enrolled.computerId });
  const ctx = await browser.newContext({ viewport: { width: 1240, height: 800 } });
  await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=")[1], url: app.url }]);
  page = await ctx.newPage();
  await page.goto(`${app.url}/#/bots/${bot.id}`);
}, 60_000);

afterAll(async () => {
  if (!chrome) return;
  await browser?.close();
  computer?.close();
  await app.stop();
}, 15_000);

describe.skipIf(!chrome)("what the page asks", () => {
  /** The answers that reached the computer: they go through the server, which says who may answer. */
  const answers = () =>
    (toComputer.filter((m) => m.t === "view.dialog") as Extract<ServerToComputer, { t: "view.dialog" }>[]).map(
      ({ t: _t, id: _id, ...a }) => a,
    );

  test("it is shown over the dimmed picture; in control, you answer it", async () => {
    const before = starts().length;
    await page.locator(".nameplate").click();
    await page.locator(".side-panel button", { hasText: "Watch" }).click();
    const start = await pictured(before);
    const ask = (dialog: object) => computer.send(JSON.stringify({ t: "view.state", id: start.id, state: "dialog", dialog }));
    ask({ type: "confirm", message: "Delete the draft?", site: "shop.example" });
    const box = page.locator(".live-ask");
    await box.waitFor();
    expect(await box.textContent()).toBe("shop.example asksDelete the draft?Pal answers it, or take control to answer it yourself.");
    expect(await page.locator(".live-screen video.stale").count()).toBe(1);
    // Control can be taken though there is no live picture: that is how it is answered.
    await page.getByRole("button", { name: "Take control" }).click();
    await box.getByRole("button", { name: "Cancel" }).click();
    await waitFor(() => answers().length === 1);
    ask({ type: "prompt", message: "Name?", value: "Draft" });
    await box.getByLabel("Your answer").fill("Final");
    await page.keyboard.press("Enter");
    await waitFor(() => answers().length === 2);
    ask({ type: "alert", message: "Saved" });
    await box.getByText("Saved").waitFor();
    expect(await box.getByRole("button", { name: "Cancel" }).count()).toBe(0);
    await waitFor(async () => (await page.evaluate(() => document.activeElement?.textContent)) === "OK");
    await page.keyboard.press("Enter");
    await waitFor(() => answers().length === 3);
    expect(answers()).toEqual([{ accept: false }, { accept: true, text: "Final" }, { accept: true }]);
    computer.send(JSON.stringify({ t: "view.state", id: start.id, state: "live" }));
    await box.waitFor({ state: "detached" });
    // The keyboard is the screen's again.
    await waitFor(async () => (await page.evaluate(() => document.activeElement?.className)) === "live-keys");
    await page.locator(".live-top button[title=Close]").click();
  }, 30_000);
});

describe.skipIf(!chrome)("in control of a page", () => {
  const say = (msg: object) => computer.send(JSON.stringify({ ...msg, id: starts().at(-1)!.id }));
  const hint = () => page.locator(".live-hint").textContent();

  test("a password field puts the keyboard in password mode; copied text arrives here", async () => {
    const before = starts().length;
    await page.locator(".side-panel button", { hasText: "Watch" }).click();
    await pictured(before);
    await page.getByRole("button", { name: "Take control" }).click();
    await page.locator("textarea.live-keys:focus").waitFor({ state: "attached" });
    say({ t: "view.focus", field: "password" });
    await page.locator("input.live-keys[type=password]:focus").waitFor({ state: "attached" });
    expect(await hint()).toBe("a password field: only the page gets it");
    const from = (await browserInputs(peer)).length;
    await page.keyboard.type("hunter2");
    const typed = async () =>
      (await browserInputs(peer))
        .slice(from)
        .map((i) => (i.kind === "type" ? i.text : ""))
        .join("");
    await waitFor(async () => (await typed()) === "hunter2");
    // It went with the video to the computer, and never to the server.
    expect(JSON.stringify(toComputer)).not.toContain("hunter2");
    // Nothing of it stays here.
    expect(await page.locator(".live-keys").inputValue()).toBe("");
    say({ t: "view.focus", field: "text" });
    await page.locator("textarea.live-keys:focus").waitFor({ state: "attached" });

    // (The test's own clipboard: this computer's is left alone.)
    await page.evaluate(() => {
      const writeText = async (t: string) => {
        (window as any).__copied = t;
      };
      Object.defineProperty(navigator, "clipboard", { value: { writeText } });
    });
    say({ t: "view.copied", text: "IBAN 123" });
    await waitFor(async () => (await hint()) === "copied to this device");
    expect(await page.evaluate(() => (window as any).__copied)).toBe("IBAN 123");
    // "Copied" is a word for a moment: then the pill says only that you are in control.
    await waitFor(async () => (await page.locator(".live-hint").count()) === 0, 5000);
    expect(await page.locator(".live-state").textContent()).toBe("You're in control");
    await page.locator(".live-top button[title=Close]").click();
  }, 30_000);

  test("on a touch screen there is a field to type in, masked for a password", async () => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true });
    await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=")[1], url: app.url }]);
    const phone = await ctx.newPage();
    await phone.goto(`${app.url}/#/bots/${bot.id}`);
    // A phone's chat: the bot floating at its top opens its page, its computer opens there, with Watch.
    await phone.locator(".bot-pill").click();
    await phone.getByRole("button", { name: /Computer/ }).click();
    const before = starts().length;
    await phone.locator(".side-panel button", { hasText: "Watch" }).click();
    await waitFor(() => starts()[before]);
    await phone.locator(".live-screen video:not(.stale)").waitFor({ timeout: 20_000 });
    await phone.getByRole("button", { name: "Take control" }).click();
    const typeHere = phone.getByLabel("Type here");
    await typeHere.tap();
    const from = (await browserInputs(peer)).length;
    await phone.keyboard.type("hi");
    await phone.keyboard.press("Enter");
    const got = async () => (await browserInputs(peer)).slice(from) as object[];
    await waitFor(async () => (await got()).length === 3);
    expect(await got()).toEqual([
      { kind: "type", text: "h" },
      { kind: "type", text: "i" },
      { kind: "key", key: "Enter" },
    ]);
    say({ t: "view.focus", field: "password" });
    await waitFor(async () => (await typeHere.getAttribute("type")) === "password");
    await ctx.close();
  }, 30_000);
});

describe.skipIf(!chrome)("a step handed over", () => {
  const card = () => page.locator("section[aria-label='Pal hands over to you']");

  test("the card opens the bot's screen in your control; Done gives it back and the bot goes on", async () => {
    await api("POST", `/api/bots/${bot.id}/inbox`, { text: "/handover Solve the puzzle to sign in" });
    await card().waitFor();
    expect(await card().textContent()).toContain("Solve the puzzle to sign in");
    // It waits for you in the sidebar, with no word of approving.
    expect(await page.locator(".nav-row .wait-chip").first().textContent()).toBe("Your turn");
    const before = starts().length;
    await card().getByRole("button", { name: "Take over" }).click();
    await page.locator(".live-screen.controlling").waitFor();
    await pictured(before);
    expect(app.views.controlled(bot.id, "browser")).toBe(true);
    expect(await page.locator(".live-hint").textContent()).toBe("Pal asks: Solve the puzzle to sign in");

    // Closing the view only gives control back: the step still waits.
    await page.locator(".live-top button[title=Close]").click();
    await waitFor(() => !app.views.controlled(bot.id, "browser"));
    expect(await card().count()).toBe(1);
    expect(await results()).toEqual([]);

    await card().getByRole("button", { name: "Take over" }).click();
    await pictured(before + 1);
    await page.getByRole("button", { name: "Done, give back" }).click();
    const [r] = await waitFor(async () => ((await results()).length ? await results() : null));
    expect(r.isError).toBe(false);
    expect(app.views.controlled(bot.id, "browser")).toBe(false);
    // The view stays, watching: what the bot does next can be seen.
    await page.locator(".live-state", { hasText: "Watching" }).waitFor();
    await page.locator(".live-top button[title=Close]").click();
    await card().waitFor({ state: "detached" });
  }, 30_000);

  test("Can't do it tells the bot", async () => {
    await app.runner.idle(bot.id);
    await api("POST", `/api/bots/${bot.id}/inbox`, { text: "/handover Pay the invoice" });
    await card().getByRole("button", { name: "Can't do it" }).click();
    await waitFor(async () => (await results()).length === 2);
    expect((await results())[1].isError).toBe(true);
  }, 20_000);
});
