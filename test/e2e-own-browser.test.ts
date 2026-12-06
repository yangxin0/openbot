// End to end: a computer without a browser gets one from OpenBot (the canvas's "A bot's
// computer" board, "No browser on it: OpenBot brings one"). A real agent, a real server, and a
// stand-in for the makers' site: tests never reach the internet. The "browser" that is fetched
// is a small program that starts the Chrome of this machine, so a bot can really browse with it.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Subprocess } from "bun";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { buildTarget } from "../src/computer/own-browser.ts";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import type { BotDTO, ComputerDTO, MessageDTO } from "../src/shared/api.ts";
import { zip } from "./fixtures/zip.ts";

const chrome = detectBrowser(null, realEnv());
const can = chrome !== null && process.platform !== "win32";
let app: App;
let site: ReturnType<typeof Bun.serve>;
let dir: string;
let home: string;
let cookie = "";
let agent: Subprocess | null = null;
/** How often the makers' site was asked for the build, and whether it sends it whole. */
let asked = 0;
const archive = can
  ? zip([
      { name: "chrome/" },
      { name: "chrome/browser", data: `#!/bin/sh\nexec "${chrome?.executable}" "$@"\n`, mode: 0o100755 },
      // Weight, so that the fetch takes a moment and says how far it is.
      { name: "chrome/resources.pak", data: Buffer.alloc(600_000, 7), stored: true },
    ])
  : Buffer.alloc(0);

async function api(method: string, path: string, body?: unknown) {
  const res = await fetch(app.url + path, {
    method,
    headers: { "content-type": "application/json", cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const sc = res.headers.get("set-cookie");
  if (sc) cookie = sc.split(";")[0] as string;
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function waitFor<T>(what: string, fn: () => Promise<T | undefined | null | false>, ms = 30_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await Bun.sleep(40);
  }
  throw new Error(`timed out waiting for ${what}`);
}

const computer = async () => ((await api("GET", "/api/computers")).body as ComputerDTO[])[0];
/** Writes the list of builds the agent reads, and starts it. */
function start(sha256: string) {
  const list = join(dir, "builds.json");
  const build = { url: `http://127.0.0.1:${site.port}/chrome.zip`, bytes: archive.length, sha256, executable: "chrome/browser" };
  writeFileSync(list, JSON.stringify({ version: "158.0.1.2", targets: { [buildTarget(process.platform, process.arch)]: build } }));
  agent = Bun.spawn(["bun", "src/computer/main.ts", "run", "--home", home], {
    stdout: "ignore",
    stderr: "ignore",
    env: { ...process.env, OPENBOT_CHECK_AGENTS: "off", OPENBOT_OWN_BROWSER_LOCK: list },
  });
}

beforeAll(async () => {
  if (!can) return;
  site = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req) => {
      if (new URL(req.url).pathname !== "/chrome.zip")
        return new Response("<!doctype html><title>Hello</title><h1>It works</h1>", { headers: { "content-type": "text/html" } });
      asked++;
      // In pieces with a breath between them, as over a network.
      const body = new ReadableStream<Uint8Array>({
        async start(c) {
          for (let i = 0; i < archive.length; i += 100_000) {
            c.enqueue(archive.subarray(i, i + 100_000));
            await Bun.sleep(120);
          }
          c.close();
        },
      });
      return new Response(body);
    },
  });
  dir = realpathSync(mkdtempSync(join(tmpdir(), "openbot-e2e-own-")));
  home = join(dir, "agent");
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
  const joined = Bun.spawn(["bun", "src/computer/main.ts", "join", app.url, body.code, "--name", "bare", "--home", home, "--no-run"], {
    stdout: "ignore",
    stderr: "ignore",
  });
  expect(await joined.exited).toBe(0);
  const cfgPath = join(home, "computer.json");
  const cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
  cfg.browser = { headless: true };
  cfg.acp = { claude: { disabled: true }, codex: { disabled: true } };
  writeFileSync(cfgPath, JSON.stringify(cfg));
});

afterAll(async () => {
  if (!can) return;
  agent?.kill("SIGTERM");
  await app.stop();
  site.stop(true);
  rmSync(dir, { recursive: true, force: true });
});

describe.skipIf(!can)("a computer without a browser", () => {
  test("what is fetched but is not the pinned build is never used, and the owner is told why; Try again fetches again", async () => {
    start("0".repeat(64));
    const failed = await waitFor("the failure", async () =>
      (await computer())?.capabilities.ownBrowser?.state === "failed" ? computer() : null,
    );
    expect(failed.capabilities.browser).toBeNull();
    expect(failed.capabilities.ownBrowser).toEqual({
      state: "failed",
      reason: "What was fetched is not the browser it should be. It was thrown away.",
    });
    expect(asked).toBe(1);
    // "Try again" in Settings asks the computer to look again.
    expect((await api("POST", `/api/computers/${failed.id}/checks`, {})).status).toBe(202);
    await waitFor("a second fetch", async () => asked === 2);
    agent?.kill("SIGTERM");
    await agent?.exited;
    await waitFor("the computer to be off", async () => (await computer())?.online === false);
  }, 60_000);

  test("it gets OpenBot's own as soon as it joins, says how far that is, and a bot browses with it", async () => {
    asked = 0;
    start(createHash("sha256").update(archive).digest("hex"));
    // On its way: no browser yet, and said so, before any bot needed one.
    const getting = await waitFor("word that it is being fetched", async () => {
      const c = await computer();
      return c?.online && c.capabilities.ownBrowser?.state === "getting" ? c : null;
    });
    expect(getting.capabilities.browser).toBeNull();
    // There: a browser like any other, known as OpenBot's own, in the agent's folder.
    const ready = await waitFor("the browser", async () => ((await computer())?.capabilities.browser ? computer() : null));
    expect(ready.capabilities.browser).toEqual({
      engine: "chrome",
      executable: join(home, "browser-runtime", "158.0.1.2", "chrome", "browser"),
      version: "158",
      own: true,
    });
    expect(ready.capabilities.ownBrowser).toBeUndefined();
    expect(asked).toBe(1);

    const bot = (await api("POST", "/api/bots", { name: "Browser", computerId: ready.id, workspace: join(dir, "ws") })).body as BotDTO;
    await api("POST", `/api/bots/${bot.id}/inbox`, { text: `/browse navigate {"url":"http://127.0.0.1:${site.port}/"}` });
    const result = await waitFor("the bot's page", async () => {
      const msgs = (await api("GET", `/api/bots/${bot.id}/messages`)).body.messages as MessageDTO[];
      const r = msgs.flatMap((m) => m.content).find((b: any) => b.type === "tool_result") as any;
      return r ? r.content.map((c: any) => c.text ?? "").join(" ") : null;
    });
    expect(result).toContain(`Navigated to http://127.0.0.1:${site.port}/`);

    // The agent starts again: the browser is there, and nothing is fetched.
    agent?.kill("SIGTERM");
    await agent?.exited;
    await waitFor("the computer to be off", async () => (await computer())?.online === false);
    start(createHash("sha256").update(archive).digest("hex"));
    await waitFor("the computer with its browser", async () => {
      const c = await computer();
      return c?.online && c.capabilities.browser?.own === true;
    });
    expect(asked).toBe(1);
  }, 120_000);
});
