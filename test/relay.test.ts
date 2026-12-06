// The relay (src/server/relay.ts; the canvas's "Live view as video" board): what passes a
// live view's video on when its two sides find no direct way. The first tests speak to it as
// a browser's WebRTC would, byte for byte; the last one lets two real Chrome pages connect
// with every direct way forbidden.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { networkInterfaces } from "node:os";
import { type Browser, chromium } from "playwright-core";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import { RELAY_ADDRESS, RELAY_REALM, Relay } from "../src/server/relay.ts";
import { ATTR, attr, buildStun, CLASS, channelData, METHOD, readXorAddress, uint32, xorAddress } from "../src/server/stun.ts";
import { code, HOST, Side } from "./relay-side.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("the relay", () => {
  let relay: Relay;
  let port = 0;
  const sides: Side[] = [];
  const side = async () => {
    const s = await Side.open(port);
    sides.push(s);
    return s;
  };

  /** What the relay wrote down: only what went wrong inside it. */
  let logged: string[] = [];
  const start = async (lifetimeMs?: number) => {
    relay?.stop();
    relay = new Relay({ lifetimeMs, log: (line) => logged.push(line) });
    port = await relay.start(0, HOST);
  };

  // A relay of its own for every test: one that fails leaves nothing behind for the next.
  beforeEach(async () => {
    logged = [];
    await start();
  });
  afterEach(() => {
    for (const s of sides.splice(0)) s.close();
    relay.stop();
  });

  test("tells anyone at which address it sees them", async () => {
    const a = await side();
    const answer = await a.ask(METHOD.binding, [], false);
    expect(answer?.cls).toBe(CLASS.success);
    expect(readXorAddress(answer!.attrs.get(ATTR.xorMappedAddress), answer!.txid)).toEqual({ address: HOST, port: a.socket.port });
  });

  test("gives a place only to a name and password it gave out", async () => {
    const a = await side();
    const transport = attr(ATTR.requestedTransport, Buffer.from([17, 0, 0, 0]));
    const first = await a.ask(METHOD.allocate, [transport], false);
    expect(code(first)).toBe(401);
    expect(first!.attrs.get(ATTR.realm)!.toString()).toBe(RELAY_REALM);
    const nonce = first!.attrs.get(ATTR.nonce)!.toString();

    a.use({ username: "nobody:000000", credential: "guess" }, nonce);
    expect(code(await a.ask(METHOD.allocate, [transport]))).toBe(401);

    const grant = relay.grant("view-a");
    a.use({ username: grant.username, credential: "wrong" }, nonce);
    expect(code(await a.ask(METHOD.allocate, [transport]))).toBe(401);
    expect(relay.sides).toBe(0);

    a.use(grant, nonce);
    expect((await a.ask(METHOD.allocate, [transport]))?.cls).toBe(CLASS.success);
    expect(relay.sides).toBe(1);
  });

  test("hands what one side of a view sends to the other, both ways", async () => {
    const [a, b] = [await side(), await side()];
    const [pa, pb] = [await a.join(relay.grant("view-b")), await b.join(relay.grant("view-b"))];
    expect(pa).not.toBe(pb);
    expect((await a.listenTo(pb))?.cls).toBe(CLASS.success);
    expect((await b.listenTo(pa))?.cls).toBe(CLASS.success);

    const before = relay.packets;
    a.say("hello from a", pb);
    expect(await b.heard()).toEqual({ text: "hello from a", from: pa });
    b.say("hello from b", pa);
    expect(await a.heard()).toEqual({ text: "hello from b", from: pb });
    expect(relay.packets).toBe(before + 2);

    // Once a side has bound a channel to the other, it gets and sends the short form.
    const txid = randomBytes(12);
    const bind = await b.ask(METHOD.channelBind, [
      attr(ATTR.channelNumber, Buffer.from([0x40, 0x01, 0, 0])),
      attr(ATTR.xorPeerAddress, xorAddress(RELAY_ADDRESS, pa, txid)),
    ]);
    expect(bind?.cls).toBe(CLASS.success);
    a.say("to the channel", pb);
    expect(await b.heard()).toEqual({ text: "to the channel", from: -1, channel: 0x4001 });
    b.socket.send(channelData(0x4001, Buffer.from("from the channel")), port, HOST);
    expect(await a.heard()).toEqual({ text: "from the channel", from: pb });
  });

  test("a side that did not ask to hear from others gets nothing", async () => {
    const [a, b] = [await side(), await side()];
    const [, pb] = [await a.join(relay.grant("view-c")), await b.join(relay.grant("view-c"))];
    a.say("unasked", pb);
    expect(await b.heard()).toBeNull();
  });

  test("sides of different views never reach each other", async () => {
    const [a, b] = [await side(), await side()];
    const [pa, pb] = [await a.join(relay.grant("view-d")), await b.join(relay.grant("view-e"))];
    await a.listenTo(pb);
    await b.listenTo(pa);
    a.say("across views", pb);
    expect(await b.heard()).toBeNull();
  });

  test("sends nothing to any address outside itself", async () => {
    const [a, b, outside] = [await side(), await side(), await side()];
    const [pa, pb] = [await a.join(relay.grant("view-f")), await b.join(relay.grant("view-f"))];
    await b.listenTo(pa);
    // Another address with the port of a place in here is not that place: only the second arrives.
    a.say("to another address", pb, "10.9.9.9");
    a.say("to the place", pb);
    expect(await b.heard()).toEqual({ text: "to the place", from: pa });
    expect(await b.heard()).toBeNull();
    const txid = randomBytes(12);
    await a.ask(METHOD.createPermission, [attr(ATTR.xorPeerAddress, xorAddress(HOST, outside.socket.port, txid))]);
    a.say("to the world", outside.socket.port, HOST);
    expect(await outside.heard()).toBeNull();
  });

  test("a view has room for eight sides, and a channel is for one address", async () => {
    const all: Side[] = [];
    for (let i = 0; i < 8; i++) {
      all.push(await side());
      await all[i]!.join(relay.grant("view-i"));
    }
    const ninth = await side();
    const transport = attr(ATTR.requestedTransport, Buffer.from([17, 0, 0, 0]));
    const first = await ninth.ask(METHOD.allocate, [transport], false);
    ninth.use(relay.grant("view-i"), first!.attrs.get(ATTR.nonce)!.toString());
    expect(code(await ninth.ask(METHOD.allocate, [transport]))).toBe(486);

    const bind = (channel: number, port: number) => {
      const txid = randomBytes(12);
      const number = Buffer.from([channel >> 8, channel & 0xff, 0, 0]);
      return all[0]!.ask(METHOD.channelBind, [
        attr(ATTR.channelNumber, number),
        attr(ATTR.xorPeerAddress, xorAddress(RELAY_ADDRESS, port, txid)),
      ]);
    };
    expect((await bind(0x4000, 50_001))?.cls).toBe(CLASS.success);
    expect((await bind(0x4000, 50_001))?.cls).toBe(CLASS.success);
    expect(code(await bind(0x4000, 50_002))).toBe(400);
    expect(code(await bind(0x4002, 50_001))).toBe(400);
    expect(code(await bind(0x3fff, 50_003))).toBe(400);
  });

  test("a view that ended has no place and no name left", async () => {
    const [a, b] = [await side(), await side()];
    const grant = relay.grant("view-g");
    const [pa, pb] = [await a.join(grant), await b.join(relay.grant("view-g"))];
    await a.listenTo(pb);
    await b.listenTo(pa);
    relay.revoke("view-g");
    expect(relay.sides).toBe(0);
    a.say("after the end", pb);
    expect(await b.heard()).toBeNull();
    expect(code(await a.ask(METHOD.allocate, [attr(ATTR.requestedTransport, Buffer.from([17, 0, 0, 0]))]))).toBe(401);
  });

  test("a place lasts while its side asks for it again, and goes when it leaves or falls silent", async () => {
    await start(400);
    const [a, b] = [await side(), await side()];
    await a.join(relay.grant("view-h"));
    await b.join(relay.grant("view-h"));
    expect(relay.sides).toBe(2);
    // a asks again and stays; b says nothing and is gone after the lifetime (0.4 s here).
    for (let i = 0; i < 4; i++) {
      await sleep(200);
      expect((await a.ask(METHOD.refresh, [uint32(ATTR.lifetime, 600)]))?.cls).toBe(CLASS.success);
    }
    expect(relay.sides).toBe(1);
    expect((await a.ask(METHOD.refresh, [uint32(ATTR.lifetime, 0)]))?.cls).toBe(CLASS.success);
    expect(relay.sides).toBe(0);
  });

  test("a datagram that is no message changes nothing, and a broken one from a side does not end the relay", async () => {
    const a = await side();
    for (const junk of [Buffer.from("hello"), randomBytes(600), Buffer.concat([Buffer.from([0, 3, 0xff, 0xfc]), randomBytes(40)])]) {
      a.socket.send(junk, port, HOST);
    }
    expect((await a.ask(METHOD.binding, [], false))?.cls).toBe(CLASS.success);
    expect(logged).toEqual([]);

    // Signed, so it is read, but its lifetime is one byte where four are meant.
    await a.join(relay.grant("view-j"));
    expect(await a.ask(METHOD.refresh, [attr(ATTR.lifetime, Buffer.from([7]))])).toBeNull();
    expect(logged.length).toBe(1);
    expect((await a.ask(METHOD.refresh, [uint32(ATTR.lifetime, 600)]))?.cls).toBe(CLASS.success);
  });
});

