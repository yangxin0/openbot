// One side of a view, speaking to the relay as a browser's WebRTC does, byte for byte
// (test/relay.test.ts; also used where a test must show that a name works at the relay).

import { expect } from "bun:test";
import { randomBytes } from "node:crypto";
import { RELAY_ADDRESS, RELAY_REALM } from "../src/server/relay.ts";
import {
  ATTR,
  attr,
  buildStun,
  CLASS,
  isChannelData,
  longTermKey,
  METHOD,
  parseStun,
  readXorAddress,
  type StunMessage,
  xorAddress,
} from "../src/server/stun.ts";

type Udp = Bun.udp.Socket<"buffer">;
export const HOST = "127.0.0.1";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One side of a view, speaking to the relay as a browser's WebRTC does. */
export class Side {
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

export const code = (m: StunMessage | null) => {
  const v = m?.attrs.get(ATTR.errorCode);
  return v ? v[2]! * 100 + v[3]! : m ? 0 : -1;
};

/** A side that speaks to the relay on `port`. */
export const relaySide = (port: number) => Side.open(port);
