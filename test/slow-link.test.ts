// The slow link itself (test/slow-link.ts), and the app through it: what the developer's
// relayed link carried on 4 Dec 2026 (8 KB a second, 0.6 s per round trip).

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chromium } from "playwright-core";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import { webRoutes } from "../src/server/web.ts";
import { PROTOCOL_VERSION, type ServerToComputer } from "../src/shared/protocol.ts";
import { botMessage } from "./fixtures/messages.ts";
import { playBrowser, videoPeer } from "./fixtures/video-peer.ts";
import { FAST, RELAYED, type SlowLink, slowLink } from "./slow-link.ts";

const chrome = detectBrowser(null, realEnv());

describe("the slow link", () => {
  let server: ReturnType<typeof Bun.serve>;
  let link: SlowLink;

  beforeAll(async () => {
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req, srv) {
        const url = new URL(req.url);
        if (url.pathname === "/ws") return srv.upgrade(req, { data: {} }) ? undefined : new Response("no", { status: 400 });
        // Bytes that cannot be made smaller on the way.
        return new Response(crypto.getRandomValues(new Uint8Array(Number(url.searchParams.get("bytes") ?? 1))));
      },
      websocket: {
        message(ws, message) {
          ws.send(message);
        },
      },
    });
    link = await slowLink(`http://127.0.0.1:${server.port}`);
  });

  afterAll(() => {
    link.stop();
    void server.stop(true);
  });

  const took = async (work: () => Promise<unknown>) => {
    const start = performance.now();
    await work();
    return performance.now() - start;
  };
  const get = (bytes: number) => fetch(`${link.url}/?bytes=${bytes}`).then((r) => r.arrayBuffer());

  test("carries everything, and counts it", async () => {
    link.set(FAST);
    link.reset();
    const body = await get(200_000);
    expect(body.byteLength).toBe(200_000);
    expect(link.bytes.down).toBeGreaterThan(200_000);
    expect(link.bytes.down).toBeLessThan(201_000);
    expect(link.bytes.up).toBeGreaterThan(0);
    expect(link.connections).toBe(1);
  });

  test("limits the speed", async () => {
    link.set({ bytesPerSecond: 60_000, delayMs: 0 });
    const ms = await took(() => get(45_000));
    // 45 KB at 60 KB a second: three quarters of a second, less the little let through at once.
    expect(ms).toBeGreaterThan(450);
    expect(ms).toBeLessThan(3000);
  });

  test("shares the speed between connections", async () => {
    link.set({ bytesPerSecond: 60_000, delayMs: 0 });
    const ms = await took(() => Promise.all([get(22_000), get(22_000)]));
    expect(ms).toBeGreaterThan(450);
  });

  test("adds its delay to a round trip", async () => {
    link.set({ bytesPerSecond: Number.POSITIVE_INFINITY, delayMs: 300 });
    const ms = await took(() => get(1));
    expect(ms).toBeGreaterThan(290);
    expect(ms).toBeLessThan(2000);
  });

  test("cuts connections; new ones work", async () => {
    link.set(FAST);
    const ws = new WebSocket(`${link.url.replace("http", "ws")}/ws`);
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = reject;
    });
    const closed = new Promise((resolve) => {
      ws.onclose = resolve;
    });
    link.cut();
    await closed;
    expect((await get(10)).byteLength).toBe(10);
  });

  test("refuses connections while it is down", async () => {
    link.set(FAST);
    link.down();
    await expect(get(10)).rejects.toThrow();
    link.up();
    expect((await get(10)).byteLength).toBe(10);
  });
});

