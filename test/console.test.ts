// The server console's API: accounts, invites, the sign-up policy and the overview.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import { proxyOf } from "../src/server/console.ts";
import type { ProxySettings } from "../src/server/proxy.ts";
import type {
  AdminComputerDTO,
  AdminDataDTO,
  AdminModelsDTO,
  AdminProviderDTO,
  AdminUserDTO,
  BotDTO,
  ConfigDTO,
  ServerOverviewDTO,
} from "../src/shared/api.ts";
import { fakeProxy } from "./fixtures/fake-proxy.ts";

let app: App;

// A fake OpenAI-compatible service, so adding a provider never reaches the internet. It lists
// two models and answers a chat message; `asked` keeps what it was asked to answer.
const asked: { model: string; text: string }[] = [];
const fake = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(req) {
    const url = new URL(req.url);
    if (req.headers.get("authorization") !== "Bearer sk-good") return Response.json({ error: { message: "bad key" } }, { status: 401 });
    if (url.pathname === "/v1/models") return Response.json({ data: [{ id: "fake-large" }, { id: "fake-small" }] });
    if (url.pathname === "/v1/chat/completions") {
      const body = (await req.json()) as { model: string; messages: { role: string; content: unknown }[] };
      asked.push({ model: body.model, text: JSON.stringify(body.messages.at(-1)?.content) });
      // A key that may list models but not use this one, as a region block or an empty balance does.
      if (body.model === "fake-small") return Response.json({ error: { message: "this model is not on your plan" } }, { status: 403 });
      const events = [{ choices: [{ delta: { content: "OK" }, finish_reason: "stop" }] }, "[DONE]"];
      return new Response(events.map((e) => `data: ${typeof e === "string" ? e : JSON.stringify(e)}\n\n`).join(""), {
        headers: { "content-type": "text/event-stream" },
      });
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
    // One provider set on the server (its models written by the admin), as OPENBOT_PROVIDERS does.
    ...loadConfig({
      OPENBOT_PROVIDERS: JSON.stringify([
        {
          id: "envai",
          type: "openai-chat",
          label: "Env AI",
          baseUrl: `http://127.0.0.1:${fake.port}/v1`,
          apiKey: "sk-good",
          models: ["env-model"],
        },
      ]),
    }),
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

  test("a card is a provider the server really has: nothing is listed in case it works", async () => {
    const cards = ((await ada("GET", "/api/server/models")).body as AdminModelsDTO).providers;
    // No key for Anthropic was set, so there is no Anthropic card (and no Claude model to pick).
    expect(cards.map((c) => c.id).sort()).toEqual(["envai", "mock"]);
    expect(((await ada("GET", "/api/config")).body as ConfigDTO).models.some((m) => m.id.startsWith("anthropic/"))).toBe(false);

    // The one set on the server names the variable that put it there. Its models were
    // written by the admin and nothing was asked of it yet: its light is not on.
    const env = cards.find((c) => c.id === "envai")!;
    expect(env).toMatchObject({
      source: "env",
      env: "OPENBOT_PROVIDERS",
      hasKey: true,
      status: "unknown",
      error: null,
      models: ["envai/env-model"],
      listed: false,
    });

    // Trying it sends a real message; then the light says what happened.
    asked.length = 0;
    expect((await ada("POST", "/api/server/providers/envai/tests")).body).toMatchObject({ ok: true, model: "Env AI env-model" });
    expect(asked.map((a) => a.model)).toEqual(["env-model"]);
    const after = ((await ada("GET", "/api/server/models")).body as AdminModelsDTO).providers.find((c) => c.id === "envai")!;
    expect(after.status).toBe("ok");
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
    // It was asked for its models when it was added, and answered: its light is on, and the
    // card says the list is the provider's own.
    expect(added.body).toMatchObject({ status: "ok", listed: true, env: null });

    // The test is a real message to one of its models, not a look at a list.
    asked.length = 0;
    const tried = (await ada("POST", "/api/server/providers/fakeai/tests")).body;
    expect(tried).toMatchObject({ ok: true, model: "Fake AI fake-large", error: null });
    expect(tried.ms).toBeGreaterThanOrEqual(0);
    expect(asked).toHaveLength(1);
    expect(asked[0].model).toBe("fake-large");
    expect(asked[0].text).toContain("OK");

    // A key the service rejects: the card says so in the service's words, and offers no models.
    await ada("PATCH", "/api/server/providers/fakeai", { apiKey: "sk-bad" });
    const failed = (await ada("POST", "/api/server/providers/fakeai/tests")).body;
    expect(failed).toMatchObject({ ok: false, model: null, error: "Fake AI answered 401 (bad key)" });
    const card = ((await ada("GET", "/api/server/models")).body as AdminModelsDTO).providers.find((x) => x.id === "fakeai")!;
    expect(card).toMatchObject({ status: "error", error: "Fake AI answered 401 (bad key)", models: [] });
    expect(((await ada("GET", "/api/config")).body as ConfigDTO).models.some((m) => m.id.startsWith("fakeai/"))).toBe(false);
    await ada("PATCH", "/api/server/providers/fakeai", { apiKey: "sk-good" });

    // Listing models is not the same as being able to use them: the default model is the one
    // tried, and its refusal is what the test reports.
    await ada("PATCH", "/api/server/models", { defaultModel: "fakeai/fake-small" });
    const refused = (await ada("POST", "/api/server/providers/fakeai/tests")).body;
    // In pi's words for the API: its status and what the service said.
    expect(refused.ok).toBe(false);
    expect(refused.error).toContain("403");
    expect(refused.error).toContain("this model is not on your plan");

    // Hidden models leave the pickers; the default model is a setting.
    const models = (await ada("PATCH", "/api/server/models", { hidden: ["fakeai/fake-small"], defaultModel: "fakeai/fake-large" }))
      .body as AdminModelsDTO;
    expect(models.models.find((m) => m.id === "fakeai/fake-small")!.hidden).toBe(true);
    const config = (await ada("GET", "/api/config")).body as ConfigDTO;
    expect(config.models.map((m) => m.id)).toContain("fakeai/fake-large");
    expect(config.models.map((m) => m.id)).not.toContain("fakeai/fake-small");
    expect(config.defaultModel).toBe("fakeai/fake-large");
    expect((await ada("PATCH", "/api/server/providers/envai", { label: "x" })).status).toBe(409); // from the environment
    await ada("PATCH", "/api/server/models", { defaultModel: "mock/scripted", hidden: [] });

    expect((await ada("DELETE", "/api/server/providers/fakeai")).status).toBe(204);
    expect(((await ada("GET", "/api/server/models")).body as AdminModelsDTO).providers.some((p) => p.id === "fakeai")).toBe(false);
  });

  test("a provider's proxy: none by default, its password sealed and never sent back, also for one set on the server", async () => {
    const proxy = await fakeProxy("socks5");
    proxy.wants = "ann:s3cret";
    const card = async (id: string) =>
      ((await ada("GET", "/api/server/models")).body as AdminModelsDTO).providers.find((p) => p.id === id) as AdminProviderDTO;
    const tried = async (id: string) => (await ada("POST", `/api/server/providers/${id}/tests`)).body;
    const set = (id: string, over: object | null) =>
      ada("PATCH", `/api/server/providers/${id}`, {
        proxy: over && { kind: "socks5", host: "127.0.0.1", port: proxy.port, username: "ann", ...over },
      });
    try {
      await ada("POST", "/api/server/providers", {
        id: "fakeai",
        label: "Fake AI",
        type: "openai-chat",
        baseUrl: `http://home.example:${fake.port}/v1`,
        apiKey: "sk-good",
      });
      // Directly, as every provider unless told otherwise (and nobody knows that name but the proxy).
      for (const id of ["fakeai", "envai"]) expect((await card(id)).proxy).toBeNull();
      expect(await card("fakeai")).toMatchObject({ status: "error", models: [] });

      const saved = await set("fakeai", { password: "s3cret" });
      expect(saved.body).toMatchObject({ status: "ok", models: ["fakeai/fake-large", "fakeai/fake-small"] });
      expect(saved.body.proxy).toEqual({ kind: "socks5", host: "127.0.0.1", port: proxy.port, username: "ann", hasPassword: true });
      expect(JSON.stringify((await ada("GET", "/api/server/models")).body)).not.toContain("s3cret");
      expect(Buffer.from(app.store.storedProxy("fakeai")!.ciphertext!).toString()).not.toContain("s3cret");
      expect(await tried("fakeai")).toMatchObject({ ok: true });
      expect(proxy.asked.at(-1)).toEqual({ to: `name home.example:${fake.port}`, as: "ann:s3cret" });

      // Other changes keep it, and the same proxy again keeps its password.
      await ada("PATCH", "/api/server/providers/fakeai", { label: "Fake AI" });
      expect((await set("fakeai", {})).body.proxy.hasPassword).toBe(true);
      expect(await tried("fakeai")).toMatchObject({ ok: true });
      // Another place never gets the password that was typed for this one.
      expect((await set("fakeai", { host: "localhost" })).body.proxy.hasPassword).toBe(false);
      expect(await tried("fakeai")).toMatchObject({ ok: false, error: "The proxy refused the user name or password." });

      // One whose key is set on the server: only its proxy is changed here.
      asked.length = 0;
      const before = proxy.asked.length;
      expect((await set("envai", { password: "s3cret" })).body.proxy).toMatchObject({ kind: "socks5", hasPassword: true });
      expect(await tried("envai")).toMatchObject({ ok: true });
      expect(asked).toHaveLength(1);
      expect(proxy.asked.length).toBe(before + 1);
      expect((await ada("PATCH", "/api/server/providers/envai", { proxy: null, label: "x" })).status).toBe(409);

      // It is off: nothing goes around it.
      proxy.stop();
      asked.length = 0;
      expect((await tried("envai")).error).toContain(`The proxy at 127.0.0.1:${proxy.port} `);
      expect(asked).toEqual([]);
      expect((await set("envai", null)).body.proxy).toBeNull();
      expect(await tried("envai")).toMatchObject({ ok: true });

      for (const bad of [
        { host: "a b" },
        { host: "proxy.example/x" },
        { port: 0 },
        { port: 70_000 },
        { kind: "ftp" },
        { username: "a\r\nb" },
        { kind: "http", username: "a:b" },
        { username: "", password: "x" },
        { password: "x".repeat(256) },
      ])
        expect((await set("fakeai", bad)).status).toBe(400);

      await ada("DELETE", "/api/server/providers/fakeai");
      expect(app.store.storedProxy("fakeai")).toBeNull();
    } finally {
      proxy.stop();
    }
  });

  test("Anthropic can be added with a key; it goes to Anthropic, whatever the server's environment says", async () => {
    const proxy = await fakeProxy("socks5");
    // Nothing here reaches the internet: the proxy only writes down where it should go.
    proxy.answer = 5;
    process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${fake.port}`;
    try {
      const add = (over: object) => ada("POST", "/api/server/providers", { label: "Anthropic", type: "anthropic", ...over });
      const noKey = await add({});
      expect([noKey.status, noKey.body.error]).toEqual([400, "Anthropic needs a key."]);
      const added = await add({ apiKey: "sk-ant-x", proxy: { kind: "socks5", host: "127.0.0.1", port: proxy.port } });
      expect(added.status).toBe(201);
      expect(added.body).toMatchObject({
        id: "anthropic",
        type: "anthropic",
        source: "console",
        hasKey: true,
        status: "error",
        error: "The proxy works, but it can't reach api.anthropic.com.",
      });
      expect(new Set(proxy.asked.map((a) => a.to))).toEqual(new Set(["name api.anthropic.com:443"]));
      expect(Buffer.from(app.store.storedProvider("anthropic")!.ciphertext!).toString()).not.toContain("sk-ant-x");
      const again = await add({ apiKey: "sk-ant-y" });
      expect([again.status, again.body.error]).toEqual([409, "A provider with that name is already there. Give this one another name."]);
      expect((await ada("DELETE", "/api/server/providers/anthropic")).status).toBe(204);
    } finally {
      process.env.ANTHROPIC_BASE_URL = undefined;
      delete process.env.ANTHROPIC_BASE_URL;
      proxy.stop();
    }
  }, 30_000);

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

describe("a server without a model provider", () => {
  test("says so to the admin and in the chat; a bot can still be made, and gets a real model once there is one", async () => {
    const bare = await startApp({ ...loadConfig({}), port: 0, host: "127.0.0.1", dbPath: ":memory:" });
    try {
      let cookie = "";
      const call = async (method: string, path: string, data?: unknown) => {
        const res = await fetch(bare.url + path, {
          method,
          headers: { "content-type": "application/json", cookie },
          body: data === undefined ? undefined : JSON.stringify(data),
        });
        const set = res.headers.get("set-cookie");
        if (set) cookie = set.split(";")[0];
        const text = await res.text();
        return { status: res.status, body: text ? JSON.parse(text) : null };
      };
      await call("POST", "/api/users", { username: "ada", password: "correct horse" });
      const models = (await call("GET", "/api/server/models")).body as AdminModelsDTO;
      expect(models.providers).toEqual([]);
      expect(models.models).toEqual([]);
      const overview = (await call("GET", "/api/server")).body as ServerOverviewDTO;
      expect(overview.attention).toContainEqual({
        kind: "provider",
        text: "No model provider yet: bots cannot think without one.",
        section: "models",
      });

      // A bot can be made anyway; asked something, it says what is missing.
      const made = await call("POST", "/api/bots", { name: "Early" });
      expect(made.status).toBe(201);
      await call("POST", `/api/bots/${made.body.id}/inbox`, { text: "hello" });
      await bare.runner.idle(made.body.id);
      const notices = ((await call("GET", `/api/bots/${made.body.id}/messages`)).body.messages as { role: string; content: any[] }[])
        .filter((m) => m.role === "notice")
        .map((m) => m.content[0].text);
      expect(notices).toEqual(["Error: This server has no model provider yet. An admin adds one in the server console, under Models."]);

      // With a provider, new bots get one of its models, not a name of our own.
      const baseUrl = `http://127.0.0.1:${fake.port}/v1`;
      await call("POST", "/api/server/providers", { id: "fakeai", label: "Fake AI", type: "openai-chat", baseUrl, apiKey: "sk-good" });
      expect((await call("GET", "/api/config")).body.defaultModel).toBe("fakeai/fake-large");
      expect((await call("POST", "/api/bots", { name: "Later" })).body.model).toBe("fakeai/fake-large");
      // The bot made before names a provider this server does not have.
      await call("POST", `/api/bots/${made.body.id}/inbox`, { text: "hello again" });
      await bare.runner.idle(made.body.id);
      const again = ((await call("GET", `/api/bots/${made.body.id}/messages`)).body.messages as { role: string; content: any[] }[])
        .filter((m) => m.role === "notice")
        .map((m) => m.content[0].text);
      expect(again.at(-1)).toContain('it has no provider "anthropic". Pick another model in the bot\'s settings.');
    } finally {
      await bare.stop();
    }
  });
});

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
      const proxy = { kind: "http", host: "127.0.0.1", port: 9, username: "ann", password: "s3cret" };
      await call("PATCH", "/api/server/providers/fakeai", { proxy });
      const before = other.store.storedProvider("fakeai")!.key_id;
      const rotated = await call("POST", "/api/server/vault-key-rotations");
      expect(rotated.status).toBe(201);
      expect(other.store.storedProvider("fakeai")!.key_id).not.toBe(before);
      expect(proxyOf(other, "fakeai")).toEqual(proxy as ProxySettings);
      await call("PATCH", "/api/server/providers/fakeai", { proxy: null });
      // The running server seals and opens with the new key.
      await call("PATCH", "/api/server/providers/fakeai", { label: "Fake AI 2" });
      expect((await call("POST", "/api/server/providers/fakeai/tests")).body.ok).toBe(true);
    } finally {
      await other.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("a restart", () => {
  test("a provider set on the server is asked through its proxy from the very first call", async () => {
    const dir = mkdtempSync(join(tmpdir(), "openbot-proxy-"));
    const proxy = await fakeProxy("http");
    // This one lists its models, so it is asked as the server starts.
    const config = () => ({
      ...loadConfig({
        OPENBOT_DATA: dir,
        OPENBOT_PROVIDERS: JSON.stringify([
          { id: "envai", type: "openai-chat", label: "Env AI", baseUrl: `http://127.0.0.1:${fake.port}/v1`, apiKey: "sk-good" },
        ]),
      }),
      port: 0,
      host: "127.0.0.1",
    });
    try {
      const first = await startApp(config());
      first.store.saveProxy({
        provider_id: "envai",
        kind: "http",
        host: "127.0.0.1",
        port: proxy.port,
        username: "",
        ciphertext: null,
        nonce: null,
        key_id: null,
      });
      expect(proxy.asked).toEqual([]);
      await first.stop();
      const second = await startApp(config());
      expect(proxy.asked.map((a) => a.to)).toEqual([`GET http://127.0.0.1:${fake.port}/v1/models`]);
      expect(second.models.list().map((m) => m.id)).toEqual(["envai/fake-large", "envai/fake-small"]);
      await second.stop();
    } finally {
      proxy.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
