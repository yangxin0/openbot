// A server's identity for chats across OpenBot servers: an Ed25519 key pair
// and a public document at /.well-known/openbot. Requests between servers
// are signed over the method, path, time and body, so a server can tell who
// is calling and that nothing was changed or replayed.

import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, type KeyObject, randomBytes, sign, verify } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const FEDERATION_PROTOCOL = 1;
/** Signatures older or newer than this are refused. */
const MAX_SKEW_MS = 5 * 60_000;

export interface Identity {
  /** base64url of the raw 32-byte public key. */
  publicKey: string;
  privateKey: KeyObject;
}

export interface WellKnown {
  name: string;
  url: string;
  publicKey: string;
  protocol: number;
  federation: "off" | "allowlist" | "open";
}

const b64 = (b: Buffer) => b.toString("base64url");

/** <data>/server-key.json (mode 600), or a throwaway key for in-memory databases. */
export function loadIdentity(config: { dataDir: string; dbPath: string }): Identity {
  const make = () => {
    const { privateKey } = generateKeyPairSync("ed25519");
    return privateKey;
  };
  let privateKey: KeyObject;
  if (config.dbPath === ":memory:") privateKey = make();
  else {
    const file = join(config.dataDir, "server-key.json");
    if (existsSync(file)) {
      privateKey = createPrivateKey({
        key: Buffer.from(JSON.parse(readFileSync(file, "utf8")).privateKey, "base64"),
        format: "der",
        type: "pkcs8",
      });
    } else {
      privateKey = make();
      mkdirSync(config.dataDir, { recursive: true });
      writeFileSync(file, JSON.stringify({ privateKey: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64") }), {
        mode: 0o600,
      });
      chmodSync(file, 0o600);
    }
  }
  const raw = createPublicKey(privateKey).export({ format: "der", type: "spki" }).subarray(-32);
  return { publicKey: b64(Buffer.from(raw)), privateKey };
}

/** The normalized form of a server address: its origin, no trailing slash. */
export function serverUrl(raw: string): string | null {
  try {
    const u = new URL(raw.includes("://") ? raw : `https://${raw}`);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    return u.origin;
  } catch {
    return null;
  }
}

/** The host part of a server address, as used in people's addresses (bob@host). */
export const hostOf = (server: string) => new URL(server).host;

export const addressOf = (username: string, server: string) => `${username}@${hostOf(server)}`;

/** "bob@bots.example.com" → the username and the server's address (http only when allowed, for tests). */
export function parseAddress(raw: string, insecure: boolean): { username: string; server: string } | null {
  const m = /^([^@\s/]+)@([^@\s/]+)$/.exec(raw.trim());
  if (!m) return null;
  const server = serverUrl(`${insecure ? "http" : "https"}://${m[2]}`);
  return server ? { username: m[1], server } : null;
}

const canonical = (method: string, path: string, ts: string, nonce: string, body: string) =>
  `${method.toUpperCase()}\n${path}\n${ts}\n${nonce}\n${createHash("sha256").update(body).digest("hex")}`;

/** Headers that sign one request from this server. */
export function signRequest(id: Identity, from: string, method: string, path: string, body = ""): Record<string, string> {
  const ts = String(Date.now());
  // Ed25519 signatures are deterministic: the nonce keeps two requests in the same millisecond apart.
  const nonce = b64(randomBytes(12));
  const sig = sign(null, Buffer.from(canonical(method, path, ts, nonce, body)), id.privateKey);
  return { "x-openbot-server": from, "x-openbot-ts": ts, "x-openbot-nonce": nonce, "x-openbot-signature": b64(sig) };
}

/** Signs a short text (the home server's welcome). */
export function signText(id: Identity, text: string): string {
  return b64(sign(null, Buffer.from(text), id.privateKey));
}

export function verifyText(publicKey: string, text: string, sig: string): boolean {
  try {
    return verify(null, Buffer.from(text), publicKeyFrom(publicKey), Buffer.from(sig, "base64url"));
  } catch {
    return false;
  }
}

/** What the home server signs to prove who it is to a guest that just connected. */
export const welcomeText = (home: string, guest: string, nonce: string) => `openbot-welcome\n${home}\n${guest}\n${nonce}`;

function publicKeyFrom(raw: string): KeyObject {
  // An Ed25519 SPKI is a fixed 12-byte prefix and the 32-byte key.
  const prefix = Buffer.from("302a300506032b6570032100", "hex");
  return createPublicKey({ key: Buffer.concat([prefix, Buffer.from(raw, "base64url")]), format: "der", type: "spki" });
}

export type SignatureCheck = { ok: true; from: string; sig: string } | { ok: false; reason: string };

/** Checks a signed request's headers against the sender's public key. */
export function checkSignature(headers: Headers, method: string, path: string, body: string, publicKey: string): SignatureCheck {
  const from = serverUrl(headers.get("x-openbot-server") ?? "");
  const ts = headers.get("x-openbot-ts") ?? "";
  const sig = headers.get("x-openbot-signature") ?? "";
  const nonce = headers.get("x-openbot-nonce") ?? "";
  if (!from || !ts || !sig || !nonce) return { ok: false, reason: "The request is not signed." };
  if (Math.abs(Date.now() - Number(ts)) > MAX_SKEW_MS) return { ok: false, reason: "The signature is too old or from the future." };
  try {
    if (!verify(null, Buffer.from(canonical(method, path, ts, nonce, body)), publicKeyFrom(publicKey), Buffer.from(sig, "base64url"))) {
      return { ok: false, reason: "The signature does not match." };
    }
  } catch {
    return { ok: false, reason: "The signature does not match." };
  }
  return { ok: true, from, sig };
}
