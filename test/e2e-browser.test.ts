// End to end: a real computer agent drives a real (headless) browser for a bot.
// The mock model uses the browser function tool; clicking asks for approval
// per site, and "always on this site" is remembered.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Subprocess } from "bun";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import type { ApprovalDTO, BotDTO, ComputerDTO, MessageDTO } from "../src/shared/api.ts";

const hasBrowser = detectBrowser(null, realEnv()) !== null;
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
    const r = msgs.flatMap((m) => m.content).find((b: any) => b.type === "tool_result");
    return state === "idle" && r
      ? r.content
          .filter((c: any) => c.type === "text")
          .map((c: any) => c.text)
          .join("\n")
      : null;
  });
}

beforeAll(async () => {
  if (!hasBrowser) return;
  site = Bun.serve({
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
});

afterAll(async () => {
  if (!hasBrowser) return;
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

    expect(await step(bot, `/browse navigate {"url":"${url}"}`)).toContain(`Navigated to ${url}`);
    const page = await step(bot, "/browse read_page {}");
    const ref = /button "Add one" \[(ref_\d+)\]/.exec(page)?.[1];
    expect({ ref: Boolean(ref), page }).toMatchObject({ ref: true });

    const host = `127.0.0.1:${site.port}`;
    const clicked = await step(bot, `/browse left_click {"target":{"type":"ref","ref":"${ref}"}}`, async (card) => {
      expect(card).toMatchObject({ group: "browser", site: host });
      await api("PATCH", `/api/approvals/${card.id}`, { decision: "site" });
    });
    expect(clicked).toBe(`Clicked element ${ref}.`);
    expect((await api("GET", `/api/bots/${bot.id}`)).body.allowedSites).toEqual([host]);

    // The site is allowed now: the next click needs no card.
    await step(bot, `/browse left_click {"target":{"type":"ref","ref":"${ref}"}}`);
    expect(await step(bot, "/browse get_page_text {}")).toMatch(/Counter\s+2\s+Add one/);

    // The owner watches the bot's browser: real frames from the agent's Chrome.
    const got: any[] = [];
    const view = new WebSocket(`${app.url.replace("http", "ws")}/api/bots/${bot.id}/view?source=browser`, {
      headers: { cookie, origin: app.url },
    } as any);
    view.onmessage = (ev) => got.push(JSON.parse(String(ev.data)));
    const first = await waitFor("a live-view frame", async () => got.find((m) => m.type === "frame"));
    expect(first).toMatchObject({ mime: "image/jpeg", width: 1280 });
    // The very first frame can come before Chrome applied the viewport; a change on the page
    // sends new frames, and a settled one has the page's viewport as its size.
    if (first.height !== 800) await step(bot, `/browse left_click {"target":{"type":"ref","ref":"${ref}"}}`);
    const frame = await waitFor("a settled live-view frame", async () =>
      got.find((m) => m.type === "frame" && m.width === 1280 && m.height === 800),
    );
    expect(frame.data.startsWith("/9j/")).toBe(true);
    view.close();
  }, 90_000);

  test("a view opened before the bot's browser waits for it; a second device gets the picture at once", async () => {
    const computer = ((await api("GET", "/api/computers")).body as ComputerDTO[])[0];
    const bot = (await api("POST", "/api/bots", { name: "Late", computerId: computer.id, workspace: join(dir, "ws") })).body as BotDTO;
    const watch = () => {
      const got: any[] = [];
      const ws = new WebSocket(`${app.url.replace("http", "ws")}/api/bots/${bot.id}/view?source=browser`, {
        headers: { cookie, origin: app.url },
      } as any);
      ws.onmessage = (ev) => got.push(JSON.parse(String(ev.data)));
      return { ws, got };
    };

    // Nothing to see yet: the view says so and stays open.
    const first = watch();
    await waitFor("the reason there is no picture", async () => first.got.find((m) => m.type === "state"));
    expect(first.got.slice(0, 2)).toEqual([
      { type: "started", source: "browser", tab: null },
      { type: "state", state: "no-browser" },
    ]);

    // The bot opens its browser: the same view goes live by itself.
    await step(bot, `/browse navigate {"url":"http://127.0.0.1:${site.port}/"}`);
    await waitFor("the first picture", async () => first.got.find((m) => m.type === "frame"));
    expect(first.got.filter((m) => m.type === "state").at(-1)).toEqual({ type: "state", state: "live" });
    expect(first.got.some((m) => m.type === "end")).toBe(false);

    // The page sits still now, so no new frames come; who joins gets the picture anyway.
    await Bun.sleep(1500);
    const second = watch();
    const joined = await waitFor("the picture for the second viewer", async () => second.got.find((m) => m.type === "frame"), 5000);
    expect(joined).toMatchObject({ mime: "image/jpeg", width: 1280, height: 800 });
    first.ws.close();
    second.ws.close();
  }, 90_000);
});
