// The relay (src/server/relay.ts; the canvas's "Live view as video" board): what passes a
// live view's video on when its two sides find no direct way. The first tests speak to it as
// a browser's WebRTC would, byte for byte; the last one lets two real Chrome pages connect
// with every direct way forbidden.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { type Browser, chromium } from "playwright-core";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import { RELAY_ADDRESS, RELAY_REALM, Relay } from "../src/server/relay.ts";
import {
  ATTR,
  attr,
  buildStun,
  CLASS,
  channelData,
  isChannelData,
  longTermKey,
  METHOD,
  parseStun,
  readXorAddress,
  type StunMessage,
  uint32,
  xorAddress,
} from "../src/server/stun.ts";

type Udp = Bun.udp.Socket<"buffer">;
const HOST = "127.0.0.1";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One side of a view, speaking to the relay as a browser's WebRTC does. */
class Side {
  socket!: Udp;
  /** What arrived that was not an answer: data from the other side. */
  got: Buffer[] = [];
  private answers = new Map<string, (m: StunMessage) => void>();
  key: Buffer | undefined;
  private auth: Buffer[] = [];

  constructor(private relayPort: number) {}

  static async open(relayPort: number): Promise<Side> {
    const side = new Side(relayPort);
    side.socket = await Bun.udpSocket({
      port: 0,
      hostname: HOST,
      socket: {
        data: (_s, raw) => {
          const buf = Buffer.from(raw);
          const msg = isChannelData(buf) ? null : parseStun(buf);
          const answer =
            msg && (msg.cls === CLASS.success || msg.cls === CLASS.error) ? side.answers.get(msg.txid.toString("hex")) : undefined;
          if (msg && answer) answer(msg);
          else side.got.push(buf);
        },
      },
    });
    return side;
  }

  /** A request and its answer (null when none comes). */
  ask(method: number, attrs: Buffer[] = [], signed = true): Promise<StunMessage | null> {
    const txid = randomBytes(12);
    const all = signed && this.key ? [...this.auth, ...attrs] : attrs;
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), 500);
      this.answers.set(txid.toString("hex"), (m) => {
        clearTimeout(timer);
        resolve(m);
      });
      this.socket.send(buildStun(method, CLASS.request, txid, all, signed ? this.key : undefined), this.relayPort, HOST);
    });
  }

  /** Signs what follows with a name and password. */
  use(grant: { username: string; credential: string }, nonce: string) {
    this.key = longTermKey(grant.username, RELAY_REALM, grant.credential);
    this.auth = [attr(ATTR.username, grant.username), attr(ATTR.realm, RELAY_REALM), attr(ATTR.nonce, nonce)];
  }

  /** Takes a place in the relay, as a browser does: asked once without a name, then with it. */
  async join(grant: { username: string; credential: string }): Promise<number> {
    const first = await this.ask(METHOD.allocate, [attr(ATTR.requestedTransport, Buffer.from([17, 0, 0, 0]))], false);
    expect(code(first)).toBe(401);
    this.use(grant, first!.attrs.get(ATTR.nonce)!.toString());
    const ok = await this.ask(METHOD.allocate, [attr(ATTR.requestedTransport, Buffer.from([17, 0, 0, 0]))]);
    expect(ok?.cls).toBe(CLASS.success);
    const place = readXorAddress(ok!.attrs.get(ATTR.xorRelayedAddress), ok!.txid)!;
    expect(place.address).toBe(RELAY_ADDRESS);
    return place.port;
  }

  /** Asks to hear from the side at `port`. */
  listenTo(port: number) {
    const txid = randomBytes(12);
    return this.ask(METHOD.createPermission, [attr(ATTR.xorPeerAddress, xorAddress(RELAY_ADDRESS, port, txid))]);
  }

  /** Sends data to an address, the long way (an indication). */
  say(data: string, port: number, address = RELAY_ADDRESS) {
    const txid = randomBytes(12);
    const to = attr(ATTR.xorPeerAddress, xorAddress(address, port, txid));
    this.socket.send(buildStun(METHOD.send, CLASS.indication, txid, [to, attr(ATTR.data, data)]), this.relayPort, HOST);
  }

  /** What the other side said, and from which place, once it arrived. */
  async heard(): Promise<{ text: string; from: number; channel?: number } | null> {
    for (let i = 0; i < 50 && this.got.length === 0; i++) await sleep(10);
    const buf = this.got.shift();
    if (!buf) return null;
    if (isChannelData(buf)) return { text: buf.subarray(4, 4 + buf.readUInt16BE(2)).toString(), from: -1, channel: buf.readUInt16BE(0) };
    const msg = parseStun(buf)!;
    expect(msg.method).toBe(METHOD.data);
    return { text: msg.attrs.get(ATTR.data)!.toString(), from: readXorAddress(msg.attrs.get(ATTR.xorPeerAddress), msg.txid)!.port };
  }

  close() {
    this.socket.close();
  }
}

const code = (m: StunMessage | null) => {
  const v = m?.attrs.get(ATTR.errorCode);
  return v ? v[2]! * 100 + v[3]! : m ? 0 : -1;
};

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
