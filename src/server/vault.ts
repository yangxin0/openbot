// The vault: logins and secrets that bots can use without the model seeing
// them. Values are encrypted at rest with AES-256-GCM under a server key.
// Bots work unattended, so the server must be able to decrypt: whoever
// controls the server (its data folder or its environment) can read the vault.

import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Store, VaultItemRow } from "./db.ts";

export class VaultError extends Error {}

export interface VaultKey {
  key: Buffer;
  /** A short fingerprint stored with each item, to tell keys apart. */
  id: string;
}

export interface VaultKeys {
  /** New items are sealed with this key. */
  current: VaultKey;
  /** A key from an unfinished rotation (vault.key.next); items may use it. */
  next: VaultKey | null;
  source: "env" | "file" | "memory";
  file: string | null;
}

/** The secret part of an item: { password } for a login, { value } for a secret, { text } for a note. */
export type Secret = Record<string, string>;

export function keyId(key: Buffer): string {
  return createHash("sha256").update(key).digest("hex").slice(0, 12);
}

/** A 32-byte key written as base64 or hex. */
export function parseKey(text: string): Buffer {
  const t = text.trim();
  const key = /^[0-9a-fA-F]{64}$/.test(t) ? Buffer.from(t, "hex") : Buffer.from(t, "base64");
  if (key.length !== 32) throw new VaultError("A vault key must be 32 bytes, written as base64 (44 characters) or hex (64 characters).");
  return key;
}

export const newKey = () => randomBytes(32);
const asKey = (key: Buffer): VaultKey => ({ key, id: keyId(key) });

function readKeyFile(path: string): Buffer {
  if (process.platform !== "win32" && (statSync(path).mode & 0o077) !== 0) {
    console.warn(`Warning: ${path} can be read by other users; run chmod 600 on it.`);
  }
  return parseKey(readFileSync(path, "utf8"));
}

