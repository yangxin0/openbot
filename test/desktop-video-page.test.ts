// A desktop in the Watch dialog (the canvas's "Live view as video" and "Watching a bot work"
// boards): it is video that comes from the computer itself, and your mouse and keyboard go
// back the same way. The page is the real web app in Chrome. The test plays the computer: it
// takes the view's offer from the server and lets a second page answer it with a real video
// and write down everything that arrives on the connection's channels, where the agent's
// hidden Chrome would be (that one is tried on a real screen by test/screen-video.test.ts).

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Browser, chromium, type Page } from "playwright-core";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import { webRoutes } from "../src/server/web.ts";
import { PROTOCOL_VERSION, type ServerToComputer } from "../src/shared/protocol.ts";
import { relayIce } from "../src/shared/relay-ice.ts";

const chrome = detectBrowser(null, realEnv());
let app: App;
let browser: Browser;
let page: Page;
let peer: Page;
let computer: WebSocket;
let botId = "";
const toComputer: ServerToComputer[] = [];
/** What the computer does with a view's offer: answer it with video (the default), or say why not. */
let onOffer: "answer" | { reason: string; again?: boolean } = "answer";
const desktop = { driver: "macos", width: 1512, height: 982, scale: 2, screen: true, input: true };
const hello = (caps: object) => ({
  tools: ["shell"],
  acp: [],
  browser: { engine: "chrome", executable: "/x" },
  desktop,
  view: true,
  stream: true,
  ...caps,
});

async function waitFor<T>(fn: () => T | undefined | null | false | Promise<T | undefined | null | false>, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await Bun.sleep(30);
  }
  throw new Error("timed out");
}

