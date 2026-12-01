// The server console's API: accounts, invites, the sign-up policy and the overview.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import type {
  AdminComputerDTO,
  AdminDataDTO,
  AdminModelsDTO,
  AdminUserDTO,
  BotDTO,
  ConfigDTO,
  ServerOverviewDTO,
} from "../src/shared/api.ts";

let app: App;

// A fake OpenAI-compatible service, so adding a provider never reaches the internet.
const fake = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/v1/models") {
      if (req.headers.get("authorization") !== "Bearer sk-good") return Response.json({ error: { message: "bad key" } }, { status: 401 });
      return Response.json({ data: [{ id: "fake-large" }, { id: "fake-small" }] });
    }
    return new Response("not found", { status: 404 });
  },
});

/** A browser of its own, with its own session cookie. */
function client() {
  let cookie = "";
  return async (method: string, path: string, data?: unknown) => {
    const res = await fetch(app.url + path, {
      method,
      headers: { "content-type": "application/json", cookie },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0];
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
}

const ada = client();

beforeAll(async () => {
  app = await startApp({
    ...loadConfig({}),
    port: 0,
    host: "127.0.0.1",
    dbPath: ":memory:",
    mockModel: true,
    defaultModel: "mock/scripted",
  });
  expect((await ada("POST", "/api/users", { username: "ada", password: "correct horse" })).status).toBe(201);
});

afterAll(async () => {
  await app.stop();
  fake.stop(true);
});

describe("the server console", () => {
  test("invites let one person sign up while sign-up is closed", async () => {
    const stranger = client();
    expect((await stranger("POST", "/api/users", { username: "eve", password: "correct horse" })).status).toBe(403);

    const made = await ada("POST", "/api/invites");
    expect(made.status).toBe(201);
    const token = made.body.url.split("#/invite/")[1];
    expect((await ada("GET", "/api/invites")).body.map((i: { id: string }) => i.id)).toEqual([made.body.id]);
    expect((await stranger("GET", `/api/invite-links/${token}`)).status).toBe(200);

    const ben = client();
    const signed = await ben("POST", "/api/users", { username: "ben", password: "correct horse", invite: token });
    expect(signed.status).toBe(201);
    expect((await ben("GET", "/api/users/me")).body.isAdmin).toBe(false);
    expect((await stranger("POST", "/api/users", { username: "eve", password: "correct horse", invite: token })).status).toBe(403);
    expect((await stranger("GET", `/api/invite-links/${token}`)).status).toBe(404);
    expect((await ada("GET", "/api/invites")).body).toEqual([]);
    // Members cannot use the console.
    expect((await ben("GET", "/api/users")).status).toBe(403);
    expect((await ben("GET", "/api/server")).status).toBe(403);
  });

  test("an admin makes accounts, changes roles, turns accounts off, resets passwords and removes them", async () => {
    const made = await ada("POST", "/api/users", { username: "chen" });
    expect(made.status).toBe(201);
    const { user, password } = made.body as { user: AdminUserDTO; password: string };
    const chen = client();
    expect((await chen("POST", "/api/session", { username: "chen", password })).status).toBe(201);
    await chen("POST", "/api/bots", { name: "Scout" });

    const listed = (await ada("GET", "/api/users")).body as AdminUserDTO[];
    const row = listed.find((u) => u.username === "chen")!;
    expect(row.bots.map((b) => b.name)).toEqual(["Scout"]);
    expect(row.lastActiveAt).not.toBeNull();

    // At least one admin stays.
    const me = listed.find((u) => u.username === "ada")!;
    expect((await ada("PATCH", `/api/users/${me.id}`, { isAdmin: false })).status).toBe(409);
    expect((await ada("PATCH", `/api/users/${user.id}`, { isAdmin: true })).body.isAdmin).toBe(true);
    expect((await ada("PATCH", `/api/users/${user.id}`, { isAdmin: false })).body.isAdmin).toBe(false);
    expect((await ada("PATCH", `/api/users/${me.id}`, { disabled: true })).status).toBe(409);

    // Turned off: signed out, and cannot sign in.
    expect((await ada("PATCH", `/api/users/${user.id}`, { disabled: true })).body.disabled).toBe(true);
    expect((await chen("GET", "/api/users/me")).status).toBe(401);
    expect((await chen("POST", "/api/session", { username: "chen", password })).status).toBe(403);
    await ada("PATCH", `/api/users/${user.id}`, { disabled: false });

    const reset = await ada("POST", `/api/users/${user.id}/password-resets`);
    expect(reset.status).toBe(201);
    expect((await chen("POST", "/api/session", { username: "chen", password })).status).toBe(401);
    expect((await chen("POST", "/api/session", { username: "chen", password: reset.body.password })).status).toBe(201);

    expect((await ada("DELETE", `/api/users/${me.id}`)).status).toBe(409);
    expect((await ada("DELETE", `/api/users/${user.id}`)).status).toBe(204);
    expect((await chen("GET", "/api/users/me")).status).toBe(401);
    expect(app.store.allBots().some((b) => b.name === "Scout")).toBe(false);
  });

  test("the sign-up policy is a setting, unless OPENBOT_SIGNUP sets it", async () => {
    let overview = (await ada("GET", "/api/server")).body as ServerOverviewDTO;
    expect(overview.settings.signup).toEqual({ value: "invite", env: null });
    expect((await ada("PATCH", "/api/server", { signup: "open" })).status).toBe(204);
    expect((await client()("POST", "/api/users", { username: "dana", password: "correct horse" })).status).toBe(201);
    await ada("PATCH", "/api/server", { signup: "invite" });
    expect((await client()("POST", "/api/users", { username: "erin", password: "correct horse" })).status).toBe(403);

    app.config.signupFromEnv = true;
    app.config.signup = "open";
    try {
      overview = (await ada("GET", "/api/server")).body as ServerOverviewDTO;
      expect(overview.settings.signup).toEqual({ value: "open", env: "OPENBOT_SIGNUP" });
      expect((await ada("PATCH", "/api/server", { signup: "invite" })).status).toBe(409);
    } finally {
      app.config.signupFromEnv = false;
      app.config.signup = "first";
    }
  });

  test("the overview counts what runs and shows a failing provider", async () => {
    const bot = (await ada("POST", "/api/bots", { name: "Fragile" })).body as BotDTO;
    await ada("POST", `/api/bots/${bot.id}/inbox`, { text: "/fail the key was rejected" });
    let overview: ServerOverviewDTO | undefined;
    for (let i = 0; i < 100; i++) {
      overview = (await ada("GET", "/api/server")).body as ServerOverviewDTO;
      if (overview.providers.some((p) => p.status === "error")) break;
      await Bun.sleep(20);
    }
    expect(overview!.counts.people).toBeGreaterThanOrEqual(3);
    expect(overview!.counts.bots).toBeGreaterThanOrEqual(1);
    const mock = overview!.providers.find((p) => p.status === "error")!;
    expect(mock.error).toBe("the key was rejected");
    expect(overview!.attention.some((a) => a.section === "models" && a.text.includes("the key was rejected"))).toBe(true);
    expect(overview!.attention.some((a) => a.section === "push")).toBe(true);
  });
});

describe("the server console, part 2", () => {
  test("usage is counted per person and model", async () => {
    const bot = (await ada("POST", "/api/bots", { name: "Counter" })).body as BotDTO;
    await ada("POST", `/api/bots/${bot.id}/inbox`, { text: "hello" });
    let overview: ServerOverviewDTO | undefined;
    for (let i = 0; i < 100; i++) {
      overview = (await ada("GET", "/api/server")).body as ServerOverviewDTO;
      if (overview.usage.some((u) => u.model === "mock/scripted" && u.tokens > 0)) break;
      await Bun.sleep(20);
    }
    expect(overview!.usage.find((u) => u.model === "mock/scripted")!.tokens).toBeGreaterThan(0);
    const me = ((await ada("GET", "/api/users")).body as AdminUserDTO[]).find((u) => u.username === "ada")!;
    expect(me.tokensThisMonth).toBeGreaterThan(0);
  });

  test("providers added in the console are sealed, tested, listed and removed; models can be hidden", async () => {
    const baseUrl = `http://127.0.0.1:${fake.port}/v1`;
    const added = await ada("POST", "/api/server/providers", {
      id: "fakeai",
      label: "Fake AI",
      type: "openai-chat",
      baseUrl,
      apiKey: "sk-good",
    });
    expect(added.status).toBe(201);
    expect(added.body).toMatchObject({ id: "fakeai", source: "console", hasKey: true, models: ["fakeai/fake-large", "fakeai/fake-small"] });
    // The key is sealed in the database.
    const row = app.store.storedProvider("fakeai")!;
    expect(Buffer.from(row.ciphertext!).toString()).not.toContain("sk-good");
    expect((await ada("POST", "/api/server/providers/fakeai/tests")).body).toMatchObject({ ok: true, models: 2 });

    await ada("PATCH", "/api/server/providers/fakeai", { apiKey: "sk-bad" });
    const failed = (await ada("POST", "/api/server/providers/fakeai/tests")).body;
    expect(failed.ok).toBe(false);
    await ada("PATCH", "/api/server/providers/fakeai", { apiKey: "sk-good" });

    // Hidden models leave the pickers; the default model is a setting.
    const models = (await ada("PATCH", "/api/server/models", { hidden: ["fakeai/fake-small"], defaultModel: "fakeai/fake-large" }))
      .body as AdminModelsDTO;
    expect(models.models.find((m) => m.id === "fakeai/fake-small")!.hidden).toBe(true);
    const config = (await ada("GET", "/api/config")).body as ConfigDTO;
    expect(config.models.map((m) => m.id)).toContain("fakeai/fake-large");
    expect(config.models.map((m) => m.id)).not.toContain("fakeai/fake-small");
    expect(config.defaultModel).toBe("fakeai/fake-large");
    expect((await ada("PATCH", "/api/server/providers/anthropic", { label: "x" })).status).toBe(409); // from the environment
    await ada("PATCH", "/api/server/models", { defaultModel: "mock/scripted", hidden: [] });

    expect((await ada("DELETE", "/api/server/providers/fakeai")).status).toBe(204);
    expect(((await ada("GET", "/api/server/models")).body as AdminModelsDTO).providers.some((p) => p.id === "fakeai")).toBe(false);
  });

  test("computers, push, data and problems; a backup; everyone signed out", async () => {
    expect(Array.isArray((await ada("GET", "/api/server/computers")).body as AdminComputerDTO[])).toBe(true);
    const push = (await ada("GET", "/api/server/push")).body;
    expect(push).toMatchObject({ ios: { ready: false, env: null }, android: { ready: false, env: null } });
    expect((await ada("PUT", "/api/server/push/ios", { key: "not a key", keyId: "K", teamId: "T", topic: "app" })).status).toBe(400);
    expect((await ada("GET", "/api/server/push")).body.ios.ready).toBe(false);

    const data = (await ada("GET", "/api/server/data")).body as AdminDataDTO;
    expect(data.vaultKey).toBe("memory");
    expect(data.problems.some((p) => p.text === "the key was rejected")).toBe(true);
    expect((await ada("POST", "/api/server/vault-key-rotations")).status).toBe(409);

    const backup = await fetch(`${app.url}/api/server/backup`, { headers: { cookie: (await signIn()).cookie } });
    expect(backup.status).toBe(200);
    const bytes = new Uint8Array(await backup.arrayBuffer());
    expect(new TextDecoder().decode(bytes.subarray(0, 10))).toBe("openbot.db");
    expect(new TextDecoder().decode(bytes.subarray(512, 527))).toBe("SQLite format 3");

    expect((await ada("DELETE", "/api/server/sessions")).status).toBe(204);
    expect((await ada("GET", "/api/users/me")).status).toBe(401);
    expect((await ada("POST", "/api/session", { username: "ada", password: "correct horse" })).status).toBe(201);
  });
});

/** A fresh session cookie for ada (for requests that are not JSON). */
async function signIn() {
  const res = await fetch(`${app.url}/api/session`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "ada", password: "correct horse" }),
  });
  return { cookie: (res.headers.get("set-cookie") ?? "").split(";")[0] };
}

