// The socket between servers: a guest server dials out to a home server;
// both prove who they are; messages and requests flow both ways; heartbeats,
// reconnects with catch-up, blocking, rate limits. Two servers in one process.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import { signRequest } from "../src/server/federation/identity.ts";
import type { FedMessage } from "../src/server/federation/link.ts";

let home: App;
let guest: App;
const homeConnects: string[] = [];
const guestConnects: string[] = [];
const atGuest: FedMessage[] = [];

async function start(name: string, perMinute = 1200): Promise<App> {
  const app = await startApp(
    {
      ...loadConfig({}),
      port: 0,
      host: "127.0.0.1",
      dbPath: ":memory:",
      mockModel: true,
      defaultModel: "mock/scripted",
      federation: "open",
      federationInsecure: true,
      serverName: name,
    },
    { federationTiming: { hub: { silenceMs: 600, perMinute }, links: { pingMs: 100, firstRetryMs: 50 } } },
  );
  app.config.publicUrl = app.url;
  return app;
}

async function waitFor<T>(fn: () => T | null | undefined | false, ms = 5000): Promise<T> {
  const until = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > until) throw new Error("timed out");
    await Bun.sleep(20);
  }
}

/** A raw connection that never sends a heartbeat. */
async function rawSocket(from: App, to: App): Promise<{ ws: WebSocket; got: FedMessage[]; closed: Promise<number> }> {
  const headers = signRequest(from.peers.identity, from.url, "GET", "/federation/ws");
  const ws = new WebSocket(`${to.url.replace("http", "ws")}/federation/ws`, { headers } as unknown as string[]);
  const got: FedMessage[] = [];
  const closed = new Promise<number>((r) => {
    ws.onclose = (ev) => r(ev.code);
  });
  ws.onmessage = (ev) => got.push(JSON.parse(String(ev.data)));
  await waitFor(() => got.some((m) => m.t === "welcome"));
  return { ws, got, closed };
}

beforeAll(async () => {
  home = await start("Home", 30);
  guest = await start("Guest");
  home.federation.hub.onConnect((peer) => homeConnects.push(peer));
  guest.federation.links.onConnect((h) => guestConnects.push(h));
  guest.federation.links.on("test.push", (_from, msg) => void atGuest.push(msg));
  home.federation.hub.on("test.echo", (peer, msg) => ({ from: peer, said: msg.text }));
  home.federation.hub.on("test.fail", () => {
    throw new Error("That chat does not exist.");
  });
});

afterAll(async () => {
  await guest.stop();
  await home.stop();
});