describe("the relay on a server with more than one address", () => {
  const mine = Object.values(networkInterfaces())
    .flat()
    .filter((i) => i && i.family === "IPv4" && !i.internal)
    .map((i) => i!.address);

  /** Asks "at which address do you see me?" from a socket of `own`, at `asked`, and says where the answer came from. */
  async function answeredFrom(port: number, asked: string, own: string): Promise<string | null> {
    const from: string[] = [];
    const socket = await Bun.udpSocket({ port: 0, hostname: own, socket: { data: (_s, _buf, _port, address) => void from.push(address) } });
    socket.send(buildStun(METHOD.binding, CLASS.request, randomBytes(12), []), port, asked);
    for (let i = 0; i < 50 && from.length === 0; i++) await sleep(10);
    socket.close();
    return from[0] ?? null;
  }

  // A program with a socket for each of its addresses (Moonlight Web's side of a view is one)
  // throws away an answer that comes from another address than the one it asked. Listening on
  // every address with one socket, the system chose the answer's address by the way back.
  test.skipIf(mine.length < 2)("an answer comes from the address that was asked, whichever address asked", async () => {
    const relay = new Relay();
    const port = await relay.start(0, "0.0.0.0");
    const [first, second] = mine as [string, string];
    expect(await answeredFrom(port, first, second)).toBe(first);
    expect(await answeredFrom(port, second, first)).toBe(second);
    expect(await answeredFrom(port, "127.0.0.1", "127.0.0.1")).toBe("127.0.0.1");
    relay.stop();
  });

  test.skipIf(mine.length < 1)("an address the machine gets later is listened on too, and one it loses is let go", async () => {
    // As when a private network comes up after the server has started.
    const later = mine[0] as string;
    let now = ["127.0.0.1"];
    const relay = new Relay({ addresses: () => now, lookMs: 40 });
    const port = await relay.start(0, "0.0.0.0");
    expect(await answeredFrom(port, later, later)).toBeNull();
    now = ["127.0.0.1", later];
    await sleep(150);
    expect(await answeredFrom(port, later, later)).toBe(later);
    now = ["127.0.0.1"];
    await sleep(150);
    expect(await answeredFrom(port, later, later)).toBeNull();
    expect(await answeredFrom(port, "127.0.0.1", "127.0.0.1")).toBe("127.0.0.1");
    relay.stop();
  });

  test("listening on every address, both sides of a view still reach each other", async () => {
    const relay = new Relay();
    const port = await relay.start(0, "0.0.0.0");
    const [a, b] = [await Side.open(port), await Side.open(port)];
    const [pa, pb] = [await a.join(relay.grant("view-w")), await b.join(relay.grant("view-w"))];
    await a.listenTo(pb);
    await b.listenTo(pa);
    a.say("over every address", pb);
    expect(await b.heard()).toEqual({ text: "over every address", from: pa });
    a.close();
    b.close();
    relay.stop();
    // Stopped, it answers nobody.
    expect(await answeredFrom(port, "127.0.0.1", "127.0.0.1")).toBeNull();
  });
});

