// Web Push: encryption matches RFC 8291's example, VAPID signatures verify,
// only browser push services are accepted, and events become notifications
// that a fake push service receives and the "browser" (this test) decrypts.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDecipheriv, createECDH, createHmac, randomBytes } from "node:crypto";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import { allowedEndpoint, b64url, encryptPush, fromB64url, loadVapid, vapidAuthorization } from "../src/server/push.ts";
import type { BotDTO, PushDeviceDTO } from "../src/shared/api.ts";
import { scriptedModel } from "./fixtures/scripted-model.ts";

describe("encryption and signing", () => {
  test("matches the worked example of RFC 8291", () => {
    const out = encryptPush(
      fromB64url("V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24"),
      fromB64url("BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4"),
      fromB64url("BTBZMqHH6r4Tts7J_aSIgg"),
      { salt: fromB64url("DGv6ra1nlYgDCS1FRnbzlw"), senderPrivate: fromB64url("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw") },
    );
    expect(b64url(out)).toBe(
      "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
    );
  });

  test("the VAPID token is a valid ES256 JWT for the push service", async () => {
    const keys = loadVapid({ dataDir: "/nowhere", dbPath: ":memory:" });
    const header = await vapidAuthorization("https://fcm.googleapis.com/fcm/send/abc", keys, "mailto:ops@example.com");
    const [, token, k] = /^vapid t=([^,]+), k=(.+)$/.exec(header)!;
    expect(k).toBe(keys.publicKey);
    const [h, c, sig] = token.split(".");
    expect(JSON.parse(Buffer.from(c, "base64url").toString())).toMatchObject({
      aud: "https://fcm.googleapis.com",
      sub: "mailto:ops@example.com",
    });
    const pub = await crypto.subtle.importKey("raw", fromB64url(keys.publicKey), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    expect(
      await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, pub, fromB64url(sig), new TextEncoder().encode(`${h}.${c}`)),
    ).toBe(true);
  });

  test("only the browsers' push services are accepted", () => {
    expect(allowedEndpoint("https://fcm.googleapis.com/fcm/send/x", false)).toBe(true);
    expect(allowedEndpoint("https://web.push.apple.com/abc", false)).toBe(true);
    expect(allowedEndpoint("https://updates.push.services.mozilla.com/wpush/v2/x", false)).toBe(true);
    expect(allowedEndpoint("https://wns2-par02p.notify.windows.com/w/?token=x", false)).toBe(true);
    expect(allowedEndpoint("https://evil.example/fcm.googleapis.com", false)).toBe(false);
    expect(allowedEndpoint("http://fcm.googleapis.com/x", false)).toBe(false);
    expect(allowedEndpoint("http://169.254.169.254/latest", false)).toBe(false);
  });
});

// ---------- a fake push service and a "browser" ----------

const received: { path: string; headers: Headers; body: Uint8Array }[] = [];
const service = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    const path = new URL(req.url).pathname;
    received.push({ path, headers: req.headers, body: new Uint8Array(await req.arrayBuffer()) });
    return new Response(null, { status: path.includes("gone") ? 410 : 201 });
  },
});
afterAll(() => service.stop(true));