describe("the federation socket", () => {
  test("a guest server dials out; both sides know who the other is", async () => {
    expect(await guest.federation.links.ensure(home.url)).toBe(home.url);
    await waitFor(() => guest.federation.links.connected(home.url));
    expect(home.federation.hub.connected(guest.url)).toBe(true);
    expect(homeConnects).toEqual([guest.url]);
    expect(guestConnects).toEqual([home.url]);
    // Each pinned the other's key.
    expect(guest.store.federatedServer(home.url)).toMatchObject({ public_key: home.peers.identity.publicKey, status: "allowed" });
    expect(home.store.federatedServer(guest.url)).toMatchObject({ public_key: guest.peers.identity.publicKey, status: "allowed" });
    // Asking again keeps the one connection.
    await guest.federation.links.ensure(home.url);
    await Bun.sleep(100);
    expect(homeConnects.length).toBe(1);
  });

  test("messages from home to guest; requests from guest to home with answers and errors", async () => {
    expect(home.federation.hub.send(guest.url, { t: "test.push", text: "hello" })).toBe(true);
    await waitFor(() => atGuest.length);
    expect(atGuest[0]).toEqual({ t: "test.push", text: "hello" });

    expect(await guest.federation.links.request(home.url, { t: "test.echo", text: "hi" })).toEqual({ from: guest.url, said: "hi" });
    await expect(guest.federation.links.request(home.url, { t: "test.fail" })).rejects.toThrow("That chat does not exist.");
    await expect(guest.federation.links.request(home.url, { t: "nothing.here" })).rejects.toThrow("Unknown request.");
  });

  test("nothing waits for a server that is not connected", async () => {
    expect(home.federation.hub.send("https://elsewhere.example", { t: "x" })).toBe(false);
    expect(guest.federation.links.send("https://elsewhere.example", { t: "x" })).toBe(false);
    await expect(guest.federation.links.request("https://elsewhere.example", { t: "x" })).rejects.toThrow("is not connected right now");
  });

  test("heartbeats keep the link open; a silent connection is closed", async () => {
    await Bun.sleep(1000);
    expect(guest.federation.links.connected(home.url)).toBe(true);
    expect(homeConnects.length).toBe(1);

    const other = await start("Silent");
    try {
      const raw = await rawSocket(other, home);
      expect(await raw.closed).toBe(4002);
    } finally {
      await other.stop();
    }
  });

  test("after a disconnect the guest reconnects and catches up", async () => {
    home.federation.hub.kick(guest.url, "testing");
    await waitFor(() => guestConnects.length === 2);
    expect(guest.federation.links.connected(home.url)).toBe(true);
    expect(home.federation.hub.connected(guest.url)).toBe(true);
    expect(await guest.federation.links.request(home.url, { t: "test.echo", text: "back" })).toMatchObject({ said: "back" });
  });

  test("a home server that cannot prove its key is not trusted", async () => {
    const saved = guest.store.federatedServer(home.url)!.public_key;
    // The guest pinned some other key for this address.
    guest.store.db.query("UPDATE federated_servers SET public_key = ? WHERE url = ?").run(guest.peers.identity.publicKey, home.url);
    home.federation.hub.kick(guest.url, "testing");
    await waitFor(() =>
      guest.federation.links
        .status()
        .find((l) => l.url === home.url)
        ?.error?.includes("did not prove"),
    );
    expect(guest.federation.links.connected(home.url)).toBe(false);
    expect(guestConnects.length).toBe(2);
    guest.store.db.query("UPDATE federated_servers SET public_key = ? WHERE url = ?").run(saved, home.url);
    await waitFor(() => guest.federation.links.connected(home.url), 8000);
    expect(guestConnects.length).toBe(3);
  });

  test("a guest that sends too much is slowed down", async () => {
    const other = await start("Chatty");
    try {
      const raw = await rawSocket(other, home);
      for (let i = 0; i < 40; i++) raw.ws.send(JSON.stringify({ t: "test.echo", rid: `r${i}`, text: String(i) }));
      await waitFor(() => raw.got.filter((m) => m.t === "res").length === 40);
      const res = raw.got.filter((m) => m.t === "res");
      expect(res.filter((m) => m.ok).length).toBe(30);
      expect(res.at(-1)).toEqual({ t: "res", rid: "r39", ok: false, error: "Too many messages; try again in a minute." });
      raw.ws.close();
    } finally {
      await other.stop();
    }
  });

  test("the admin's server list shows connections; blocking disconnects and keeps the server out", async () => {
    const session = home.store.createSession(home.store.createUser("admin", "x", true).id, 60_000);
    const as = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(home.url + path, {
        method,
        headers: { "content-type": "application/json", cookie: `openbot_session=${session}` },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return res.status === 204 ? null : res.json();
    };
    const list = await as("GET", "/api/servers");
    expect(list.servers.find((s: { url: string }) => s.url === guest.url)).toMatchObject({ name: "Guest", connected: true });

    await as("PATCH", `/api/servers/${encodeURIComponent(guest.url)}`, { status: "blocked" });
    await waitFor(() => !home.federation.hub.connected(guest.url));
    await Bun.sleep(400);
    expect(home.federation.hub.connected(guest.url)).toBe(false);
    expect(guest.federation.links.connected(home.url)).toBe(false);

    await as("PATCH", `/api/servers/${encodeURIComponent(guest.url)}`, { status: "allowed" });
    await waitFor(() => guest.federation.links.connected(home.url), 8000);
  });

  test("dropping a link closes it for good; a blocked home server cannot be joined", async () => {
    guest.federation.links.drop(home.url);
    await waitFor(() => !home.federation.hub.connected(guest.url));
    await Bun.sleep(300);
    expect(home.federation.hub.connected(guest.url)).toBe(false);
    expect(guest.federation.links.status()).toEqual([]);

    guest.store.setFederatedServerStatus(home.url, "blocked");
    await expect(guest.federation.links.ensure(home.url)).rejects.toThrow("is blocked here");
    guest.store.setFederatedServerStatus(home.url, "allowed");
  });

  test("without a public address a server does not dial out", async () => {
    const saved = guest.config.publicUrl;
    guest.config.publicUrl = "";
    await expect(guest.federation.links.ensure(home.url)).rejects.toThrow("does not take part");
    guest.config.publicUrl = saved;
  });
});
