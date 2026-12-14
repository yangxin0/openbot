// Push to the iOS and Android apps through fake APNs (HTTP/2) and FCM
// servers: registration, what is sent and how it is signed, tokens that
// are gone, and refusing apps the server is not set up for. Also the share
// entry point the apps and the installed web app use.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createVerify, generateKeyPairSync, verify } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http2 from "node:http2";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import { Apns } from "../src/server/native-push.ts";

const dir = mkdtempSync(join(tmpdir(), "openbot-native-push-"));
const apnsKey = generateKeyPairSync("ec", { namedCurve: "P-256" });
const fcmKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
writeFileSync(join(dir, "AuthKey.p8"), apnsKey.privateKey.export({ type: "pkcs8", format: "pem" }));

const apnsRequests: { headers: http2.IncomingHttpHeaders; body: any }[] = [];
const apnsServer = http2.createServer();
apnsServer.on("stream", (stream: http2.ServerHttp2Stream, headers) => {
  let body = "";
  stream.on("data", (d) => {
    body += d;
  });
  stream.on("end", () => {
    apnsRequests.push({ headers, body: JSON.parse(body) });
    if (String(headers[":path"]).endsWith("/gone-token-0000000000")) {
      stream.respond({ ":status": 410, "content-type": "application/json" });
      return stream.end(JSON.stringify({ reason: "Unregistered" }));
    }
    stream.respond({ ":status": 200, "apns-id": "id-1" });
    stream.end();
  });
});
await new Promise<void>((r) => apnsServer.listen(0, "127.0.0.1", r));
const apnsHost = `http://127.0.0.1:${(apnsServer.address() as { port: number }).port}`;

const fcmRequests: { path: string; auth: string | null; body: any }[] = [];
const assertions: string[] = [];
const fcmServer = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    const path = new URL(req.url).pathname;
    if (path === "/token") {
      const form = new URLSearchParams(await req.text());
      assertions.push(form.get("assertion") ?? "");
      return Response.json({ access_token: "fcm-access-1", expires_in: 3600 });
    }
    const body = await req.json();
    fcmRequests.push({ path, auth: req.headers.get("authorization"), body });
    if (body.message?.token === "gone-android-token-000")
      return Response.json({ error: { status: "NOT_FOUND", message: "UNREGISTERED" } }, { status: 404 });
    return Response.json({ name: "projects/proj/messages/1" });
  },
});
writeFileSync(
  join(dir, "service-account.json"),
  JSON.stringify({
    project_id: "proj",
    client_email: "push@proj.iam.gserviceaccount.com",
    private_key: fcmKey.privateKey.export({ type: "pkcs8", format: "pem" }),
    token_uri: `http://127.0.0.1:${fcmServer.port}/token`,
  }),
);

let app: App;
let cookie = "";
let ownerId = "";