const offers = () => toComputer.filter((m) => m.t === "stream.offer") as Extract<ServerToComputer, { t: "stream.offer" }>[];
/** When each of those questions for a video arrived. */
const offeredAt: number[] = [];
/** Every connection the page opened, by its address. */
const sockets: string[] = [];
/** What arrived at the computer's end of the video's connection: the channel and what was said on it, in order. */
const arrived = () => peer.evaluate(() => (window as any).got as [string, string][]);
type Said = {
  kind: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  dx?: number;
  dy?: number;
  text?: string;
  key?: string;
  button?: string;
};
const on = async (channel: string) => (await arrived()).filter(([label]) => label === channel).map(([, text]) => JSON.parse(text) as Said);
const onKeys = () => on("openbot.keys");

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
    if (sc) cookie = sc.split(";")[0] as string;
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
  // The computer's end: a moving picture of 640 × 400, and a note of whatever arrives on the channels.
  peer = await browser.newPage();
  await peer.evaluate(() => {
    const w = window as any;
    const canvas = document.createElement("canvas");
    canvas.width = 640;
    canvas.height = 400;
    const g = canvas.getContext("2d") as CanvasRenderingContext2D;
    let n = 0;
    const draw = () => {
      g.fillStyle = `hsl(${n++ % 360} 60% 50%)`;
      g.fillRect(0, 0, 640, 400);
    };
    let drawing = setInterval(draw, 33);
    // A new picture this often (a canvas sends one only when it was drawn on); 0: none at all, with the connection left standing.
    w.pace = (ms: number) => {
      clearInterval(drawing);
      if (ms > 0) drawing = setInterval(draw, ms);
    };
    w.track = canvas.captureStream(30).getVideoTracks()[0];
    w.got = [];
    w.answer = async (sdp: string, ice: RTCIceServer[]) => {
      const pc = new RTCPeerConnection({ iceServers: ice });
      w.pc = pc;
      pc.ondatachannel = (e) => {
        e.channel.onmessage = (m) => w.got.push([e.channel.label, typeof m.data === "string" ? m.data : "(not words)"]);
      };
      await pc.setRemoteDescription({ type: "offer", sdp });
      const video = pc.getTransceivers().find((t) => t.receiver.track.kind === "video") as RTCRtpTransceiver;
      video.direction = "sendonly";
      await video.sender.replaceTrack(w.track);
      await pc.setLocalDescription(await pc.createAnswer());
      for (let i = 0; i < 60 && pc.iceGatheringState !== "complete"; i++) await new Promise((r) => setTimeout(r, 50));
      return pc.localDescription?.sdp;
    };
  });

  computer = new WebSocket(`${app.url.replace("http", "ws")}/api/computer/ws`, {
    headers: { authorization: `Bearer ${enrolled.token}` },
  } as any);
  computer.onmessage = async (ev) => {
    const msg = JSON.parse(String(ev.data)) as ServerToComputer;
    toComputer.push(msg);
    if (msg.t !== "stream.offer") return;
    offeredAt.push(Date.now());
    if (onOffer !== "answer") return computer.send(JSON.stringify({ t: "stream.ended", id: msg.id, ...onOffer }));
    const sdp = await peer.evaluate(([offer, ice]) => (window as any).answer(offer, ice), [
      msg.sdp,
      relayIce("127.0.0.1", msg.relay),
    ] as const);
    computer.send(JSON.stringify({ t: "stream.answer", id: msg.id, sdp }));
  };
  await new Promise((r) => (computer.onopen = r));
  const info = {
    hostname: "box",
    platform: "darwin",
    arch: "arm64",
    release: "27",
    username: "u",
    homedir: "/Users/u",
    shell: "/bin/zsh",
    agentVersion: "t",
  };
  computer.send(JSON.stringify({ t: "hello", protocol: PROTOCOL_VERSION, info, capabilities: hello({}) }));
  await waitFor(() => toComputer.some((m) => m.t === "welcome"));
  botId = (await api("POST", "/api/bots", { name: "Pal", computerId: enrolled.computerId })).id;

  const ctx = await browser.newContext({ viewport: { width: 1040, height: 760 } });
  await ctx.addCookies([{ name: cookie.split("=")[0] as string, value: cookie.split("=")[1] as string, url: app.url }]);
  // What the page says to the server on its view's socket is written down.
  await ctx.addInitScript(() => {
    const said: unknown[] = [];
    (window as any).said = said;
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) {
      if (this.url.includes("/view") && typeof data === "string") said.push(JSON.parse(data));
      return send.call(this, data);
    };
  });
  page = await ctx.newPage();
  page.on("websocket", (ws) => sockets.push(ws.url()));
  await page.goto(`${app.url}/#/bots/${botId}`);
  await page.locator(".nameplate").click();
  await page.getByRole("button", { name: "Watch the desktop" }).click();
}, 60_000);

afterAll(async () => {
  if (!chrome) return;
  await browser?.close();
  computer?.close();
  await app.stop();
}, 15_000);

