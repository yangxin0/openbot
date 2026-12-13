// End to end: a real computer agent drives a real (headless) browser for a bot.
// The mock model writes browser scripts; a click asks for approval per site, right
// before it, and "always on this site" is remembered. Its owner watches it as video that the
// bot's own browser makes: the offer and the answer pass the real server, the video does not.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Subprocess } from "bun";
import { type Browser, chromium } from "playwright-core";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import type { ApprovalDTO, BotDTO, ComputerDTO, MessageDTO } from "../src/shared/api.ts";
import { watchThrough } from "./fixtures/video-peer.ts";

const chrome = detectBrowser(null, realEnv());
const hasBrowser = chrome !== null;
/** The owner's device: a Chrome whose pages watch as the web app does. */
let viewers: Browser;
let app: App;
let site: ReturnType<typeof Bun.serve>;
let dir: string;
let cookie = "";
let agent: Subprocess | null = null;

async function api(method: string, path: string, body?: unknown) {
  const res = await fetch(app.url + path, {
    method,
    headers: { "content-type": "application/json", cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const sc = res.headers.get("set-cookie");
  if (sc) cookie = sc.split(";")[0];
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function waitFor<T>(what: string, fn: () => Promise<T | undefined | null | false>, ms = 30_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await Bun.sleep(50);
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Sends a message and returns the text of the newest tool result once the bot is idle. */
async function step(bot: BotDTO, text: string, approve?: (card: ApprovalDTO) => Promise<void>): Promise<string> {
  const before = ((await api("GET", `/api/bots/${bot.id}/messages`)).body.messages as MessageDTO[]).length;
  await api("POST", `/api/bots/${bot.id}/inbox`, { text });
  if (approve)
    await approve(await waitFor("an approval card", async () => ((await api("GET", "/api/approvals")).body as ApprovalDTO[])[0]));
  return waitFor("the tool result", async () => {
    const state = (await api("GET", `/api/bots/${bot.id}`)).body.state;
    const msgs = ((await api("GET", `/api/bots/${bot.id}/messages`)).body.messages as MessageDTO[]).slice(before);
    const r = msgs.find((m) => m.role === "toolResult");
    return state === "idle" && r
      ? r.content
          // What the chat shows: the browser's tabs are for the model only.
          .filter((c: any) => c.type === "text" && !c.tabs)
          .map((c: any) => c.text)
          .join("\n")
      : null;
  });
}

beforeAll(async () => {
  if (!hasBrowser) return;
  site = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () =>
      new Response(
        `<!doctype html><title>Counter</title><main><h1>Counter</h1><p id="n">0</p>
         <button onclick="document.getElementById('n').textContent = String(Number(document.getElementById('n').textContent) + 1)">Add one</button></main>`,
        { headers: { "content-type": "text/html" } },
      ),
  });
  dir = realpathSync(mkdtempSync(join(tmpdir(), "openbot-e2e-browser-")));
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
  const joined = Bun.spawn(["bun", "src/computer/main.ts", "join", app.url, body.code, "--name", "web", "--home", home, "--no-run"], {
    stdout: "ignore",
    stderr: "ignore",
  });
  expect(await joined.exited).toBe(0);
  const cfgPath = join(home, "computer.json");
  const cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
  cfg.browser = { headless: true };
  cfg.acp = { claude: { disabled: true }, codex: { disabled: true } };
  writeFileSync(cfgPath, JSON.stringify(cfg));
  agent = Bun.spawn(["bun", "src/computer/main.ts", "run", "--home", home], {
    stdout: "ignore",
    stderr: "ignore",
    env: { ...process.env, OPENBOT_CHECK_AGENTS: "off" },
  });
  viewers = await chromium.launch({ executablePath: chrome?.executable, headless: true });
});

afterAll(async () => {
  if (!hasBrowser) return;
  await viewers?.close();
  agent?.kill("SIGTERM");
  await app.stop();
  site.stop(true);
  rmSync(dir, { recursive: true, force: true });
});

describe.skipIf(!hasBrowser)("browser end to end", () => {
  test("a bot reads a page and clicks a button after a per-site approval", async () => {
    const computer = await waitFor("the computer with a browser", async () => {
      const c = ((await api("GET", "/api/computers")).body as ComputerDTO[])[0];
      return c?.online && c.capabilities.browser ? c : null;
    });
    const bot = (await api("POST", "/api/bots", { name: "Clicker", computerId: computer.id, workspace: join(dir, "ws") })).body as BotDTO;
    const url = `http://127.0.0.1:${site.port}/`;

    // Going there is a look: the page as it is then comes back with the script.
    const page = await step(bot, `/browse await navigate("${url}")`);
    expect(page).toContain("The page now:");
    const ref = /button "Add one" \[(ref_\d+)\]/.exec(page)?.[1];
    expect({ ref: Boolean(ref), page }).toMatchObject({ ref: true });

    // Two clicks and a read in one script: the first click asks, named by the button's label; after
    // "always on this site" the second needs no card.
    const host = `127.0.0.1:${site.port}`;
    const clicked = await step(bot, `/browse await click("${ref}"); await click("${ref}"); return await pageText()`, async (card) => {
      expect(card).toMatchObject({
        group: "browser",
        site: host,
        input: { step: { do: "click", target: { role: "button", name: "Add one" } } },
      });
      await api("PATCH", `/api/approvals/${card.id}`, { decision: "site" });
    });
    expect(clicked).toMatch(/Returned: Counter\s+2\s+Add one/);
    expect((await api("GET", `/api/bots/${bot.id}`)).body.allowedSites).toEqual([host]);
    const last = ((await api("GET", `/api/bots/${bot.id}/messages`)).body.messages as MessageDTO[])
      .filter((m) => m.role === "toolResult")
      .at(-1);
    expect(last?.browser?.steps.map((s) => [s.do, s.target?.name, s.site])).toEqual([
      ["click", "Add one", host],
      ["click", "Add one", host],
      ["text", undefined, host],
    ]);
    expect(last?.content.find((c) => c.page)?.text).toMatch(/^The page now:\n[\s\S]*button "Add one"/);

    // The owner watches the bot's browser: real video, made by the agent's Chrome of its own page,
    // at the page's own size. Nothing of the picture passes the server.
    const view = watchThrough(app.url, cookie, bot.id, viewers);
    const seen = await waitFor("the page as video", async () => view.look());
    expect(seen).toEqual({ width: 1440, height: 900, colour: "white" });
    expect(view.got.map((m) => m.type).sort()).toEqual(["answer", "started", "state"]);
    view.close();
  }, 90_000);

  test("a device finds its direct way to the computer: asked through the server, answered by the agent itself", async () => {
    const computer = ((await api("GET", "/api/computers")).body as ComputerDTO[])[0];
    expect(computer.capabilities.way).toBe(true);
    const { body: relay } = await api("GET", "/api/relay");
    // The device's end, as the web app makes it: the beginning of a connection, for no video.
    const page = await viewers.newPage();
    const offer = await page.evaluate(async (port) => {
      const pc = new RTCPeerConnection({ iceServers: port ? [{ urls: `stun:127.0.0.1:${port}` }] : [] });
      (window as unknown as { pc: RTCPeerConnection }).pc = pc;
      pc.createDataChannel("way");
      await pc.setLocalDescription(await pc.createOffer());
      for (let i = 0; i < 75 && pc.iceGatheringState !== "complete"; i++) await new Promise((r) => setTimeout(r, 20));
      return pc.localDescription?.sdp ?? "";
    }, relay.port as number);
    const asked = await api("POST", `/api/computers/${computer.id}/way-checks`, { sdp: offer });
    expect(asked.status).toBe(201);
    // The agent names an address of this machine to be tried at, and answers there.
    expect(asked.body.sdp).toMatch(/a=candidate:\S+ 1 udp \d+ \S+ \d+ typ host/);
    await page.evaluate(
      (sdp) => (window as unknown as { pc: RTCPeerConnection }).pc.setRemoteDescription({ type: "answer", sdp }),
      asked.body.sdp,
    );
    await page.waitForFunction(
      () => ["connected", "completed"].includes((window as unknown as { pc: RTCPeerConnection }).pc.iceConnectionState),
      null,
      { timeout: 10_000 },
    );
    await page.close();
  }, 60_000);

  test("a view opened before the bot's browser waits for it; a second device gets the picture at once", async () => {
    const computer = ((await api("GET", "/api/computers")).body as ComputerDTO[])[0];
    const bot = (await api("POST", "/api/bots", { name: "Late", computerId: computer.id, workspace: join(dir, "ws") })).body as BotDTO;

    // Nothing to see yet: the view says so and stays open.
    const first = watchThrough(app.url, cookie, bot.id, viewers);
    await waitFor("the reason there is no picture", async () => first.got.find((m) => m.type === "state"));
    expect(first.got.slice(0, 2)).toEqual([
      { type: "started", source: "browser", tab: null, view: expect.any(String), video: { relay: expect.anything() } },
      { type: "state", state: "no-browser" },
    ]);

    // The bot opens its browser: the same view goes live by itself, with a video made then.
    await step(bot, `/browse await navigate("http://127.0.0.1:${site.port}/")`);
    expect(await waitFor("the first picture", async () => first.look())).toMatchObject({ width: 1440, height: 900 });
    expect(first.got.filter((m) => m.type === "state").at(-1)).toEqual({ type: "state", state: "live" });
    expect(first.got.filter((m) => m.type === "video")).toHaveLength(1);
    expect(first.got.some((m) => m.type === "end")).toBe(false);

    // The page sits still now, so nothing new comes of it; who joins gets its picture anyway,
    // in a video of their own, and the first one's goes on.
    await Bun.sleep(1500);
    const second = watchThrough(app.url, cookie, bot.id, viewers);
    expect(await waitFor("the picture for the second viewer", async () => second.look(), 15_000)).toMatchObject({
      width: 1440,
      height: 900,
    });
    expect(await first.viewer()?.state()).toBe("connected");
    first.close();
    second.close();
  }, 90_000);
});