describe.skipIf(!chrome)("the app on the developer's link", () => {
  let app: App;
  let link: SlowLink;
  let cookie = "";

  beforeAll(async () => {
    app = await startApp(
      { ...loadConfig({}), port: 0, host: "127.0.0.1", dbPath: ":memory:", mockModel: true, defaultModel: "mock/scripted" },
      { routes: await webRoutes() },
    );
    link = await slowLink(app.url);
    const signup = await fetch(`${app.url}/api/users`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "owner", password: "password123" }),
    });
    cookie = (signup.headers.get("set-cookie") ?? "").split(";")[0];
  });

  afterAll(async () => {
    link.stop();
    await app.stop();
  });

  const call = (method: string, path: string, body?: unknown) =>
    fetch(app.url + path, {
      method,
      headers: { cookie, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }).then((r) => (r.status === 204 ? null : r.json()));

  /** A bot that answers each message with "Echo: <message>". */
  async function newBot(name: string) {
    const bot = await call("POST", "/api/bots", { name });
    const say = async (text: string) => {
      await call("POST", `/api/bots/${bot.id}/inbox`, { text });
      await app.runner.idle(bot.id);
    };
    return { id: bot.id as string, say };
  }

  /** What the link carried since `reset()`, once nothing has moved for two seconds. */
  async function settled() {
    const start = performance.now();
    let last = start;
    let seen = -1;
    for (;;) {
      const now = link.bytes.down + link.bytes.up;
      if (now !== seen) {
        seen = now;
        last = performance.now();
      } else if (performance.now() - last > 2000) break;
      await Bun.sleep(50);
    }
    return { down: link.bytes.down, up: link.bytes.up, connections: link.connections, seconds: (last - start) / 1000 };
  }

  /** Says what was measured, when asked to (OPENBOT_TEST_NUMBERS=1). */
  function numbers(what: string, m: Awaited<ReturnType<typeof settled>>) {
    if (process.env.OPENBOT_TEST_NUMBERS)
      console.log(`${what}: ${m.connections} connection(s), ${m.down} B down, ${m.up} B up, quiet after ${m.seconds.toFixed(1)} s more`);
  }

  test("a chat in words opens, and a new message arrives, in seconds", async () => {
    const first = await newBot("First");
    const second = await newBot("Second");
    await first.say("one");
    await second.say("two");

    const browser = await chromium.launch({ executablePath: chrome!.executable, headless: true });
    try {
      const ctx = await browser.newContext();
      const [name, value] = cookie.split("=");
      await ctx.addCookies([{ name, value, url: link.url }]);
      const page = await ctx.newPage();
      const transcript = page.locator(".transcript");
      // The app itself comes over a fast link; from then on the link is the developer's.
      link.set(FAST);
      await page.goto(`${link.url}/#/bots/${first.id}`);
      await transcript.getByText("Echo: one").waitFor();
      link.set(RELAYED);
      link.reset();

      await page.evaluate((id) => {
        location.hash = `#/bots/${id}`;
      }, second.id);
      await transcript.getByText("Echo: two").waitFor({ timeout: 10_000 });

      await second.say("three");
      await transcript.getByText("Echo: three").waitFor({ timeout: 10_000 });
      // A chat in words is small: all of this is a few seconds of the link.
      expect(link.secondsFor(link.bytes.down)).toBeLessThan(3);
    } finally {
      link.set(FAST);
      await browser.close();
    }
  }, 60_000);

  test("after the link broke, the app gets only what it missed, on its live connection", async () => {
    const bot = await newBot("Broken");
    await bot.say("one");

    const browser = await chromium.launch({ executablePath: chrome!.executable, headless: true });
    try {
      const ctx = await browser.newContext();
      const [name, value] = cookie.split("=");
      await ctx.addCookies([{ name, value, url: link.url }]);
      const page = await ctx.newPage();
      const transcript = page.locator(".transcript");
      link.set(FAST);
      await page.goto(`${link.url}/#/bots/${bot.id}`);
      await transcript.getByText("Echo: one").waitFor();
      await page.waitForTimeout(500);
      link.set(RELAYED);

      // Every connection breaks; the bot answers "two" meanwhile.
      const asked: string[] = [];
      page.on("request", (r) => asked.push(`${r.method()} ${r.url().replace(link.url, "")}`));
      page.on("websocket", (ws) => asked.push(`WS ${ws.url().replace(link.url.replace("http", "ws"), "")}`));
      link.reset();
      link.cut();
      const since = performance.now();
      await bot.say("two");
      await transcript.getByText("Echo: two").waitFor({ timeout: 20_000 });
      const seconds = (performance.now() - since) / 1000;
      const back = await settled();
      numbers(`after a break: "Echo: two" after ${seconds.toFixed(1)} s`, back);
      // What was missed came on the live connection: no list and no page of messages was asked
      // for. (What the app sends itself, that you read the chat, is all else there is.)
      expect(asked.filter((a) => a.startsWith("WS "))).toEqual(["WS /api/ws"]);
      expect(asked.filter((a) => a.startsWith("GET "))).toEqual([]);
      expect(back.down).toBeLessThan(3000);
      expect(seconds).toBeLessThan(10);

      // Starting again on that link (the app's own files are kept by the browser): what it
      // keeps live comes on the socket, in one go.
      asked.length = 0;
      link.reset();
      await page.reload();
      await transcript.getByText("Echo: two").waitFor({ timeout: 30_000 });
      const started = await settled();
      numbers("a start", started);
      const lists = /^GET \/api\/(bots|computers|approvals|vault-requests|users\/me)$|\/inbox$/;
      expect(asked.filter((a) => lists.test(a))).toEqual([]);
      expect(started.down).toBeLessThan(8000);
      expect(started.seconds).toBeLessThan(8);
    } finally {
      link.set(FAST);
      await browser.close();
    }
  }, 90_000);

  test("scrolling up brings earlier messages with one request, and the chat can be used meanwhile", async () => {
    const bot = await newBot("Long");
    // Made-up words, so a page does not shrink to nothing on the way: it weighs about what a
    // page of the developer's real chats did (15 KB), or more.
    let seed = 7;
    const next = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 2 ** 32;
    };
    const word = () => Array.from({ length: 3 + Math.floor(next() * 7) }, () => String.fromCharCode(97 + Math.floor(next() * 26))).join("");
    for (let i = 1; i <= 320; i++) {
      const text = Array.from({ length: 30 }, word).join(" ");
      app.store.addMessage(bot.id, "assistant", botMessage(`Line ${i}: ${text}.`));
    }

    const browser = await chromium.launch({ executablePath: chrome!.executable, headless: true });
    try {
      const ctx = await browser.newContext({ viewport: { width: 1000, height: 700 } });
      const [name, value] = cookie.split("=");
      await ctx.addCookies([{ name, value, url: link.url }]);
      const page = await ctx.newPage();
      const transcript = page.locator(".transcript");
      link.set(FAST);
      await page.goto(`${link.url}/#/bots/${bot.id}`);
      await transcript.getByText("Line 320:").waitFor();
      await page.waitForTimeout(500);
      link.set(RELAYED);

      const asked: string[] = [];
      page.on("request", (r) => asked.push(`${r.method()} ${r.url().replace(link.url, "")}`));
      link.reset();
      const since = performance.now();
      await transcript.evaluate((el) => {
        el.scrollTop = 0;
      });
      await transcript.getByText("Line 21:").waitFor({ state: "attached", timeout: 30_000 });
      const seconds = (performance.now() - since) / 1000;
      const m = await settled();
      numbers(`an earlier page of 150 messages after ${seconds.toFixed(1)} s`, m);
      // One request, for the page before the oldest message the chat had.
      const gets = asked.filter((a) => a.startsWith("GET "));
      expect(gets.length).toBe(1);
      expect(gets[0]).toMatch(new RegExp(`^GET /api/bots/${bot.id}/messages\\?limit=150&before=\\d+$`));
      // A page of words is a few seconds of the link at most.
      expect(link.secondsFor(m.down)).toBeLessThan(4);
      expect(seconds).toBeLessThan(8);
    } finally {
      link.set(FAST);
      await browser.close();
    }
  }, 90_000);

  test("asking for the way to a computer is a question and an answer of a few hundred bytes", async () => {
    // What a device sends for one check, as the web app does, and the answer of a computer with four addresses.
    const { code } = await call("POST", "/api/pairing-codes", {});
    const enrolled = await call("POST", "/api/computers", { code });
    const browser = await chromium.launch({ executablePath: chrome!.executable, headless: true });
    const computer = new WebSocket(`${app.url.replace("http", "ws")}/api/computer/ws`, {
      headers: { authorization: `Bearer ${enrolled.token}` },
    } as any);
    const opened = new Promise((r) => (computer.onopen = r));
    const answer = [
      "v=0",
      "o=- 1796550000000 2 IN IP4 127.0.0.1",
      "s=-",
      "t=0 0",
      "a=group:BUNDLE 0",
      "m=application 9 UDP/DTLS/SCTP webrtc-datachannel",
      "c=IN IP4 0.0.0.0",
      ...[1, 2, 3, 4].map((i) => `a=candidate:${i} 1 udp ${2113994751 - i * 256} 10.${i}.20.30 5${i}123 typ host`),
      "a=candidate:101 1 udp 1677787135 203.0.113.9 51123 typ srflx raddr 10.1.20.30 rport 51123",
      "a=end-of-candidates",
      "a=ice-ufrag:Ab3dEf9h",
      "a=ice-pwd:Zy8xWv7uTs6rQp5oNm4lKj3i",
      `a=fingerprint:sha-256 ${Array.from({ length: 32 }, (_x, i) => (i * 7 + 16).toString(16).toUpperCase().padStart(2, "0")).join(":")}`,
      "a=setup:passive",
      "a=mid:0",
      "a=sctp-port:5000",
      "",
    ].join("\r\n");
    computer.onmessage = (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.t === "way.check") computer.send(JSON.stringify({ t: "way.answer", id: m.id, sdp: answer }));
    };
    try {
      await opened;
      const info = {
        hostname: "box",
        platform: "linux",
        arch: "x64",
        release: "6",
        username: "u",
        homedir: "/home/u",
        shell: "/bin/sh",
        agentVersion: "t",
      };
      computer.send(
        JSON.stringify({
          t: "hello",
          protocol: PROTOCOL_VERSION,
          info,
          capabilities: { tools: [], acp: [], browser: null, desktop: null, view: true, way: true },
        }),
      );
      for (
        let i = 0;
        i < 200 &&
        !(await call("GET", "/api/computers")).find((c: { id: string; online: boolean }) => c.id === enrolled.computerId)?.online;
        i++
      )
        await Bun.sleep(20);
      // A real offer, as a browser makes it for this.
      const page = await browser.newPage();
      const offer = await page.evaluate(async () => {
        const pc = new RTCPeerConnection();
        pc.createDataChannel("way");
        await pc.setLocalDescription(await pc.createOffer());
        for (let i = 0; i < 75 && pc.iceGatheringState !== "complete"; i++) await new Promise((r) => setTimeout(r, 20));
        return pc.localDescription?.sdp ?? "";
      });
      link.set(RELAYED);
      link.reset();
      const since = performance.now();
      const res = await fetch(`${link.url}/api/computers/${enrolled.computerId}/way-checks`, {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({ sdp: offer }),
      });
      expect(res.status).toBe(201);
      expect((await res.json()).sdp).toBe(answer);
      const seconds = (performance.now() - since) / 1000;
      const m = { down: link.bytes.down, up: link.bytes.up };
      if (process.env.OPENBOT_TEST_NUMBERS)
        console.log(
          `one check of the way: ${m.up} B up, ${m.down} B down, answered after ${seconds.toFixed(1)} s (${link.secondsFor(m.up + m.down).toFixed(2)} s of the link)`,
        );
      // A fraction of a second of the developer's link, once for each computer at the app's start.
      expect(m.up + m.down).toBeLessThan(3000);
      expect(seconds).toBeLessThan(5);
    } finally {
      link.set(FAST);
      computer.close();
      await browser.close();
    }
  }, 60_000);

  test("watching a bot's browser: only an offer and an answer cross the link, and nothing of the picture", async () => {
    // A computer with a bot's browser open. Its video goes to the device itself, not by the
    // link to the server: here over this machine's own addresses, as on one network.
    const { code } = await call("POST", "/api/pairing-codes", {});
    const enrolled = await call("POST", "/api/computers", { code });
    const browser = await chromium.launch({
      executablePath: chrome!.executable,
      headless: true,
      args: ["--allow-loopback-in-peer-connection", "--autoplay-policy=no-user-gesture-required"],
    });
    const peer = await videoPeer(browser);
    const computer = new WebSocket(`${app.url.replace("http", "ws")}/api/computer/ws`, {
      headers: { authorization: `Bearer ${enrolled.token}` },
    } as any);
    const heard: ServerToComputer[] = [];
    const play = playBrowser(peer, (m) => computer.send(JSON.stringify(m)));
    computer.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data)) as ServerToComputer;
      heard.push(msg);
      void play(msg);
    };
    try {
      await new Promise((r) => (computer.onopen = r));
      const info = {
        hostname: "box",
        platform: "linux",
        arch: "x64",
        release: "6",
        username: "u",
        homedir: "/home/u",
        shell: "/bin/sh",
        agentVersion: "t",
      };
      const capabilities = { tools: ["shell"], acp: [], browser: { engine: "chrome", executable: "/x" }, desktop: null, view: true };
      computer.send(JSON.stringify({ t: "hello", protocol: PROTOCOL_VERSION, info, capabilities }));
      for (let i = 0; i < 200 && !heard.some((m) => m.t === "welcome"); i++) await Bun.sleep(20);
      const bot = await call("POST", "/api/bots", { name: "Watched", computerId: enrolled.computerId });

      const ctx = await browser.newContext({ viewport: { width: 1100, height: 760 } });
      const [name, value] = cookie.split("=");
      await ctx.addCookies([{ name, value, url: link.url }]);
      const page = await ctx.newPage();
      link.set(FAST);
      await page.goto(`${link.url}/#/bots/${bot.id}`);
      await page.locator(".nameplate").click();
      const watch = page.locator(".side-panel button", { hasText: "Watch" }).first();
      await watch.waitFor();
      await page.waitForTimeout(500);
      link.set(RELAYED);
      link.reset();

      const since = performance.now();
      await watch.click();
      await page.locator(".live-screen video:not(.stale)").waitFor({ timeout: 40_000 });
      const seconds = (performance.now() - since) / 1000;
      const opened = { down: link.bytes.down, up: link.bytes.up };
      // Watching on: the picture moves all the time, and none of it is on this link.
      await page.waitForTimeout(4000);
      const watching = { down: link.bytes.down - opened.down, up: link.bytes.up - opened.up };
      if (process.env.OPENBOT_TEST_NUMBERS)
        console.log(
          `a bot's browser, live ${seconds.toFixed(1)} s after the click: ${opened.down} B down, ${opened.up} B up (${link.secondsFor(opened.down + opened.up).toFixed(1)} s of the link); four seconds of watching: ${watching.down} B down, ${watching.up} B up`,
        );
      // What crossed: the view's own socket with the offer and the answer, and the lists the
      // dialog shows. A single picture of this page was 100 KB and more, each one of them.
      expect(opened.down + opened.up).toBeLessThan(30_000);
      expect(seconds).toBeLessThan(15);
      // Signs of life at most.
      expect(watching.down + watching.up).toBeLessThan(1500);
      expect(await peer.connected()).toBe(1);
    } finally {
      link.set(FAST);
      computer.close();
      await browser.close();
    }
  }, 120_000);
});
