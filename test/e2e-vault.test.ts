// End to end: a bot uses a vault secret on a real computer agent. The value
// reaches the computer (a file gets it), but never the model's requests, the
// stored conversation, the live events, or the agent's own log.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Subprocess } from "bun";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import type { BotDTO, ComputerDTO, MessageDTO } from "../src/shared/api.ts";

const SECRET = "vault-e2e-Zq81xK40";
let app: App;
let dir: string;
let cookie = "";
let agent: Subprocess<"ignore", "pipe", "pipe">;
let agentLog = "";
const modelSaw: string[] = [];
const events: string[] = [];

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

async function say(bot: BotDTO, text: string): Promise<any> {
  const before = ((await api("GET", `/api/bots/${bot.id}/messages`)).body.messages as MessageDTO[]).length;
  await api("POST", `/api/bots/${bot.id}/inbox`, { text });
  return waitFor("the tool result", async () => {
    if ((await api("GET", `/api/bots/${bot.id}`)).body.state !== "idle") return null;
    const msgs = ((await api("GET", `/api/bots/${bot.id}/messages`)).body.messages as MessageDTO[]).slice(before);
    return msgs.flatMap((m) => m.content).find((b: any) => b.type === "tool_result") ?? null;
  });
}

beforeAll(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "openbot-e2e-vault-")));
  app = await startApp({
    ...loadConfig({}),
    host: "127.0.0.1",
    port: 0,
    dbPath: ":memory:",
    mockModel: true,
    defaultModel: "mock/scripted",
  });
  // Record what the model is sent and what browsers receive.
  const { provider } = app.models.resolve("mock/scripted");
  const turn = provider.turn.bind(provider);
  provider.turn = (req) => {
    modelSaw.push(JSON.stringify({ system: req.system, messages: req.messages }));
    return turn(req);
  };
  const toUser = app.events.toUser.bind(app.events);
  app.events.toUser = (userId, event) => {
    events.push(JSON.stringify(event));
    toUser(userId, event);
  };

  await api("POST", "/api/users", { username: "owner", password: "password123" });
  const { body } = await api("POST", "/api/pairing-codes", {});
  const home = join(dir, "agent");
  const joined = Bun.spawn(["bun", "src/computer/main.ts", "join", app.url, body.code, "--name", "box", "--home", home, "--no-run"], {
    stdout: "ignore",
    stderr: "ignore",
  });
  expect(await joined.exited).toBe(0);
  agent = Bun.spawn(["bun", "src/computer/main.ts", "run", "--home", home], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, OPENBOT_CHECK_AGENTS: "off" },
  });
  for (const stream of [agent.stdout, agent.stderr]) {
    void (async () => {
      for await (const chunk of stream) agentLog += new TextDecoder().decode(chunk);
    })();
  }
});

afterAll(async () => {
  agent?.kill("SIGTERM");
  await agent?.exited;
  await app.stop();
  rmSync(dir, { recursive: true, force: true });
});

test("a vault value is used on the computer and never seen anywhere else", async () => {
  const computer = await waitFor(
    "the computer",
    async () => ((await api("GET", "/api/computers")).body as ComputerDTO[])[0]?.online && (await api("GET", "/api/computers")).body[0],
  );
  const workspace = join(dir, "ws");
  const bot = (
    await api("POST", "/api/bots", { name: "Keeper", computerId: computer.id, workspace, permissions: { shell: "allow", write: "allow" } })
  ).body as BotDTO;
  await api("POST", "/api/vault", { name: "api-key", kind: "secret", value: SECRET, policy: "allow", botIds: [bot.id] });

  // The command prints the value; the agent and the server hide it.
  const shown = await say(bot, "/sh echo before {{vault:api-key}} after");
  expect(shown.is_error).toBeUndefined();
  expect(shown.content[0].text).toStartWith("before {{vault:api-key}} after\n");

  // A file written with a placeholder gets the real value on disk.
  await say(bot, "/write key.txt {{vault:api-key}}");
  expect(readFileSync(join(workspace, "key.txt"), "utf8")).toBe(SECRET);
  // Reading it back shows the placeholder again.
  const read = await say(bot, "/read key.txt");
  expect(read.content[0].text).toContain("{{vault:api-key}}");

  // Wait for the agent's log lines of the last call.
  await waitFor("the agent log", async () => agentLog.includes("read_file"));
  const everywhere = {
    model: modelSaw.join("\n"),
    events: events.join("\n"),
    stored: JSON.stringify(app.store.db.query("SELECT * FROM messages").all()),
    agentLog,
  };
  for (const [where, text] of Object.entries(everywhere))
    expect({ where, leaked: text.includes(SECRET) }).toEqual({ where, leaked: false });
  expect(everywhere.model).toContain("{{vault:api-key}}");
  expect(agentLog).toContain("echo before {{vault:api-key}} after");
}, 60_000);
