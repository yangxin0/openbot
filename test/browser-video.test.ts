// A bot's browser as video (the canvas's "Live view as video" board), with the real thing on
// both sides: a bot's hidden Chrome that makes the video of its own page (browser-video.ts),
// and a second Chrome as the viewer, which connects as the web app does and reads the
// pictures that arrive. The server between them is left out: the test passes the offer and
// the answer on itself.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Browser, chromium, type Page } from "playwright-core";
import { BrowserManager } from "../src/computer/browser.ts";
import { BrowserVideo, startingAt, VIDEO_ORIGIN } from "../src/computer/browser-video.ts";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { ViewManager } from "../src/computer/view.ts";
import { Relay } from "../src/server/relay.ts";
import type { ComputerToServer, RelaySide } from "../src/shared/protocol.ts";
import { relayIce } from "../src/shared/relay-ice.ts";
import { withSize } from "../src/shared/view-input.ts";
import { videoViewer } from "./fixtures/video-peer.ts";

const chrome = detectBrowser(null, realEnv());

type Maybe<T> = T | undefined | null | false;
async function waitFor<T>(fn: () => Maybe<T> | Promise<Maybe<T>>, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await Bun.sleep(30);
  }
  throw new Error("timed out");
}

describe("where a sender starts", () => {
  const offer = [
    "v=0",
    "m=audio 9 UDP/TLS/RTP/SAVPF 111",
    "a=rtpmap:111 opus/48000/2",
    "a=fmtp:111 minptime=10;useinbandfec=1",
    "m=video 9 UDP/TLS/RTP/SAVPF 96 97 45 103 104",
    "a=rtpmap:96 VP8/90000",
    "a=rtpmap:97 rtx/90000",
    "a=fmtp:97 apt=96",
    "a=rtpmap:45 AV1/90000",
    "a=fmtp:45 level-idx=5;profile=0;tier=0",
    "a=rtpmap:103 H264/90000",
    "a=fmtp:103 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42001f",
    "a=rtpmap:104 rtx/90000",
    "a=fmtp:104 apt=103",
    "m=application 9 UDP/DTLS/SCTP webrtc-datachannel",
    "a=sctp-port:5000",
    "",
  ].join("\r\n");

  test("it is written into the offer for each way to code video, and nowhere else", () => {
    const lines = startingAt(offer, 2000).split("\r\n");
    // A way that had words of its own keeps them; one that had none gets a line.
    expect(lines).toContain("a=fmtp:45 level-idx=5;profile=0;tier=0;x-google-start-bitrate=2000");
    expect(lines).toContain(
      "a=fmtp:103 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42001f;x-google-start-bitrate=2000",
    );
    expect(lines[lines.indexOf("a=rtpmap:96 VP8/90000") + 1]).toBe("a=fmtp:96 x-google-start-bitrate=2000");
    // Sound, the lines that only repeat lost packets, and the channels are as they were.
    const rest = (all: string[]) => all.filter((l) => !l.includes("x-google-start-bitrate"));
    expect(rest(lines)).toEqual(offer.split("\r\n").filter((l) => !/^a=fmtp:(45|103) /.test(l)));
    expect(lines.filter((l) => l.includes("x-google-start-bitrate"))).toHaveLength(3);
    // An offer without video is left alone.
    const none = "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=rtpmap:111 opus/48000/2\r\n";
    expect(startingAt(none, 2000)).toBe(none);
  });
});

