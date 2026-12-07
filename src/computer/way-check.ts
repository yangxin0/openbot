// Is there a direct way between this computer and one of its owner's devices? (The canvas's
// "Live view as video" board, "How a view starts".)
//
// The owner's app asks when it starts and when its network changes, so that a view opened
// later knows which way to take: direct, or through the server's relay. Finding out needs no
// video and nothing but this agent. The app makes the beginning of a connection as a browser
// does for any direct connection (its offer says every address it has); this computer answers
// with every address of its own, also the one the server sees it at, and for a few seconds
// both sides send each other the short signed messages by which two sides look for a way
// (RFC 8445). If one of the app's gets an answer, the app has its direct way. Nothing else is
// ever said on these sockets: no connection is completed, and they close when the check is over.
//
// Both sides send, not only the app: a router lets an answer in only from where its own side
// has sent to (learned from OpenUU, which tells each side the other's addresses and has both
// try at once).

import { randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { networkInterfaces } from "node:os";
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
} from "../shared/stun.ts";

/** How long a check answers and sends. */
const LIFE_MS = 8000;
/** How long, and how often, this side sends of its own. */
const SEND_MS = 4000;
const EVERY_MS = 200;
/** How long it waits to hear at which address the server sees it. */
const SEEN_MS = 600;
const MAX_CHECKS = 8;
const MAX_THEIRS = 12;
const MAX_OFFER = 20_000;

type Udp = Bun.udp.Socket<"buffer">;

export interface WayOptions {
  /** Also this computer's loopback address (tests on a machine without a network). */
  loopback?: boolean;
  lifeMs?: number;
  /** This computer's addresses (tests). */
  addresses?: () => string[];
  log?: (line: string) => void;
}

interface Check {
  sockets: Udp[];
  timers: ReturnType<typeof setTimeout>[];
}

interface Theirs {
  address: string;
  port: number;
}

/** This computer's addresses that another device could reach. */
function ownAddresses(loopback: boolean): string[] {
  const all = Object.values(networkInterfaces())
    .flat()
    .filter((i): i is NonNullable<typeof i> => !!i)
    // An IPv6 address that only works on one link needs that link named, which the other side cannot do.
    .filter((i) => (loopback || !i.internal) && !(i.family === "IPv6" && i.address.toLowerCase().startsWith("fe80")))
    .map((i) => i.address);
  return [...new Set(all)];
}

const family = (address: string) => (isIP(address) === 6 ? 6 : 4);
/** One datagram, if it can be sent at all (a socket on the loopback address cannot send to any other, and says so by failing). */
function sendTo(socket: Udp, msg: Buffer, port: number, address: string) {
  try {
    socket.send(msg, port, address);
  } catch {
    // Not every address can be reached from every socket: the others are tried all the same.
  }
}
/** The letters such a name and password are made of. */
const word = (length: number) => randomBytes(length).toString("base64").replace(/[+/=]/g, "x").slice(0, length);

/** What a browser's offer says of its side: its name and password for this, and the addresses it can be tried at. */
export function readOffer(
  sdp: string,
): { ufrag: string; pwd: string; mid: string; media: string; candidates: { address: string; port: number }[] } | null {
  if (typeof sdp !== "string" || sdp.length > MAX_OFFER) return null;
  const line = (start: string) =>
    sdp
      .split(/\r?\n/)
      .find((l) => l.startsWith(start))
      ?.slice(start.length)
      .trim();
  const [ufrag, pwd, media] = [line("a=ice-ufrag:"), line("a=ice-pwd:"), line("m=application ")];
  if (!ufrag || !pwd || !media || !/^[A-Za-z0-9+/]{4,256}$/.test(ufrag) || !/^[A-Za-z0-9+/]{22,256}$/.test(pwd)) return null;
  const candidates = sdp
    .split(/\r?\n/)
    .flatMap((l) => {
      // a=candidate:<foundation> <component> <transport> <priority> <address> <port> typ <type> ...
      const m = /^a=candidate:\S+ 1 udp \d+ (\S+) (\d+) typ (host|srflx|prflx)\b/i.exec(l);
      const port = Number(m?.[2]);
      return m?.[1] && port > 0 && port < 65536 ? [{ address: m[1], port }] : [];
    })
    .slice(0, MAX_THEIRS);
  return { ufrag, pwd, mid: line("a=mid:") ?? "0", media, candidates };
}

