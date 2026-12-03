// End to end: a real server and two real computer agents (separate processes,
// separate settings folders). Each agent's environment carries a marker, so a
// shell command shows which computer ran it.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Subprocess } from "bun";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import type { BotDTO, ComputerDTO, MessageDTO } from "../src/shared/api.ts";

let app: App;
let dir: string;
let cookie = "";
const agents: Record<string, Subprocess> = {};
const computerIds: Record<string, string> = {};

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

async function waitFor<T>(what: string, fn: () => Promise<T | undefined | null | false>, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await Bun.sleep(50);
  }
  throw new Error(`timed out waiting for ${what}`);
}

const computers = async () => (await api("GET", "/api/computers")).body as ComputerDTO[];

/** Sends a message and returns the text of the first tool result after it. */
async function run(bot: BotDTO, text: string): Promise<{ text: string; isError: boolean }> {
  const before = ((await api("GET", `/api/bots/${bot.id}/messages`)).body.messages as MessageDTO[]).length;
  expect((await api("POST", `/api/bots/${bot.id}/inbox`, { text })).status).toBe(202);
  await waitFor(`${bot.name} to finish`, async () => {
    const state = (await api("GET", `/api/bots/${bot.id}`)).body.state;
    const msgs = (await api("GET", `/api/bots/${bot.id}/messages`)).body.messages as MessageDTO[];
    return state === "idle" && msgs.length >= before + 4;
  });
  const msgs = ((await api("GET", `/api/bots/${bot.id}/messages`)).body.messages as MessageDTO[]).slice(before);
  const result = msgs.flatMap((m) => m.content).find((b: any) => b.type === "tool_result");
  return { text: result.content.map((c: any) => c.text).join("\n"), isError: !!result.is_error };
}

function startAgent(name: string, code: string) {
  agents[name] = Bun.spawn(["bun", "src/computer/main.ts", "join", app.url, code, "--name", name, "--home", join(dir, `agent-${name}`)], {
    env: { ...process.env, OPENBOT_TEST_MARKER: `marker-${name}`, SHELL: "/bin/sh", OPENBOT_CHECK_AGENTS: "off" },
    stdout: "pipe",
    stderr: "pipe",
  });
}

beforeAll(async () => {
  // realpath: on macOS the temp folder is behind the /var -> /private/var link.
  dir = realpathSync(mkdtempSync(join(tmpdir(), "openbot-e2e-")));
  app = await startApp({
    ...loadConfig({}),
    host: "127.0.0.1",
    port: 0,
    dbPath: ":memory:",
    mockModel: true,
    defaultModel: "mock/scripted",
  });
  await api("POST", "/api/users", { username: "owner", password: "password123" });
  for (const name of ["alpha", "beta"]) {
    const { body } = await api("POST", "/api/pairing-codes", {});
    startAgent(name, body.code);
  }
  const list = await waitFor("both computers online", async () => {
    const l = await computers();
    return l.length === 2 && l.every((c) => c.online) ? l : null;
  });
  for (const c of list) computerIds[c.name] = c.id;
});

afterAll(async () => {
  for (const p of Object.values(agents)) p.kill("SIGTERM");
  await app.stop();
  rmSync(dir, { recursive: true, force: true });
}, 20_000);

