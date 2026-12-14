// Web Push: notifications to installed web apps and browsers, without any
// third-party service of ours. Messages are encrypted for the browser
// (RFC 8291, aes128gcm) and the request is signed with this server's VAPID
// key (RFC 8292). The browser's push service only relays ciphertext.

import { createCipheriv, createECDH, createHmac, generateKeyPairSync, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PushSubscriptionRow, Store } from "./db.ts";
import type { Apns, Fcm } from "./native-push.ts";

export interface VapidKeys {
  /** The uncompressed P-256 public key, base64url (what browsers call applicationServerKey). */
  publicKey: string;
  privateJwk: JsonWebKey;
}

export const b64url = (b: Uint8Array) => Buffer.from(b).toString("base64url");
export const fromB64url = (s: string) => new Uint8Array(Buffer.from(s, "base64url"));

/** The server's VAPID key: <data>/vapid.json (mode 600), or a throwaway one for in-memory databases. */
export function loadVapid(config: { dataDir: string; dbPath: string }): VapidKeys {
  const make = (): VapidKeys => {
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const jwk = privateKey.export({ format: "jwk" }) as JsonWebKey;
    const pub = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, "base64url"), Buffer.from(jwk.y!, "base64url")]);
    return { publicKey: b64url(pub), privateJwk: jwk };
  };
  if (config.dbPath === ":memory:") return make();
  const file = join(config.dataDir, "vapid.json");
  if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8")) as VapidKeys;
  const keys = make();
  mkdirSync(config.dataDir, { recursive: true });
  writeFileSync(file, JSON.stringify(keys), { mode: 0o600 });
  chmodSync(file, 0o600);
  return keys;
}

const hmac = (key: Uint8Array, data: Uint8Array) => createHmac("sha256", key).update(data).digest();
const concat = (...parts: (Uint8Array | string)[]) =>
  Buffer.concat(parts.map((p) => (typeof p === "string" ? Buffer.from(p) : Buffer.from(p))));

/**
 * Encrypts a push message for one browser (RFC 8291 with RFC 8188 framing).
 * `salt` and `sender` are only given by tests, to reproduce the RFC's example.
 */
export function encryptPush(
  plaintext: Uint8Array,
  uaPublic: Uint8Array,
  authSecret: Uint8Array,
  test?: { salt: Uint8Array; senderPrivate: Uint8Array },
): Uint8Array<ArrayBuffer> {
  const ecdh = createECDH("prime256v1");
  if (test) ecdh.setPrivateKey(Buffer.from(test.senderPrivate));
  else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const salt = test?.salt ?? randomBytes(16);
  const ecdhSecret = ecdh.computeSecret(Buffer.from(uaPublic));
  const prkKey = hmac(authSecret, ecdhSecret);
  const ikm = hmac(prkKey, concat("WebPush: info\0", uaPublic, asPublic, Buffer.from([1])));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, concat("Content-Encoding: aes128gcm\0", Buffer.from([1]))).subarray(0, 16);
  const nonce = hmac(prk, concat("Content-Encoding: nonce\0", Buffer.from([1]))).subarray(0, 12);
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  // One record: the plaintext and the last-record delimiter.
  const body = Buffer.concat([cipher.update(concat(plaintext, Buffer.from([2]))), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21);
  Buffer.from(salt).copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header.writeUInt8(asPublic.length, 20);
  return Uint8Array.from(Buffer.concat([header, asPublic, body]));
}

/** The Authorization header for one push service (RFC 8292). */
export async function vapidAuthorization(endpoint: string, keys: VapidKeys, subject: string): Promise<string> {
  const aud = new URL(endpoint).origin;
  const head = b64url(Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64url(Buffer.from(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject })));
  const key = await crypto.subtle.importKey("jwk", { ...keys.privateJwk, ext: true }, { name: "ECDSA", namedCurve: "P-256" }, false, [
    "sign",
  ]);
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(`${head}.${claims}`));
  return `vapid t=${head}.${claims}.${b64url(new Uint8Array(sig))}, k=${keys.publicKey}`;
}

