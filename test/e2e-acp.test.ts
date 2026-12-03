// End to end: a real computer agent that offers an ACP coding agent (the fake
// one in fixtures). A bot hands it a task; the coding agent's permission request
// becomes an approval card; once approved, the file appears in the bot's folder.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Subprocess } from "bun";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import type { ApprovalDTO, BotDTO, ComputerDTO, MessageDTO } from "../src/shared/api.ts";

let app: App;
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

async function waitFor<T>(what: string, fn: () => Promise<T | undefined | null | false>, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await Bun.sleep(50);
  }
  throw new Error(`timed out waiting for ${what}`);
}

beforeAll(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "openbot-e2e-acp-")));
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
  const join_ = Bun.spawn(["bun", "src/computer/main.ts", "join", app.url, body.code, "--name", "dev", "--home", home, "--no-run"], {
    stdout: "ignore",
    stderr: "ignore",
  });
  expect(await join_.exited).toBe(0);
  // Offer the fake ACP agent from the test fixtures.
  const cfgPath = join(home, "computer.json");
  const cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
  cfg.acp = {
    fake: { name: "Fake", command: ["bun", join(import.meta.dir, "fixtures/fake-acp-agent.ts")] },
    claude: { disabled: true },
    codex: { disabled: true },
    gemini: { disabled: true },
    opencode: { disabled: true },
  };
  writeFileSync(cfgPath, JSON.stringify(cfg));
  agent = Bun.spawn(["bun", "src/computer/main.ts", "run", "--home", home], {
    stdout: "ignore",
    stderr: "ignore",
    env: { ...process.env, OPENBOT_CHECK_AGENTS: "off" },
  });
});

afterAll(async () => {
  agent?.kill("SIGTERM");
  await app.stop();
  rmSync(dir, { recursive: true, force: true });
});

test("a bot hands a coding task to an ACP agent and approves its edit", async () => {
  const computer = await waitFor("the computer", async () => {
    const c = ((await api("GET", "/api/computers")).body as ComputerDTO[])[0];
    return c?.online && c.capabilities.acp.length ? c : null;
  });
  expect(computer.capabilities.acp.map((a) => a.id)).toEqual(["fake"]);

  const workspace = join(dir, "ws");
  const bot = (await api("POST", "/api/bots", { name: "Dev", computerId: computer.id, workspace })).body as BotDTO;
  await api("POST", `/api/bots/${bot.id}/inbox`, { text: "/code fake add a greeting" });

  const card = await waitFor(
    "the coding agent's approval card",
    async () => ((await api("GET", "/api/approvals")).body as ApprovalDTO[])[0],
  );
  expect(card).toMatchObject({ group: "write", title: "Write hello.txt", tool: "computer_request" });
  expect(existsSync(join(workspace, "hello.txt"))).toBe(false);
  await api("PATCH", `/api/approvals/${card.id}`, { decision: "allow" });

  const result = await waitFor("the result", async () => {
    const msgs = (await api("GET", `/api/bots/${bot.id}/messages`)).body.messages as MessageDTO[];
    const r = msgs.flatMap((m) => m.content).find((b: any) => b.type === "tool_result");
    return r ? r.content.map((c: any) => c.text).join("") : null;
  });
  expect(result).toContain("Wrote hello.txt (yes).");
  expect(readFileSync(join(workspace, "hello.txt"), "utf8")).toBe("hello from turn 1");
}, 40_000);
