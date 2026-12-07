// The relay: how a live view's video, mouse and keyboard get from one side to the other when
// the owner's device and the computer find no direct way (the canvas's "Live view as video"
// board). Both sides only dial out, to this relay's UDP port, or to its TCP port from a network
// that lets no UDP through; the relay hands what one side sends to the other, whichever way
// each of them came, and cannot read it (WebRTC locks it between the two).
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
  COOKIE,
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
} from "../shared/stun.ts";

export const RELAY_REALM = "openbot";
/** The address every side gets in here (TEST-NET-1, routed nowhere); the port tells them apart. */
export const RELAY_ADDRESS = "192.0.2.1";
const FIRST_PORT = 50_000;
const LAST_PORT = 64_999;
/** How long a side keeps its place without asking again. */
const LIFETIME_MS = 600_000;
/**
 * A browser takes a place from each address its computer has, over UDP and over TCP: a computer
 * with four addresses takes eight, and there are two sides. (Measured: five places for one
 * viewer and one bot's browser on a Mac, over TCP alone.)
 */
const MAX_PER_VIEW = 32;
const MAX_PLACES = 4096;
/** How often a relay that listens on every address looks for new ones. */
const ADDRESSES_MS = 30_000;
/** Over TCP: how many connections at once, how long one may say nothing, and how much may wait to be written to one. */
const MAX_TCP = 1024;
/** A connection that has no place for this long is closed: it never asked for one, or let it run out. */
const TCP_NO_PLACE_MS = 30_000;
const MAX_TCP_WAITING = 1_000_000;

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
  /** How many TCP connections at once (tests). */
  maxTcp?: number;
  log?: (line: string) => void;
}

interface Grant {
  view: string;
  key: Buffer;
}

/**
 * How a side is reached: at its address, from the UDP socket it asked at (what it hears comes
 * from there), or on its own TCP connection.
 */
type Line =
  | { udp: UdpSocket; tcp?: undefined; address: string; port: number }
  | { tcp: TcpSocket; udp?: undefined; address: string; port: number };

/** A TCP connection: what arrived and is not a whole message yet, and what waits to be written. */
interface TcpState {
  id: number;
  since: number;
  inbox: Buffer;
  waiting: Buffer[];
  waitingBytes: number;
}
type TcpSocket = Bun.Socket<TcpState>;

/** One side's place in the relay. */
interface Place {
  line: Line;
  from: string;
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
  /** The TCP port it also listens on, and who is connected there. */
  private tcp: Bun.TCPSocketListener<TcpState> | null = null;
  private tcpLines = new Set<TcpSocket>();
  private tcpIds = 0;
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
  private maxTcp: number;
  private log: (line: string) => void;
  /** What was handed on (tests and logs). */
  packets = 0;
  bytes = 0;

  constructor(opts: RelayOptions = {}) {
    this.lifetimeMs = opts.lifetimeMs ?? LIFETIME_MS;
    this.addresses = opts.addresses ?? localAddresses;
    this.lookMs = opts.lookMs ?? ADDRESSES_MS;
    this.maxTcp = opts.maxTcp ?? MAX_TCP;
    this.log = opts.log ?? (() => {});
  }

  /**
   * Listens on a UDP port (0: any free one) and says which. Asked to listen on every address
   * ("0.0.0.0", "::"), it opens a socket for each address this machine has, and for those it
   * gets later: an answer must come from the address that was asked. With one socket for all,
   * the system picks the answer's address by the way back, and a side that keeps a socket for
   * each of its own addresses (some WebRTC libraries do) throws such an answer away.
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
            const line: Line = { udp: socket, address: fromAddress, port: fromPort };
            this.receive(line, `${address}|${fromAddress}|${fromPort}`, Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength));
          } catch (err) {
            // A datagram from anywhere must never end the server.
            this.log(`relay: ${text(err)}`);
          }
        },
        // Nor one that was sent and refused: Linux tells the socket when whoever asked is gone
        // before the answer, and with nobody listening for that, it ended the whole server.
        // Nothing is written down: anyone could fill the log with it.
        error: () => {},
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
      for (const p of [...this.places.values()]) if (p.line.udp === socket) this.drop(p);
      socket.close();
    }
    for (const address of now) {
      if (!this.sockets.has(address)) await this.listen(address, this.listening).catch(() => {});
    }
  }

  /**
   * Listens on a TCP port too (0: any free one) and says which: for a side on a network that
   * lets no UDP through. Over TCP the same messages come one after another, each saying its own
   * length. A connection that says anything else is closed at once (a request with the wrong
   * mark, data on a channel its side has not bound), and so is one that asks for no place in
   * half a minute.
   */
  listenTcp(port: number, hostname = "0.0.0.0"): number {
    const state = (): TcpState => ({ id: ++this.tcpIds, since: Date.now(), inbox: Buffer.alloc(0), waiting: [], waitingBytes: 0 });
    this.tcp = Bun.listen<TcpState>({
      hostname,
      port,
      data: state(),
      socket: {
        open: (socket) => {
          if (this.tcpLines.size >= this.maxTcp) return void socket.end();
          socket.data = state();
          this.tcpLines.add(socket);
        },
        data: (socket, chunk) => {
          try {
            this.receiveTcp(socket, chunk);
          } catch (err) {
            // Bytes from anywhere must never end the server.
            this.log(`relay: ${text(err)}`);
            socket.end();
          }
        },
        drain: (socket) => this.writeWaiting(socket),
        close: (socket) => this.tcpGone(socket),
        error: (socket) => this.tcpGone(socket),
      },
    });
    this.sweep ??= setInterval(() => this.expire(), Math.min(30_000, this.lifetimeMs));
    this.sweep.unref?.();
    return this.tcp.port;
  }