/** Push services that browsers use; endpoints elsewhere are refused (the server would post anywhere). */
const PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/,
  /^android\.googleapis\.com$/,
  /^updates\.push\.services\.mozilla\.com$/,
  /^push\.services\.mozilla\.com$/,
  /(^|\.)push\.apple\.com$/,
  /(^|\.)notify\.windows\.com$/,
];

export function allowedEndpoint(endpoint: string, anyHost: boolean): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (anyHost) return url.protocol === "https:" || url.protocol === "http:";
  return url.protocol === "https:" && PUSH_HOSTS.some((re) => re.test(url.hostname));
}

export type PushKind = "approvals" | "vaultRequests" | "replies";

export interface PushMessage {
  title: string;
  body: string;
  /** Where a tap opens the app (a hash route). */
  url: string;
  /** Replaces an earlier notification with the same tag. */
  tag: string;
  /** For approvals: answer from the notification. */
  approvalId?: string;
  /** A desktop approval: the notification's Allow covers the rest of the task, as its card's does. */
  allowsTask?: boolean;
  /** Someone waits for you, though there is nothing to allow from the notification. */
  urgent?: boolean;
}

/** Native app devices are kept as push subscriptions whose endpoint is "apns:<token>" or "fcm:<token>". */
export const nativeEndpoint = (platform: "ios" | "android", token: string) => `${platform === "ios" ? "apns" : "fcm"}:${token}`;

export class Push {
  constructor(
    private store: Store,
    readonly keys: VapidKeys,
    private subject: string,
    /** Set when the admin configured push to the iOS or Android app. */
    readonly native: { apns: Apns | null; fcm: Fcm | null } = { apns: null, fcm: null },
  ) {}

  /** Sends to every device of a user that wants this kind. */
  async notify(userId: string, kind: PushKind, msg: PushMessage) {
    const subs = this.store.pushSubscriptions(userId).filter((s) => (JSON.parse(s.prefs_json) as Record<string, boolean>)[kind] !== false);
    await Promise.all(subs.map((s) => this.send(s, msg)));
  }

  /** One message to one device. Expired subscriptions are removed. */
  async send(sub: PushSubscriptionRow, msg: PushMessage): Promise<"sent" | "gone" | "failed"> {
    const native = /^(apns|fcm):(.+)$/.exec(sub.endpoint);
    if (native) {
      const sender = native[1] === "apns" ? this.native.apns : this.native.fcm;
      const result = sender ? await sender.send(native[2], msg) : "failed";
      if (result === "gone") this.store.deletePushSubscription(sub.id);
      else if (result === "sent") this.store.touchPushSubscription(sub.id);
      else console.warn(`[push] the ${native[1] === "apns" ? "iOS" : "Android"} notification was not sent`);
      return result;
    }
    const payload = new TextEncoder().encode(JSON.stringify(msg));
    try {
      const res = await fetch(sub.endpoint, {
        method: "POST",
        headers: {
          authorization: await vapidAuthorization(sub.endpoint, this.keys, this.subject),
          "content-encoding": "aes128gcm",
          "content-type": "application/octet-stream",
          ttl: "86400",
          urgency: msg.approvalId || msg.urgent ? "high" : "normal",
        },
        body: encryptPush(payload, fromB64url(sub.p256dh), fromB64url(sub.auth)),
        signal: AbortSignal.timeout(15_000),
      });
      if (res.status === 404 || res.status === 410) {
        this.store.deletePushSubscription(sub.id);
        return "gone";
      }
      if (!res.ok) {
        console.warn(`[push] ${new URL(sub.endpoint).host} answered ${res.status}`);
        return "failed";
      }
      this.store.touchPushSubscription(sub.id);
      return "sent";
    } catch (err) {
      console.warn(`[push] could not reach ${new URL(sub.endpoint).host}: ${err instanceof Error ? err.message : err}`);
      return "failed";
    }
  }
}
