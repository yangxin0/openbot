// What the server console stores and applies at runtime: model providers added in
// the app (keys sealed with the vault key), hidden models, the default model,
// push credentials and who may connect from other servers. A setting given as an
// environment variable always wins over one stored here.

import { createProvider, type Models } from "./agent/providers/index.ts";
import type { ProviderType } from "./config.ts";
import type { ProviderRow, Store } from "./db.ts";
import type { Peers } from "./federation/peers.ts";
import { Apns, Fcm } from "./native-push.ts";
import type { Push } from "./push.ts";
import type { Secret, Vault } from "./vault.ts";

export interface ConsoleDeps {
  store: Store;
  vault: Vault;
  models: Models;
  push: Push;
  peers: Peers;
  config: {
    defaultModel: string;
    defaultModelFromEnv: boolean;
    federation: "off" | "allowlist" | "open";
    federationFromEnv: boolean;
    apns: unknown;
    fcm: unknown;
  };
}

/** A setting sealed with the vault key (push credentials). */
export function sealSetting(d: Pick<ConsoleDeps, "store" | "vault">, key: string, secret: Secret | null) {
  if (!secret) return d.store.setSetting(key, null);
  const sealed = d.vault.seal(`setting:${key}`, secret);
  d.store.setSetting(
    key,
    JSON.stringify({
      c: Buffer.from(sealed.ciphertext).toString("base64"),
      n: Buffer.from(sealed.nonce).toString("base64"),
      k: sealed.key_id,
    }),
  );
}

export function openSetting(d: Pick<ConsoleDeps, "store" | "vault">, key: string): Secret | null {
  const raw = d.store.setting(key);
  if (!raw) return null;
  const s = JSON.parse(raw) as { c: string; n: string; k: string };
  return d.vault.open({ id: `setting:${key}`, ciphertext: Buffer.from(s.c, "base64"), nonce: Buffer.from(s.n, "base64"), key_id: s.k });
}

/** A provider's API key, opened from its sealed copy. */
export function providerKey(d: Pick<ConsoleDeps, "vault">, row: ProviderRow): string | undefined {
  if (!row.ciphertext || !row.nonce || !row.key_id) return undefined;
  return d.vault.open({ id: `provider:${row.id}`, ciphertext: row.ciphertext, nonce: row.nonce, key_id: row.key_id }).key;
}

/** Puts a provider stored in the console into the running server. */
export function addStoredProvider(d: Pick<ConsoleDeps, "vault" | "models">, row: ProviderRow) {
  d.models.add(
    createProvider({
      id: row.id,
      type: row.type as ProviderType,
      label: row.label,
      baseUrl: row.base_url ?? undefined,
      apiKey: providerKey(d, row),
      models: row.models_json ? (JSON.parse(row.models_json) as string[]) : undefined,
      images: row.images === 1,
    }),
  );
}

/** The models people may not pick (bots already on them keep working). */
export function hiddenModels(store: Store): Set<string> {
  return new Set(JSON.parse(store.setting("models.hidden") ?? "[]") as string[]);
}

/** The model new bots get: OPENBOT_DEFAULT_MODEL, else the console's choice, else the built-in one. */
export function defaultModel(d: Pick<ConsoleDeps, "store" | "config">): string {
  if (d.config.defaultModelFromEnv) return d.config.defaultModel;
  return d.store.setting("models.default") ?? d.config.defaultModel;
}

/** Push to the phone apps from credentials saved in the console (environment variables win). */
export function applyPush(d: ConsoleDeps) {
  if (!d.config.apns) {
    const a = openSetting(d, "push.apns");
    d.push.native.apns = a
      ? new Apns({
          keyFile: "",
          key: a.key,
          keyId: a.keyId,
          teamId: a.teamId,
          topic: a.topic,
          host: a.sandbox === "1" ? "https://api.sandbox.push.apple.com" : "https://api.push.apple.com",
        })
      : null;
  }
  if (!d.config.fcm) {
    const f = openSetting(d, "push.fcm");
    d.push.native.fcm = f ? new Fcm(f.serviceAccount, "https://fcm.googleapis.com") : null;
  }
}

/** Who may connect from other servers: OPENBOT_FEDERATION, else the console's choice. */
export function applyFederation(d: ConsoleDeps) {
  if (d.config.federationFromEnv) return;
  const mode = d.store.setting("federation");
  if (mode === "off" || mode === "allowlist" || mode === "open") d.peers.setMode(mode);
}

/** At startup: everything the console stored. A stored item that cannot be used is reported, not fatal. */
export async function applyStoredSettings(d: ConsoleDeps) {
  for (const row of d.store.storedProviders()) {
    try {
      addStoredProvider(d, row);
    } catch (err) {
      d.store.addProblem("Models", `The provider ${row.label} could not be loaded: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (d.store.storedProviders().length) await d.models.refresh();
  try {
    applyPush(d);
  } catch (err) {
    d.store.addProblem("Push", `Saved push credentials could not be used: ${err instanceof Error ? err.message : String(err)}`);
  }
  applyFederation(d);
}