describe("the relay in the server", () => {
  const config = { ...loadConfig({}), port: 0, host: HOST, dbPath: ":memory:", mockModel: true, defaultModel: "mock/scripted" };
  const apps: App[] = [];
  afterEach(async () => {
    for (const app of apps.splice(0)) await app.stop();
  });

  test("starts with the server and answers", async () => {
    const app = await startApp(config);
    apps.push(app);
    expect(app.relay?.port).toBeGreaterThan(0);
    const a = await Side.open(app.relay!.port);
    expect((await a.ask(METHOD.binding, [], false))?.cls).toBe(CLASS.success);
    a.close();
  });

  test("can be turned off, and a port that is taken does not stop the server", async () => {
    const off = await startApp({ ...config, relayPort: "off" });
    apps.push(off);
    expect(off.relay).toBeNull();
    expect(off.relayError).toBeNull();

    const taken = await Bun.udpSocket({ port: 0, hostname: HOST });
    const app = await startApp({ ...config, relayPort: taken.port });
    apps.push(app);
    expect(app.relay).toBeNull();
    expect(app.relayError).toBeTruthy();
    expect((await fetch(`${app.url}/healthz`)).status).toBe(200);
    taken.close();
  });
});

describe("two Chrome pages with every direct way forbidden", () => {
  const chrome = detectBrowser(null, realEnv());
  let relay: Relay;
  let browser: Browser;

  beforeAll(async () => {
    relay = new Relay();
    await relay.start(0, HOST);
    // Loopback addresses are left out of WebRTC unless asked for: a test machine may have no other.
    if (chrome)
      browser = await chromium.launch({ executablePath: chrome.executable, headless: true, args: ["--allow-loopback-in-peer-connection"] });
  });
  afterAll(async () => {
    await browser?.close();
    relay.stop();
  }, 15_000);

  test.skipIf(!chrome)(
    "connect through the relay and talk both ways",
    async () => {
      const ice = () => {
        const g = relay.grant("view-chrome");
        return {
          iceServers: [{ urls: `turn:${HOST}:${relay.port}?transport=udp`, username: g.username, credential: g.credential }],
          iceTransportPolicy: "relay",
        };
      };
      const [a, b] = [await browser.newPage(), await browser.newPage()];
      const make = (config: unknown) => {
        const w = window as any;
        w.pc = new RTCPeerConnection(config as RTCConfiguration);
        w.heard = [];
        w.pc.onicecandidate = (e: RTCPeerConnectionIceEvent) => e.candidate && w.tell(e.candidate.toJSON());
        w.listen = (ch: RTCDataChannel) => {
          w.ch = ch;
          ch.onmessage = (m: MessageEvent) => w.heard.push(m.data);
        };
        w.pc.ondatachannel = (e: RTCDataChannelEvent) => w.listen(e.channel);
      };
      for (const [from, to] of [
        [a, b],
        [b, a],
      ] as const) {
        await from.exposeFunction("tell", (c: unknown) => to.evaluate((cand) => (window as any).pc.addIceCandidate(cand), c));
      }
      await a.evaluate(make, ice());
      await b.evaluate(make, ice());
      const offer = await a.evaluate(async () => {
        const w = window as any;
        w.listen(w.pc.createDataChannel("t"));
        await w.pc.setLocalDescription(await w.pc.createOffer());
        return w.pc.localDescription.toJSON();
      });
      const answer = await b.evaluate(async (o) => {
        const w = window as any;
        await w.pc.setRemoteDescription(o);
        await w.pc.setLocalDescription(await w.pc.createAnswer());
        return w.pc.localDescription.toJSON();
      }, offer);
      await a.evaluate((an) => (window as any).pc.setRemoteDescription(an), answer);

      await a.waitForFunction(() => (window as any).ch?.readyState === "open", null, { timeout: 15_000 });
      await b.waitForFunction(() => (window as any).ch?.readyState === "open", null, { timeout: 15_000 });
      await a.evaluate(() => (window as any).ch.send("from a"));
      await b.evaluate(() => (window as any).ch.send("from b"));
      await b.waitForFunction(() => (window as any).heard.includes("from a"));
      await a.waitForFunction(() => (window as any).heard.includes("from b"));

      // Both ends of the way they chose are places in the relay, and the relay carried it.
      const way = await a.evaluate(async () => {
        const all = [...(await (window as any).pc.getStats()).values()];
        const pair = all.find((r: any) => r.type === "candidate-pair" && r.nominated && r.state === "succeeded");
        const kind = (id: string) => all.find((r: any) => r.id === id)?.candidateType;
        return [kind(pair.localCandidateId), kind(pair.remoteCandidateId)];
      });
      expect(way).toEqual(["relay", "relay"]);
      expect(relay.sides).toBe(2);
      expect(relay.packets).toBeGreaterThan(10);
    },
    40_000,
  );
});
