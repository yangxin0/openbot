// The vault: encryption, the key file and its rotation, and the write-only API.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import { Store } from "../src/server/db.ts";
import { keyId, loadVaultKeys, newKey, parseKey, rotateKey, Vault, type VaultKeys } from "../src/server/vault.ts";
import type { BotDTO, VaultItemDTO } from "../src/shared/api.ts";

const memoryKeys = (): VaultKeys => {
  const key = newKey();
  return { current: { key, id: keyId(key) }, next: null, source: "memory", file: null };
};

describe("encryption", () => {
  test("a secret round-trips and is bound to its item", () => {
    const vault = new Vault(memoryKeys());
    const sealed = vault.seal("vlt_a", { password: "hunter2" });
    expect(Buffer.from(sealed.ciphertext).toString("utf8")).not.toContain("hunter2");
    expect(vault.open({ id: "vlt_a", ...sealed })).toEqual({ password: "hunter2" });
    // Moving the ciphertext to another item breaks it.
    expect(() => vault.open({ id: "vlt_b", ...sealed })).toThrow("could not be decrypted");
    // So does tampering.
    const bad = Buffer.from(sealed.ciphertext);
    bad[0] ^= 1;
    expect(() => vault.open({ id: "vlt_a", ...sealed, ciphertext: bad })).toThrow("could not be decrypted");
  });

  test("another key gives a clear message", () => {
    const sealed = new Vault(memoryKeys()).seal("vlt_a", { value: "x" });
    expect(() => new Vault(memoryKeys()).open({ id: "vlt_a", ...sealed })).toThrow("encrypted with another key");
  });

  test("keys are 32 bytes in base64 or hex", () => {
    const key = newKey();
    expect(parseKey(key.toString("base64"))).toEqual(key);
    expect(parseKey(key.toString("hex"))).toEqual(key);
    expect(() => parseKey("short")).toThrow("32 bytes");
  });
});