describe.skipIf(!chrome)("a desktop in the Watch dialog", () => {
  test("it is video from the computer, in the picture's place, and the view says it is live", async () => {
    const video = page.locator(".live-screen video:not(.stale)");
    await video.waitFor({ timeout: 20_000 });
    expect(await video.evaluate((el: HTMLVideoElement) => [el.videoWidth, el.videoHeight, el.muted, el.paused])).toEqual([
      640,
      400,
      true,
      false,
    ]);
    expect(await page.locator(".live-screen img").count()).toBe(0);
    // Live: the picture is not dimmed.
    expect(await page.locator(".live-screen video:not(.stale)").count()).toBe(1);
    expect(await page.locator(".live-note, .live-empty").count()).toBe(0);
    // The picture moves: the video's clock goes on.
    const before = await video.evaluate((el: HTMLVideoElement) => el.currentTime);
    await waitFor(async () => (await video.evaluate((el: HTMLVideoElement) => el.currentTime)) > before + 0.3);

    // The view's offer asks for video and nothing else to play, has channels for input, and already holds
    // this side's addresses, its place in the server's relay among them.
    const offer = offers()[0] as { sdp: string; relay: { port: number } };
    expect(offer.sdp).toMatch(/^m=video /m);
    expect(offer.sdp).not.toMatch(/^m=audio /m);
    expect(offer.sdp).toMatch(/^m=application /m);
    expect(offer.sdp).toMatch(/^a=candidate:.* typ relay /m);
    expect(offer.relay.port).toBe(app.relay?.port as number);
    // Nothing was asked of the computer as pictures.
    expect(toComputer.some((m) => m.t === "view.start")).toBe(false);
  }, 60_000);

  test("in control, pointer, clicks, wheel, keys and text go to the computer with the video, not through the server", async () => {
    await page.locator(".live-pill button", { hasText: "Take control" }).click();
    await page.locator(".live-screen.controlling").waitFor();
    const box = (await page.locator(".live-screen video").boundingBox()) as { x: number; y: number; width: number; height: number };
    // The middle of the picture is the middle of the screen, whatever size the view shows it at.
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await waitFor(async () => (await on("openbot.pointer")).length > 0);
    // Said in OpenBot's own words, with the size of the picture the place counts in.
    const moved = (await on("openbot.pointer")).at(-1) as Said;
    expect(moved).toMatchObject({ kind: "move", w: 640, h: 400 });
    const [x, y] = [moved.x as number, moved.y as number];
    expect(Math.abs(x - 320)).toBeLessThanOrEqual(2);
    expect(Math.abs(y - 200)).toBeLessThanOrEqual(2);

    // A click: the button down where the pointer is, and up there. In that order, and on the channel that loses nothing.
    await page.mouse.down();
    await page.mouse.up();
    await waitFor(async () => (await onKeys()).length >= 2);
    const click = await onKeys();
    expect(click.map((m) => m.kind)).toEqual(["down", "up"]);
    expect(click[0]).toMatchObject({ x, y, w: 640, h: 400, button: "left" });
    expect(click[1]).toMatchObject({ x, y, w: 640, h: 400, button: "left" });

    // What you type arrives as text, whatever keys or input method made it; named keys and shortcuts as keys.
    await page.keyboard.type("hé");
    await page.keyboard.insertText("你好");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Control+a");
    const typed = [
      { kind: "type", text: "h" },
      { kind: "type", text: "é" },
      { kind: "type", text: "你好" },
      { kind: "key", key: "Enter" },
      { kind: "key", key: "Control+a" },
    ];
    await waitFor(async () => (await onKeys()).length >= 2 + typed.length);
    expect((await onKeys()).slice(2).map(({ kind, text, key }) => ({ kind, ...(text ? { text } : {}), ...(key ? { key } : {}) }))).toEqual(
      typed,
    );

    // The wheel: small steps go out added up, with the place they are at; down is more than zero.
    const sofar = (await onKeys()).length;
    await page.mouse.wheel(0, 40);
    await page.mouse.wheel(0, 60);
    await Bun.sleep(400);
    const scrolled = (await onKeys()).slice(sofar);
    expect(scrolled.every((m) => m.kind === "scroll" && m.x === x && m.y === y && m.w === 640 && m.h === 400)).toBe(true);
    expect(scrolled.reduce((sum, m) => sum + (m.dy as number), 0)).toBe(100);

    // None of it passed the server. The server is only told, once for all of this, that you are
    // still at it, and keeps control yours.
    const said = (await page.evaluate(() => (window as any).said)) as { type: string }[];
    expect(said.some((m) => m.type === "input")).toBe(false);
    expect(said.filter((m) => m.type === "active")).toHaveLength(1);
    expect(toComputer.some((m) => (m.t as string) === "view.input")).toBe(false);
    expect(app.views.controlled(botId, "desktop")).toBe(true);

    // Giving back: the bot may use the desktop again, and your mouse on the picture is sent nowhere.
    await page.locator(".live-pill button", { hasText: "Stop" }).click();
    await waitFor(() => !app.views.controlled(botId, "desktop"));
    await page.locator(".live-screen:not(.controlling)").waitFor();
    // (On its way to the button the pointer crossed the picture, still in control: that has arrived by now.)
    await Bun.sleep(200);
    const sent = (await arrived()).length;
    await page.mouse.move(box.x + 30, box.y + 30);
    await page.mouse.down();
    await page.mouse.up();
    await Bun.sleep(300);
    expect((await arrived()).length).toBe(sent);
  }, 60_000);

  test("with every direct way forbidden the same video comes through the server's relay", async () => {
    app.views.relayOnly = true;
    const before = app.relay?.packets as number;
    const asked = offers().length;
    // Away and back: a new view, a new connection.
    await page.locator(".live-switch button", { hasText: "Browser" }).click();
    await page.locator(".live-switch button", { hasText: "Desktop" }).click();
    await waitFor(() => offers().length > asked);
    expect(offers().at(-1)?.sdp).not.toMatch(/ typ host /);
    await page.locator(".live-screen video:not(.stale)").waitFor({ timeout: 20_000 });
    const video = page.locator(".live-screen video");
    const t = await video.evaluate((el: HTMLVideoElement) => el.currentTime);
    await waitFor(async () => (await video.evaluate((el: HTMLVideoElement) => el.currentTime)) > t + 0.3);
    expect(app.relay?.packets as number).toBeGreaterThan(before + 20);
    app.views.relayOnly = false;
  }, 60_000);

  test("a connection that breaks is noticed, the last picture stays dimmed, and the video comes back by itself", async () => {
    const asked = offers().length;
    await page.locator(".live-screen video:not(.stale)").waitFor({ timeout: 20_000 });
    // The computer's end goes away without a word, as when its network drops.
    await peer.evaluate(() => (window as any).pc.close());
    await page.locator(".live-screen video.stale").waitFor({ timeout: 45_000 });
    expect(await page.locator(".live-note").textContent()).toContain("Trying again…");
    await waitFor(() => offers().length > asked, 30_000);
    await page.locator(".live-screen video:not(.stale)").waitFor({ timeout: 30_000 });
  }, 120_000);

  test("a computer that has no video for the view says why, in words, and the view tries again only when that can help", async () => {
    onOffer = { reason: "The program that shows this desktop stopped.", again: true };
    const asked = offers().length;
    await page.locator(".live-switch button", { hasText: "Browser" }).click();
    await page.locator(".live-switch button", { hasText: "Desktop" }).click();
    await page
      .locator(".live-empty", { hasText: "The program that shows this desktop stopped. Trying again…" })
      .waitFor({ timeout: 15_000 });
    // It asks again by itself, and the video is back once the computer has it.
    onOffer = "answer";
    await waitFor(() => offers().length >= asked + 2, 20_000);
    await page.locator(".live-screen video:not(.stale)").waitFor({ timeout: 20_000 });

    onOffer = { reason: "This computer has no browser yet, and its desktop is shown with one." };
    const again = offers().length;
    await page.locator(".live-switch button", { hasText: "Browser" }).click();
    await page.locator(".live-switch button", { hasText: "Desktop" }).click();
    await page
      .locator(".live-empty", { hasText: "This computer has no browser yet, and its desktop is shown with one." })
      .waitFor({ timeout: 15_000 });
    await Bun.sleep(2500);
    expect(await page.locator(".live-empty").textContent()).toBe("This computer has no browser yet, and its desktop is shown with one.");
    expect(offers().length).toBe(again + 1);
    onOffer = "answer";
  }, 90_000);

  test("a video that will not come is asked for less and less often; only a picture makes the view quick again", async () => {
    const stopped = { reason: "The video of this desktop stopped.", again: true };
    onOffer = stopped;
    const from = offeredAt.length;
    try {
      await page.locator(".live-switch button", { hasText: "Browser" }).click();
      await page.locator(".live-switch button", { hasText: "Desktop" }).click();
      // Four questions, each answered with "stopped, ask again". The server says "started" to each new try,
      // which is no picture: the waits between the questions grow (1.5 s, 3 s, 6 s).
      await waitFor(() => offeredAt.length >= from + 4, 40_000);
      const [first, second, third, fourth] = offeredAt.slice(from) as [number, number, number, number];
      expect(second - first).toBeLessThan(2600);
      expect(third - second).toBeGreaterThan(2600);
      expect(fourth - third).toBeGreaterThan(5200);
      // The video comes, with a picture: from then on the view is quick again.
      onOffer = "answer";
      await page.locator(".live-screen video:not(.stale)").waitFor({ timeout: 30_000 });
      await Bun.sleep(300);
      onOffer = stopped;
      const before = offeredAt.length;
      const at = Date.now();
      computer.send(JSON.stringify({ t: "stream.ended", id: offers().at(-1)?.id, ...stopped }));
      await waitFor(() => offeredAt.length > before, 15_000);
      expect((offeredAt[before] as number) - at).toBeLessThan(2600);
    } finally {
      // (Whatever this came to, the computer has its video again for the tests after it.)
      onOffer = "answer";
    }
    await page.locator(".live-screen video:not(.stale)").waitFor({ timeout: 30_000 });
  }, 120_000);

  test("a picture that stops arriving is a lost connection within seconds; a screen that sits still is not", async () => {
    const pace = (ms: number) => peer.evaluate((every) => (window as any).pace(every), ms);
    await page.locator(".live-screen video:not(.stale)").waitFor({ timeout: 30_000 });
    try {
      // One picture a second, as a screen sends that sits still: the view stays live, and asks for nothing.
      let asked = offers().length;
      await pace(1000);
      await Bun.sleep(9000);
      expect(await page.locator(".live-screen video:not(.stale)").count()).toBe(1);
      expect(offers().length).toBe(asked);
      // No picture at all, with the connection still standing: said within seconds, the last picture dimmed.
      await pace(0);
      await page.locator(".live-screen video.stale").waitFor({ timeout: 12_000 });
      expect(await page.locator(".live-note").textContent()).toBe("Connection lost. Trying again…");
      // It tries again by itself, and is live once pictures come.
      await pace(33);
      await waitFor(() => offers().length > asked, 20_000);
      await page.locator(".live-screen video:not(.stale)").waitFor({ timeout: 30_000 });

      // A page nobody looks at is shown nothing, and counts nothing: only looked at again does it notice.
      asked = offers().length;
      await page.evaluate(() => Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" }));
      await pace(0);
      await Bun.sleep(8000);
      expect(await page.locator(".live-screen video:not(.stale)").count()).toBe(1);
      expect(offers().length).toBe(asked);
      await page.evaluate(() => delete (document as unknown as { visibilityState?: string }).visibilityState);
      await page.locator(".live-screen video.stale").waitFor({ timeout: 12_000 });
      await pace(33);
      await page.locator(".live-screen video:not(.stale)").waitFor({ timeout: 30_000 });

      // A browser that does not count its pictures cannot be asked: its view is never ended for this.
      asked = offers().length;
      await page.evaluate(() => {
        const proto = RTCPeerConnection.prototype as RTCPeerConnection & { real?: RTCPeerConnection["getStats"] };
        proto.real = proto.getStats;
        proto.getStats = async function (this: RTCPeerConnection) {
          const all = new Map<string, Record<string, unknown>>();
          for (const [id, r] of await (proto.real as RTCPeerConnection["getStats"]).call(this))
            all.set(id, { ...r, framesDecoded: undefined });
          return all as unknown as RTCStatsReport;
        };
      });
      await pace(0);
      await Bun.sleep(8000);
      expect(await page.locator(".live-screen video:not(.stale)").count()).toBe(1);
      expect(offers().length).toBe(asked);
    } finally {
      await page.evaluate(() => {
        delete (document as unknown as { visibilityState?: string }).visibilityState;
        const proto = RTCPeerConnection.prototype as RTCPeerConnection & { real?: RTCPeerConnection["getStats"] };
        if (proto.real) proto.getStats = proto.real;
      });
      await pace(33);
    }
    await page.locator(".live-screen video:not(.stale)").waitFor({ timeout: 30_000 });
  }, 200_000);

  test("a view whose picture stopped is called lost at once: it does not wait for its connection to the server to close", async () => {
    const pace = (ms: number) => peer.evaluate((every) => (window as any).pace(every), ms);
    await page.locator(".live-screen video:not(.stale)").waitFor({ timeout: 30_000 });
    const asked = offers().length;
    // The way to the server died with the video's: a goodbye on it is answered by nobody (a browser waits for
    // that answer for a long time before it calls the connection closed).
    await page.evaluate(() => {
      const proto = WebSocket.prototype as WebSocket & { real?: WebSocket["close"] };
      proto.real = proto.close;
      proto.close = () => {};
    });
    try {
      await pace(0);
      await page.locator(".live-screen video.stale").waitFor({ timeout: 12_000 });
      expect(await page.locator(".live-note").textContent()).toBe("Connection lost. Trying again…");
      // What still arrives on the connection that was given up is not the view's any more.
      computer.send(JSON.stringify({ t: "stream.ended", id: offers().at(-1)?.id, reason: "Said to a view that is over." }));
      await Bun.sleep(400);
      expect(await page.locator(".live-note").textContent()).toBe("Connection lost. Trying again…");
    } finally {
      await page.evaluate(() => {
        const proto = WebSocket.prototype as WebSocket & { real?: WebSocket["close"] };
        if (proto.real) proto.close = proto.real;
      });
      await pace(33);
    }
    // It tries again by itself, on a new connection, and is live once pictures come.
    await waitFor(() => offers().length > asked, 20_000);
    await page.locator(".live-screen video:not(.stale)").waitFor({ timeout: 30_000 });
  }, 90_000);

  test("every connection of the view says which page it is, by one name: the server knows the page that connects anew", () => {
    const names = sockets.filter((u) => u.includes("/view?")).map((u) => new URL(u).searchParams.get("viewer"));
    // (The tests before this one lost the connection and came back several times.)
    expect(names.length).toBeGreaterThan(3);
    expect(names[0]).toMatch(/^[\w-]{8,64}$/);
    expect(new Set(names).size).toBe(1);
  });

  test("a desktop that takes no input can be watched, not controlled; one without the programs says it cannot be shown", async () => {
    computer.send(JSON.stringify({ t: "capabilities", capabilities: hello({ desktop: { ...desktop, input: false } }) }));
    await page.locator(".live-switch button", { hasText: "Browser" }).click();
    await page.locator(".live-switch button", { hasText: "Desktop" }).click();
    await page.locator(".live-screen video:not(.stale)").waitFor({ timeout: 20_000 });
    await waitFor(async () => await page.locator(".live-pill button", { hasText: "Take control" }).isDisabled());
    expect(await page.locator(".live-hint").textContent()).toBe("This computer does not let OpenBot use its mouse and keyboard.");

    computer.send(JSON.stringify({ t: "capabilities", capabilities: hello({ stream: false }) }));
    await Bun.sleep(200);
    await page.locator(".live-switch button", { hasText: "Browser" }).click();
    await page.locator(".live-switch button", { hasText: "Desktop" }).click();
    await page.locator(".live-empty", { hasText: "This computer cannot show its desktop as video." }).waitFor({ timeout: 15_000 });
    expect(await page.locator(".live-screen video").count()).toBe(0);
  }, 60_000);
});
