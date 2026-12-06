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

export interface RelayOptions {
  lifetimeMs?: number;
  log?: (line: string) => void;
}

interface Grant {
  view: string;
  key: Buffer;
}

/** One side's place in the relay. */
interface Place {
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
  private socket: UdpSocket | null = null;
  private grants = new Map<string, Grant>();
  private places = new Map<string, Place>();
  private byRelayPort = new Map<number, Place>();
  private nonce = randomBytes(12).toString("hex");
  private nextPort = FIRST_PORT;
  private sweep: ReturnType<typeof setInterval> | null = null;
  private lifetimeMs: number;
  private log: (line: string) => void;
  /** What was handed on (tests and logs). */
  packets = 0;
  bytes = 0;

  constructor(opts: RelayOptions = {}) {
    this.lifetimeMs = opts.lifetimeMs ?? LIFETIME_MS;
    this.log = opts.log ?? (() => {});
  }

  /** Listens on a UDP port (0: any free one) and says which. */
  async start(port: number, hostname = "0.0.0.0"): Promise<number> {
    const socket = await Bun.udpSocket({
      port,
      hostname,
      socket: {
        data: (_socket, buf, fromPort, fromAddress) => {
          try {
            this.receive(Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength), fromPort, fromAddress);
          } catch (err) {
            // A datagram from anywhere must never end the server.
            this.log(`relay: ${err instanceof Error ? err.message : String(err)}`);
          }
        },
      },
    });
    this.sweep = setInterval(() => this.expire(), Math.min(30_000, this.lifetimeMs));
    this.sweep.unref?.();
    this.socket = socket;
    return socket.port;
  }

  get port(): number {
    return this.socket?.port ?? 0;
  }

  stop() {
    if (this.sweep) clearInterval(this.sweep);
    this.sweep = null;
    this.socket?.close();
    this.socket = null;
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

  private receive(buf: Buffer, port: number, address: string) {
    const from = `${address}|${port}`;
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
      this.socket?.send(buildStun(msg.method, cls, msg.txid, attrs, key), port, address);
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
    if (!to || to.view !== from.view || !to.listens || !this.socket) return;
    this.packets++;
    this.bytes += data.length;
    const channel = to.channelOf.get(from.relayPort);
    if (channel !== undefined) return void this.socket.send(channelData(channel, data), to.port, to.address);
    const txid = randomBytes(12);
    const sender = attr(ATTR.xorPeerAddress, xorAddress(RELAY_ADDRESS, from.relayPort, txid));
    this.socket.send(buildStun(METHOD.data, CLASS.indication, txid, [sender, attr(ATTR.data, data)]), to.port, to.address);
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
