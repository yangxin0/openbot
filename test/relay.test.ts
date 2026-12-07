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
import { ATTR, attr, buildStun, CLASS, channelData, METHOD, parseStun, readXorAddress, uint32, xorAddress } from "../src/shared/stun.ts";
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

  test("a view has room for 32 places (a side takes one from each of its addresses), and a channel is for one address", async () => {
    const all: Side[] = [];
    for (let i = 0; i < 32; i++) {
      all.push(await side());
      await all[i]!.join(relay.grant("view-i"));
    }
    const next = await side();
    const transport = attr(ATTR.requestedTransport, Buffer.from([17, 0, 0, 0]));
    const first = await next.ask(METHOD.allocate, [transport], false);
    next.use(relay.grant("view-i"), first!.attrs.get(ATTR.nonce)!.toString());
    expect(code(await next.ask(METHOD.allocate, [transport]))).toBe(486);
    // Another view has its own room.
    const other = await side();
    expect(await other.join(relay.grant("view-other"))).toBeGreaterThanOrEqual(50_000);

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

describe("the relay over TCP", () => {
  let relay: Relay;
  let udp = 0;
  let tcp = 0;
  const sides: Side[] = [];
  const keep = (s: Side) => {
    sides.push(s);
    return s;
  };
  let logged: string[] = [];
  const start = async (lifetimeMs?: number) => {
    relay?.stop();
    relay = new Relay({ lifetimeMs, log: (line) => logged.push(line) });
    udp = await relay.start(0, HOST);
    tcp = relay.listenTcp(0, HOST);
  };
  beforeEach(async () => {
    logged = [];
    await start();
  });
  afterEach(() => {
    for (const s of sides.splice(0)) s.close();
    relay.stop();
  });

  test("a side that comes over TCP takes a place like any other, and is told the address it is seen at", async () => {
    expect(relay.tcpPort).toBe(tcp);
    expect(tcp).toBeGreaterThan(0);
    const a = keep(await Side.openTcp(tcp));
    const seen = await a.ask(METHOD.binding, [], false);
    expect(readXorAddress(seen?.attrs.get(ATTR.xorMappedAddress), seen!.txid)).toEqual({ address: HOST, port: a.tcp!.localPort });
    // Not without a name and password the relay gave out.
    const transport = attr(ATTR.requestedTransport, Buffer.from([17, 0, 0, 0]));
    a.use({ username: "view-x:made-up", credential: "guess" }, "x");
    expect(code(await a.ask(METHOD.allocate, [transport]))).toBe(401);
    const b = keep(await Side.openTcp(tcp));
    expect(await b.join(relay.grant("view-t"))).toBeGreaterThanOrEqual(50_000);
    expect(relay.sides).toBe(1);
  });

  test("what one side sends reaches the other whichever way each came: TCP and UDP, TCP and TCP", async () => {
    for (const other of ["udp", "tcp"] as const) {
      const a = keep(await Side.openTcp(tcp));
      const b = keep(other === "udp" ? await Side.open(udp) : await Side.openTcp(tcp));
      const view = `view-${other}`;
      const [pa, pb] = [await a.join(relay.grant(view)), await b.join(relay.grant(view))];
      expect((await a.listenTo(pb))?.cls).toBe(CLASS.success);
      expect((await b.listenTo(pa))?.cls).toBe(CLASS.success);
      a.say("hello from a", pb);
      expect(await b.heard()).toEqual({ text: "hello from a", from: pa });
      b.say("hello from b", pa);
      expect(await a.heard()).toEqual({ text: "hello from b", from: pb });

      // The short form, with lengths that are no multiple of four: over TCP each message is
      // filled up to one, so the next can be found, and the filling is not part of it.
      const bind = (who: Side, to: number) => {
        const txid = randomBytes(12);
        return who.ask(METHOD.channelBind, [
          attr(ATTR.channelNumber, Buffer.from([0x40, 0x01, 0, 0])),
          attr(ATTR.xorPeerAddress, xorAddress(RELAY_ADDRESS, to, txid)),
        ]);
      };
      expect((await bind(a, pb))?.cls).toBe(CLASS.success);
      expect((await bind(b, pa))?.cls).toBe(CLASS.success);
      for (const text of ["x", "five!", "seven77", "eight888", "a longer one, thirty-one bytes."]) {
        a.send(channelData(0x4001, Buffer.from(text)));
        expect(await b.heard()).toEqual({ text, from: -1, channel: 0x4001 });
        b.send(channelData(0x4001, Buffer.from(text.toUpperCase())));
        expect(await a.heard()).toEqual({ text: text.toUpperCase(), from: -1, channel: 0x4001 });
      }
    }
    expect(logged).toEqual([]);
  });

  test("messages are found in the stream: one in pieces, and several at once", async () => {
    const a = keep(await Side.openTcp(tcp));
    const b = keep(await Side.open(udp));
    const [pa, pb] = [await a.join(relay.grant("view-s")), await b.join(relay.grant("view-s"))];
    await b.listenTo(pa);
    const to = (text: string) => {
      const txid = randomBytes(12);
      return buildStun(METHOD.send, CLASS.indication, txid, [
        attr(ATTR.xorPeerAddress, xorAddress(RELAY_ADDRESS, pb, txid)),
        attr(ATTR.data, text),
      ]);
    };
    // One message, a few bytes at a time.
    const one = to("in pieces");
    for (let i = 0; i < one.length; i += 7) {
      a.raw(one.subarray(i, i + 7));
      await Bun.sleep(5);
    }
    expect(await b.heard()).toEqual({ text: "in pieces", from: pa });
    // Three in one write, the last one cut in the middle and finished later.
    const three = Buffer.concat([to("first"), to("second"), to("third")]);
    a.raw(three.subarray(0, three.length - 9));
    expect(await b.heard()).toEqual({ text: "first", from: pa });
    expect(await b.heard()).toEqual({ text: "second", from: pa });
    expect(await b.heard()).toBeNull();
    a.raw(three.subarray(three.length - 9));
    expect(await b.heard()).toEqual({ text: "third", from: pa });
  });

  test("a connection that says something else is closed at once, and its side has no place left; so is one that leaves", async () => {
    const closes = async (s: Side) => {
      for (let i = 0; i < 100 && !s.closed; i++) await Bun.sleep(10);
      return s.closed;
    };
    // A web request, sent to the wrong port: it starts like data on a channel nobody bound.
    const a = keep(await Side.openTcp(tcp));
    await a.join(relay.grant("view-c"));
    expect(relay.sides).toBe(1);
    a.raw(Buffer.from("GET / HTTP/1.1\r\n\r\n"));
    expect(await closes(a)).toBe(true);
    expect(relay.sides).toBe(0);
    for (const junk of [
      // The same from a connection without a place.
      Buffer.from("GET / HTTP/1.1\r\n\r\n"),
      // Neither kind of message starts with these bits.
      Buffer.from([0x80, 0, 0, 4, 1, 2, 3, 4]),
      // The shape of a request, without the protocol's mark: its length is not believed.
      Buffer.from([0, 1, 0xff, 0xfc, 1, 2, 3, 4]),
      // Data on a channel, from a connection whose side has bound none.
      Buffer.from([0x40, 0x01, 0xff, 0xff]),
    ]) {
      const b = keep(await Side.openTcp(tcp));
      b.raw(junk);
      expect(await closes(b)).toBe(true);
    }

    const c = keep(await Side.openTcp(tcp));
    await c.join(relay.grant("view-c"));
    expect(relay.sides).toBe(1);
    c.close();
    for (let i = 0; i < 100 && relay.sides > 0; i++) await Bun.sleep(10);
    expect(relay.sides).toBe(0);
    // And the relay goes on.
    const d = keep(await Side.openTcp(tcp));
    expect((await d.ask(METHOD.binding, [], false))?.cls).toBe(CLASS.success);
    expect(logged).toEqual([]);
  });

  test("a connection that asks for no place is not kept; one with a place is", async () => {
    await start(300);
    const idle = keep(await Side.openTcp(tcp));
    const placed = keep(await Side.openTcp(tcp));
    await placed.join(relay.grant("view-k"));
    // It asks for its place again and again, as a side that is still there does.
    for (let i = 0; i < 6; i++) {
      await Bun.sleep(150);
      expect((await placed.ask(METHOD.refresh, [uint32(ATTR.lifetime, 600)]))?.cls).toBe(CLASS.success);
    }
    expect(idle.closed).toBe(true);
    expect(placed.closed).toBe(false);
  });

  test("there is room for so many connections, and no more", async () => {
    relay.stop();
    relay = new Relay({ maxTcp: 2 });
    tcp = relay.listenTcp(0, HOST);
    const [a, b, c] = [keep(await Side.openTcp(tcp)), keep(await Side.openTcp(tcp)), keep(await Side.openTcp(tcp))];
    for (let i = 0; i < 100 && !c.closed; i++) await Bun.sleep(10);
    expect([a.closed, b.closed, c.closed]).toEqual([false, false, true]);
    expect((await a.ask(METHOD.binding, [], false))?.cls).toBe(CLASS.success);
    // One leaves: there is room again.
    b.close();
    await Bun.sleep(100);
    const d = keep(await Side.openTcp(tcp));
    expect((await d.ask(METHOD.binding, [], false))?.cls).toBe(CLASS.success);
  });

  test("a side that reads too slowly misses messages, and never gets half of one", async () => {
    const slow = keep(await Side.openTcp(tcp));
    const fast = keep(await Side.open(udp));
    const [ps, pf] = [await slow.join(relay.grant("view-w")), await fast.join(relay.grant("view-w"))];
    await slow.listenTo(pf);
    // It stops reading while the other side sends 16 MB at it, in messages of a size that
    // does not fit evenly into what a connection can hold: the last one is cut when it is full.
    slow.tcp!.pause();
    const text = (n: number) => `${String(n).padStart(6, "0")}:${"x".repeat(8001)}`;
    const count = 2000;
    for (let n = 0; n < count; n++) {
      fast.say(text(n), ps);
      if (n % 50 === 49) await Bun.sleep(1);
    }
    await Bun.sleep(200);
    slow.tcp!.resume();
    await Bun.sleep(600);
    // What came is whole messages, in the order they were sent, with some missing.
    const got = slow.got.map((buf) => parseStun(buf)?.attrs.get(ATTR.data)?.toString() ?? "broken");
    expect(got.length).toBeGreaterThan(20);
    expect(got.length).toBeLessThan(count);
    expect(got.every((t) => /^\d{6}:x{8001}$/.test(t))).toBe(true);
    const numbers = got.map((t) => Number(t.slice(0, 6)));
    expect(numbers).toEqual([...numbers].sort((x, y) => x - y));
    // And it still hears what comes afterwards.
    slow.got.length = 0;
    fast.say("after", ps);
    expect(await slow.heard()).toEqual({ text: "after", from: pf });
    expect(logged).toEqual([]);
  }, 20_000);
});

describe("the relay on a server with more than one address", () => {
  const mine = Object.values(networkInterfaces())
    .flat()
    .filter((i) => i && i.family === "IPv4" && !i.internal)
    .map((i) => i!.address);

  /** Asks "at which address do you see me?" from a socket of `own`, at `asked`, and says where the answer came from. */
  async function answeredFrom(port: number, asked: string, own: string): Promise<string | null> {
    const from: string[] = [];
    const socket = await Bun.udpSocket({
      port: 0,
      hostname: own,
      socket: { data: (_s, _buf, _port, address) => void from.push(address), error: () => {} },
    });
    socket.send(buildStun(METHOD.binding, CLASS.request, randomBytes(12), []), port, asked);
    for (let i = 0; i < 50 && from.length === 0; i++) await sleep(10);
    socket.close();
    return from[0] ?? null;
  }

  // A program with a socket for each of its addresses (some WebRTC libraries are)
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
    // Over TCP too, on a port of its own.
    expect(app.relay?.tcpPort).toBeGreaterThan(0);
    const b = await Side.openTcp(app.relay!.tcpPort);
    expect((await b.ask(METHOD.binding, [], false))?.cls).toBe(CLASS.success);
    b.close();
  });

  test("can be turned off, and a port that is taken does not stop the server", async () => {
    const off = await startApp({ ...config, relayPort: "off", relayTcpPort: "off" });
    apps.push(off);
    expect(off.relay).toBeNull();
    expect(off.relayError).toBeNull();
    expect(off.relayTcpError).toBeNull();

    // Each of the two by itself.
    const onlyTcp = await startApp({ ...config, relayPort: "off" });
    apps.push(onlyTcp);
    expect([onlyTcp.relay?.port, (onlyTcp.relay?.tcpPort ?? 0) > 0]).toEqual([0, true]);
    const onlyUdp = await startApp({ ...config, relayTcpPort: "off" });
    apps.push(onlyUdp);
    expect([(onlyUdp.relay?.port ?? 0) > 0, onlyUdp.relay?.tcpPort]).toEqual([true, 0]);

    const taken = await Bun.udpSocket({ port: 0, hostname: HOST });
    const takenTcp = Bun.listen({ hostname: HOST, port: 0, socket: { data() {} } });
    const app = await startApp({ ...config, relayPort: taken.port, relayTcpPort: takenTcp.port });
    apps.push(app);
    expect(app.relay).toBeNull();
    expect(app.relayError).toBeTruthy();
    expect(app.relayTcpError).toBeTruthy();
    expect((await fetch(`${app.url}/healthz`)).status).toBe(200);
    // One port taken leaves the other.
    const half = await startApp({ ...config, relayTcpPort: takenTcp.port });
    apps.push(half);
    expect((half.relay?.port ?? 0) > 0).toBe(true);
    expect(half.relay?.tcpPort).toBe(0);
    expect(half.relayTcpError).toBeTruthy();
    taken.close();
    takenTcp.stop(true);
  });
});

