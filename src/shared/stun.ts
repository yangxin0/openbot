// STUN and TURN messages as they travel (RFC 8489, RFC 8656): only what the server's relay and
// a computer's check of its way need (not for the web app: it uses the browser's own).
// A message is a 20-byte head (type, length, a fixed cookie, a transaction id) and attributes,
// each padded to four bytes. Requests that change something are signed (MESSAGE-INTEGRITY):
// at the relay with a key made of the name, the realm and the password, between two sides
// that look for a way to each other (RFC 8445) with the other side's password itself, and
// those also end with a check sum of the whole message (FINGERPRINT).

import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const COOKIE = 0x2112a442;

export const METHOD = {
  binding: 0x001,
  allocate: 0x003,
  refresh: 0x004,
  send: 0x006,
  data: 0x007,
  createPermission: 0x008,
  channelBind: 0x009,
} as const;

export const CLASS = { request: 0, indication: 1, success: 2, error: 3 } as const;

export const ATTR = {
  username: 0x0006,
  messageIntegrity: 0x0008,
  errorCode: 0x0009,
  channelNumber: 0x000c,
  lifetime: 0x000d,
  xorPeerAddress: 0x0012,
  data: 0x0013,
  realm: 0x0014,
  nonce: 0x0015,
  xorRelayedAddress: 0x0016,
  requestedTransport: 0x0019,
  xorMappedAddress: 0x0020,
  priority: 0x0024,
  fingerprint: 0x8028,
  iceControlled: 0x8029,
} as const;

/** Channel numbers a side may bind (RFC 8656, 12). */
export const CHANNELS = { first: 0x4000, last: 0x4fff } as const;

export interface StunMessage {
  method: number;
  cls: number;
  txid: Buffer;
  /** The first attribute of each type. */
  attrs: Map<number, Buffer>;
  /** Where MESSAGE-INTEGRITY starts; -1 without one. */
  integrityAt: number;
}

const typeOf = (method: number, cls: number) =>
  (method & 0x0f) | ((method & 0x70) << 1) | ((method & 0xf80) << 2) | ((cls & 1) << 4) | ((cls & 2) << 7);
const methodOf = (t: number) => (t & 0x0f) | ((t >> 1) & 0x70) | ((t >> 2) & 0xf80);
const classOf = (t: number) => ((t >> 4) & 1) | ((t >> 7) & 2);

/** Whether a datagram is channel data (its first two bits are 01) and not a STUN message (00). */
export const isChannelData = (buf: Uint8Array) => buf.length >= 4 && buf[0]! >> 6 === 1;

export function parseStun(buf: Buffer): StunMessage | null {
  if (buf.length < 20 || buf[0]! >> 6 !== 0 || buf.readUInt32BE(4) !== COOKIE) return null;
  const len = buf.readUInt16BE(2);
  if (len % 4 !== 0 || 20 + len > buf.length) return null;
  const t = buf.readUInt16BE(0);
  const attrs = new Map<number, Buffer>();
  let integrityAt = -1;
  for (let at = 20; at + 4 <= 20 + len; ) {
    const type = buf.readUInt16BE(at);
    const size = buf.readUInt16BE(at + 2);
    if (at + 4 + size > 20 + len) return null;
    if (type === ATTR.messageIntegrity && integrityAt < 0) integrityAt = at;
    if (!attrs.has(type)) attrs.set(type, buf.subarray(at + 4, at + 4 + size));
    at += 4 + size + ((4 - (size % 4)) % 4);
  }
  return { method: methodOf(t), cls: classOf(t), txid: buf.subarray(8, 20), attrs, integrityAt };
}

export function attr(type: number, value: Uint8Array | string): Buffer {
  const bytes = typeof value === "string" ? Buffer.from(value) : value;
  const out = Buffer.alloc(4 + bytes.length + ((4 - (bytes.length % 4)) % 4));
  out.writeUInt16BE(type, 0);
  out.writeUInt16BE(bytes.length, 2);
  out.set(bytes, 4);
  return out;
}

export function uint32(type: number, value: number): Buffer {
  const v = Buffer.alloc(4);
  v.writeUInt32BE(value, 0);
  return attr(type, v);
}

/**
 * A whole message; with a key it ends with the signature over everything before it, and with
 * `checked` a check sum of all of it comes last.
 */
export function buildStun(method: number, cls: number, txid: Uint8Array, attrs: Buffer[], key?: Buffer, checked = false): Buffer {
  const body = Buffer.concat(attrs);
  const head = Buffer.alloc(20);
  head.writeUInt16BE(typeOf(method, cls), 0);
  // The length counted for the signature ends with the signature itself.
  head.writeUInt16BE(body.length + (key ? 24 : 0), 2);
  head.writeUInt32BE(COOKIE, 4);
  head.set(txid, 8);
  const plain = Buffer.concat([head, body]);
  const msg = key ? Buffer.concat([plain, attr(ATTR.messageIntegrity, createHmac("sha1", key).update(plain).digest())]) : plain;
  if (!checked) return msg;
  // And the length counted for the check sum ends with the check sum.
  msg.writeUInt16BE(msg.length - 20 + 8, 2);
  return Buffer.concat([msg, uint32(ATTR.fingerprint, checkSum(msg))]);
}

