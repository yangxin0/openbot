// Server identity and discovery for chats across servers: keys, the public
// document, signed requests (no tampering, no replays), and the admin's list
// of servers (allowlist, open, blocked, pinned keys). Three servers in one
// process.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import { checkSignature, loadIdentity, serverUrl, signRequest } from "../src/server/federation/identity.ts";

let open: App;
let strict: App;
let other: App;
const sessions = new Map<App, string>();

async function start(federation: "open" | "allowlist", name: string): Promise<App> {
  const app = await startApp({
    ...loadConfig({}),
    port: 0,
    host: "127.0.0.1",
    dbPath: ":memory:",
    mockModel: true,
    defaultModel: "mock/scripted",
    federation,
    federationInsecure: true,
    serverName: name,
  });
  app.config.publicUrl = app.url;
  sessions.set(app, app.store.createSession(app.store.createUser("admin", "x", true).id, 3_600_000));
  return app;
}

async function as(app: App, method: string, path: string, body?: unknown, admin = true) {
  const session = admin
    ? sessions.get(app)!
    : app.store.createSession((app.store.userByName("guest") ?? app.store.createUser("guest", "x", false)).id, 60_000);
  const res = await fetch(app.url + path, {
    method,
    headers: { "content-type": "application/json", cookie: `openbot_session=${session}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const ping = async (from: App, to: App) => {
  const res = await from.peers.request(to.url, "GET", "/federation/ping");
  return { status: res.status, body: await res.json() };
};

beforeAll(async () => {
  open = await start("open", "Open");
  strict = await start("allowlist", "Strict");
  other = await start("open", "Other");
});

afterAll(async () => {
  for (const app of [open, strict, other]) await app.stop();
});

describe("identity", () => {
  test("signatures cover the method, path, time and body", () => {
    const id = loadIdentity({ dataDir: "/nowhere", dbPath: ":memory:" });
    const headers = new Headers(signRequest(id, "https://a.example", "POST", "/federation/x", '{"a":1}'));
    expect(checkSignature(headers, "POST", "/federation/x", '{"a":1}', id.publicKey)).toMatchObject({
      ok: true,
      from: "https://a.example",
    });
    expect(checkSignature(headers, "POST", "/federation/x", '{"a":2}', id.publicKey)).toEqual({
      ok: false,
      reason: "The signature does not match.",
    });
    expect(checkSignature(headers, "POST", "/federation/y", '{"a":1}', id.publicKey).ok).toBe(false);
    const other = loadIdentity({ dataDir: "/nowhere", dbPath: ":memory:" });
    expect(checkSignature(headers, "POST", "/federation/x", '{"a":1}', other.publicKey).ok).toBe(false);
    headers.set("x-openbot-ts", String(Date.now() - 10 * 60_000));
    expect(checkSignature(headers, "POST", "/federation/x", '{"a":1}', id.publicKey)).toEqual({
      ok: false,
      reason: "The signature is too old or from the future.",
    });
  });

  test("the key is kept in the data folder with mode 600", () => {
    const dir = mkdtempSync(join(tmpdir(), "openbot-fed-"));
    try {
      const a = loadIdentity({ dataDir: dir, dbPath: join(dir, "openbot.db") });
      const b = loadIdentity({ dataDir: dir, dbPath: join(dir, "openbot.db") });
      expect(b.publicKey).toBe(a.publicKey);
      if (process.platform !== "win32") expect(statSync(join(dir, "server-key.json")).mode & 0o777).toBe(0o600);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("addresses are normalized to their origin", () => {
    expect(serverUrl("bots.example.com")).toBe("https://bots.example.com");
    expect(serverUrl("https://bots.example.com/path/")).toBe("https://bots.example.com");
    expect(serverUrl("ftp://x")).toBeNull();
  });

  test("the public document, and off without a public address", async () => {
    const doc = await (await fetch(`${open.url}/.well-known/openbot`)).json();
    expect(doc).toEqual({ name: "Open", url: open.url, publicKey: open.peers.identity.publicKey, protocol: 1, federation: "open" });
    const saved = open.config.publicUrl;
    open.config.publicUrl = "";
    expect((await (await fetch(`${open.url}/.well-known/openbot`)).json()).federation).toBe("off");
    open.config.publicUrl = saved;
  });
});

describe("who may connect", () => {
  test("in allowlist mode an unknown server waits for the admin", async () => {
    const first = await ping(open, strict);
    expect(first).toEqual({ status: 403, body: { error: "This server is waiting for the admin's approval here." } });
    const list = (await as(strict, "GET", "/api/servers")).body;
    expect(list.self).toMatchObject({ name: "Strict", federation: "allowlist" });
    expect(list.servers).toMatchObject([{ url: open.url, name: "Open", status: "pending", publicKey: open.peers.identity.publicKey }]);
    expect((await as(strict, "GET", "/api/servers", undefined, false)).status).toBe(403);

    await as(strict, "PATCH", `/api/servers/${encodeURIComponent(open.url)}`, { status: "allowed" });
    expect(await ping(open, strict)).toEqual({ status: 200, body: { ok: true, server: strict.url, you: open.url } });
  });

  test("in open mode servers are welcome; a replayed request is refused", async () => {
    expect((await ping(strict, open)).status).toBe(200);
    const headers = signRequest(strict.peers.identity, strict.url, "GET", "/federation/ping");
    expect((await fetch(`${open.url}/federation/ping`, { headers })).status).toBe(200);
    const again = await fetch(`${open.url}/federation/ping`, { headers });
    expect(again.status).toBe(401);
    expect((await again.json()).error).toBe("This request was already received.");
  });

  test("a blocked server is refused; a changed key is refused", async () => {
    await as(open, "PATCH", `/api/servers/${encodeURIComponent(strict.url)}`, { status: "blocked" });
    expect((await ping(strict, open)).body.error).toBe("This server is blocked here.");
    await as(open, "PATCH", `/api/servers/${encodeURIComponent(strict.url)}`, { status: "allowed" });

    // "other" is known; later its address shows a different key (say, someone else took it over).
    expect((await as(open, "POST", "/api/servers", { url: other.url })).status).toBe(201);
    open.store.db.query("UPDATE federated_servers SET public_key = ? WHERE url = ?").run(open.peers.identity.publicKey, other.url);
    await as(open, "POST", "/api/servers", { url: other.url }).then((r) => expect(r.status).toBe(409));
    expect((await ping(other, open)).body.error).toBe("The signature does not match.");
    open.store.deleteFederatedServer(other.url);
    expect((await as(open, "POST", "/api/servers", { url: other.url })).body).toMatchObject({ url: other.url, status: "allowed" });
    expect((await ping(other, open)).status).toBe(200);
  });

  test("unsigned requests, and unreachable servers", async () => {
    expect((await fetch(`${open.url}/federation/ping`)).status).toBe(401);
    expect((await as(open, "POST", "/api/servers", { url: "http://127.0.0.1:9" })).status).toBe(502);
  });
});
