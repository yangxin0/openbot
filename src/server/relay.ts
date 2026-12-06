// The relay: how a live view's video, mouse and keyboard get from one side to the other when
// the owner's device and the computer find no direct way (the canvas's "Live view as video"
// board). Both sides only dial out, to this one UDP port; the relay hands what one side sends
// to the other, and cannot read it (WebRTC locks it between the two).
//
// It speaks TURN (RFC 8656), which every browser's WebRTC knows, but only between the sides
// of one view. Each side gets an address that exists only in here; data sent to such an
// address goes to the side that owns it, if both belong to the same view and it asked to hear
// from others. Nothing is ever sent to any other address, so the relay cannot be used to reach
// anything. It also answers "at which address do you see me?" (a STUN binding request), which
// is how two sides on different networks learn the addresses to try for a direct way.

import { randomBytes } from "node:crypto";
import { networkInterfaces } from "node:os";
import {
  ATTR,
  attr,
  buildStun,
  CHANNELS,
  CLASS,
  channelData,
  errorCode,
  isChannelData,
  longTermKey,
  METHOD,
  parseStun,
  readXorAddress,
  signedBy,
  uint32,
  xorAddress,
} from "./stun.ts";

export const RELAY_REALM = "openbot";
/** The address every side gets in here (TEST-NET-1, routed nowhere); the port tells them apart. */
export const RELAY_ADDRESS = "192.0.2.1";
const FIRST_PORT = 50_000;
const LAST_PORT = 64_999;
/** How long a side keeps its place without asking again. */
const LIFETIME_MS = 600_000;
/** Reconnecting makes new places before the old ones run out. */
const MAX_PER_VIEW = 8;
const MAX_PLACES = 4096;
/** How often a relay that listens on every address looks for new ones. */
const ADDRESSES_MS = 30_000;

const text = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** The addresses of this machine in one family, its own loopback first. */
function localAddresses(family: "IPv4" | "IPv6"): string[] {
  const all = Object.values(networkInterfaces())
    .flat()
    // An IPv6 address that only works on one link needs that link named, which a peer cannot do.
    .filter((i) => i && i.family === family && !(family === "IPv6" && i.address.toLowerCase().startsWith("fe80")))
    .map((i) => (i as { address: string }).address);
  const loopback = family === "IPv4" ? "127.0.0.1" : "::1";
  return [loopback, ...new Set(all.filter((a) => a !== loopback))];
}

export interface RelayOptions {
  lifetimeMs?: number;
  /** The machine's addresses in a family, and how often to look at them again (tests). */
  addresses?: (family: "IPv4" | "IPv6") => string[];
  lookMs?: number;
  log?: (line: string) => void;
}

interface Grant {
  view: string;
  key: Buffer;
}

/** One side's place in the relay. */
interface Place {
  /** The socket it asked at: what it hears comes from there. */
  socket: UdpSocket;
  from: string;
  address: string;
  port: number;
  /** Its port at RELAY_ADDRESS. */
  relayPort: number;
  view: string;
  key: Buffer;
  /** It asked to hear from others (a permission). */
  listens: boolean;
  /** Channel numbers it bound, by the other side's port in here, and back. */
  channels: Map<number, number>;
  channelOf: Map<number, number>;
  expires: number;
}

type UdpSocket = Bun.udp.Socket<"buffer">;

export class Relay {
  /** The sockets it listens on, by their own address: one, or one for each address of this machine. */
  private sockets = new Map<string, UdpSocket>();
  /** Listening on every address of this family, looked at again from time to time. */
  private every: "IPv4" | "IPv6" | null = null;
  private listening = 0;
  private look: ReturnType<typeof setInterval> | null = null;
  private grants = new Map<string, Grant>();
  private places = new Map<string, Place>();
  private byRelayPort = new Map<number, Place>();
  private nonce = randomBytes(12).toString("hex");
  private nextPort = FIRST_PORT;
  private sweep: ReturnType<typeof setInterval> | null = null;
  private lifetimeMs: number;
  private addresses: (family: "IPv4" | "IPv6") => string[];
  private lookMs: number;
  private log: (line: string) => void;
  /** What was handed on (tests and logs). */
  packets = 0;
  bytes = 0;

  constructor(opts: RelayOptions = {}) {
    this.lifetimeMs = opts.lifetimeMs ?? LIFETIME_MS;
    this.addresses = opts.addresses ?? localAddresses;
    this.lookMs = opts.lookMs ?? ADDRESSES_MS;
    this.log = opts.log ?? (() => {});
  }