/** The check sum of a message up to its FINGERPRINT (RFC 8489, 14.7). */
const checkSum = (upTo: Uint8Array) => (Bun.hash.crc32(upTo) ^ 0x5354554e) >>> 0;

/** Whether a message ends with the check sum of itself: every message between two sides that look for a way does. */
export function checkedWhole(buf: Buffer): boolean {
  if (buf.length < 28 || buf.readUInt16BE(buf.length - 8) !== ATTR.fingerprint || buf.readUInt16BE(buf.length - 6) !== 4) return false;
  return buf.readUInt16BE(2) === buf.length - 20 && buf.readUInt32BE(buf.length - 4) === checkSum(buf.subarray(0, buf.length - 8));
}

/** Whether `buf` (parsed as `msg`) is signed with `key`. */
export function signedBy(buf: Buffer, msg: StunMessage, key: Buffer): boolean {
  const at = msg.integrityAt;
  if (at < 0 || at + 24 > buf.length) return false;
  const head = Buffer.from(buf.subarray(0, at));
  head.writeUInt16BE(at - 20 + 24, 2);
  return timingSafeEqual(createHmac("sha1", key).update(head).digest(), buf.subarray(at + 4, at + 24));
}

/** The key requests are signed with (RFC 8489, 9.2.2). */
export const longTermKey = (username: string, realm: string, password: string) =>
  createHash("md5").update(`${username}:${realm}:${password}`).digest();

export function errorCode(code: number, reason: string): Buffer {
  return attr(ATTR.errorCode, Buffer.concat([Buffer.from([0, 0, Math.floor(code / 100), code % 100]), Buffer.from(reason)]));
}

/** Channel data: the short form for what flows between two sides that are connected. */
export function channelData(channel: number, data: Uint8Array): Buffer {
  const out = Buffer.alloc(4 + data.length);
  out.writeUInt16BE(channel, 0);
  out.writeUInt16BE(data.length, 2);
  out.set(data, 4);
  return out;
}

/** The bytes of an address: 4 for IPv4 (also one written inside IPv6), 16 for IPv6; null if it is neither. */
export function addressBytes(address: string): Buffer | null {
  const v4 = /^(?:::ffff:)?(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/i.exec(address);
  if (v4) {
    const parts = v4.slice(1).map(Number);
    return parts.every((n) => n <= 255) ? Buffer.from(parts) : null;
  }
  const [head, tail, more] = address.split("%")[0]!.split("::");
  if (more !== undefined || !/^[0-9a-f:]*$/i.test(address.split("%")[0]!)) return null;
  const groups = (part: string | undefined) => (part ? part.split(":") : []);
  const front = groups(head);
  const back = groups(tail);
  const missing = 8 - front.length - back.length;
  if (tail === undefined ? front.length !== 8 : missing < 1) return null;
  const all = [...front, ...Array<string>(tail === undefined ? 0 : missing).fill("0"), ...back];
  const out = Buffer.alloc(16);
  for (const [i, g] of all.entries()) {
    if (!/^[0-9a-f]{1,4}$/i.test(g)) return null;
    out.writeUInt16BE(Number.parseInt(g, 16), i * 2);
  }
  return out;
}

/** An address and port as STUN writes them: XOR-ed with the cookie (and the transaction id for IPv6). */
export function xorAddress(address: string, port: number, txid: Uint8Array): Buffer {
  const bytes = addressBytes(address) ?? Buffer.alloc(4);
  const mask = Buffer.concat([Buffer.from([0x21, 0x12, 0xa4, 0x42]), txid]);
  const out = Buffer.alloc(4 + bytes.length);
  out[1] = bytes.length === 4 ? 1 : 2;
  out.writeUInt16BE(port ^ 0x2112, 2);
  for (let i = 0; i < bytes.length; i++) out[4 + i] = bytes[i]! ^ mask[i]!;
  return out;
}

export function readXorAddress(value: Buffer | undefined, txid: Uint8Array): { address: string; port: number } | null {
  if (!value || value.length < 8) return null;
  const size = value[1] === 1 ? 4 : value[1] === 2 ? 16 : 0;
  if (size === 0 || value.length < 4 + size) return null;
  const mask = Buffer.concat([Buffer.from([0x21, 0x12, 0xa4, 0x42]), txid]);
  const bytes = Buffer.alloc(size);
  for (let i = 0; i < size; i++) bytes[i] = value[4 + i]! ^ mask[i]!;
  const address = size === 4 ? [...bytes].join(".") : Array.from({ length: 8 }, (_, i) => bytes.readUInt16BE(i * 2).toString(16)).join(":");
  return { address, port: value.readUInt16BE(2) ^ 0x2112 };
}
