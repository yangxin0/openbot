// The server console's API: accounts, invites, the sign-up policy and the overview.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import type { AdminUserDTO, BotDTO, ServerOverviewDTO } from "../src/shared/api.ts";

let app: App;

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

afterAll(() => app.stop());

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