function writeKeyFile(path: string, key: Buffer) {
  writeFileSync(path, `${key.toString("base64")}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
}

/**
 * The server's vault key: OPENBOT_VAULT_KEY, else <data>/vault.key (created on
 * first use with mode 600), or a throwaway key for in-memory databases.
 */
export function loadVaultKeys(
  config: { dataDir: string; dbPath: string },
  env: Record<string, string | undefined> = process.env,
): VaultKeys {
  if (env.OPENBOT_VAULT_KEY) return { current: asKey(parseKey(env.OPENBOT_VAULT_KEY)), next: null, source: "env", file: null };
  if (config.dbPath === ":memory:") return { current: asKey(newKey()), next: null, source: "memory", file: null };
  const file = join(config.dataDir, "vault.key");
  if (!existsSync(file)) {
    mkdirSync(config.dataDir, { recursive: true });
    writeKeyFile(file, newKey());
  }
  const nextFile = `${file}.next`;
  const next = existsSync(nextFile) ? asKey(readKeyFile(nextFile)) : null;
  if (next) console.warn("Warning: a vault key rotation did not finish. Run `openbot-server vault rotate-key` again.");
  return { current: asKey(readKeyFile(file)), next, source: "file", file };
}

export class Vault {
  constructor(private keys: VaultKeys) {}

  /** After a key rotation in the running server: seal with the new key from now on. */
  reload(keys: VaultKeys) {
    this.keys = keys;
  }

  get keySource(): VaultKeys["source"] {
    return this.keys.source;
  }

  /** The keys, for a rotation. */
  get currentKeys(): VaultKeys {
    return this.keys;
  }

  get keyId(): string {
    return this.keys.current.id;
  }

  /** Encrypts a secret for one item; the item id is bound in, so ciphertexts cannot be swapped. */
  seal(itemId: string, secret: Secret, key: VaultKey = this.keys.current): Pick<VaultItemRow, "ciphertext" | "nonce" | "key_id"> {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key.key, nonce);
    cipher.setAAD(Buffer.from(itemId));
    const body = Buffer.concat([cipher.update(JSON.stringify(secret), "utf8"), cipher.final(), cipher.getAuthTag()]);
    return { ciphertext: body, nonce, key_id: key.id };
  }

  open(item: Pick<VaultItemRow, "id" | "ciphertext" | "nonce" | "key_id">): Secret {
    const key = [this.keys.current, this.keys.next].find((k) => k?.id === item.key_id);
    if (!key) {
      throw new VaultError(
        `The vault item was encrypted with another key (${item.key_id}); this server has ${this.keys.current.id}. Restore vault.key or set OPENBOT_VAULT_KEY.`,
      );
    }
    const data = Buffer.from(item.ciphertext);
    const decipher = createDecipheriv("aes-256-gcm", key.key, Buffer.from(item.nonce));
    decipher.setAAD(Buffer.from(item.id));
    decipher.setAuthTag(data.subarray(data.length - 16));
    try {
      return JSON.parse(Buffer.concat([decipher.update(data.subarray(0, data.length - 16)), decipher.final()]).toString("utf8")) as Secret;
    } catch {
      throw new VaultError("A vault item could not be decrypted; it was changed or damaged.");
    }
  }
}

/** Settings the server console keeps sealed with the vault key. */
export const SEALED_SETTINGS = ["push.apns", "push.fcm"];

/**
 * Re-encrypts every item under a new key. With the key file, the new key is
 * written to vault.key.next first and moved over vault.key only after the
 * database has committed, so a crash in between loses nothing (both keys are
 * read until the rotation is run again). With OPENBOT_VAULT_KEY, the new key
 * comes from OPENBOT_VAULT_NEW_KEY and the operator swaps the variables.
 */
export function rotateKey(
  store: Store,
  keys: VaultKeys,
  env: Record<string, string | undefined> = process.env,
): { count: number; note: string } {
  let next: VaultKey;
  if (keys.source === "env") {
    if (!env.OPENBOT_VAULT_NEW_KEY) {
      throw new VaultError("OPENBOT_VAULT_KEY is set, so pass the new key in OPENBOT_VAULT_NEW_KEY (32 bytes, base64 or hex).");
    }
    next = asKey(parseKey(env.OPENBOT_VAULT_NEW_KEY));
  } else if (keys.source === "file" && keys.file) {
    next = keys.next ?? asKey(newKey());
    if (!keys.next) writeKeyFile(`${keys.file}.next`, next.key);
  } else {
    throw new VaultError("An in-memory database has no vault key to rotate.");
  }
  const vault = new Vault(keys);
  const items = store.allVaultItems();
  // Channel credentials are sealed with the same key.
  const channels = store.allChannels();
  store.db.transaction(() => {
    for (const item of items) {
      if (item.key_id === next.id) continue;
      store.resealVaultItem(item.id, vault.seal(item.id, vault.open(item), next));
    }
    for (const ch of channels) {
      if (ch.key_id === next.id) continue;
      store.resealChannel(ch.id, vault.seal(ch.id, vault.open(ch), next));
    }
    // Keys of providers added in the server console, and its sealed settings.
    for (const p of store.storedProviders()) {
      if (!p.ciphertext || !p.nonce || !p.key_id || p.key_id === next.id) continue;
      const id = `provider:${p.id}`;
      const sealed = vault.seal(id, vault.open({ id, ciphertext: p.ciphertext, nonce: p.nonce, key_id: p.key_id }), next);
      store.resealProvider(p.id, sealed as { ciphertext: Uint8Array; nonce: Uint8Array; key_id: string });
    }
    for (const p of store.storedProxies()) {
      if (!p.ciphertext || !p.nonce || !p.key_id || p.key_id === next.id) continue;
      const id = `proxy:${p.provider_id}`;
      const sealed = vault.seal(id, vault.open({ id, ciphertext: p.ciphertext, nonce: p.nonce, key_id: p.key_id }), next);
      store.saveProxy({ ...p, ...(sealed as { ciphertext: Uint8Array; nonce: Uint8Array; key_id: string }) });
    }
    for (const key of SEALED_SETTINGS) {
      const raw = store.setting(key);
      if (!raw) continue;
      const s = JSON.parse(raw) as { c: string; n: string; k: string };
      if (s.k === next.id) continue;
      const id = `setting:${key}`;
      const secret = vault.open({ id, ciphertext: Buffer.from(s.c, "base64"), nonce: Buffer.from(s.n, "base64"), key_id: s.k });
      const sealed = vault.seal(id, secret, next);
      store.setSetting(
        key,
        JSON.stringify({
          c: Buffer.from(sealed.ciphertext).toString("base64"),
          n: Buffer.from(sealed.nonce).toString("base64"),
          k: sealed.key_id,
        }),
      );
    }
  })();
  if (keys.source === "file" && keys.file) {
    renameSync(`${keys.file}.next`, keys.file);
    rmSync(`${keys.file}.next`, { force: true });
    return { count: items.length, note: `The new key is in ${keys.file}. Restart the server.` };
  }
  return { count: items.length, note: "Now set OPENBOT_VAULT_KEY to the new key, remove OPENBOT_VAULT_NEW_KEY, and restart the server." };
}
