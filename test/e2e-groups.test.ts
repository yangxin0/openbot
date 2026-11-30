// End to end: bots on two real computer agents working together, in a group
// chat and through ask_bot. Each agent's environment carries a marker, so a
// command's output shows which computer ran it.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Subprocess } from "bun";
import type { ModelProvider, TurnResult } from "../src/server/agent/providers/types.ts";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import type { BotDTO, ChatMessageDTO, ComputerDTO, MessageDTO, ModelOption } from "../src/shared/api.ts";

let app: App;
let dir: string;
let cookie = "";
const agents: Subprocess[] = [];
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

/** The lead hands the command to Ops by mentioning it. */
class Handoff implements ModelProvider {
  readonly id = "handoff";
  readonly label = "Handoff";
  async listModels(): Promise<ModelOption[]> {
    return [];
  }
  async turn(): Promise<TurnResult> {
    return { content: [{ type: "text", text: '@Ops /sh echo "ran on $OPENBOT_TEST_MARKER"' }], stopReason: "end_turn" };
  }
}

const bot = async (name: string, computer: string, model = "mock/scripted") =>
  (
    await api("POST", "/api/bots", {
      name,
      computerId: computerIds[computer],
      model,
      workspace: join(dir, `ws-${name}`),
      permissions: { shell: "allow" },
    })
  ).body as BotDTO;

beforeAll(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "openbot-e2e-groups-")));
  app = await startApp({
    ...loadConfig({}),
    host: "127.0.0.1",
    port: 0,
    dbPath: ":memory:",
    mockModel: true,
    defaultModel: "mock/scripted",
  });
  app.models.add(new Handoff());
  await api("POST", "/api/users", { username: "owner", password: "password123" });
  for (const name of ["alpha", "beta"]) {
    const { body } = await api("POST", "/api/pairing-codes", {});
    agents.push(
      Bun.spawn(["bun", "src/computer/main.ts", "join", app.url, body.code, "--name", name, "--home", join(dir, `agent-${name}`)], {
        env: { ...process.env, OPENBOT_TEST_MARKER: name, SHELL: "/bin/sh" },
        stdout: "ignore",
        stderr: "ignore",
      }),
    );
  }
  const list = await waitFor("both computers online", async () => {
    const l = (await api("GET", "/api/computers")).body as ComputerDTO[];
    return l.length === 2 && l.every((c) => c.online) ? l : null;
  });
  for (const c of list) computerIds[c.name] = c.id;
});

afterAll(async () => {
  for (const p of agents) p.kill("SIGTERM");
  await app.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe("bots on different computers work together", () => {
  test("in a group chat, the lead on one computer hands a command to a bot on the other", async () => {
    const lead = await bot("Lead", "alpha", "handoff/x");
    const ops = await bot("Ops", "beta");
    const chat = (await api("POST", "/api/chats", { title: "Ops room", botIds: [lead.id, ops.id] })).body;

    expect((await api("POST", `/api/chats/${chat.id}/messages`, { text: "is the server fine?" })).status).toBe(202);
    const messages = await waitFor("Ops to reply", async () => {
      const m = (await api("GET", `/api/chats/${chat.id}/messages`)).body.messages as ChatMessageDTO[];
      return m.length >= 3 ? m : null;
    });
    expect(messages.map((m) => m.author.name)).toEqual(["owner", "Lead", "Ops"]);
    expect(messages[1].mentions).toEqual([ops.id]);
    expect(messages[2].text).toContain("ran on beta");

    // Ops's own thread holds the command it ran on beta.
    const thread = (await api("GET", `/api/bots/${ops.id}/threads/${encodeURIComponent(`chat:${chat.id}`)}/messages`)).body
      .messages as MessageDTO[];
    expect(thread.flatMap((m) => m.content).some((b: any) => b.type === "tool_use" && b.name === "shell")).toBe(true);
  }, 30_000);

  test("a bot on one computer asks a bot on the other to run a command there", async () => {
    const asker = await bot("Asker", "alpha");
    const helper = await bot("Helper", "beta");
    await api("POST", `/api/bots/${asker.id}/inbox`, { text: '/ask Helper /sh echo "ran on $OPENBOT_TEST_MARKER"' });
    const result = await waitFor("Asker's answer", async () => {
      const msgs = (await api("GET", `/api/bots/${asker.id}/messages`)).body.messages as MessageDTO[];
      const r = msgs.flatMap((m) => m.content).find((b: any) => b.type === "tool_result");
      return r ? r.content.map((c: any) => c.text).join("\n") : null;
    });
    expect(result).toStartWith("Helper replied:");
    expect(result).toContain("ran on beta");

    const [call] = (await api("GET", `/api/bots/${helper.id}/calls`)).body;
    expect(call).toMatchObject({ caller: { name: "Asker" }, callee: { name: "Helper" }, status: "done" });
  }, 30_000);
});