  /** Whole messages out of what a TCP connection sent so far. */
  private receiveTcp(socket: TcpSocket, chunk: Buffer) {
    if (!this.tcpLines.has(socket)) return;
    const st = socket.data;
    let buf = st.inbox.length ? Buffer.concat([st.inbox, chunk]) : Buffer.from(chunk);
    const line: Line = { tcp: socket, address: socket.remoteAddress, port: socket.remotePort };
    while (buf.length >= 4) {
      // The first bits say which of the two kinds of message it is, and both say their length.
      // Its length is believed only of a message that can be one: a request or the like with
      // the protocol's mark, or data on a channel this side has bound.
      const kind = (buf[0] as number) >> 6;
      const said = buf.readUInt16BE(2);
      const size = kind === 0 ? 20 + said : kind === 1 ? 4 + said + ((4 - (said % 4)) % 4) : -1;
      const ours =
        kind === 0
          ? buf.length < 8 || buf.readUInt32BE(4) === COOKIE
          : kind === 1 && this.places.get(`tcp|${st.id}`)?.channels.has(buf.readUInt16BE(0)) === true;
      if (!ours) return void socket.end();
      if (buf.length < size) break;
      this.receive(line, `tcp|${st.id}`, buf.subarray(0, size));
      buf = buf.subarray(size);
    }
    st.inbox = buf.length ? Buffer.from(buf) : Buffer.alloc(0);
  }

  /**
   * One message to a side. Over TCP it is written whole or not at all: a connection that cannot
   * keep up misses messages, as it would over UDP, and never gets half of one.
   */
  private send(line: Line, msg: Buffer) {
    if (line.udp) return void line.udp.send(msg, line.port, line.address);
    const socket = line.tcp;
    const st = socket.data;
    // Over TCP a message ends on a multiple of four bytes, so the next one can be found.
    const whole = msg.length % 4 === 0 ? msg : Buffer.concat([msg, Buffer.alloc(4 - (msg.length % 4))]);
    if (st.waiting.length > 0) {
      if (st.waitingBytes + whole.length > MAX_TCP_WAITING) return;
      st.waiting.push(whole);
      st.waitingBytes += whole.length;
      return;
    }
    const wrote = socket.write(whole);
    if (wrote < 0 || wrote >= whole.length) return;
    st.waiting.push(whole.subarray(wrote));
    st.waitingBytes += whole.length - wrote;
  }

  private writeWaiting(socket: TcpSocket) {
    const st = socket.data;
    while (st.waiting.length > 0) {
      const next = st.waiting[0] as Buffer;
      const wrote = socket.write(next);
      if (wrote < 0) break;
      st.waitingBytes -= wrote;
      if (wrote < next.length) {
        st.waiting[0] = next.subarray(wrote);
        break;
      }
      st.waiting.shift();
    }
  }

  /** A TCP connection ended: its side has no place any more. */
  private tcpGone(socket: TcpSocket) {
    if (!this.tcpLines.delete(socket)) return;
    const place = this.places.get(`tcp|${socket.data.id}`);
    if (place) this.drop(place);
  }

  get port(): number {
    return this.listening;
  }

  /** The TCP port, or 0 when it does not listen on one. */
  get tcpPort(): number {
    return this.tcp?.port ?? 0;
  }

  stop() {
    if (this.sweep) clearInterval(this.sweep);
    this.sweep = null;
    if (this.look) clearInterval(this.look);
    this.look = null;
    for (const socket of this.sockets.values()) socket.close();
    this.sockets.clear();
    this.tcp?.stop(true);
    this.tcp = null;
    this.tcpLines.clear();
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
    for (const socket of [...this.tcpLines]) {
      if (now - socket.data.since > Math.min(TCP_NO_PLACE_MS, this.lifetimeMs) && !this.places.has(`tcp|${socket.data.id}`)) socket.end();
    }
  }

  /** One message from a side: `from` names where it came from (for UDP, also the address it asked at). */
  private receive(line: Line, from: string, buf: Buffer) {
    const { address, port } = line;
    if (isChannelData(buf)) {
      const p = this.places.get(from);
      const size = buf.readUInt16BE(2);
      const to = p?.channels.get(buf.readUInt16BE(0));
      if (p && to !== undefined && 4 + size <= buf.length) this.handOn(p, to, buf.subarray(4, 4 + size));
      return;
    }
    const msg = parseStun(buf);
    if (!msg) return;
    const reply = (cls: number, attrs: Buffer[], key?: Buffer) => this.send(line, buildStun(msg.method, cls, msg.txid, attrs, key));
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
          line,
          from,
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
    if (channel !== undefined) return void this.send(to.line, channelData(channel, data));
    const txid = randomBytes(12);
    const sender = attr(ATTR.xorPeerAddress, xorAddress(RELAY_ADDRESS, from.relayPort, txid));
    this.send(to.line, buildStun(METHOD.data, CLASS.indication, txid, [sender, attr(ATTR.data, data)]));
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
