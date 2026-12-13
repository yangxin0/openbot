// The live view the phone app opens in a web view (PLAN 160g2, the canvas's "Watching on a phone"): a ticket, good
// once and for a minute, takes the app's session there as that web view's own cookie (HttpOnly, gone with the
// view). Only an app without a page may ask for one, only for the live view, and only the app can use it: the
// ticket goes in a header of the web view's first request, which a link from elsewhere cannot send.

import { afterAll, beforeAll, expect, setSystemTime, test } from "bun:test";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";

let app: App;
/** The phone app's session: it sends it as the cookie, with no Origin (a page always sends one). */
let token = "";
const WATCH = "/?window=watch&part=desktop#/bots/bot_x";

const ask = (method: string, path: string, data?: unknown, headers: Record<string, string> = {}) =>
  fetch(app.url + path, {
    method,
    redirect: "manual",
    headers: { "content-type": "application/json", cookie: `openbot_session=${token}`, ...headers },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
const ticket = async (to = WATCH, headers: Record<string, string> = {}) => {
  const res = await ask("POST", "/api/page-tickets", { to }, headers);
  return { status: res.status, body: (await res.json()) as { url?: string; ticket?: string; error?: string } };
};
/** The web view's first request: the ticket in its header, no cookie of its own (unless given). */
const open = (t: string | undefined, headers: Record<string, string> = {}) =>
  fetch(`${app.url}/page-tickets`, { redirect: "manual", headers: { ...(t ? { "x-openbot-page-ticket": t } : {}), ...headers } });
const signIn = async () => {
  const res = await fetch(`${app.url}/api/session`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "alex", password: "password123" }),
  });
  return ((await res.json()) as { token: string }).token;
};

beforeAll(async () => {
  app = await startApp({ ...loadConfig({}), host: "127.0.0.1", port: 0, dbPath: ":memory:", mockModel: true });
  const res = await fetch(`${app.url}/api/users`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "alex", password: "password123" }),
  });
  token = ((await res.json()) as { token: string }).token;
});
afterAll(async () => {
  setSystemTime();
  await app.stop();
});

test("a ticket opens the live view once, signed in with a cookie no script reads and the view does not keep", async () => {
  const made = await ticket();
  expect(made.status).toBe(201);
  expect(made.body.url).toBe("/page-tickets");
  expect(made.body.ticket).toMatch(/^[\w-]{40,}$/);
  const first = await open(made.body.ticket);
  expect(first.status).toBe(303);
  expect(first.headers.get("location")).toBe(WATCH);
  const cookie = first.headers.get("set-cookie") ?? "";
  expect(cookie).toContain(`openbot_session=${token}`);
  expect(cookie).toContain("HttpOnly");
  // Gone when the web view closes; Secure only over https (this one is plain http).
  expect(cookie).not.toContain("Max-Age");
  expect(cookie).not.toContain("Secure");
  expect(first.headers.get("cache-control")).toBe("no-store");
  expect(first.headers.get("referrer-policy")).toBe("no-referrer");
  // Once: the same ticket again opens nothing, and sets nothing.
  const again = await open(made.body.ticket);
  expect(again.status).toBe(410);
  expect(again.headers.get("set-cookie")).toBeNull();
});

test("a link cannot use one: the ticket must come in the web view's header", async () => {
  // Someone mints a ticket of their own and sends a person's browser there: without the header, nothing.
  const made = await ticket();
  const linked = await fetch(`${app.url}/page-tickets?ticket=${made.body.ticket}`, { redirect: "manual" });
  expect(linked.status).toBe(410);
  expect(linked.headers.get("set-cookie")).toBeNull();
  expect((await fetch(`${app.url}/page-tickets/${made.body.ticket}`, { redirect: "manual" })).status).not.toBe(303);
});

test("not over another person's session already in the web view", async () => {
  // Someone else signed in there already (the web view of a phone two people use, say).
  const bob = app.store.createUser("bob", "x", false);
  const bobs = app.store.createSession(bob.id, 60_000, "A browser");
  const made = await ticket();
  const over = await open(made.body.ticket, { cookie: `openbot_session=${bobs}` });
  expect(over.status).toBe(410);
  expect(over.headers.get("set-cookie")).toBeNull();
  // Its own session there already is fine.
  const mine = await ticket();
  expect((await open(mine.body.ticket, { cookie: `openbot_session=${token}` })).status).toBe(303);
});

test("Secure over https", async () => {
  const made = await ticket();
  const res = await open(made.body.ticket, { "x-forwarded-proto": "https" });
  expect(res.status).toBe(303);
  expect(res.headers.get("set-cookie")).toContain("Secure");
});

test("a ticket lasts a minute", async () => {
  const made = await ticket();
  setSystemTime(new Date(Date.now() + 61_000));
  try {
    const late = await open(made.body.ticket);
    expect(late.status).toBe(410);
    expect(late.headers.get("set-cookie")).toBeNull();
  } finally {
    setSystemTime();
  }
});

test("a page cannot ask for one, nor anyone signed out", async () => {
  // Browsers send Origin with every POST: a page's scripts could carry the session to another browser.
  expect((await ticket(WATCH, { origin: app.url })).status).toBe(403);
  expect((await ticket(WATCH, { origin: "null" })).status).toBe(403);
  const signedOut = await fetch(`${app.url}/api/page-tickets`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ to: WATCH }),
  });
  expect(signedOut.status).toBe(401);
});

test("only the live view", async () => {
  for (const to of [
    "/",
    "/#/computers",
    "https://elsewhere.example/?window=watch#/bots/x",
    "//elsewhere.example/?window=watch#/bots/x",
    "/\\elsewhere.example",
    "javascript:alert(1)",
    "/?window=watch#/bots/x\r\nX-Evil: 1",
    "/?window=watch#/bots/中",
    "/?window=bot#/bots/x",
  ])
    expect((await ticket(to)).status).toBe(400);
});

test("five at a time for one person", async () => {
  setSystemTime(new Date(Date.now() + 120_000));
  try {
    for (let i = 0; i < 5; i++) expect((await ticket()).status).toBe(201);
    expect((await ticket()).status).toBe(429);
  } finally {
    setSystemTime();
  }
});

test("a session that went opens nothing", async () => {
  setSystemTime(new Date(Date.now() + 240_000));
  try {
    const made = await ticket();
    // Signed out (here or on another device) before the web view opened it.
    const other = await signIn();
    await ask("DELETE", "/api/session");
    token = other;
    const res = await open(made.body.ticket);
    expect(res.status).toBe(410);
    expect(res.headers.get("set-cookie")).toBeNull();
  } finally {
    setSystemTime();
  }
});

test("a ticket that was never made, or none, opens nothing", async () => {
  expect((await open("x".repeat(43))).status).toBe(410);
  expect((await open(undefined)).status).toBe(410);
});
