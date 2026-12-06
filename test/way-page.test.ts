// The way to a computer, in the real web app (the canvas's "Live view as video" board, "How a
// view starts"): the app asks when it starts, when its network changes and when a computer
// comes on, with no view open and no video made; a view opened later takes the way that was
// found. The test plays the computer: it answers the app's question with the agent's own
// code, or with addresses that lead nowhere.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Browser, chromium, type Page } from "playwright-core";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { WayChecks } from "../src/computer/way-check.ts";
import { webRoutes } from "../src/server/web.ts";
import type { BotDTO } from "../src/shared/api.ts";
import type { ServerToComputer } from "../src/shared/protocol.ts";
import { type FakeComputer, fakeComputer, waitFor } from "./fixtures/fake-computer.ts";
import { playBrowser, type VideoPeer, videoPeer } from "./fixtures/video-peer.ts";

const chrome = detectBrowser(null, realEnv());
let f: FakeComputer;
let browser: Browser;
let page: Page;
let bot: BotDTO;
let peer: VideoPeer;
let computer: ReturnType<typeof playBrowser>;
/** The agent's own end of a check, on this machine's loopback address. */
const agent = new WayChecks({ loopback: true });
/** Whether the computer can be reached directly: if not, its answer names an address that leads nowhere. */
let reachable = true;
const nowhere = (id: string) =>
  [
    "v=0",
    "o=- 1 2 IN IP4 127.0.0.1",
    "s=-",
    "t=0 0",
    "a=group:BUNDLE 0",
    "m=application 9 UDP/DTLS/SCTP webrtc-datachannel",
    "c=IN IP4 0.0.0.0",
    "a=candidate:1 1 udp 2122260223 192.0.2.50 40000 typ host",
    "a=end-of-candidates",
    `a=ice-ufrag:${id.slice(-8).padStart(8, "x")}`,
    "a=ice-pwd:nobodyAnswersWithThis0000",
    `a=fingerprint:sha-256 ${Array.from({ length: 32 }, () => "AB").join(":")}`,
    "a=setup:passive",
    "a=mid:0",
    "a=sctp-port:5000",
    "",
  ].join("\r\n");

const asked = () => f.got.filter((m) => m.t === "way.check") as Extract<ServerToComputer, { t: "way.check" }>[];
const offers = () => f.got.filter((m) => m.t === "stream.offer") as Extract<ServerToComputer, { t: "stream.offer" }>[];
/** The kinds of address a view's offer names. */
const kinds = (sdp: string) => [...new Set([...sdp.matchAll(/^a=candidate:.* typ (\w+)/gm)].map((m) => m[1]))].sort();
const watch = async () => {
  await page.locator(".side-panel button", { hasText: "Watch" }).first().click();
  await page.locator("dialog.live-dialog[open]").waitFor();
};
const close = async () => {
  await page.locator(".live-top button[title=Close]").click();
  await page.locator("dialog.live-dialog").waitFor({ state: "detached" });
};

beforeAll(async () => {
  if (!chrome) return;
  f = await fakeComputer({ routes: await webRoutes() });
  // A computer with a browser and no desktop, which can be asked for the way to it.
  f.send({ t: "capabilities", capabilities: { ...f.caps, desktop: null, stream: false, way: true } });
  bot = await f.bot("Pal");
  // Loopback addresses are left out of WebRTC unless asked for, and a test machine may have no other.
  browser = await chromium.launch({
    executablePath: chrome.executable,
    headless: true,
    args: ["--allow-loopback-in-peer-connection", "--autoplay-policy=no-user-gesture-required"],
  });
  peer = await videoPeer(browser);
  computer = playBrowser(peer, f.send);
  f.heard = (m: ServerToComputer) => {
    void computer(m);
    if (m.t !== "way.check") return;
    if (!reachable) return void f.send({ t: "way.answer", id: m.id, sdp: nowhere(m.id) });
    void agent.answer(m.id, m.sdp, m.seenBy ? { host: "127.0.0.1", port: m.seenBy.port } : null).then(
      (sdp) => f.send({ t: "way.answer", id: m.id, sdp }),
      (err) => f.send({ t: "way.failed", id: m.id, reason: String(err) }),
    );
  };
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 760 } });
  const [name, value] = f.cookie().split("=");
  await ctx.addCookies([{ name: name as string, value: value as string, url: f.app.url }]);
  page = await ctx.newPage();
}, 60_000);