describe("rotating the vault key from the console", () => {
  test("keys sealed before the rotation still open after it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "openbot-rotate-"));
    const other = await startApp({
      ...loadConfig({ OPENBOT_DATA: dir }),
      port: 0,
      host: "127.0.0.1",
      mockModel: true,
      defaultModel: "mock/scripted",
    });
    try {
      let cookie = "";
      const call = async (method: string, path: string, data?: unknown) => {
        const res = await fetch(other.url + path, {
          method,
          headers: { "content-type": "application/json", cookie },
          body: data === undefined ? undefined : JSON.stringify(data),
        });
        const set = res.headers.get("set-cookie");
        if (set) cookie = set.split(";")[0];
        const text = await res.text();
        return { status: res.status, body: text ? JSON.parse(text) : null };
      };
      await call("POST", "/api/users", { username: "root", password: "correct horse" });
      const baseUrl = `http://127.0.0.1:${fake.port}/v1`;
      await call("POST", "/api/server/providers", { id: "fakeai", label: "Fake AI", type: "openai-chat", baseUrl, apiKey: "sk-good" });
      const before = other.store.storedProvider("fakeai")!.key_id;
      const rotated = await call("POST", "/api/server/vault-key-rotations");
      expect(rotated.status).toBe(201);
      expect(other.store.storedProvider("fakeai")!.key_id).not.toBe(before);
      // The running server seals and opens with the new key.
      await call("PATCH", "/api/server/providers/fakeai", { label: "Fake AI 2" });
      expect((await call("POST", "/api/server/providers/fakeai/tests")).body.ok).toBe(true);
    } finally {
      await other.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
