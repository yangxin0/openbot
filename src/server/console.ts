// What the server console stores and applies at runtime: model providers added in
// the app (keys sealed with the vault key), hidden models, the default model,
// and push credentials. A setting given as an environment variable always wins over
// one stored here.

import { createProviderEntry, type Models } from "./agent/models.ts";
import type { ProviderConfig, ProviderType } from "./config.ts";
import type { ProviderRow, Store } from "./db.ts";
import { Apns, Fcm } from "./native-push.ts";
import type { ProxySettings } from "./proxy.ts";
import type { Push } from "./push.ts";
import type { Secret, Vault } from "./vault.ts";

export interface ConsoleDeps {
  store: Store;
  vault: Vault;
  models: Models;
  push: Push;
  config: {
    defaultModel: string;
    defaultModelFromEnv: boolean;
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

/** The proxy a provider is reached through; undefined: none, it connects directly. */
export function proxyOf(d: Pick<ConsoleDeps, "store" | "vault">, providerId: string): ProxySettings | undefined {
  const row = d.store.storedProxy(providerId);
  if (!row) return undefined;
  let password: string | undefined;
  if (row.ciphertext && row.nonce && row.key_id) {
    try {
      password = d.vault.open({ id: `proxy:${providerId}`, ciphertext: row.ciphertext, nonce: row.nonce, key_id: row.key_id }).password;
    } catch {
      // Without its password the proxy refuses, and the provider's card says so. Never around it.
      d.store.addProblem("Models", `The password of the proxy for ${providerId} could not be read. Type it again.`);
    }
  }
  return { kind: row.kind, host: row.host, port: row.port, username: row.username || undefined, password };
}

/** Puts a provider from the environment into the running server again, with the proxy it has now. */
export function addEnvProvider(d: Pick<ConsoleDeps, "store" | "vault" | "models">, p: ProviderConfig) {
  d.models.add(createProviderEntry({ ...p, proxy: proxyOf(d, p.id) }));
}

/** At startup, before any provider is asked anything: those from the environment get their proxies. */
export function applyStoredProxies(d: Pick<ConsoleDeps, "store" | "vault" | "models">, providers: ProviderConfig[]) {
  const proxied = new Set(d.store.storedProxies().map((p) => p.provider_id));
  for (const p of providers) if (proxied.has(p.id)) addEnvProvider(d, p);
}

/** Puts a provider stored in the console into the running server. */
export function addStoredProvider(d: Pick<ConsoleDeps, "store" | "vault" | "models">, row: ProviderRow) {
  d.models.add(
    createProviderEntry({
      id: row.id,
      type: row.type as ProviderType,
      label: row.label,
      // Its own address, said out loud: else the SDK takes the server's ANTHROPIC_BASE_URL, and
      // the key typed here would go there.
      baseUrl: row.base_url ?? (row.type === "anthropic" ? "https://api.anthropic.com" : undefined),
      apiKey: providerKey(d, row),
      models: row.models_json ? (JSON.parse(row.models_json) as string[]) : undefined,
      images: row.images === 1,
      proxy: proxyOf(d, row.id),
    }),
  );
}

/** The models people may not pick (bots already on them keep working). */
export function hiddenModels(store: Store): Set<string> {
  return new Set(JSON.parse(store.setting("models.hidden") ?? "[]") as string[]);
}

/**
 * The model new bots get: OPENBOT_DEFAULT_MODEL, else the console's choice, else the
 * built-in one if this server has it, else the first model one of its providers offers.
 * Only a server without any model yet names a model it does not have (bots made then say
 * what is missing).
 */
export function defaultModel(d: Pick<ConsoleDeps, "store" | "config" | "models">): string {
  if (d.config.defaultModelFromEnv) return d.config.defaultModel;
  const chosen = d.store.setting("models.default");
  if (chosen) return chosen;
  const hidden = hiddenModels(d.store);
  const offered = d.models.list().filter((m) => !hidden.has(m.id));
  return offered.some((m) => m.id === d.config.defaultModel) ? d.config.defaultModel : (offered[0]?.id ?? d.config.defaultModel);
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
}
