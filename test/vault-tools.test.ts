// Vault placeholders in tool calls, vault_list and vault_request, with a fake
// computer that does NOT hide values (the worst case), so the server's own
// scrubbing is what keeps values out of the conversation and the web app.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import type { ApprovalDTO, BotDTO, MessageDTO, VaultItemDTO, VaultRequestDTO } from "../src/shared/api.ts";
import { PROTOCOL_VERSION, type ServerToComputer } from "../src/shared/protocol.ts";

const TOKEN = "tok-9f8e7d6c5b4a";
const PASSWORD = "pw-correct-horse-77";

let app: App;
let cookie = "";
let computerId = "";
let ws: WebSocket;
let bot: BotDTO;
const calls: Extract<ServerToComputer, { t: "tool.call" }>[] = [];
const events: string[] = [];
const items: Record<string, VaultItemDTO> = {};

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

async function waitFor<T>(fn: () => Promise<T | undefined | null | false>, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await Bun.sleep(20);
  }
  throw new Error("timed out");
}

/** Sends a mock-model command and returns the tool result once the bot is idle. */
async function run(text: string, answer?: (card: ApprovalDTO) => Promise<void>) {
  const before = new Set(((await api("GET", `/api/bots/${bot.id}/messages`)).body.messages as MessageDTO[]).map((m) => m.id));
  await api("POST", `/api/bots/${bot.id}/inbox`, { text });
  if (answer) await answer(await waitFor(async () => ((await api("GET", "/api/approvals")).body as ApprovalDTO[])[0]));
  await waitFor(async () => (await api("GET", `/api/bots/${bot.id}`)).body.state === "idle" && Date.now());
  await app.runner.idle(bot.id);
  const fresh = ((await api("GET", `/api/bots/${bot.id}/messages`)).body.messages as MessageDTO[]).filter((m) => !before.has(m.id));
  return fresh.flatMap((m) => m.content).find((b: any) => b.type === "tool_result");
}

const resultText = (r: any) => (r.content as any[]).map((c) => c.text ?? "").join("");

beforeAll(async () => {
  app = await startApp({
    ...loadConfig({}),
    port: 0,
    host: "127.0.0.1",
    dbPath: ":memory:",
    mockModel: true,
    defaultModel: "mock/scripted",
  });
  // Everything sent to browsers, to check that no value leaks there.
  const toUser = app.events.toUser.bind(app.events);
  app.events.toUser = (userId, event) => {
    events.push(JSON.stringify(event));
    toUser(userId, event);
  };
  await api("POST", "/api/users", { username: "owner", password: "password123" });
  const { body: pair } = await api("POST", "/api/pairing-codes", {});
  const { body: enrolled } = await api("POST", "/api/computers", { code: pair.code });
  computerId = enrolled.computerId;
  ws = new WebSocket(`${app.url.replace("http", "ws")}/api/computer/ws`, { headers: { authorization: `Bearer ${enrolled.token}` } } as any);
  ws.onmessage = (ev) => {
    const msg = JSON.parse(String(ev.data)) as ServerToComputer;
    if (msg.t !== "tool.call") return;
    calls.push(msg);
    // A careless computer: echoes the input, values and all, in two output chunks.
    // "cat token.txt" stands for reading back a file that holds a value.
    const echo = msg.input.command === "cat token.txt" ? `the file says ${TOKEN}` : JSON.stringify(msg.input);
    ws.send(JSON.stringify({ t: "tool.output", id: msg.id, chunk: echo.slice(0, 15) }));
    ws.send(JSON.stringify({ t: "tool.output", id: msg.id, chunk: echo.slice(15) }));
    ws.send(JSON.stringify({ t: "tool.result", id: msg.id, isError: false, content: [{ type: "text", text: `ran ${echo}` }] }));
  };
  await new Promise((r) => (ws.onopen = r));
  ws.send(
    JSON.stringify({
      t: "hello",
      protocol: PROTOCOL_VERSION,
      info: {
        hostname: "box",
        platform: "linux",
        arch: "x64",
        release: "6",
        username: "u",
        homedir: "/home/u",
        shell: "/bin/sh",
        agentVersion: "t",
      },
      capabilities: {
        tools: ["shell", "read_file", "write_file", "edit_file", "list_files"],
        acp: [{ id: "claude", name: "Claude", version: "1" }],
        browser: null,
        desktop: null,
      },
    }),
  );
  await waitFor(async () => (await api("GET", "/api/computers")).body[0]?.online);
  bot = (await api("POST", "/api/bots", { name: "Deployer", computerId, permissions: { shell: "allow", write: "allow" } })).body;
  const other = (await api("POST", "/api/bots", { name: "Other" })).body as BotDTO;
  items.token = (await api("POST", "/api/vault", { name: "token", kind: "secret", value: TOKEN, policy: "allow", botIds: [bot.id] })).body;
  items.bank = (
    await api("POST", "/api/vault", {
      name: "bank",
      kind: "login",
      url: "https://bank.example",
      username: "alice",
      password: PASSWORD,
      botIds: [bot.id],
    })
  ).body;
  items.hidden = (await api("POST", "/api/vault", { name: "hidden", kind: "secret", value: "not-for-you-123", botIds: [other.id] })).body;
});

afterAll(async () => {
  ws.close();
  await app.stop();
});