/** A browser's push keys, and the receiving half of RFC 8291. */
function browserKeys() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = randomBytes(16);
  return {
    keys: { p256dh: b64url(ecdh.getPublicKey()), auth: b64url(auth) },
    decrypt(body: Uint8Array): any {
      const buf = Buffer.from(body);
      const salt = buf.subarray(0, 16);
      const idlen = buf.readUInt8(20);
      const asPublic = buf.subarray(21, 21 + idlen);
      const hmac = (k: Buffer, d: Buffer) => createHmac("sha256", k).update(d).digest();
      const prkKey = hmac(auth, ecdh.computeSecret(asPublic));
      const ikm = hmac(prkKey, Buffer.concat([Buffer.from("WebPush: info\0"), ecdh.getPublicKey(), asPublic, Buffer.from([1])]));
      const prk = hmac(salt, ikm);
      const cek = hmac(prk, Buffer.from("Content-Encoding: aes128gcm\0\x01")).subarray(0, 16);
      const nonce = hmac(prk, Buffer.from("Content-Encoding: nonce\0\x01")).subarray(0, 12);
      const data = buf.subarray(21 + idlen);
      const d = createDecipheriv("aes-128-gcm", cek, nonce);
      d.setAuthTag(data.subarray(data.length - 16));
      const plain = Buffer.concat([d.update(data.subarray(0, data.length - 16)), d.final()]);
      return JSON.parse(plain.subarray(0, plain.lastIndexOf(2)).toString());
    },
  };
}

let app: App;
let cookie = "";
let bot: BotDTO;

async function api(method: string, path: string, body?: unknown) {
  const res = await fetch(app.url + path, {
    method,
    headers: { "content-type": "application/json", cookie, origin: app.url },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const sc = res.headers.get("set-cookie");
  if (sc) cookie = sc.split(";")[0];
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function waitFor<T>(fn: () => T | undefined | null | false, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = fn();
    if (v) return v;
    await Bun.sleep(20);
  }
  throw new Error("timed out");
}

const at = (path: string) => `http://127.0.0.1:${service.port}${path}`;
const phone = browserKeys();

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
  await api("POST", "/api/users", { username: "owner", password: "password123" });
  bot = (await api("POST", "/api/bots", { name: "Pal" })).body;
});

afterAll(() => app.stop());