describe.skipIf(!chrome)("a bot's browser as video", () => {
  let dir: string;
  let bm: BrowserManager;
  let viewers: Browser;
  const asked: string[] = [];
  const site = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req) => {
      const path = new URL(req.url).pathname;
      asked.push(path);
      // A red page with a counter, a blue one, and one with a box that follows the pointer while it is pressed.
      const body =
        path === "/blue"
          ? `<!doctype html><title>Blue</title><body style="margin:0;background:rgb(0,0,255)">`
          : path === "/moving"
            ? // Something that moves with every picture the screen draws, over a page of text.
              `<!doctype html><title>Moving</title><body style="margin:0;background:#fff;font:16px sans-serif"><div id="bar" style="position:fixed;left:0;top:300px;width:40px;height:40px;background:#06c"></div><p style="margin:20px 260px">${"The quick brown fox jumps over the lazy dog. ".repeat(120)}</p>
               <script>let x=0;(function step(){x=(x+7)%1400;bar.style.transform="translateX("+x+"px)";requestAnimationFrame(step)})()</script>`
            : path === "/drag"
              ? `<!doctype html><title>Drag</title><body style="margin:0;background:#fff"><div id="box" style="position:absolute;left:20px;top:20px;width:60px;height:60px;background:#c00"></div><p id="where" style="margin-top:200px">not moved</p>
               <script>let held=false;box.onmousedown=()=>{held=true};document.onmousemove=(e)=>{if(held)box.style.left=(e.clientX-30)+"px"};document.onmouseup=(e)=>{if(held)where.textContent="dropped at "+e.clientX;held=false}</script>`
              : `<!doctype html><title>Red</title><body style="margin:0;background:rgb(255,0,0)"><p id="n" style="font:40px sans-serif;margin:300px">0</p><script>onkeydown=()=>{n.textContent=+n.textContent+1}</script>`;
      return new Response(body, { headers: { "content-type": "text/html" } });
    },
  });

  /** One viewer: a page that offers as the web app does, and keeps the newest picture that arrived. */
  const viewer = () => videoViewer(viewers);

  /** The view manager of a computer, with what it tells the server written down. */
  function computer(idleMs = 30_000) {
    const sent: ComputerToServer[] = [];
    const views = new ViewManager(
      (m) => sent.push(m),
      () => bm,
      undefined,
      (said, lost) => new BrowserVideo(() => bm, said, lost, undefined, { idleMs }),
    );
    /** Passes a viewer's offer to the computer and its answer back, as the server does. */
    const connect = async (v: Awaited<ReturnType<typeof viewer>>, id: string, view: string) => {
      await views.offer({ t: "stream.offer", id, sdp: v.offer, relay: null, view }, []);
      const answer = sent.find((m) => m.t === "stream.answer" && m.id === id) as
        | Extract<ComputerToServer, { t: "stream.answer" }>
        | undefined;
      if (!answer) throw new Error(`no answer: ${JSON.stringify(sent.at(-1))}`);
      await v.answer(answer.sdp);
    };
    return { sent, views, connect };
  }

  /** The page of OpenBot's own in a bot's browser, found as a test may: it is in no list of the product's. */
  const own = (botId: string): Page | undefined =>
    (bm as unknown as { sessions: Map<string, { context: { pages(): Page[] } }> }).sessions
      .get(botId)
      ?.context.pages()
      .find((p) => p.url().startsWith(VIDEO_ORIGIN));

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "openbot-video-"));
    // Loopback addresses are left out of WebRTC unless asked for, and a test machine may have no other.
    bm = new BrowserManager(chrome, dir, { headless: true, loopback: true });
    viewers = await chromium.launch({ executablePath: chrome?.executable, headless: true, args: ["--allow-loopback-in-peer-connection"] });
  });
  afterAll(async () => {
    await viewers?.close();
    await bm.closeAll();
    site.stop(true);
    rmSync(dir, { recursive: true, force: true });
  }, 20_000);

  test("the page arrives as video at its own size, made by the bot's own browser, in a page that is no tab and asks for nothing", async () => {
    await bm.exec("b1", "navigate", { url: `http://127.0.0.1:${site.port}/` });
    const c = computer();
    c.views.start({ t: "view.start", id: "v1", botId: "b1" });
    const v = await viewer();
    await c.connect(v, "sv1", "v1");
    await waitFor(() => v.seen());
    // The whole page, not made smaller, and what is on it.
    expect(await waitFor(async () => ((await v.look())?.colour === "red" ? v.look() : null))).toEqual({
      width: 1440,
      height: 900,
      colour: "red",
    });
    // The viewer is told once that what it sees is the view it asked for.
    expect(await waitFor(async () => (await v.told()).length && v.told())).toEqual([JSON.stringify({ pictured: "v1" })]);
    // The page sits still, and pictures keep coming now and then: a video that lost something can be mended.
    const before = await v.seen();
    await waitFor(async () => (await v.seen()) > before, 5000);

    // A codec made for pictures of screens, where both sides have it.
    expect((await v.stats()).codec).toBe("video/AV1");

    // Every address of this computer is offered as it is: a hidden name (which Chrome gives a
    // page that may not use the microphone) would stand for one address only, the one its
    // traffic leaves by.
    const answer = c.sent.find((m) => m.t === "stream.answer") as Extract<ComputerToServer, { t: "stream.answer" }>;
    const addresses = answer.sdp.split("\n").filter((l) => l.startsWith("a=candidate"));
    expect(addresses.length).toBeGreaterThan(0);
    expect(addresses.filter((l) => l.includes(".local "))).toEqual([]);
    // The bot's own page is as a site saw it before: in front, and in focus.
    expect(await bm.activePage("b1")?.evaluate(() => `${document.visibilityState} ${document.hasFocus()}`)).toBe("visible true");

    // The page that makes the video is in the bot's own browser, and is none of its tabs.
    const maker = own("b1");
    expect(maker).toBeDefined();
    expect(
      bm
        .allTabs()
        .find((b) => b.botId === "b1")
        ?.tabs.map((t) => t.title),
    ).toEqual(["Red"]);
    const tabs = await bm.exec("b1", "list_tabs", {});
    expect(JSON.stringify(tabs)).not.toContain("openbot.invalid");
    // It can ask for nothing: whatever it asks for is refused by the agent, before anything leaves.
    const failed: string[] = [];
    maker?.on("requestfailed", (r) => failed.push(r.failure()?.errorText ?? ""));
    const n = asked.length;
    expect(
      await maker?.evaluate(
        (url) =>
          fetch(url).then(
            () => "fetched",
            () => "refused",
          ),
        `http://127.0.0.1:${site.port}/secret`,
      ),
    ).toBe("refused");
    // Refused by the agent itself (Chrome names who refused).
    expect(failed).toHaveLength(1);
    expect(failed[0]).toStartWith("net::ERR_BLOCKED_BY_CLIENT");
    expect(asked.length).toBe(n);
    // And nothing of the picture went to the server.
    expect(c.sent.map((m) => m.t).sort()).toEqual(["stream.answer", "view.state"]);

    // The sender is told where to start (it would start so low that a first picture of a page of
    // text takes seconds): the offer it is given says so for video. Seen where the offer arrives.
    await maker?.evaluate(() => {
      const w = window as any;
      w.offers = [];
      const set = RTCPeerConnection.prototype.setRemoteDescription;
      RTCPeerConnection.prototype.setRemoteDescription = function (d: RTCSessionDescriptionInit) {
        w.offers.push(d.sdp);
        return (set as (d: RTCSessionDescriptionInit) => Promise<void>).call(this, d);
      };
    });
    const second = await viewer();
    await c.connect(second, "sv1b", "v1");
    const given = (await maker?.evaluate(() => (window as any).offers as string[])) ?? [];
    expect(given).toHaveLength(1);
    expect(given[0]).toContain("x-google-start-bitrate=2000");
    expect(second.offer).not.toContain("x-google-start-bitrate");
    c.views.stopAll();
  }, 60_000);

  test("a page that keeps moving is shown as it arrives: the viewer's browser holds nothing back", async () => {
    await bm.exec("b6", "navigate", { url: `http://127.0.0.1:${site.port}/moving` });
    const c = computer();
    c.views.start({ t: "view.start", id: "v6", botId: "b6" });
    const v = await viewer();
    await c.connect(v, "sv6", "v6");
    await waitFor(() => v.seen());
    await Bun.sleep(1000);
    const [before, a] = [await v.seen(), await v.stats()];
    await Bun.sleep(3000);
    const [after, b] = [await v.seen(), await v.stats()];
    // Every picture the page draws: some tens a second (60 on a machine that is not busy).
    expect((after - before) / 3).toBeGreaterThan(15);
    // A browser holds video back to smooth it unless the sender says not to: measured here, 21 to
    // 46 ms for each picture of this page (70 ms for a page with more on it). The bot's browser
    // is started so that its video says so: under 1 ms.
    const heldBack = ((b.waited - a.waited) / (b.shown - a.shown)) * 1000;
    if (process.env.OPENBOT_TEST_NUMBERS)
      console.log(`held back before showing: ${heldBack.toFixed(1)} ms; pictures a second: ${((after - before) / 3).toFixed(1)}`);
    expect(heldBack).toBeGreaterThanOrEqual(0);
    expect(heldBack).toBeLessThan(8);
    c.views.stopAll();
  }, 60_000);

  test("with no way but the relay's TCP port (a network that lets no UDP through), the video still comes", async () => {
    const relay = new Relay();
    relay.listenTcp(0, "127.0.0.1");
    try {
      await bm.exec("b8", "navigate", { url: `http://127.0.0.1:${site.port}/blue` });
      const sent: ComputerToServer[] = [];
      const views = new ViewManager(
        (m) => sent.push(m),
        () => bm,
      );
      views.start({ t: "view.start", id: "v8", botId: "b8" });
      // Each side has its own name for the relay, and is told of its TCP port only.
      const side = (): RelaySide => ({ port: 0, tcpPort: relay.tcpPort, ...relay.grant("view-8") });
      const v = await videoViewer(viewers, relayIce("127.0.0.1", side()), true);
      await views.offer({ t: "stream.offer", id: "sv8", sdp: v.offer, relay: null, view: "v8" }, relayIce("127.0.0.1", side()));
      const answer = sent.find((m) => m.t === "stream.answer") as Extract<ComputerToServer, { t: "stream.answer" }>;
      await v.answer(answer.sdp);
      await waitFor(async () => (await v.look())?.colour === "blue", 20_000);
      // Both sides have places in the relay (a browser takes one from each address its computer
      // has), and it carried the video.
      expect(relay.sides).toBeGreaterThanOrEqual(2);
      expect(relay.packets).toBeGreaterThan(5);
      views.stopAll();
    } finally {
      relay.stop();
    }
  }, 60_000);

  test("the first picture needs no change of the page: whoever connects gets the newest one at once", async () => {
    await bm.exec("b7", "navigate", { url: `http://127.0.0.1:${site.port}/blue` });
    const shot = await (bm.activePage("b7") as Page).screenshot({ type: "jpeg", quality: 80 });
    const picture = shot.toString("base64");
    // What makes the video, alone: it is given one picture while the viewer is still on its way, and nothing after.
    const video = new BrowserVideo(
      () => bm,
      () => {},
      () => {},
    );
    const v = await viewer();
    const answer = await video.offer("b7", "sv7", "v7", v.offer, []);
    await video.frame("b7", "v7", 1, picture);
    await v.answer(answer);
    await waitFor(async () => (await v.look())?.colour === "blue", 10_000);
    video.stopAll();
  }, 60_000);

  test("someone who joins a page that sits still gets its picture; another tab shows in the same video", async () => {
    await bm.exec("b2", "navigate", { url: `http://127.0.0.1:${site.port}/` });
    await bm.exec("b2", "new_tab", {});
    await bm.exec("b2", "navigate", { url: `http://127.0.0.1:${site.port}/blue` });
    const tabs = bm.allTabs().find((b) => b.botId === "b2")?.tabs ?? [];
    const red = tabs.find((t) => t.title === "Red")?.id as string;
    const c = computer();
    // The view follows the bot (it is on the blue tab); nothing changes on that page.
    c.views.start({ t: "view.start", id: "follow", botId: "b2" });
    await Bun.sleep(1500);
    const late = await viewer();
    await c.connect(late, "late", "follow");
    await waitFor(async () => (await late.look())?.colour === "blue");

    // They look at the bot's other tab: the same video shows it, with nothing to connect anew, and says so.
    c.views.start({ t: "view.start", id: "other", botId: "b2", tab: red });
    c.views.point("late", "other");
    await waitFor(async () => (await late.look())?.colour === "red");
    expect(await late.state()).toBe("connected");
    expect(await waitFor(async () => (await late.told()).length === 2 && late.told())).toEqual([
      JSON.stringify({ pictured: "follow" }),
      JSON.stringify({ pictured: "other" }),
    ]);
    // And back.
    c.views.point("late", "follow");
    await waitFor(async () => (await late.look())?.colour === "blue");
    c.views.stopAll();
  }, 60_000);

  test("mouse and keyboard arrive on the video's connection and reach the page, only for whoever is in control", async () => {
    await bm.exec("b3", "navigate", { url: `http://127.0.0.1:${site.port}/drag` });
    const page = bm.activePage("b3") as Page;
    const where = () => page.locator("#where").textContent();
    const c = computer();
    c.views.start({ t: "view.start", id: "v3", botId: "b3" });
    const v = await viewer();
    await c.connect(v, "sv3", "v3");
    await waitFor(() => v.seen());
    const size = { width: 1440, height: 900 };
    const drag = async (from: number, to: number) => {
      await v.says(withSize({ kind: "down", x: from, y: 50 }, size));
      // Where the pointer is goes on the channel that may lose it; the release says the place again.
      await v.says(withSize({ kind: "move", x: to, y: 50 }, size), "pointer");
      await v.says(withSize({ kind: "up", x: to, y: 50 }, size));
    };
    await drag(50, 300);
    await Bun.sleep(500);
    expect(await where()).toBe("not moved");
    c.views.control("sv3", true);
    await drag(50, 300);
    await waitFor(async () => (await where()) === "dropped at 300");
    // The picture follows: the box is where it was dropped.
    await waitFor(async () => (await v.look(300, 50))?.colour === "red" || (await v.look(300, 50))?.colour === "dark");
    expect((await v.look(50, 50))?.colour).toBe("white");
    c.views.stopAll();
  }, 60_000);

  test("the video goes when the bot's browser is started again; the server hears it, and a new offer gets a new one", async () => {
    await bm.exec("b4", "navigate", { url: `http://127.0.0.1:${site.port}/` });
    const c = computer();
    c.views.start({ t: "view.start", id: "v4", botId: "b4" });
    const v = await viewer();
    await c.connect(v, "sv4", "v4");
    await waitFor(() => v.seen());

    // Started again in a moment: the view may never see it closed, so the lost video is said on its own.
    await bm.exec("b4", "restart", {});
    await waitFor(() => c.sent.find((m) => m.t === "stream.ended"));
    expect(c.sent.find((m) => m.t === "stream.ended")).toEqual({ t: "stream.ended", id: "sv4", reason: "", again: true });

    await bm.exec("b4", "navigate", { url: `http://127.0.0.1:${site.port}/blue` });
    const again = await viewer();
    await c.connect(again, "sv5", "v4");
    await waitFor(async () => (await again.look())?.colour === "blue");
    c.views.stopAll();
  }, 60_000);

  test("the page that makes the video stays a little after the last viewer, then goes; a viewer who vanishes is noticed", async () => {
    await bm.exec("b5", "navigate", { url: `http://127.0.0.1:${site.port}/` });
    const c = computer(400);
    c.views.start({ t: "view.start", id: "v5", botId: "b5" });
    const v = await viewer();
    await c.connect(v, "sv5", "v5");
    await waitFor(() => v.seen());
    expect(own("b5")).toBeDefined();
    // The viewer's device is gone without a word.
    await v.page.close();
    await waitFor(() => c.sent.find((m) => m.t === "stream.ended"), 40_000);
    expect(c.sent.find((m) => m.t === "stream.ended")).toEqual({ t: "stream.ended", id: "sv5", reason: "", again: true });
    await waitFor(() => !own("b5"));
    // The bot's own tab is as it was.
    expect(
      bm
        .allTabs()
        .find((b) => b.botId === "b5")
        ?.tabs.map((t) => t.title),
    ).toEqual(["Red"]);
    c.views.stopAll();
  }, 90_000);
});
