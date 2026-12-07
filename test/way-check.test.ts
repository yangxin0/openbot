// Is there a direct way between a device and a computer? The computer's end of the check
// (src/computer/way-check.ts): what it answers, whom it answers, what it sends of its own, and
// that a real browser finds its way to it. The messages are those by which any two sides look
// for a way to each other (RFC 8445), so the first test holds the code against the
// standard's own sample.

import { afterEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { chromium } from "playwright-core";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { readOffer, WayChecks } from "../src/computer/way-check.ts";
import {
  ATTR,
  attr,
  buildStun,
  CLASS,
  checkedWhole,
  METHOD,
  parseStun,
  readXorAddress,
  signedBy,
  uint32,
  xorAddress,
} from "../src/shared/stun.ts";

const chrome = detectBrowser(null, realEnv());
const HOST = "127.0.0.1";
type Udp = Bun.udp.Socket<"buffer">;

/** A device's side of a check, byte for byte: a socket, and the offer that names it. */
async function device() {
  const got: { buf: Buffer; port: number }[] = [];
  const socket: Udp = await Bun.udpSocket({
    hostname: HOST,
    port: 0,
    // (A refusal is told to a socket on Linux: to a device it is "no way here", as to a browser.)
    socket: { data: (_s, buf, port) => void got.push({ buf: Buffer.from(buf), port }), error: () => {} },
  });
  const [ufrag, pwd] = ["dEv1", "devicePassword0123456789"];
  const offer = (candidates = [`a=candidate:1 1 udp 2122260223 ${HOST} ${socket.port} typ host`]) =>
    [
      "v=0",
      "o=- 1 2 IN IP4 127.0.0.1",
      "s=-",
      "t=0 0",
      "a=group:BUNDLE 0",
      "m=application 9 UDP/DTLS/SCTP webrtc-datachannel",
      "c=IN IP4 0.0.0.0",
      ...candidates,
      `a=ice-ufrag:${ufrag}`,
      `a=ice-pwd:${pwd}`,
      "a=fingerprint:sha-256 00:11",
      "a=setup:actpass",
      "a=mid:0",
      "a=sctp-port:5000",
      "",
    ].join("\r\n");
  /** A try of this device's at one of the computer's addresses: the answer, or null when none comes. */
  const tries = async (port: number, name: string, password: string, method: number = METHOD.binding) => {
    const txid = randomBytes(12);
    got.length = 0;
    socket.send(
      buildStun(method, CLASS.request, txid, [attr(ATTR.username, name), uint32(ATTR.priority, 1)], Buffer.from(password), true),
      port,
      HOST,
    );
    for (let i = 0; i < 30; i++) {
      const answer = got.find((g) => parseStun(g.buf)?.txid.equals(txid) && parseStun(g.buf)?.cls === CLASS.success);
      if (answer) return answer.buf;
      await Bun.sleep(10);
    }
    return null;
  };
  return { socket, got, ufrag, pwd, offer, tries };
}

/** What a computer's answer says: its name and password for the check, and where it can be tried. */
const said = (sdp: string) => ({
  ufrag: /a=ice-ufrag:(\S+)/.exec(sdp)?.[1] ?? "",
  pwd: /a=ice-pwd:(\S+)/.exec(sdp)?.[1] ?? "",
  at: [...sdp.matchAll(/^a=candidate:\S+ 1 udp \d+ (\S+) (\d+) typ (\w+)/gm)].map((m) => ({
    address: m[1] as string,
    port: Number(m[2]),
    type: m[3] as string,
  })),
});

describe("the messages two sides look for a way with", () => {
  test("the standard's own sample is read, and its signature and check sum hold", () => {
    // RFC 5769, 2.1: a request signed with the password "VOkJxbRl1RmTxUk/WvJxBt".
    const sample = Buffer.from(
      `000100582112a442b7e7a701bc34d686fa87dfae802200105354554e207465737420636c69656e74002400046e0001ff80290008932ff9b151263b36000600096576746a3a68367659202020000800149aeaa70cbfd8cb56781ef2b5b2d3f249c1b571a280280004e57a3bcf`,
      "hex",
    );
    const msg = parseStun(sample);
    expect(msg?.method).toBe(METHOD.binding);
    expect(msg?.attrs.get(ATTR.username)?.toString()).toBe("evtj:h6vY");
    expect(signedBy(sample, msg as NonNullable<typeof msg>, Buffer.from("VOkJxbRl1RmTxUk/WvJxBt"))).toBe(true);
    expect(signedBy(sample, msg as NonNullable<typeof msg>, Buffer.from("VOkJxbRl1RmTxUk/WvJxBu"))).toBe(false);
    expect(checkedWhole(sample)).toBe(true);
    // One bit changed anywhere: the check sum says so.
    for (const at of [1, 9, 30, sample.length - 9, sample.length - 1]) {
      const bent = Buffer.from(sample);
      bent[at] = (bent[at] as number) ^ 1;
      expect(checkedWhole(bent)).toBe(false);
    }
    // And a message made here holds the same way.
    const own = buildStun(METHOD.binding, CLASS.success, randomBytes(12), [attr(ATTR.username, "a:b")], Buffer.from("pw"), true);
    expect(checkedWhole(own)).toBe(true);
    expect(signedBy(own, parseStun(own) as NonNullable<ReturnType<typeof parseStun>>, Buffer.from("pw"))).toBe(true);
    expect(checkedWhole(buildStun(METHOD.binding, CLASS.success, randomBytes(12), [], Buffer.from("pw")))).toBe(false);
  });

  test("an offer is read for the device's name, password and addresses, and anything else is no offer", async () => {
    const d = await device();
    const offer = d.offer([
      `a=candidate:1 1 udp 2122260223 ${HOST} 5000 typ host`,
      "a=candidate:2 1 udp 2122194687 3b2f0c1e-1111-2222-3333-444455556666.local 5001 typ host",
      "a=candidate:3 1 udp 1686052607 203.0.113.9 5002 typ srflx raddr 0.0.0.0 rport 0",
      // Not tried: over TCP, another component, through a relay, a port that is none.
      "a=candidate:4 1 tcp 1518280447 10.0.0.1 9 typ host tcptype active",
      "a=candidate:5 2 udp 2122260222 10.0.0.2 5003 typ host",
      "a=candidate:6 1 udp 41885695 192.0.2.1 50000 typ relay raddr 0.0.0.0 rport 0",
      "a=candidate:7 1 udp 2122260223 10.0.0.3 70000 typ host",
    ]);
    expect(readOffer(offer)).toEqual({
      ufrag: d.ufrag,
      pwd: d.pwd,
      mid: "0",
      media: "9 UDP/DTLS/SCTP webrtc-datachannel",
      candidates: [
        { address: HOST, port: 5000 },
        { address: "3b2f0c1e-1111-2222-3333-444455556666.local", port: 5001 },
        { address: "203.0.113.9", port: 5002 },
      ],
    });
    // No more addresses than a device has.
    const many = d.offer(Array.from({ length: 40 }, (_x, i) => `a=candidate:${i} 1 udp 1 10.0.0.${i} 5000 typ host`));
    expect(readOffer(many)?.candidates).toHaveLength(12);
    for (const none of [
      "",
      "hello",
      offer.replace(/a=ice-pwd:.*/, "a=ice-pwd:short"),
      offer.replace(/a=ice-ufrag:.*/, "a=ice-ufrag:bad name!"),
      offer.replace("m=application", "m=video"),
      "x".repeat(30_000),
    ])
      expect(readOffer(none)).toBeNull();
    d.socket.close();
  });
});

describe("a computer's end of a check", () => {
  const all: WayChecks[] = [];
  const checks = (opts: ConstructorParameters<typeof WayChecks>[0] = {}) => {
    const w = new WayChecks({ addresses: () => [HOST], ...opts });
    all.push(w);
    return w;
  };
  afterEach(() => {
    for (const w of all.splice(0)) w.stopAll();
  });

  test("it says where it can be tried, answers the device it was asked by and nobody else, and sends of its own", async () => {
    const d = await device();
    const ways = checks();
    const answer = await ways.answer("c1", d.offer(), null);
    const c = said(answer);
    expect(c.at).toEqual([{ address: HOST, port: expect.any(Number), type: "host" }]);
    expect(c.ufrag).toMatch(/^[A-Za-z0-9]{8}$/);
    expect(c.pwd).toMatch(/^[A-Za-z0-9]{24}$/);
    // What a browser needs to take it as the other side's description.
    for (const line of ["m=application 9 UDP/DTLS/SCTP webrtc-datachannel", "a=mid:0", "a=setup:passive", "a=group:BUNDLE 0"])
      expect(answer).toContain(line);
    expect(answer).toMatch(/a=fingerprint:sha-256 ([0-9A-F]{2}:){31}[0-9A-F]{2}\r\n/);
    const port = c.at[0]?.port as number;

    // The device's try, named and signed as it must be: answered, with the address the device was seen at.
    const ok = await d.tries(port, `${c.ufrag}:${d.ufrag}`, c.pwd);
    expect(ok).not.toBeNull();
    const msg = parseStun(ok as Buffer) as NonNullable<ReturnType<typeof parseStun>>;
    expect(readXorAddress(msg.attrs.get(ATTR.xorMappedAddress), msg.txid)).toEqual({ address: HOST, port: d.socket.port });
    expect(signedBy(ok as Buffer, msg, Buffer.from(c.pwd))).toBe(true);
    expect(checkedWhole(ok as Buffer)).toBe(true);
    // Anything else gets no answer: another password, another name, another kind of request, no check sum.
    expect(await d.tries(port, `${c.ufrag}:${d.ufrag}`, "x".repeat(24))).toBeNull();
    expect(await d.tries(port, `someone:${d.ufrag}`, c.pwd)).toBeNull();
    expect(await d.tries(port, `${c.ufrag}:${d.ufrag}`, c.pwd, METHOD.allocate)).toBeNull();
    const txid = randomBytes(12);
    d.got.length = 0;
    d.socket.send(
      buildStun(METHOD.binding, CLASS.request, txid, [attr(ATTR.username, `${c.ufrag}:${d.ufrag}`)], Buffer.from(c.pwd)),
      port,
      HOST,
    );
    d.socket.send(Buffer.from("not a message at all"), port, HOST);
    await Bun.sleep(150);
    expect(d.got.some((g) => parseStun(g.buf)?.txid.equals(txid))).toBe(false);

    // It sends too (a router lets an answer in only from where its own side has sent to):
    // to the address the device said, named and signed so that the device takes it.
    const own = await (async () => {
      for (let i = 0; i < 60; i++) {
        const hit = d.got.find((g) => parseStun(g.buf)?.cls === CLASS.request);
        if (hit) return hit;
        await Bun.sleep(10);
      }
      return null;
    })();
    expect(own?.port).toBe(port);
    const req = parseStun(own?.buf as Buffer) as NonNullable<ReturnType<typeof parseStun>>;
    expect(req.method).toBe(METHOD.binding);
    expect(req.attrs.get(ATTR.username)?.toString()).toBe(`${d.ufrag}:${c.ufrag}`);
    expect(signedBy(own?.buf as Buffer, req, Buffer.from(d.pwd))).toBe(true);
    expect(checkedWhole(own?.buf as Buffer)).toBe(true);
    expect(req.attrs.has(ATTR.iceControlled)).toBe(true);
    d.socket.close();
  });

  test("it is over after a few seconds, or when it is ended: nothing answers there any more", async () => {
    const d = await device();
    const ways = checks({ lifeMs: 300 });
    const first = said(await ways.answer("c1", d.offer(), null));
    expect(await d.tries(first.at[0]?.port as number, `${first.ufrag}:${d.ufrag}`, first.pwd)).not.toBeNull();
    expect(ways.running).toBe(1);
    await Bun.sleep(450);
    expect(ways.running).toBe(0);
    expect(await d.tries(first.at[0]?.port as number, `${first.ufrag}:${d.ufrag}`, first.pwd)).toBeNull();

    const second = said(await ways.answer("c2", d.offer(), null));
    ways.end("c2");
    expect(await d.tries(second.at[0]?.port as number, `${second.ufrag}:${d.ufrag}`, second.pwd)).toBeNull();
    // Asked again under the same name: the earlier one ends, with its own name and password.
    const third = said(await ways.answer("c3", d.offer(), null));
    const again = said(await ways.answer("c3", d.offer(), null));
    expect(ways.running).toBe(1);
    expect(again.pwd).not.toBe(third.pwd);
    expect(await d.tries(third.at[0]?.port as number, `${third.ufrag}:${d.ufrag}`, third.pwd)).toBeNull();
    d.socket.close();
  });

  test("what is no offer is refused, and so is a ninth check at once", async () => {
    const d = await device();
    const ways = checks();
    await expect(ways.answer("bad", "hello", null)).rejects.toThrow("does not understand");
    expect(ways.running).toBe(0);
    for (let i = 0; i < 8; i++) await ways.answer(`c${i}`, d.offer(), null);
    await expect(ways.answer("c8", d.offer(), null)).rejects.toThrow("too many");
    ways.end("c0");
    await ways.answer("c8", d.offer(), null);
    // A computer with no address to be reached at says so.
    await expect(checks({ addresses: () => [] }).answer("none", d.offer(), null)).rejects.toThrow("no address");
    d.socket.close();
  });

  test("the address the server sees it at is offered too, when it is another", async () => {
    // A stand-in for the server's relay: it tells whoever asks that it sees them at an address far away.
    const seen: number[] = [];
    const server: Udp = await Bun.udpSocket({
      hostname: HOST,
      port: 0,
      socket: {
        data: (s, buf, port, address) => {
          const msg = parseStun(Buffer.from(buf));
          if (!msg) return;
          seen.push(port);
          s.send(
            buildStun(METHOD.binding, CLASS.success, msg.txid, [
              attr(ATTR.xorMappedAddress, xorAddress("203.0.113.5", 40_000 + seen.length, msg.txid)),
            ]),
            port,
            address,
          );
        },
        error: () => {},
      },
    });
    const d = await device();
    const c = said(await checks().answer("c1", d.offer(), { host: HOST, port: server.port }));
    expect(c.at).toEqual([
      { address: HOST, port: seen[0] as number, type: "host" },
      { address: "203.0.113.5", port: 40_001, type: "srflx" },
    ]);
    // A server that does not answer is not waited for long, and the computer's own addresses are offered all the same.
    server.close();
    const started = performance.now();
    const alone = said(await checks().answer("c2", d.offer(), { host: HOST, port: server.port }));
    expect(performance.now() - started).toBeLessThan(1500);
    expect(alone.at.map((a) => a.type)).toEqual(["host"]);
    d.socket.close();
  });

  test.skipIf(!chrome)(
    "a real browser finds its direct way to it",
    async () => {
      // Loopback addresses are left out of WebRTC unless asked for, and a test machine may have no other.
      const browser = await chromium.launch({
        executablePath: chrome?.executable,
        headless: true,
        args: ["--allow-loopback-in-peer-connection"],
      });
      try {
        const page = await browser.newPage();
        const offer = await page.evaluate(async () => {
          const pc = new RTCPeerConnection();
          (window as unknown as { pc: RTCPeerConnection }).pc = pc;
          pc.createDataChannel("way");
          await pc.setLocalDescription(await pc.createOffer());
          for (let i = 0; i < 75 && pc.iceGatheringState !== "complete"; i++) await new Promise((r) => setTimeout(r, 20));
          return pc.localDescription?.sdp ?? "";
        });
        const answer = await checks({ addresses: undefined, loopback: true }).answer("chrome", offer, null);
        await page.evaluate(
          (sdp) => (window as unknown as { pc: RTCPeerConnection }).pc.setRemoteDescription({ type: "answer", sdp }),
          answer,
        );
        await page.waitForFunction(
          () => ["connected", "completed"].includes((window as unknown as { pc: RTCPeerConnection }).pc.iceConnectionState),
          null,
          { timeout: 8000 },
        );
      } finally {
        await browser.close();
      }
    },
    30_000,
  );

  test("an address that refuses does not end the agent", async () => {
    // Linux tells a socket when something it sent was refused. Nothing listened for that, so the
    // first app that named an address where nobody listens ended the whole agent (seen on a real
    // server; a Mac says nothing, which is why no test here had met it). Run as the agent runs.
    const run = Bun.spawn([process.execPath, `${import.meta.dir}/fixtures/udp-refused.ts`, "way"], { stdout: "pipe", stderr: "pipe" });
    const [out, code] = await Promise.all([new Response(run.stdout).text(), run.exited]);
    expect(out).toContain("still running");
    expect(code).toBe(0);
  }, 20_000);
});