export class WayChecks {
  private checks = new Map<string, Check>();
  private log: (line: string) => void;

  constructor(private opts: WayOptions = {}) {
    this.log = opts.log ?? (() => {});
  }

  /** How many checks run now (tests). */
  get running(): number {
    return this.checks.size;
  }

  /**
   * Answers an app's offer for a check: what the app sets as the other side's description, with
   * every address this computer can be tried at. From then on, for a few seconds, this computer
   * answers the app's messages on those addresses and sends its own. `seenBy`: where to ask
   * "at which address do you see me?" (the server's relay).
   */
  async answer(id: string, offer: string, seenBy: { host: string; port: number } | null): Promise<string> {
    const theirs = readOffer(offer);
    if (!theirs) throw new Error("The app asked in a way this computer does not understand.");
    if (this.checks.size >= MAX_CHECKS) throw new Error("This computer is checking too many ways at once.");
    this.end(id);
    const check: Check = { sockets: [], timers: [] };
    this.checks.set(id, check);
    try {
      const ufrag = word(8);
      const pwd = word(24);
      const key = Buffer.from(pwd);
      const theirKey = Buffer.from(theirs.pwd);
      /** The address the server sees each socket at, as it answers. */
      const seen = new Map<Udp, { address: string; port: number }>();
      const asked = new Map<string, Udp>();

      const heard = (socket: Udp, buf: Buffer, port: number, address: string) => {
        const msg = parseStun(buf);
        if (!msg || msg.method !== METHOD.binding) return;
        if (msg.cls === CLASS.success) {
          // The server's answer to "where do you see me?" (the app's answers to this side's own messages need nothing done).
          const from = asked.get(msg.txid.toString("hex"));
          const at = from === socket ? readXorAddress(msg.attrs.get(ATTR.xorMappedAddress), msg.txid) : null;
          if (at) seen.set(socket, at);
          return;
        }
        // Only the app this check is with is answered: its message names this side and is signed with this side's password.
        if (msg.cls !== CLASS.request || !checkedWhole(buf)) return;
        if (!msg.attrs.get(ATTR.username)?.toString().startsWith(`${ufrag}:`) || !signedBy(buf, msg, key)) return;
        const at = attr(ATTR.xorMappedAddress, xorAddress(address, port, msg.txid));
        sendTo(socket, buildStun(METHOD.binding, CLASS.success, msg.txid, [at], key, true), port, address);
      };

      const own = (this.opts.addresses ?? (() => ownAddresses(this.opts.loopback === true)))();
      for (const address of own) {
        try {
          const socket: Udp = await Bun.udpSocket({
            hostname: address,
            port: 0,
            socket: {
              data: (s, buf, port, from) => {
                try {
                  heard(s, Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength), port, from);
                } catch (err) {
                  // A datagram from anywhere must never end the agent.
                  this.log(`way check: ${err instanceof Error ? err.message : String(err)}`);
                }
              },
              // Linux tells a socket when something it sent was refused (nobody listens at an
              // address the app named). That is an answer like any other "no way here", and
              // with nobody listening for it, it ended the whole agent (seen on a real server).
              error: () => {},
            },
          });
          check.sockets.push(socket);
        } catch {
          // An address that cannot be listened on is not offered.
        }
      }
      if (check.sockets.length === 0) throw new Error("This computer has no address to be reached at.");

      // Where the server sees this computer: asked from every socket, and waited for a moment.
      const server = seenBy ? await resolve(seenBy.host) : null;
      if (seenBy && server) {
        for (const socket of check.sockets) {
          if (family(socket.hostname) !== family(server)) continue;
          const txid = randomBytes(12);
          asked.set(txid.toString("hex"), socket);
          sendTo(socket, buildStun(METHOD.binding, CLASS.request, txid, []), seenBy.port, server);
        }
        const until = Date.now() + SEEN_MS;
        while (seen.size < asked.size && Date.now() < until) await Bun.sleep(20);
      }
      if (this.checks.get(id) !== check) throw new Error("The check was ended.");

      // This side sends too, to every address the app said (and to those behind its hidden names, where the system knows them).
      const targets: Theirs[] = [];
      await Promise.all(
        theirs.candidates.map(async (c) => {
          const address = isIP(c.address) ? c.address : await resolve(c.address, 400);
          if (address) targets.push({ address, port: c.port });
        }),
      );
      const tiebreaker = randomBytes(8);
      const send = () => {
        for (const socket of check.sockets) {
          for (const to of targets) {
            if (family(socket.hostname) !== family(to.address)) continue;
            const attrs = [
              attr(ATTR.username, `${theirs.ufrag}:${ufrag}`),
              uint32(ATTR.priority, 0x6e0001ff),
              attr(ATTR.iceControlled, tiebreaker),
            ];
            sendTo(socket, buildStun(METHOD.binding, CLASS.request, randomBytes(12), attrs, theirKey, true), to.port, to.address);
          }
        }
      };
      for (let at = 0; at < SEND_MS; at += EVERY_MS) check.timers.push(setTimeout(send, at));
      check.timers.push(setTimeout(() => this.end(id), this.opts.lifeMs ?? LIFE_MS));
      for (const t of check.timers) t.unref?.();

      const lines: string[] = [];
      check.sockets.forEach((socket, i) => {
        const v6 = family(socket.hostname) === 6;
        // Its own address, tried first; then the one the server sees it at, if that is another.
        lines.push(`a=candidate:${i + 1} 1 udp ${(126 << 24) + ((65535 - i) << 8) + 255} ${socket.hostname} ${socket.port} typ host`);
        const at = seen.get(socket);
        if (at && !(at.address === socket.hostname && at.port === socket.port) && !v6)
          lines.push(
            `a=candidate:${100 + i} 1 udp ${(100 << 24) + ((65535 - i) << 8) + 255} ${at.address} ${at.port} typ srflx raddr ${socket.hostname} rport ${socket.port}`,
          );
      });
      return [
        "v=0",
        `o=- ${Date.now()} 2 IN IP4 127.0.0.1`,
        "s=-",
        "t=0 0",
        `a=group:BUNDLE ${theirs.mid}`,
        `m=application ${theirs.media}`,
        "c=IN IP4 0.0.0.0",
        ...lines,
        "a=end-of-candidates",
        `a=ice-ufrag:${ufrag}`,
        `a=ice-pwd:${pwd}`,
        // No connection is ever completed: the app only watches whether its messages are answered.
        `a=fingerprint:sha-256 ${[...randomBytes(32)].map((b) => b.toString(16).padStart(2, "0").toUpperCase()).join(":")}`,
        "a=setup:passive",
        `a=mid:${theirs.mid}`,
        "a=sctp-port:5000",
        "",
      ].join("\r\n");
    } catch (err) {
      if (this.checks.get(id) === check) this.end(id);
      else close(check);
      throw err;
    }
  }

  /** A check is over: its sockets close and nothing more is answered or sent. */
  end(id: string) {
    const check = this.checks.get(id);
    if (!check) return;
    this.checks.delete(id);
    close(check);
  }

  stopAll() {
    for (const id of [...this.checks.keys()]) this.end(id);
  }
}

function close(check: Check) {
  for (const t of check.timers) clearTimeout(t);
  for (const s of check.sockets) s.close();
  check.timers.length = 0;
  check.sockets.length = 0;
}

/** A name's address, as this system knows it; itself when it is one already; null when it is not known in time. */
async function resolve(host: string, ms = 2000): Promise<string | null> {
  if (isIP(host)) return host;
  const name = host.replace(/^\[|\]$/g, "");
  if (isIP(name)) return name;
  return Promise.race([
    lookup(name).then(
      (r) => r.address,
      () => null,
    ),
    Bun.sleep(ms).then(() => null),
  ]);
}