describe("two Chrome pages with every direct way forbidden", () => {
  const chrome = detectBrowser(null, realEnv());
  let relay: Relay;
  let browser: Browser;

  beforeAll(async () => {
    relay = new Relay();
    await relay.start(0, HOST);
    relay.listenTcp(0, HOST);
    // Loopback addresses are left out of WebRTC unless asked for: a test machine may have no other.
    if (chrome)
      browser = await chromium.launch({ executablePath: chrome.executable, headless: true, args: ["--allow-loopback-in-peer-connection"] });
  });
  afterAll(async () => {
    await browser?.close();
    relay.stop();
  }, 15_000);

  // Over UDP, and over TCP alone (a network that lets no UDP through), with the browser's own way of speaking to a relay.
  test.skipIf(!chrome).each([
    ["over UDP", () => `turn:${HOST}:${relay.port}?transport=udp`],
    ["over TCP", () => `turn:${HOST}:${relay.tcpPort}?transport=tcp`],
  ] as const)(
    "connect through the relay and talk both ways, %s",
    async (how, url) => {
      const before = { sides: relay.sides, packets: relay.packets };
      const ice = () => {
        const g = relay.grant(`view-chrome ${how}`);
        return {
          iceServers: [{ urls: url(), username: g.username, credential: g.credential }],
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
      expect(relay.sides - before.sides).toBe(2);
      expect(relay.packets - before.packets).toBeGreaterThan(10);
      // The way each page reached the relay is the one it was given.
      const reached = await a.evaluate(async () => {
        const all = [...(await (window as any).pc.getStats()).values()];
        const pair = all.find((r: any) => r.type === "candidate-pair" && r.nominated && r.state === "succeeded");
        return all.find((r: any) => r.id === pair.localCandidateId)?.relayProtocol;
      });
      expect(reached).toBe(how === "over TCP" ? "tcp" : "udp");
      await a.close();
      await b.close();
    },
    40_000,
  );

  test("someone who asks and is gone before the answer does not end the server", async () => {
    // The answer is refused, and Linux tells the relay's socket so. Nothing listened for that:
    // anyone who could reach the port could end the server with one message. Run as the server runs.
    const run = Bun.spawn([process.execPath, `${import.meta.dir}/fixtures/udp-refused.ts`, "relay"], { stdout: "pipe", stderr: "pipe" });
    const [out, code] = await Promise.all([new Response(run.stdout).text(), run.exited]);
    expect(out).toContain("still running");
    expect(code).toBe(0);
  }, 20_000);
});