async function api(method: string, path: string, body?: unknown) {
  const res = await fetch(app.url + path, {
    method,
    redirect: "manual",
    headers: { "content-type": "application/json", cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const sc = res.headers.get("set-cookie");
  if (sc) cookie = sc.split(";")[0];
  const text = await res.text();
  return {
    status: res.status,
    headers: res.headers,
    body: text ? JSON.parse(text) : null,
  };
}

async function waitFor<T>(fn: () => T | null | undefined | false, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(20);
  }
}

const jwtParts = (jwt: string) => jwt.split(".").map((p, i) => (i < 2 ? JSON.parse(Buffer.from(p, "base64url").toString()) : p));

beforeAll(async () => {
  app = await startApp({
    ...loadConfig({}),
    port: 0,
    host: "127.0.0.1",
    dbPath: ":memory:",
    mockModel: true,
    defaultModel: "mock/scripted",
    apns: { keyFile: join(dir, "AuthKey.p8"), keyId: "KEY123", teamId: "TEAM456", topic: "dev.openbot.app", host: apnsHost },
    fcm: { serviceAccountFile: join(dir, "service-account.json"), api: `http://127.0.0.1:${fcmServer.port}` },
  });
  await api("POST", "/api/users", { username: "owner", password: "password123" });
  ownerId = app.store.userByName("owner")!.id;
});

afterAll(async () => {
  await app.stop();
  apnsServer.close();
  fcmServer.stop(true);
  rmSync(dir, { recursive: true, force: true });
});

const approvalEvent = (id: string, group = "shell") =>
  ({
    type: "approval",
    approval: {
      id,
      botId: "bot_x",
      threadId: "main",
      group,
      title: "shell: ls",
      tool: "shell",
      input: {},
      site: null,
      toolUseId: "t",
      createdAt: 0,
      expiresAt: 0,
    },
  }) as any;

describe("push to the phone apps", () => {
  test("the apps learn which push the server can send; devices register with their token", async () => {
    expect((await api("GET", "/api/config")).body.nativePush).toEqual({ ios: true, android: true });
    const ios = await api("POST", "/api/push-subscriptions", { platform: "ios", token: "a1b2".repeat(16) });
    expect(ios.status).toBe(201);
    expect(ios.body).toMatchObject({ label: "iPhone app", thisDevice: true });
    const android = await api("POST", "/api/push-subscriptions", {
      platform: "android",
      token: "fcm-token-1234567890:abc",
      label: "Pixel",
    });
    expect(android.body.label).toBe("Pixel");
    expect((await api("POST", "/api/push-subscriptions", { platform: "ios", token: "short" })).status).toBe(400);
    expect((await api("POST", "/api/push-subscriptions", { platform: "windows", token: "a".repeat(30) })).status).toBe(400);
    expect((await api("GET", "/api/push-subscriptions")).body.map((d: any) => d.label)).toEqual(["iPhone app", "Pixel"]);
  });

  test("an approval reaches both apps: signed for APNs and FCM, urgent, with no secrets", async () => {
    app.events.toUser(ownerId, approvalEvent("apr_1"));
    const a = await waitFor(() => apnsRequests[0]);
    expect(a.headers[":path"]).toBe(`/3/device/${"a1b2".repeat(16)}`);
    expect(a.headers["apns-topic"]).toBe("dev.openbot.app");
    expect(a.headers["apns-push-type"]).toBe("alert");
    expect(a.headers["apns-priority"]).toBe("10");
    expect(a.body).toEqual({
      aps: {
        alert: { title: "A bot needs your approval", body: "Allow: shell: ls?" },
        sound: "default",
        "thread-id": "approval",
        category: "APPROVAL",
      },
      url: "#/bots/bot_x",
      approvalId: "apr_1",
    });
    // The provider token is an ES256 JWT from the team, signed with the .p8 key.
    const jwt = String(a.headers.authorization).replace(/^bearer /, "");
    const [head, claims] = jwtParts(jwt);
    expect(head).toEqual({ alg: "ES256", kid: "KEY123" });
    expect(claims.iss).toBe("TEAM456");
    const [h, c, sig] = jwt.split(".");
    expect(
      verify("sha256", Buffer.from(`${h}.${c}`), { key: apnsKey.publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(sig, "base64url")),
    ).toBe(true);

    const f = await waitFor(() => fcmRequests[0]);
    expect(f.path).toBe("/v1/projects/proj/messages:send");
    expect(f.auth).toBe("Bearer fcm-access-1");
    expect(f.body.message).toEqual({
      token: "fcm-token-1234567890:abc",
      notification: { title: "A bot needs your approval", body: "Allow: shell: ls?" },
      data: { url: "#/bots/bot_x", tag: "approval-apr_1", approvalId: "apr_1" },
      android: { priority: "HIGH", notification: { tag: "approval-apr_1" } },
    });
    // The access token came from a JWT signed with the service account's key.
    const [ah, ac, asig] = assertions[0].split(".");
    const verifier = createVerify("RSA-SHA256");
    verifier.update(`${ah}.${ac}`);
    expect(verifier.verify(fcmKey.publicKey, Buffer.from(asig, "base64url"))).toBe(true);
    expect(jwtParts(assertions[0])[1]).toMatchObject({
      iss: "push@proj.iam.gserviceaccount.com",
      scope: "https://www.googleapis.com/auth/firebase.messaging",
    });
  });

  test("the provider token and the access token are reused", async () => {
    app.events.toUser(ownerId, approvalEvent("apr_2"));
    await waitFor(() => apnsRequests.length >= 2 && fcmRequests.length >= 2);
    expect(apnsRequests[1].headers.authorization).toBe(apnsRequests[0].headers.authorization);
    expect(assertions.length).toBe(1);
  });

  test("a desktop approval's Allow is for the task on an iPhone too: its own buttons", async () => {
    app.events.toUser(ownerId, approvalEvent("apr_d", "desktop"));
    const a = await waitFor(() => apnsRequests.find((r) => r.body.approvalId === "apr_d"));
    expect(a.body.aps.category).toBe("APPROVAL_TASK");
    expect(apnsRequests.find((r) => r.body.approvalId === "apr_1")?.body.aps.category).toBe("APPROVAL");
  });

  test("tokens of removed apps are forgotten", async () => {
    await api("POST", "/api/push-subscriptions", { platform: "ios", token: "gone-token-0000000000" });
    await api("POST", "/api/push-subscriptions", { platform: "android", token: "gone-android-token-000" });
    expect((await api("GET", "/api/push-subscriptions")).body.length).toBe(4);
    app.events.toUser(ownerId, approvalEvent("apr_3"));
    await Bun.sleep(300);
    const labels = (await api("GET", "/api/push-subscriptions")).body.map((d: any) => d.label);
    expect(labels).toEqual(["iPhone app", "Pixel"]);
  });

  test("a server not set up for an app refuses its devices", async () => {
    const saved = app.push.native.apns;
    app.push.native.apns = null;
    const res = await api("POST", "/api/push-subscriptions", { platform: "ios", token: "b".repeat(64) });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain("not set up to notify the iOS app");
    expect((await api("GET", "/api/config")).body.nativePush).toEqual({ ios: false, android: true });
    app.push.native.apns = saved;
  });

  test("an unreachable APNs is a failure, not a crash", async () => {
    const offline = new Apns({ keyFile: join(dir, "AuthKey.p8"), keyId: "K", teamId: "T", topic: "x", host: "http://127.0.0.1:9" });
    expect(await offline.send("t".repeat(64), { title: "a", body: "b", url: "#/", tag: "x" })).toBe("failed");
    offline.close();
  });
});

describe("sharing into OpenBot", () => {
  test("the share target opens the web app's share page", async () => {
    const res = await api("GET", "/share?title=Article&text=Read%20this&url=https%3A%2F%2Fexample.com%2Fa&other=x");
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/#/share?title=Article&text=Read+this&url=https%3A%2F%2Fexample.com%2Fa");
    const manifest = (await api("GET", "/manifest.webmanifest")).body;
    expect(manifest.share_target).toEqual({ action: "/share", method: "GET", params: { title: "title", text: "text", url: "url" } });
  });
});