afterAll(async () => {
  if (!chrome) return;
  agent.stopAll();
  await browser?.close();
  await f.stop();
}, 15_000);

describe.skipIf(!chrome)("the way to a computer", () => {
  test("the app asks when it starts, with no view open and no video made; with a direct way, a view may take any", async () => {
    await page.goto(`${f.app.url}/#/bots/${bot.id}`);
    // Asked by itself: nobody opened anything.
    const check = await waitFor(() => asked()[0], 15_000);
    expect(check.seenBy).toEqual({ port: f.app.relay?.port as number });
    // What the app sent is the beginning of a connection for no video at all: no picture, no sound, and no relay to go through.
    expect(check.sdp).toContain("m=application");
    expect(check.sdp).not.toMatch(/m=(video|audio)/);
    expect(kinds(check.sdp)).not.toContain("relay");
    await Bun.sleep(1500);
    expect(f.got.some((m) => m.t === "view.start" || m.t === "stream.offer")).toBe(false);
    expect(asked()).toHaveLength(1);

    // A view opened now: its video may go any way, the direct ones first.
    await page.locator(".nameplate").click();
    await watch();
    await page.locator(".live-screen video:not(.stale)").waitFor({ timeout: 20_000 });
    expect(kinds(offers().at(-1)?.sdp ?? "")).toContain("host");
    await close();
  }, 60_000);

  test("it asks again when the network changes; with no direct way, a view's video goes through the server from its first moment", async () => {
    reachable = false;
    const before = asked().length;
    // The device says that its network is another now.
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await waitFor(() => asked().length === before + 1, 10_000);
    // No try of the app's is answered: after a few seconds it knows that there is no direct way.
    await Bun.sleep(5500);
    const offered = offers().length;
    await watch();
    await page.locator(".live-screen video:not(.stale)").waitFor({ timeout: 20_000 });
    expect(offers().length).toBe(offered + 1);
    // Nothing but its place in the relay is offered, so nothing else is tried.
    expect(kinds(offers().at(-1)?.sdp ?? "")).toEqual(["relay"]);
    expect(f.app.relay?.packets).toBeGreaterThan(5);
    await close();
  }, 60_000);

  test("if the way through the server fails too, the next try is free to take any", async () => {
    // The computer's end has no place in the relay: only a direct way leads to it, which the app believes there is not.
    computer.play.alone = true;
    const offered = offers().length;
    await watch();
    await waitFor(() => offers().length === offered + 1, 10_000);
    expect(kinds(offers().at(-1)?.sdp ?? "")).toEqual(["relay"]);
    // That try comes to nothing, and the view says so in words instead of waiting on; then it
    // starts again by itself, and this time offers its own addresses too.
    await page.getByText("No way to the computer was found. Trying again…").waitFor({ timeout: 30_000 });
    await waitFor(() => offers().length >= offered + 2, 30_000);
    expect(kinds(offers().at(-1)?.sdp ?? "")).toContain("host");
    await page.locator(".live-screen video:not(.stale)").waitFor({ timeout: 20_000 });
    computer.play.alone = false;
    await close();
  }, 120_000);

  test("a computer that comes on is asked, and one that cannot be asked is not", async () => {
    reachable = true;
    await f.disconnect();
    const before = asked().length;
    /** What the app asks the server for a check. */
    const requests: string[] = [];
    page.on("request", (r) => r.url().includes("/way-checks") && requests.push(r.url()));
    // It comes back as an older agent would: it cannot be asked, and the app does not even try.
    await f.connect({ desktop: null, stream: false });
    await Bun.sleep(1500);
    expect(asked().length).toBe(before);
    expect(requests).toEqual([]);
    // Its views try every way, as they would without any of this.
    const offered = offers().length;
    await watch();
    await page.locator(".live-screen video:not(.stale)").waitFor({ timeout: 20_000 });
    expect(offers().length).toBe(offered + 1);
    expect(kinds(offers().at(-1)?.sdp ?? "")).toContain("host");
    await close();
    // And as one that can: asked at once.
    await f.disconnect();
    await f.connect({ desktop: null, stream: false, way: true });
    await waitFor(() => asked().length === before + 1, 10_000);
    expect(requests).toHaveLength(1);
  }, 60_000);
});