describe("placeholders in tool calls", () => {
  test("an allowed item is filled in for the computer only, and hidden everywhere else", async () => {
    const result = await run("/sh echo {{vault:token}}");
    const call = calls.at(-1)!;
    expect(call.input).toEqual({ command: `echo ${TOKEN}` });
    expect(call.redact).toEqual([{ value: TOKEN, label: "{{vault:token}}" }]);
    expect(resultText(result)).toBe('ran {"command":"echo {{vault:token}}"}');
    const uses = (await api("GET", `/api/vault/${items.token.id}/uses`)).body;
    expect(uses[0]).toMatchObject({ botName: "Deployer", tool: "shell", outcome: "allowed", threadId: "main" });
  });

  test("a value that comes back without a placeholder is hidden too, but not sent to the computer", async () => {
    const result = await run("/sh cat token.txt");
    expect(calls.at(-1)!.redact).toBeUndefined();
    expect(resultText(result)).toBe("ran the file says {{vault:token}}");
  });

  test("an item set to ask needs approval; for this task, never always", async () => {
    const result = await run("/sh login {{vault:bank.username}} {{vault:bank.password}}", async (card) => {
      expect(card).toMatchObject({ group: "vault", title: "use bank from the vault in shell", tool: "shell" });
      expect((await api("PATCH", `/api/approvals/${card.id}`, { decision: "always" })).status).toBe(400);
      expect((await api("PATCH", `/api/approvals/${card.id}`, { decision: "run" })).status).toBe(200);
    });
    expect(calls.at(-1)!.input).toEqual({ command: `login alice ${PASSWORD}` });
    // The username is not secret; the password is hidden.
    expect(calls.at(-1)!.redact).toEqual([{ value: PASSWORD, label: "{{vault:bank.password}}" }]);
    expect(resultText(result)).toBe('ran {"command":"login alice {{vault:bank.password}}"}');
    expect((await api("GET", `/api/vault/${items.bank.id}/uses`)).body[0].outcome).toBe("approved");
  });

  test("denied, not shared, unknown, wrong field, or for a coding agent: the computer is never called", async () => {
    const count = calls.length;
    const denied = await run("/sh login {{vault:bank.password}}", async (card) => {
      await api("PATCH", `/api/approvals/${card.id}`, { decision: "deny" });
    });
    expect(denied.is_error).toBe(true);
    expect((await api("GET", `/api/vault/${items.bank.id}/uses`)).body[0].outcome).toBe("denied");
    expect(resultText(await run("/sh echo {{vault:hidden}}"))).toContain('"hidden" is not shared with you');
    expect(resultText(await run("/sh echo {{vault:nothing}}"))).toContain('There is no vault item "nothing"');
    expect(resultText(await run("/sh echo {{vault:token.password}}"))).toContain("its fields are value");
    expect(resultText(await run("/code claude deploy with {{vault:token}}"))).toContain("cannot be given to a coding agent");
    expect(calls.length).toBe(count);
  });

  test("vault_list shows what the bot may use, never values", async () => {
    const text = resultText(await run("/vault-list"));
    expect(text).toContain("- token (secret): {{vault:token}}; allowed without asking");
    expect(text).toContain(
      "- bank (login, https://bank.example, username alice): {{vault:bank}}, {{vault:bank.username}}, {{vault:bank.url}}",
    );
    expect(text).not.toContain("hidden");
  });
});

describe("vault_request", () => {
  test("the user types the secret into the card; the bot gets a placeholder", async () => {
    await api("POST", `/api/bots/${bot.id}/inbox`, { text: "/vault-request deploy-key secret to push releases" });
    const req = await waitFor(async () => ((await api("GET", "/api/vault-requests")).body as VaultRequestDTO[])[0]);
    expect(req).toMatchObject({ botId: bot.id, name: "deploy-key", kind: "secret", reason: "to push releases" });
    expect((await api("PATCH", `/api/vault-requests/${req.id}`, { status: "fulfilled" })).status).toBe(400);
    expect((await api("PATCH", `/api/vault-requests/${req.id}`, { status: "fulfilled", value: "dk-555-secret" })).status).toBe(200);
    await app.runner.idle(bot.id);
    const item = ((await api("GET", "/api/vault")).body as VaultItemDTO[]).find((i) => i.name === "deploy-key")!;
    expect(item).toMatchObject({ kind: "secret", policy: "ask", botIds: [bot.id] });
    expect(app.vault.open(app.store.vaultItem(item.id)!)).toEqual({ value: "dk-555-secret" });
    const msgs = (await api("GET", `/api/bots/${bot.id}/messages`)).body.messages as MessageDTO[];
    const last = msgs
      .flatMap((m) => m.content)
      .filter((b: any) => b.type === "tool_result")
      .at(-1);
    expect(resultText(last)).toContain("Use {{vault:deploy-key}}");
    expect((await api("PATCH", `/api/vault-requests/${req.id}`, { status: "declined" })).status).toBe(409);
  });

  test("declining, and asking for a name that exists", async () => {
    await api("POST", `/api/bots/${bot.id}/inbox`, { text: "/vault-request other-key secret why" });
    const req = await waitFor(async () => ((await api("GET", "/api/vault-requests")).body as VaultRequestDTO[])[0]);
    await api("PATCH", `/api/vault-requests/${req.id}`, { status: "declined" });
    await app.runner.idle(bot.id);
    const msgs = (await api("GET", `/api/bots/${bot.id}/messages`)).body.messages as MessageDTO[];
    expect(
      resultText(
        msgs
          .flatMap((m) => m.content)
          .filter((b: any) => b.type === "tool_result")
          .at(-1),
      ),
    ).toBe("The user declined to add it.");
    expect(resultText(await run("/vault-request token secret again"))).toContain('already has an item "token"');
  });
});

test("no value reached the stored conversation or the web app", () => {
  const stored = JSON.stringify(app.store.db.query("SELECT content_json FROM messages").all());
  const live = events.join("\n");
  for (const value of [TOKEN, PASSWORD, "dk-555-secret", "not-for-you-123"]) {
    expect(stored).not.toContain(value);
    expect(live).not.toContain(value);
  }
  expect(live).toContain("{{vault:token}}");
});