describe("one user, two computers, bots bound to different computers", () => {
  let writer: BotDTO;
  let ops: BotDTO;

  test("each computer reports itself", async () => {
    const list = await computers();
    expect(list.map((c) => c.name).sort()).toEqual(["alpha", "beta"]);
    for (const c of list) {
      expect(c.platform).toBe(process.platform);
      expect(c.agentVersion).toBeTruthy();
    }
  });

  test("each bot runs commands on its own computer, in its own folder", async () => {
    const make = async (name: string, computer: string) =>
      (
        await api("POST", "/api/bots", {
          name,
          computerId: computerIds[computer],
          workspace: join(dir, `ws-${name}`),
          permissions: { shell: "allow" },
        })
      ).body as BotDTO;
    writer = await make("Writer", "alpha");
    ops = await make("Ops", "beta");

    const a = await run(writer, '/sh echo "$OPENBOT_TEST_MARKER in $(pwd)"');
    expect(a.isError).toBe(false);
    expect(a.text).toContain(`marker-alpha in ${join(dir, "ws-Writer")}`);

    const b = await run(ops, '/sh echo "$OPENBOT_TEST_MARKER in $(pwd)"');
    expect(b.text).toContain(`marker-beta in ${join(dir, "ws-Ops")}`);
  }, 30_000);

  test("rebinding moves the bot to the other computer", async () => {
    expect((await api("PATCH", `/api/bots/${writer.id}`, { computerId: computerIds.beta })).status).toBe(200);
    const r = await run(writer, '/sh echo "$OPENBOT_TEST_MARKER"');
    expect(r.text).toContain("marker-beta");
    const list = await computers();
    expect(list.find((c) => c.name === "beta")?.botIds.sort()).toEqual([writer.id, ops.id].sort());
  }, 30_000);

  test("a file change waits for approval, then happens on the bound computer", async () => {
    const careful = (await api("POST", "/api/bots", { name: "Careful", computerId: computerIds.alpha, workspace: join(dir, "ws-careful") }))
      .body as BotDTO;
    const sent = api("POST", `/api/bots/${careful.id}/inbox`, { text: "/write notes/todo.txt buy milk" });
    await sent;
    const card = await waitFor("an approval card", async () => (await api("GET", "/api/approvals")).body[0]);
    expect(card).toMatchObject({ tool: "write_file", input: { path: "notes/todo.txt", content: "buy milk" } });
    expect(existsSync(join(dir, "ws-careful", "notes", "todo.txt"))).toBe(false);

    expect((await api("PATCH", `/api/approvals/${card.id}`, { decision: "allow" })).status).toBe(200);
    await waitFor("the file", async () => existsSync(join(dir, "ws-careful", "notes", "todo.txt")));
    expect(readFileSync(join(dir, "ws-careful", "notes", "todo.txt"), "utf8")).toBe("buy milk");
  }, 30_000);

  test("a denied action does not run", async () => {
    const careful = ((await api("GET", "/api/bots")).body as BotDTO[]).find((b) => b.name === "Careful")!;
    await api("POST", `/api/bots/${careful.id}/inbox`, { text: "/sh touch should-not-exist" });
    const card = await waitFor("an approval card", async () => (await api("GET", "/api/approvals")).body[0]);
    await api("PATCH", `/api/approvals/${card.id}`, { decision: "deny" });
    await waitFor("the bot to finish", async () => (await api("GET", `/api/bots/${careful.id}`)).body.state === "idle");
    expect(existsSync(join(dir, "ws-careful", "should-not-exist"))).toBe(false);
  }, 30_000);

  test("a stopped computer goes offline and its bots fail fast", async () => {
    agents.beta.kill("SIGTERM");
    await agents.beta.exited;
    await waitFor("beta offline", async () => (await computers()).find((c) => c.name === "beta")?.online === false);
    const started = Date.now();
    const r = await run(ops, "/sh echo hi");
    expect(r.isError).toBe(true);
    expect(r.text).toContain('"beta" is offline');
    expect(Date.now() - started).toBeLessThan(5000);
  }, 30_000);

  test("removing a computer disconnects its agent for good and unbinds its bots", async () => {
    expect((await api("DELETE", `/api/computers/${computerIds.alpha}`)).status).toBe(204);
    const code = await agents.alpha.exited;
    expect(code).toBe(3);
    const stderr = await new Response(agents.alpha.stderr as ReadableStream).text();
    expect(stderr).toContain("removed from OpenBot");
    const careful = ((await api("GET", "/api/bots")).body as BotDTO[]).find((b) => b.name === "Careful")!;
    expect(careful.computerId).toBeNull();
  }, 30_000);
});
