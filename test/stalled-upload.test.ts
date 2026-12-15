// A request whose link stops for a while. Measured on 15 Dec 2026 between the developer's Mac and
// their server over the tailnet: 3 MB took 217 s, and nothing at all came through for many seconds
// at a time. The server closed a connection after 10 s without a byte (Bun's own limit), the app
// sent the whole message again, and a message with two pictures never arrived (41 tries in a day).

import { afterAll, beforeAll, expect, test } from "bun:test";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import { base64, noisePng } from "./png.ts";
import { FAST, type SlowLink, slowLink } from "./slow-link.ts";

let app: App;
let link: SlowLink;
let cookie = "";

beforeAll(async () => {
  app = await startApp({
    ...loadConfig({}),
    port: 0,
    host: "127.0.0.1",
    dbPath: ":memory:",
    mockModel: true,
    defaultModel: "mock/scripted",
  });
  link = await slowLink(app.url);
  const signup = await fetch(`${app.url}/api/users`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "owner", password: "password123" }),
  });
  cookie = (signup.headers.get("set-cookie") ?? "").split(";")[0];
});

afterAll(async () => {
  link.stop();
  await app.stop();
});

test("a message whose link stops for 12 s on its way still arrives", async () => {
  const bot = await fetch(`${app.url}/api/bots`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json", origin: app.url },
    body: JSON.stringify({ name: "Expenses" }),
  }).then((r) => r.json() as Promise<{ id: string }>);
  const picture = base64(noisePng(480, 480));
  const body = JSON.stringify({
    id: "stalled-message-1",
    text: "Work out the rate again",
    images: [{ mediaType: "image/png", data: picture }],
  });
  expect(body.length).toBeGreaterThan(800_000);

  link.set({ bytesPerSecond: 100_000, delayMs: 0 });
  const sent = fetch(`${link.url}/api/bots/${bot.id}/inbox`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json", origin: link.url },
    body,
  }).catch((err: Error) => err);
  await Bun.sleep(1000);
  expect(link.bytes.up).toBeGreaterThan(50_000);
  expect(link.bytes.up).toBeLessThan(body.length);
  // Nothing comes through, as on the developer's link; then everything does.
  link.set({ bytesPerSecond: 0, delayMs: 0 });
  await Bun.sleep(12_000);
  link.set(FAST);
  const r = await sent;
  expect(r instanceof Error ? r.message : r.status).toBe(202);
}, 30_000);