  /**
   * Listens on a UDP port (0: any free one) and says which. Asked to listen on every address
   * ("0.0.0.0", "::"), it opens a socket for each address this machine has, and for those it
   * gets later: an answer must come from the address that was asked. With one socket for all,
   * the system picks the answer's address by the way back, and a side that keeps a socket for
   * each of its own addresses (Moonlight Web does) throws such an answer away.
   */
  async start(port: number, hostname = "0.0.0.0"): Promise<number> {
    this.every = hostname === "0.0.0.0" ? "IPv4" : hostname === "::" ? "IPv6" : null;
    const [first, ...rest] = this.every ? this.addresses(this.every) : [hostname];
    this.listening = (await this.listen(first as string, port)).port;
    for (const address of rest)
      await this.listen(address, this.listening).catch((err) => this.log(`relay: not listening on ${address}: ${text(err)}`));
    if (this.every) {
      this.look = setInterval(() => void this.lookAgain(), this.lookMs);
      this.look.unref?.();
    }
    this.sweep = setInterval(() => this.expire(), Math.min(30_000, this.lifetimeMs));
    this.sweep.unref?.();
    return this.listening;
  }

  private async listen(address: string, port: number): Promise<UdpSocket> {
    const socket: UdpSocket = await Bun.udpSocket({
      port,
      hostname: address,
      socket: {
        data: (_socket, buf, fromPort, fromAddress) => {
          try {
            this.receive(socket, address, Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength), fromPort, fromAddress);
          } catch (err) {
            // A datagram from anywhere must never end the server.
            this.log(`relay: ${text(err)}`);
          }
        },
      },
    });
    this.sockets.set(address, socket);
    return socket;
  }

  /** The machine's addresses change (a network joined or left): listen on the new ones, let the old go. */
  private async lookAgain() {
    if (!this.every || this.listening === 0) return;
    const now = this.addresses(this.every);
    for (const [address, socket] of [...this.sockets]) {
      if (now.includes(address)) continue;
      this.sockets.delete(address);
      for (const p of [...this.places.values()]) if (p.socket === socket) this.drop(p);
      socket.close();
    }
    for (const address of now) {
      if (!this.sockets.has(address)) await this.listen(address, this.listening).catch(() => {});
    }
  }

  get port(): number {
    return this.listening;
  }

  stop() {
    if (this.sweep) clearInterval(this.sweep);
    this.sweep = null;
    if (this.look) clearInterval(this.look);
    this.look = null;
    for (const socket of this.sockets.values()) socket.close();
    this.sockets.clear();
    this.listening = 0;
    this.grants.clear();
    this.places.clear();
    this.byRelayPort.clear();
  }

  /** A name and password for one side of a view; only sides of the same view reach each other. */
  grant(view: string): { username: string; credential: string } {
    const username = `${view}:${randomBytes(6).toString("hex")}`;
    const credential = randomBytes(18).toString("base64url");
    this.grants.set(username, { view, key: longTermKey(username, RELAY_REALM, credential) });
    return { username, credential };
  }

  /** The view ended: its names stop working and its sides lose their places. */
  revoke(view: string) {
    for (const [name, g] of this.grants) if (g.view === view) this.grants.delete(name);
    for (const p of [...this.places.values()]) if (p.view === view) this.drop(p);
  }

  /** How many sides have a place now. */
  get sides(): number {
    return this.places.size;
  }

  private drop(p: Place) {
    this.places.delete(p.from);
    this.byRelayPort.delete(p.relayPort);
  }

  private expire() {
    const now = Date.now();
    for (const p of [...this.places.values()]) if (p.expires <= now) this.drop(p);
  }

  private receive(socket: UdpSocket, asked: string, buf: Buffer, port: number, address: string) {
    const from = `${asked}|${address}|${port}`;
    if (isChannelData(buf)) {
      const p = this.places.get(from);
      const size = buf.readUInt16BE(2);
      const to = p?.channels.get(buf.readUInt16BE(0));
      if (p && to !== undefined && 4 + size <= buf.length) this.handOn(p, to, buf.subarray(4, 4 + size));
      return;
    }
    const msg = parseStun(buf);
    if (!msg) return;
    const reply = (cls: number, attrs: Buffer[], key?: Buffer) =>
      socket.send(buildStun(msg.method, cls, msg.txid, attrs, key), port, address);
    const seenAt = attr(ATTR.xorMappedAddress, xorAddress(address, port, msg.txid));

    if (msg.method === METHOD.binding && msg.cls === CLASS.request) return void reply(CLASS.success, [seenAt]);

    if (msg.method === METHOD.send && msg.cls === CLASS.indication) {
      const p = this.places.get(from);
      const to = readXorAddress(msg.attrs.get(ATTR.xorPeerAddress), msg.txid);
      const data = msg.attrs.get(ATTR.data);
      if (p && data && to?.address === RELAY_ADDRESS) this.handOn(p, to.port, data);
      return;
    }
    if (msg.cls !== CLASS.request) return;

    // Everything else needs a name and password this relay gave out, and the signature made with them.
    const refuse = () => reply(CLASS.error, [errorCode(401, "Unauthorized"), attr(ATTR.realm, RELAY_REALM), attr(ATTR.nonce, this.nonce)]);
    const place = this.places.get(from);
    const grant = this.grants.get(msg.attrs.get(ATTR.username)?.toString() ?? "");
    const key = place?.key ?? grant?.key;
    if (!key || !signedBy(buf, msg, key)) return void refuse();
    const fail = (code: number, reason: string) => reply(CLASS.error, [errorCode(code, reason)], key);

    if (msg.method === METHOD.allocate) {
      let p = place;
      if (!p) {
        if (!grant) return void refuse();
        if (this.places.size >= MAX_PLACES) return void fail(508, "Insufficient Capacity");
        if ([...this.places.values()].filter((x) => x.view === grant.view).length >= MAX_PER_VIEW)
          return void fail(486, "Allocation Quota Reached");
        p = {
          socket,
          from,
          address,
          port,
          relayPort: this.freePort(),
          view: grant.view,
          key,
          listens: false,
          channels: new Map(),
          channelOf: new Map(),
          expires: 0,
        };
        this.places.set(from, p);
        this.byRelayPort.set(p.relayPort, p);
      }
      p.expires = Date.now() + this.lifetimeMs;
      const relayed = attr(ATTR.xorRelayedAddress, xorAddress(RELAY_ADDRESS, p.relayPort, msg.txid));
      return void reply(CLASS.success, [relayed, seenAt, uint32(ATTR.lifetime, Math.round(this.lifetimeMs / 1000))], key);
    }
    if (!place) return void fail(437, "Allocation Mismatch");

    if (msg.method === METHOD.refresh) {
      const leaving = msg.attrs.get(ATTR.lifetime)?.readUInt32BE(0) === 0;
      if (leaving) this.drop(place);
      else place.expires = Date.now() + this.lifetimeMs;
      return void reply(CLASS.success, [uint32(ATTR.lifetime, leaving ? 0 : Math.round(this.lifetimeMs / 1000))], key);
    }
    if (msg.method === METHOD.createPermission) {
      place.listens = true;
      return void reply(CLASS.success, [], key);
    }
    if (msg.method === METHOD.channelBind) {
      const channel = msg.attrs.get(ATTR.channelNumber)?.readUInt16BE(0);
      const to = readXorAddress(msg.attrs.get(ATTR.xorPeerAddress), msg.txid);
      if (channel === undefined || channel < CHANNELS.first || channel > CHANNELS.last || !to) return void fail(400, "Bad Request");
      // A channel is for one address and an address has one channel, for good.
      const bound = place.channels.get(channel);
      const other = place.channelOf.get(to.port);
      if ((bound !== undefined && bound !== to.port) || (other !== undefined && other !== channel)) return void fail(400, "Bad Request");
      place.listens = true;
      if (to.address === RELAY_ADDRESS) {
        place.channels.set(channel, to.port);
        place.channelOf.set(to.port, channel);
      }
      return void reply(CLASS.success, [], key);
    }
    fail(400, "Bad Request");
  }

  /** Hands data from one side to the side that owns `relayPort`, if both belong to the same view. */
  private handOn(from: Place, relayPort: number, data: Buffer) {
    const to = this.byRelayPort.get(relayPort);
    if (!to || to.view !== from.view || !to.listens) return;
    this.packets++;
    this.bytes += data.length;
    const channel = to.channelOf.get(from.relayPort);
    if (channel !== undefined) return void to.socket.send(channelData(channel, data), to.port, to.address);
    const txid = randomBytes(12);
    const sender = attr(ATTR.xorPeerAddress, xorAddress(RELAY_ADDRESS, from.relayPort, txid));
    to.socket.send(buildStun(METHOD.data, CLASS.indication, txid, [sender, attr(ATTR.data, data)]), to.port, to.address);
  }

  private freePort(): number {
    for (let tries = LAST_PORT - FIRST_PORT; tries >= 0; tries--) {
      const p = this.nextPort;
      this.nextPort = p >= LAST_PORT ? FIRST_PORT : p + 1;
      if (!this.byRelayPort.has(p)) return p;
    }
    throw new Error("the relay has no free place");
  }
}
