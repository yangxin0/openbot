// A link end to end (the canvas's "Live view as video" board): a real server, a real computer
// agent with its hidden Chrome, and a signed-in page in an ordinary Chrome as the device. The
// two meet directly, and through the server's relay when every direct way is forbidden.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Browser, type BrowserContext, chromium } from "playwright-core";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import { LINK_CHANNEL, linkIce } from "../src/shared/link.ts";

const chrome = detectBrowser(null, realEnv());
let app: App;
let dir: string;
let agent: ReturnType<typeof Bun.spawn> | undefined;
let browser: Browser;
let context: BrowserContext;
let computerId = "";
let cookie = "";

async function waitFor<T>(fn: () => T | undefined | null | false | Promise<T | undefined | null | false>, ms = 30_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await Bun.sleep(50);
  }
  throw new Error("timed out");
}

const api = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(app.url + path, {
    method,
    headers: { cookie, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.headers.get("set-cookie")) cookie = res.headers.get("set-cookie")!.split(";")[0]!;
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
};

beforeAll(async () => {
  if (!chrome) return;
  dir = mkdtempSync(join(tmpdir(), "openbot-link-"));
  app = await startApp({
    ...loadConfig({}),
    host: "127.0.0.1",
    port: 0,
    dbPath: ":memory:",
    mockModel: true,
    defaultModel: "mock/scripted",
  });
  await api("POST", "/api/users", { username: "owner", password: "password123" });
  const { body } = await api("POST", "/api/pairing-codes", {});
  const home = join(dir, "agent");
  const joined = Bun.spawn(["bun", "src/computer/main.ts", "join", app.url, body.code, "--name", "box", "--home", home, "--no-run"], {
    stdout: "ignore",
    stderr: "ignore",
  });
  expect(await joined.exited).toBe(0);
  const cfgPath = join(home, "computer.json");
  const cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
  cfg.browser = { headless: true };
  cfg.acp = { claude: { disabled: true }, codex: { disabled: true } };
  writeFileSync(cfgPath, JSON.stringify(cfg));
  // A test machine may have no network: the agent's end also offers its loopback address.
  agent = Bun.spawn(["bun", "src/computer/main.ts", "run", "--home", home], {
    stdout: "ignore",
    stderr: "ignore",
    env: { ...process.env, OPENBOT_CHECK_AGENTS: "off", OPENBOT_LINK_LOOPBACK: "1" },
  });
  computerId = (await waitFor(async () => (await api("GET", "/api/computers")).body.find((c: any) => c.online && c.capabilities?.link))).id;
  browser = await chromium.launch({ executablePath: chrome.executable, headless: true, args: ["--allow-loopback-in-peer-connection"] });
  context = await browser.newContext();
  const [name, value] = cookie.split("=");
  await context.addCookies([{ name: name!, value: value!, url: app.url }]);
}, 60_000);

afterAll(async () => {
  if (!chrome) return;
  await browser?.close();
  agent?.kill("SIGTERM");
  await app.stop();
  rmSync(dir, { recursive: true, force: true });
}, 20_000);

/** A page of the server's own address opens a link to the computer and pings over it. */
async function link(n: number) {
  const page = await context.newPage();
  await page.goto(`${app.url}/healthz`);
  const hello = await page.evaluate(
    (id) =>
      new Promise<any>((resolve, reject) => {
        const w = window as any;
        w.ws = new WebSocket(`${location.origin.replace("http", "ws")}/api/computers/${id}/link`);
        w.signals = [];
        w.ws.onmessage = (ev: MessageEvent) => {
          const msg = JSON.parse(ev.data);
          if (msg.type === "hello") resolve(msg);
          else if (msg.type === "end") reject(new Error(msg.reason));
          else if (msg.type === "signal") w.take ? w.take(msg.signal) : w.signals.push(msg.signal);
        };
      }),
    computerId,
  );
  await page.evaluate(
    ([config, name]) => {
      const w = window as any;
      const pc = new RTCPeerConnection(config as RTCConfiguration);
      w.heard = [];
      pc.onicecandidate = (e) =>
        w.ws.send(JSON.stringify({ type: "signal", signal: { candidate: e.candidate ? e.candidate.toJSON() : null } }));
      pc.ondatachannel = (e) => {
        if (e.channel.label !== name) return;
        w.channel = e.channel;
        e.channel.onmessage = (m: MessageEvent) => w.heard.push(JSON.parse(m.data));
      };
      let chain = Promise.resolve();
      w.take = (signal: any) => {
        chain = chain.then(async () => {
          if (!signal.sdp) return void (await pc.addIceCandidate(signal.candidate ?? undefined).catch(() => {}));
          await pc.setRemoteDescription(signal.sdp);
          await pc.setLocalDescription(await pc.createAnswer());
          w.ws.send(JSON.stringify({ type: "signal", signal: { sdp: pc.localDescription!.toJSON() } }));
        });
      };
      for (const s of w.signals.splice(0)) w.take(s);
    },
    [linkIce("127.0.0.1", hello.relay, hello.relayOnly === true), LINK_CHANNEL] as const,
  );
  await page.waitForFunction(() => (window as any).channel?.readyState === "open", null, { timeout: 30_000 });
  await page.evaluate((k) => (window as any).channel.send(JSON.stringify({ t: "ping", n: k })), n);
  await page.waitForFunction((k) => (window as any).heard.some((m: any) => m.t === "pong" && m.n === k), n, { timeout: 10_000 });
  return page;
}

describe.skipIf(!chrome)("a link end to end", () => {
  test("the device and the computer meet directly", async () => {
    const page = await link(1);
    await waitFor(() => app.links.ways(computerId)[0] === "direct");
    // Leaving ends the link on the server.
    await page.close();
    await waitFor(() => app.links.ways(computerId).length === 0);
  }, 60_000);

  test("with every direct way forbidden they meet through the server's relay", async () => {
    app.links.relayOnly = true;
    const before = app.relay!.packets;
    const page = await link(2);
    await waitFor(() => app.links.ways(computerId)[0] === "relay");
    expect(app.relay!.packets).toBeGreaterThan(before);
    app.links.relayOnly = false;
    await page.close();
    await waitFor(() => app.links.ways(computerId).length === 0);
    await waitFor(() => app.relay!.sides === 0);
  }, 60_000);
});