describe("the key file and rotation", () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "openbot-vault-"));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const config = () => ({ dataDir: dir, dbPath: join(dir, "openbot.db") });

  function seed(store: Store, vault: Vault, id: string, secret: Record<string, string>) {
    const user = store.userByName("u") ?? store.createUser("u", "x", true);
    store.createVaultItem({
      id,
      user_id: user.id,
      name: id,
      kind: "secret",
      url: null,
      username: null,
      policy: "ask",
      ...vault.seal(id, secret),
    });
  }

  test("the key file is created once, with mode 600", () => {
    const keys = loadVaultKeys(config(), {});
    expect(keys.source).toBe("file");
    const file = join(dir, "vault.key");
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(loadVaultKeys(config(), {}).current.id).toBe(keys.current.id);
    const env = newKey().toString("base64");
    expect(loadVaultKeys(config(), { OPENBOT_VAULT_KEY: env }).current.id).toBe(keyId(parseKey(env)));
  });

  test("rotation re-encrypts every item and replaces the key file", () => {
    const store = new Store(config().dbPath);
    const before = loadVaultKeys(config(), {});
    seed(store, new Vault(before), "vlt_one", { value: "first" });
    seed(store, new Vault(before), "vlt_two", { value: "second" });
    const { count } = rotateKey(store, before, {});
    expect(count).toBe(2);
    const after = loadVaultKeys(config(), {});
    expect(after.current.id).not.toBe(before.current.id);
    expect(existsSync(join(dir, "vault.key.next"))).toBe(false);
    const vault = new Vault(after);
    expect(store.allVaultItems().map((i) => [i.key_id, vault.open(i).value])).toEqual([
      [after.current.id, "first"],
      [after.current.id, "second"],
    ]);
    store.close();
  });

  test("an interrupted rotation still opens every item and finishes when run again", () => {
    const store = new Store(config().dbPath);
    const old = loadVaultKeys(config(), {});
    // A crash after the new key was written and one item was re-encrypted.
    const next = newKey();
    writeFileSync(join(dir, "vault.key.next"), next.toString("base64"), { mode: 0o600 });
    const nextKey = { key: next, id: keyId(next) };
    const item = store.vaultItem("vlt_one")!;
    store.resealVaultItem(item.id, new Vault(old).seal(item.id, new Vault(old).open(item), nextKey));

    const mixed = loadVaultKeys(config(), {});
    expect(mixed.next?.id).toBe(nextKey.id);
    const vault = new Vault(mixed);
    expect(store.allVaultItems().map((i) => vault.open(i).value)).toEqual(["first", "second"]);

    rotateKey(store, mixed, {});
    const done = loadVaultKeys(config(), {});
    expect(done.current.id).toBe(nextKey.id);
    expect(done.next).toBeNull();
    expect(store.allVaultItems().every((i) => i.key_id === nextKey.id)).toBe(true);
    store.close();
  });

  test("with OPENBOT_VAULT_KEY, the new key comes from OPENBOT_VAULT_NEW_KEY", () => {
    const store = new Store(config().dbPath);
    const fileKeys = loadVaultKeys(config(), {});
    const envKeys: VaultKeys = { ...fileKeys, source: "env", file: null };
    expect(() => rotateKey(store, envKeys, {})).toThrow("OPENBOT_VAULT_NEW_KEY");
    const fresh = newKey();
    const { note } = rotateKey(store, envKeys, { OPENBOT_VAULT_NEW_KEY: fresh.toString("hex") });
    expect(note).toContain("set OPENBOT_VAULT_KEY");
    expect(store.allVaultItems().every((i) => i.key_id === keyId(fresh))).toBe(true);
    // Back to the file key for the CLI test.
    rotateKey(
      store,
      { current: { key: fresh, id: keyId(fresh) }, next: null, source: "env", file: null },
      {
        OPENBOT_VAULT_NEW_KEY: fileKeys.current.key.toString("base64"),
      },
    );
    store.close();
  });

  test("openbot-server vault rotate-key", async () => {
    const before = readFileSync(join(dir, "vault.key"), "utf8");
    const proc = Bun.spawn(["bun", "src/server/main.ts", "vault", "rotate-key"], {
      env: { ...process.env, OPENBOT_DATA: dir, OPENBOT_VAULT_KEY: "" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    expect({ code, err }).toEqual({ code: 0, err: "" });
    expect(out).toContain("Re-encrypted 2 vault item(s).");
    expect(readFileSync(join(dir, "vault.key"), "utf8")).not.toBe(before);
  });
});

describe("the vault API", () => {
  let app: App;
  let cookie = "";
  let bot: BotDTO;

  async function api(method: string, path: string, data?: unknown) {
    const res = await fetch(app.url + path, {
      method,
      headers: { "content-type": "application/json", cookie },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    const setCookie = res.headers.get("set-cookie");
    if (setCookie) cookie = setCookie.split(";")[0];
    const text = await res.text();
    return { status: res.status, text, body: text ? JSON.parse(text) : null };
  }

  beforeAll(async () => {
    app = await startApp({
      ...loadConfig({}),
      port: 0,
      host: "127.0.0.1",
      dbPath: ":memory:",
      mockModel: true,
      defaultModel: "mock/scripted",
    });
    await api("POST", "/api/users", { username: "owner", password: "password123" });
    bot = (await api("POST", "/api/bots", { name: "Banker" })).body;
  });
  afterAll(() => app.stop());

  test("values go in and never come out", async () => {
    const res = await api("POST", "/api/vault", {
      name: "bank",
      kind: "login",
      url: "https://bank.example/login",
      username: "alice",
      password: "correct horse battery",
      botIds: [bot.id],
    });
    expect(res.status).toBe(201);
    const item = res.body as VaultItemDTO;
    expect(item).toMatchObject({
      name: "bank",
      kind: "login",
      url: "https://bank.example/login",
      username: "alice",
      policy: "ask",
      botIds: [bot.id],
      placeholder: "{{vault:bank.password}}",
      lastUsedAt: null,
    });
    for (const path of ["/api/vault", `/api/vault/${item.id}`]) expect((await api("GET", path)).text).not.toContain("correct horse");
    const row = app.store.vaultItem(item.id)!;
    expect(Buffer.from(row.ciphertext).toString("utf8")).not.toContain("correct horse");
    expect(app.vault.open(row)).toEqual({ password: "correct horse battery" });

    // Replacing the value; the reply still has no value in it.
    const patched = await api("PATCH", `/api/vault/${item.id}`, { password: "new secret 42", policy: "allow" });
    expect(patched.text).not.toContain("new secret 42");
    expect(patched.body.policy).toBe("allow");
    expect(app.vault.open(app.store.vaultItem(item.id)!)).toEqual({ password: "new secret 42" });
  });

  test("secrets and notes, names and fields are checked", async () => {
    const secret = await api("POST", "/api/vault", { name: "github-token", kind: "secret", value: "ghp_x" });
    expect(secret.body.placeholder).toBe("{{vault:github-token}}");
    const err = async (method: string, path: string, data: unknown) => {
      const r = await api(method, path, data);
      return [r.status, r.body.error as string] as const;
    };
    expect(await err("POST", "/api/vault", { name: "github-token", kind: "secret", value: "y" })).toEqual([
      409,
      'A vault item named "github-token" exists already.',
    ]);
    expect((await err("POST", "/api/vault", { name: "Bad Name", kind: "secret", value: "y" }))[0]).toBe(400);
    expect(await err("POST", "/api/vault", { name: "empty", kind: "secret" })).toEqual([400, "A secret needs a value."]);
    expect(await err("POST", "/api/vault", { name: "n", kind: "note", text: "t", username: "x" })).toEqual([
      400,
      "Only logins have a URL and a username.",
    ]);
    expect((await err("POST", "/api/vault", { name: "ftp", kind: "login", url: "ftp://x", password: "p" }))[0]).toBe(400);
    expect(await err("PATCH", `/api/vault/${secret.body.id}`, { password: "p" })).toEqual([
      400,
      "A secret has no password; its secret is the value.",
    ]);
  });

  test("access is per bot, ends with the bot, and only your own bots qualify", async () => {
    const other = (await api("POST", "/api/bots", { name: "Other" })).body as BotDTO;
    const item = (await api("POST", "/api/vault", { name: "shared", kind: "secret", value: "v", botIds: [bot.id, other.id] })).body;
    expect(item.botIds.sort()).toEqual([bot.id, other.id].sort());
    await api("DELETE", `/api/bots/${other.id}`);
    expect((await api("GET", `/api/vault/${item.id}`)).body.botIds).toEqual([bot.id]);

    const mallory = app.store.createUser("mallory", "x", false);
    const saved = cookie;
    cookie = `openbot_session=${app.store.createSession(mallory.id, 60_000)}`;
    try {
      expect((await api("GET", "/api/vault")).body).toEqual([]);
      expect((await api("GET", `/api/vault/${item.id}`)).status).toBe(404);
      expect((await api("PATCH", `/api/vault/${item.id}`, { value: "stolen" })).status).toBe(404);
      expect((await api("POST", "/api/vault", { name: "mine", kind: "secret", value: "v", botIds: [bot.id] })).status).toBe(400);
    } finally {
      cookie = saved;
    }
  });

  test("the use log", async () => {
    const item = (await api("POST", "/api/vault", { name: "logged", kind: "secret", value: "v", botIds: [bot.id] })).body as VaultItemDTO;
    expect((await api("GET", `/api/vault/${item.id}/uses`)).body).toEqual([]);
    app.store.addVaultUse({ item_id: item.id, bot_id: bot.id, bot_name: bot.name, thread_id: "main", tool: "shell", outcome: "approved" });
    const uses = (await api("GET", `/api/vault/${item.id}/uses`)).body;
    expect(uses).toMatchObject([{ botId: bot.id, botName: "Banker", threadId: "main", tool: "shell", outcome: "approved" }]);
    expect((await api("GET", `/api/vault/${item.id}`)).body.lastUsedAt).toBe(uses[0].createdAt);
    expect((await api("DELETE", `/api/vault/${item.id}`)).status).toBe(204);
    expect((await api("GET", `/api/vault/${item.id}/uses`)).status).toBe(404);
  });
});
