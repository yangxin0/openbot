// Links (the canvas's "Live view as video" board): a direct connection between one of a
// person's devices and one of their computers. Here the computer's end is the real one (a
// hidden Chrome, started by LinkManager) and the device is a page in an ordinary Chrome; the
// test stands where the server stands and passes on what the two tell each other.

import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { type Browser, chromium, type Page } from "playwright-core";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { LinkManager, type LinkOptions } from "../src/computer/link.ts";
import { Relay } from "../src/server/relay.ts";
import { LINK_CHANNEL, linkIce } from "../src/shared/link.ts";
import type { ComputerToServer, LinkRelay, LinkSignal, LinkStateMessage } from "../src/shared/protocol.ts";

const chrome = detectBrowser(null, realEnv());
const HOST = "127.0.0.1";

type Maybe<T> = T | undefined | null | false;
async function waitFor<T>(fn: () => Maybe<T> | Promise<Maybe<T>>, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await Bun.sleep(20);
  }
  throw new Error("timed out");
}

describe.skipIf(!chrome)("a link between a device and a computer", () => {
  let relay: Relay;
  let browser: Browser;
  const managers: LinkManager[] = [];
  const pages: Page[] = [];

  beforeAll(async () => {
    relay = new Relay();
    await relay.start(0, HOST);
    // The device: a page in an ordinary Chrome. (Loopback addresses are left out of WebRTC
    // unless asked for, and a test machine may have no other.)
    browser = await chromium.launch({ executablePath: chrome!.executable, headless: true, args: ["--allow-loopback-in-peer-connection"] });
  });
  afterEach(async () => {
    for (const m of managers.splice(0)) await m.stopAll();
    for (const p of pages.splice(0)) await p.close();
  }, 15_000);
  afterAll(async () => {
    await browser?.close();
    relay.stop();
  }, 15_000);

  /** The computer's end, and a device that answers it; `id` names the link. */
  async function pair(
    id: string,
    how: { relay?: boolean; relayOnly?: boolean; freeDevice?: boolean; answer?: boolean } = {},
    opts: LinkOptions = {},
  ) {
    const states: LinkStateMessage[] = [];
    const device = await browser.newPage();
    pages.push(device);
    const side = (): LinkRelay | null => (how.relay === false ? null : { port: relay.port, ...relay.grant(id) });
    const links = new LinkManager(
      (msg: ComputerToServer) => {
        if (msg.t === "link.state") states.push(msg);
        // The server's part: what the computer says goes to the device.
        if (msg.t === "link.signal" && how.answer !== false)
          void device.evaluate((s) => (window as any).take(s), msg.signal).catch(() => {});
      },
      () => chrome,
      HOST,
      () => {},
      { loopback: true, ...opts },
    );
    managers.push(links);
    await device.exposeFunction("tell", (signal: LinkSignal) => links.signal({ t: "link.signal", id, signal }));
    await device.evaluate(
      ([config, name]) => {
        const w = window as any;
        const pc = new RTCPeerConnection(config as RTCConfiguration);
        w.pc = pc;
        w.heard = [];
        pc.onicecandidate = (e) => w.tell({ candidate: e.candidate ? e.candidate.toJSON() : null });
        pc.ondatachannel = (e) => {
          if (e.channel.label !== name) return;
          w.channel = e.channel;
          e.channel.onmessage = (m: MessageEvent) => w.heard.push(JSON.parse(m.data));
        };
        let chain = Promise.resolve();
        w.take = (signal: any) => {
          chain = chain.then(async () => {
            if (!signal.sdp) return void (await pc.addIceCandidate(signal.candidate ?? undefined).catch(() => {}));
            await pc.setRemoteDescription(signal.sdp);
            await pc.setLocalDescription(await pc.createAnswer());
            w.tell({ sdp: pc.localDescription!.toJSON() });
          });
        };
      },
      [linkIce(HOST, side(), how.relayOnly === true && !how.freeDevice), LINK_CHANNEL] as const,
    );
    const open = () => links.open({ t: "link.open", id, relay: side(), ...(how.relayOnly ? { relayOnly: true } : {}) });
    /** Sends a ping over the link and waits for its answer. */
    const ping = async (n: number) => {
      await device.waitForFunction(() => (window as any).channel?.readyState === "open", null, { timeout: 15_000 });
      await device.evaluate((k) => (window as any).channel.send(JSON.stringify({ t: "ping", n: k })), n);
      await device.waitForFunction((k) => (window as any).heard.some((m: any) => m.t === "pong" && m.n === k), n, { timeout: 5000 });
    };
    return { links, device, states, open, ping };
  }

  test("the two meet directly and talk", async () => {
    const { open, states, ping, links } = await pair("direct");
    await open();
    // What is no signal never reaches this end (it would end the link).
    links.signal({ t: "link.signal", id: "direct", signal: { sdp: { type: "rollback", sdp: "" } } as never });
    expect(await waitFor(() => states[0])).toEqual({ t: "link.state", id: "direct", state: "connected", way: "direct" });
    await ping(7);
  }, 40_000);

  test("with every direct way forbidden, they meet through the relay", async () => {
    const { open, states, ping } = await pair("relayed", { relayOnly: true });
    await open();
    expect(await waitFor(() => states[0])).toEqual({ t: "link.state", id: "relayed", state: "connected", way: "relay" });
    const before = relay.packets;
    await ping(1);
    await ping(2);
    expect(relay.packets).toBeGreaterThan(before);
  }, 40_000);

  test("a computer that is told to use the relay does, whatever the device would allow", async () => {
    const { open, states, ping } = await pair("computer-only", { relayOnly: true, freeDevice: true });
    await open();
    expect((await waitFor(() => states[0])).way).toBe("relay");
    await ping(4);
  }, 40_000);

  test("on a server without a relay they still meet by their own addresses", async () => {
    const { open, states, ping } = await pair("no-relay", { relay: false });
    await open();
    expect((await waitFor(() => states[0])).way).toBe("direct");
    await ping(3);
  }, 40_000);

  test("the engine may use every address of the computer, and what its page asks from anywhere is refused", async () => {
    const { open, links, states } = await pair("engine");
    await open();
    await waitFor(() => states[0]);
    const page = (await (links as unknown as { starting: Promise<Page> }).starting) as Page;
    // Chrome offers a page every address only when it may use the microphone (it never opens one).
    expect(await page.evaluate(() => navigator.permissions.query({ name: "microphone" as PermissionName }).then((p) => p.state))).toBe(
      "granted",
    );
    // Refused by the agent before anything leaves the computer, not by a network that has no such name.
    const failed: string[] = [];
    page.on("requestfailed", (r) => failed.push(`${r.url()} ${r.failure()?.errorText}`));
    expect(
      await page.evaluate(() =>
        fetch("https://elsewhere.openbot.invalid/").then(
          () => "answered",
          () => "refused",
        ),
      ),
    ).toBe("refused");
    await waitFor(() => failed.length > 0);
    expect(failed).toEqual([expect.stringContaining("https://elsewhere.openbot.invalid/ net::ERR_BLOCKED_BY_CLIENT")]);
  }, 40_000);

  test("the engine ends a little after its last link, and starts again for the next", async () => {
    const { open, links, states, ping, device } = await pair("first", {}, { idleMs: 300 });
    await open();
    await waitFor(() => states[0]);
    await ping(1);
    expect(links.running).toBe(true);
    links.close("first");
    await waitFor(() => !links.running, 5000);
    // The device sees its end close too.
    await device.waitForFunction(() => (window as any).channel.readyState === "closed", null, { timeout: 15_000 });
    // Leaving is not reported back to the server that asked for it.
    expect(states).toHaveLength(1);

    const again = await pair("second", {}, { idleMs: 300 });
    await again.open();
    expect((await waitFor(() => again.states[0])).state).toBe("connected");
    await again.ping(2);
  }, 60_000);

  test("an engine that stops by itself ends its links, and says so", async () => {
    const { open, links, states } = await pair("stops");
    await open();
    await waitFor(() => states[0]);
    await (links as unknown as { browser: Browser }).browser.close();
    expect(await waitFor(() => states[1])).toEqual({
      t: "link.state",
      id: "stops",
      state: "closed",
      reason: "The connection's program on this computer stopped.",
    });
    expect(links.running).toBe(false);
  }, 40_000);

  test("a device that never answers does not keep its end", async () => {
    const { open, states } = await pair("silent", { answer: false }, { waitMs: 600 });
    await open();
    expect(await waitFor(() => states[0])).toEqual({
      t: "link.state",
      id: "silent",
      state: "closed",
      reason: "No way to the device was found.",
    });
  }, 40_000);

  test("a computer without a browser says why there is no link", async () => {
    const sent: ComputerToServer[] = [];
    const links = new LinkManager(
      (m) => sent.push(m),
      () => null,
      HOST,
    );
    await links.open({ t: "link.open", id: "none", relay: null });
    expect(sent).toEqual([
      { t: "link.state", id: "none", state: "closed", reason: "This computer could not start a direct connection: it has no browser" },
    ]);
  });
});