describe("notifications", () => {
  let device: PushDeviceDTO;

  test("a device subscribes with the server's key", async () => {
    const { pushPublicKey } = (await api("GET", "/api/config")).body;
    expect(fromB64url(pushPublicKey).length).toBe(65);
    expect((await api("POST", "/api/push-subscriptions", { endpoint: at("/p/phone"), keys: { p256dh: "short", auth: "x" } })).status).toBe(
      400,
    );
    const res = await api("POST", "/api/push-subscriptions", { endpoint: at("/p/phone"), keys: phone.keys, label: "Safari on iPhone" });
    expect(res.status).toBe(201);
    device = res.body;
    expect(device).toMatchObject({
      label: "Safari on iPhone",
      thisDevice: true,
      prefs: { approvals: true, vaultRequests: true, replies: true },
    });
  });

  test("a reply while no tab is open notifies, without its text", async () => {
    await api("POST", `/api/bots/${bot.id}/inbox`, { text: "a private matter" });
    const push = await waitFor(() => received.find((r) => r.path === "/p/phone"));
    expect(push.headers.get("content-encoding")).toBe("aes128gcm");
    expect(push.headers.get("authorization")).toMatch(/^vapid t=.+, k=/);
    const msg = phone.decrypt(push.body);
    expect(msg).toEqual({ title: "Pal replied", body: "Open OpenBot to read it.", url: `#/bots/${bot.id}`, tag: `reply-${bot.id}` });
    expect(JSON.stringify(msg)).not.toContain("private");
  });

  test("with an OpenBot tab open, replies do not notify; the open app gets the notification live", async () => {
    const ws = new WebSocket(`${app.url.replace("http", "ws")}/api/ws`, { headers: { cookie, origin: app.url } } as any);
    const live: any[] = [];
    ws.onmessage = (ev) => live.push(JSON.parse(String(ev.data)));
    await new Promise((r) => (ws.onopen = r));
    // An app says where it is first; from then on it hears what happens.
    ws.send(JSON.stringify({ type: "hello", have: null }));
    await waitFor(() => live.find((e) => e.type === "live"));
    received.length = 0;
    await api("POST", `/api/bots/${bot.id}/inbox`, { text: "while watching" });
    await app.runner.idle(bot.id);
    await Bun.sleep(150);
    expect(received).toEqual([]);
    // The desktop app shows this natively when its window is not in front.
    expect(live.find((e) => e.type === "notification")).toEqual({
      type: "notification",
      kind: "replies",
      title: "Pal replied",
      body: "Open OpenBot to read it.",
      url: `#/bots/${bot.id}`,
      tag: `reply-${bot.id}`,
    });
    ws.close();
    await Bun.sleep(50);
  });

  test("a step of the bot's work is no reply: only its last words notify", async () => {
    // Words and a tool call in one message, as models often answer; then the reply.
    const model = scriptedModel(
      [
        () => ({ text: "Let me note that.", calls: [{ id: "toolu_n", name: "memory_save", input: { text: "tea" } }] }),
        () => ({ text: "Noted." }),
      ],
      "steps",
    );
    app.models.add(model.entry);
    await api("PATCH", `/api/bots/${bot.id}`, { model: "steps/any" });
    received.length = 0;
    await api("POST", `/api/bots/${bot.id}/inbox`, { text: "remember tea" });
    await app.runner.idle(bot.id);
    await waitFor(() => received.find((r) => r.path === "/p/phone"));
    await Bun.sleep(150);
    expect(received.filter((r) => r.path === "/p/phone")).toHaveLength(1);
    await api("PATCH", `/api/bots/${bot.id}`, { model: "mock/scripted" });
  });

  test("approvals carry their id so the notification can answer; preferences are respected", async () => {
    received.length = 0;
    const approval = {
      id: "apr_1",
      botId: bot.id,
      threadId: "main",
      group: "shell",
      title: "shell: ls -la",
      tool: "shell",
      input: {},
      site: null,
      toolUseId: "t",
      createdAt: 0,
      expiresAt: 0,
    };
    app.events.toUser(app.store.userByName("owner")!.id, { type: "approval", approval } as any);
    const push = await waitFor(() => received[0]);
    expect(phone.decrypt(push.body)).toMatchObject({
      title: "Pal needs your approval",
      body: "Allow: shell: ls -la?",
      approvalId: "apr_1",
    });
    expect(push.headers.get("urgency")).toBe("high");
    expect(phone.decrypt(push.body).allowsTask).toBeUndefined();
    // A desktop approval's Allow is for the task, as on its card.
    received.length = 0;
    app.events.toUser(app.store.userByName("owner")!.id, {
      type: "approval",
      approval: { ...approval, id: "apr_d", group: "desktop" },
    } as any);
    expect(phone.decrypt((await waitFor(() => received[0])).body)).toMatchObject({ approvalId: "apr_d", allowsTask: true });

    await api("PATCH", `/api/push-subscriptions/${device.id}`, { prefs: { approvals: false } });
    received.length = 0;
    app.events.toUser(app.store.userByName("owner")!.id, { type: "approval", approval: { ...approval, id: "apr_2" } } as any);
    await Bun.sleep(200);
    expect(received).toEqual([]);
  });

  test("a test notification; a device the push service forgot is removed", async () => {
    received.length = 0;
    expect((await api("POST", `/api/push-subscriptions/${device.id}/test-notifications`)).status).toBe(202);
    expect(phone.decrypt((await waitFor(() => received[0])).body).body).toBe("Notifications work on this device.");

    const old = browserKeys();
    const gone = (await api("POST", "/api/push-subscriptions", { endpoint: at("/p/gone"), keys: old.keys })).body as PushDeviceDTO;
    expect((await api("POST", `/api/push-subscriptions/${gone.id}/test-notifications`)).status).toBe(404);
    expect(((await api("GET", "/api/push-subscriptions")).body as PushDeviceDTO[]).map((d) => d.id)).toEqual([device.id]);
  });

  test("signing out removes the device", async () => {
    await api("DELETE", "/api/session");
    expect(app.store.pushSubscriptions(app.store.userByName("owner")!.id)).toEqual([]);
  });
});
