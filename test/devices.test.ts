// Signed-in devices: listed with a name from the browser, signed out one by
// one or all others at once; a signed-out device loses its notifications.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import type { SessionDTO } from "../src/shared/api.ts";

let app: App;
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";
const ANDROID = "Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36";

async function call(cookie: string, method: string, path: string, body?: unknown, ua = MAC) {
  const res = await fetch(app.url + path, {
    method,
    headers: { "content-type": "application/json", cookie, "user-agent": ua, origin: app.url },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, setCookie: res.headers.get("set-cookie"), body: text ? JSON.parse(text) : null };
}

async function signIn(ua: string): Promise<string> {
  const res = await call("", "POST", "/api/session", { username: "owner", password: "password123" }, ua);
  return res.setCookie!.split(";")[0];
}

beforeAll(async () => {
  app = await startApp({
    ...loadConfig({}),
    port: 0,
    host: "127.0.0.1",
    dbPath: ":memory:",
    mockModel: true,
    defaultModel: "mock/scripted",
    pushAnyEndpoint: true,
  });
  await call("", "POST", "/api/users", { username: "owner", password: "password123" });
});

afterAll(() => app.stop());

test("devices are listed and signed out one by one or all at once", async () => {
  const mac = await signIn(MAC);
  const phone = await signIn(IPHONE);
  const tablet = await signIn(ANDROID);

  const list = (await call(mac, "GET", "/api/sessions")).body as SessionDTO[];
  expect(list.map((s) => s.label).sort()).toEqual(["Chrome on Android", "Chrome on Mac", "Chrome on Mac", "Safari on iPhone or iPad"]);
  expect(list.filter((s) => s.thisDevice)).toHaveLength(1);

  // The phone gets notifications; signing it out from the Mac ends them.
  const keys = { p256dh: Buffer.alloc(65, 4).toString("base64url"), auth: Buffer.alloc(16, 1).toString("base64url") };
  expect(
    (await call(phone, "POST", "/api/push-subscriptions", { endpoint: "https://fcm.googleapis.com/fcm/send/phone", keys }, IPHONE)).status,
  ).toBe(201);
  const phoneSession = list.find((s) => s.label === "Safari on iPhone or iPad")!;
  expect((await call(mac, "DELETE", `/api/sessions/${phoneSession.id}`)).status).toBe(204);
  expect((await call(phone, "GET", "/api/bots", undefined, IPHONE)).status).toBe(401);
  expect(app.store.pushSubscriptions(app.store.userByName("owner")!.id)).toEqual([]);
  expect((await call(mac, "DELETE", `/api/sessions/${phoneSession.id}`)).status).toBe(404);

  // Everywhere else.
  expect((await call(mac, "DELETE", "/api/sessions")).status).toBe(204);
  expect((await call(tablet, "GET", "/api/bots", undefined, ANDROID)).status).toBe(401);
  const left = (await call(mac, "GET", "/api/sessions")).body as SessionDTO[];
  expect(left).toHaveLength(1);
  expect(left[0]).toMatchObject({ thisDevice: true, label: "Chrome on Mac" });

  // Signing out this device clears its cookie.
  const self = await call(mac, "DELETE", `/api/sessions/${left[0].id}`);
  expect(self.setCookie).toContain("Max-Age=0");
  expect((await call(mac, "GET", "/api/bots")).status).toBe(401);
});

test("other people's devices cannot be signed out", async () => {
  const mine = await signIn(MAC);
  const mallory = app.store.createUser("mallory", "x", false);
  const theirs = `openbot_session=${app.store.createSession(mallory.id, 60_000, "Firefox on Linux")}`;
  const myId = ((await call(mine, "GET", "/api/sessions")).body as SessionDTO[])[0].id;
  expect((await call(theirs, "DELETE", `/api/sessions/${myId}`)).status).toBe(404);
  expect((await call(mine, "GET", "/api/bots")).status).toBe(200);
});
