import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { ModelProvider, TurnRequest, TurnResult } from "../src/server/agent/providers/types.ts";
import { groupAllowed } from "../src/server/agent/tools.ts";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import type { BotRow } from "../src/server/db.ts";
import type { ApprovalDTO, BotDTO, MessageDTO, ModelOption } from "../src/shared/api.ts";
import { PROTOCOL_VERSION, type ServerToComputer } from "../src/shared/protocol.ts";

let app: App;
let cookie = "";
let computerId = "";
let ws: WebSocket;
/** What the fake computer does with each tool call. */
let onCall: (msg: Extract<ServerToComputer, { t: "tool.call" }>) => void = () => {};
const responses: Extract<ServerToComputer, { t: "approval.response" }>[] = [];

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

/** Runs `shell` twice in one turn sequence, then ends. */
class TwoCommands implements ModelProvider {
  readonly id = "two";
  readonly label = "Two";
  async listModels(): Promise<ModelOption[]> {
    return [];
  }
  async turn(req: TurnRequest): Promise<TurnResult> {
    const done = req.messages.flatMap((m) => m.content).filter((b: any) => b.type === "tool_result").length;
    if (done >= 2) return { content: [{ type: "text", text: "both done" }], stopReason: "end_turn" };
    return {
      content: [{ type: "tool_use", id: `toolu_two_${done}_${Date.now()}`, name: "shell", input: { command: `echo ${done}` } }],
      stopReason: "tool_use",
    };
  }
}

beforeAll(async () => {
  app = await startApp({
    ...loadConfig({}),
    port: 0,
    host: "127.0.0.1",
    dbPath: ":memory:",
    mockModel: true,
    defaultModel: "mock/scripted",
  });
  app.models.add(new TwoCommands());
  await api("POST", "/api/users", { username: "owner", password: "password123" });
  const { body: pair } = await api("POST", "/api/pairing-codes", {});
  const { body: enrolled } = await api("POST", "/api/computers", { code: pair.code });
  computerId = enrolled.computerId;
  ws = new WebSocket(`${app.url.replace("http", "ws")}/api/computer/ws`, { headers: { authorization: `Bearer ${enrolled.token}` } } as any);
  ws.onmessage = (ev) => {
    const msg = JSON.parse(String(ev.data)) as ServerToComputer;
    if (msg.t === "tool.call") onCall(msg);
    if (msg.t === "approval.response") responses.push(msg);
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
    }),
  );
  await waitFor(async () => (await api("GET", "/api/computers")).body[0]?.online);
});

afterAll(async () => {
  ws.close();
  await app.stop();
});

const reply = (id: string, text: string) =>
  ws.send(JSON.stringify({ t: "tool.result", id, isError: false, content: [{ type: "text", text }] }));
const pending = async () => (await api("GET", "/api/approvals")).body as ApprovalDTO[];
const results = async (botId: string) =>
  ((await api("GET", `/api/bots/${botId}/messages`)).body.messages as MessageDTO[])
    .flatMap((m) => m.content)
    .filter((b: any) => b.type === "tool_result")
    .map((b: any) => b.content.map((c: any) => c.text).join(""));

describe("approval scopes", () => {
  test("“for this task” covers the rest of the run, and only that run", async () => {
    onCall = (msg) => reply(msg.id, `ran ${msg.input.command}`);
    const bot = (await api("POST", "/api/bots", { name: "Runner", computerId, model: "two/x" })).body as BotDTO;
    await api("POST", `/api/bots/${bot.id}/inbox`, { text: "go" });
    const [card] = await waitFor(async () => {
      const p = await pending();
      return p.length ? p : undefined;
    });
    expect(card).toMatchObject({ group: "shell", tool: "shell" });
    await api("PATCH", `/api/approvals/${card.id}`, { decision: "run" });
    // The second command runs without a new card.
    await waitFor(async () => (await results(bot.id)).length === 2 || undefined);
    expect(await results(bot.id)).toEqual(["ran echo 0", "ran echo 1"]);
    expect((await api("GET", `/api/bots/${bot.id}`)).body.permissions.shell).toBe("ask");

    // A new run asks again.
    await app.runner.idle(bot.id);
    await api("DELETE", `/api/bots/${bot.id}/messages`);
    await api("POST", `/api/bots/${bot.id}/inbox`, { text: "again" });
    const again = await waitFor(async () => (await pending())[0]);
    await api("PATCH", `/api/approvals/${again.id}`, { decision: "always" });
    await waitFor(async () => (await results(bot.id)).length === 2 || undefined);
    expect((await api("GET", `/api/bots/${bot.id}`)).body.permissions.shell).toBe("allow");
  });

  test("a tool on the computer can ask for approval and gets the answer", async () => {
    onCall = (msg) => {
      ws.send(JSON.stringify({ t: "approval.request", id: "req1", callId: msg.id, group: "read", title: "Read package.json" }));
      ws.send(
        JSON.stringify({ t: "approval.request", id: "req2", callId: msg.id, group: "write", title: "Edit src/app.ts", detail: "+1 -1" }),
      );
      // Like an ACP agent, finish only after the answer arrives.
      void waitFor(async () => responses.find((r) => r.id === "req2")).then(() => reply(msg.id, "agent finished"));
    };
    const bot = (await api("POST", "/api/bots", { name: "Coder", computerId, permissions: { shell: "allow" } })).body as BotDTO;
    // The mock runs this as a shell command; the fake computer turns it into two approval requests.
    await api("POST", `/api/bots/${bot.id}/inbox`, { text: "/sh code" });
    const card = await waitFor(async () => (await pending()).find((a) => a.botId === bot.id));
    expect(card).toMatchObject({ group: "write", title: "Edit src/app.ts", tool: "computer_request" });
    expect(responses.find((r) => r.id === "req1")).toEqual({ t: "approval.response", id: "req1", allow: true, scope: "once" });
    await api("PATCH", `/api/approvals/${card.id}`, { decision: "always" });
    const r2 = await waitFor(async () => responses.find((r) => r.id === "req2"));
    expect(r2).toMatchObject({ allow: true, scope: "always" });
    expect((await api("GET", `/api/bots/${bot.id}`)).body.permissions.write).toBe("allow");
  });

  test("a denied computer request is answered with allow: false", async () => {
    onCall = (msg) => {
      ws.send(JSON.stringify({ t: "approval.request", id: "req3", callId: msg.id, group: "shell", title: "Run rm -rf build" }));
    };
    const bot = (await api("POST", "/api/bots", { name: "Careful", computerId })).body as BotDTO;
    await api("PATCH", `/api/bots/${bot.id}`, { permissions: { shell: "allow" } });
    // The tool call itself is allowed; the agent's own command still asks... unless shell is allowed.
    await api("PATCH", `/api/bots/${bot.id}`, { permissions: { shell: "ask" } });
    await api("POST", `/api/bots/${bot.id}/inbox`, { text: "/sh code" });
    const first = await waitFor(async () => (await pending()).find((a) => a.botId === bot.id && a.tool === "shell"));
    await api("PATCH", `/api/approvals/${first.id}`, { decision: "allow" });
    const second = await waitFor(async () => (await pending()).find((a) => a.botId === bot.id && a.tool === "computer_request"));
    await api("PATCH", `/api/approvals/${second.id}`, { decision: "deny" });
    expect(await waitFor(async () => responses.find((r) => r.id === "req3"))).toMatchObject({ allow: false });
    await api("DELETE", `/api/bots/${bot.id}/run`);
  });
});

describe("browser toolset calls", () => {
  /** One turn with three browser toolset calls, then a final answer. */
  class Browsing implements ModelProvider {
    readonly id = "browsing";
    readonly label = "Browsing";
    async listModels(): Promise<ModelOption[]> {
      return [];
    }
    async turn(req: TurnRequest): Promise<TurnResult> {
      if (req.messages.at(-1)!.content.some((b: any) => b.type === "tool_result"))
        return { content: [{ type: "text", text: "done" }], stopReason: "end_turn" };
      return {
        content: [
          { type: "tool_use", id: "toolu_b1", name: "navigate", toolset_name: "browser", input: { url: "https://shop.example/cart" } },
          {
            type: "tool_use",
            id: "toolu_b2",
            name: "left_click",
            toolset_name: "browser",
            input: { target: { type: "ref", ref: "ref_1" } },
          },
          { type: "tool_use", id: "toolu_b3", name: "type", toolset_name: "browser", input: { text: "never typed" } },
        ],
        stopReason: "tool_use",
      };
    }
  }

  test("a batch runs in order, asks per site for clicks, and halts after a failure", async () => {
    app.models.add(new Browsing());
    app.store.setComputerCapabilities(computerId, {
      tools: ["shell", "read_file", "write_file", "edit_file", "list_files"],
      acp: [],
      browser: { engine: "chromium", executable: "/x", headed: false },
      desktop: null,
    });
    const calls: any[] = [];
    onCall = (msg) => {
      calls.push(msg.input);
      const input = msg.input as { member: string };
      if (input.member === "navigate") {
        ws.send(
          JSON.stringify({
            t: "tool.result",
            id: msg.id,
            isError: false,
            content: [{ type: "text", text: "Navigated" }],
            meta: { url: "https://shop.example/cart" },
          }),
        );
      } else {
        ws.send(
          JSON.stringify({ t: "tool.result", id: msg.id, isError: true, content: [{ type: "text", text: "Error: ref_1 is stale" }] }),
        );
      }
    };
    const bot = (await api("POST", "/api/bots", { name: "Shopper", computerId, model: "browsing/x" })).body as BotDTO;
    await api("POST", `/api/bots/${bot.id}/inbox`, { text: "buy socks" });
    const card = await waitFor(async () => (await pending()).find((a) => a.botId === bot.id));
    expect(card).toMatchObject({ group: "browser", site: "shop.example", tool: "browser" });
    await api("PATCH", `/api/approvals/${card.id}`, { decision: "site" });
    await app.runner.idle(bot.id);

    expect(calls.map((c) => c.member)).toEqual(["navigate", "left_click"]);
    const blocks = ((await api("GET", `/api/bots/${bot.id}/messages`)).body.messages as MessageDTO[])
      .flatMap((m) => m.content)
      .filter((b: any) => b.type === "tool_result");
    expect(blocks.map((b: any) => [b.tool_use_id, b.toolset_name, !!b.is_error])).toEqual([
      ["toolu_b1", "browser", false],
      ["toolu_b2", "browser", true],
      ["toolu_b3", "browser", true],
    ]);
    expect(blocks[2].content[0].text).toBe("Not executed: an earlier action in this turn failed.");
    expect(app.store.siteGrants(bot.id)).toEqual(["shop.example"]);
  });
});

describe("computer toolset calls", () => {
  /** "first": a batch of desktop actions; anything else: one screenshot. */
  class Desktop implements ModelProvider {
    readonly id = "desktop";
    readonly label = "Desktop";
    async listModels(): Promise<ModelOption[]> {
      return [];
    }
    async turn(req: TurnRequest): Promise<TurnResult> {
      const last = req.messages.at(-1)!;
      if (last.content.some((b: any) => b.type === "tool_result"))
        return { content: [{ type: "text", text: "done" }], stopReason: "end_turn" };
      const text = last.content.map((b: any) => b.text ?? "").join("");
      const use = (id: string, name: string, input: object) => ({ type: "tool_use", id, name, toolset_name: "computer", input });
      return {
        content: text.includes("first")
          ? [
              use("toolu_c1", "wait", { duration: 1 }),
              use("toolu_c2", "screenshot", {}),
              use("toolu_c3", "left_click", { coordinate: [10, 20] }),
              use("toolu_c4", "type", { text: "fails" }),
              use("toolu_c5", "key", { text: "Return" }),
            ]
          : [use("toolu_c6", "screenshot", {})],
        stopReason: "tool_use",
      };
    }
  }

  const toolResults = async (botId: string) =>
    ((await api("GET", `/api/bots/${botId}/messages`)).body.messages as MessageDTO[])
      .flatMap((m) => m.content)
      .filter((b: any) => b.type === "tool_result") as any[];

  test("one approval covers the task, a failure halts the batch, and the next task asks again", async () => {
    app.models.add(new Desktop());
    app.store.setComputerCapabilities(computerId, {
      tools: ["shell", "read_file", "write_file", "edit_file", "list_files"],
      acp: [],
      browser: null,
      desktop: { driver: "xdotool", width: 1280, height: 800, scale: 1, screen: true, input: true },
    });
    const calls: any[] = [];
    onCall = (msg) => {
      calls.push(msg.input);
      const { member } = msg.input as { member: string };
      const content =
        member === "screenshot"
          ? [{ type: "image", mediaType: "image/png", data: "iVBORw0KGgo=" }]
          : [{ type: "text", text: member === "type" ? "Error: no focus" : "OK" }];
      ws.send(JSON.stringify({ t: "tool.result", id: msg.id, isError: member === "type", content }));
    };
    const bot = (await api("POST", "/api/bots", { name: "Desk", computerId, model: "desktop/x" })).body as BotDTO;
    await api("POST", `/api/bots/${bot.id}/inbox`, { text: "first" });
    const card = await waitFor(async () => (await pending()).find((a) => a.botId === bot.id));
    expect(card).toMatchObject({ group: "desktop", tool: "computer", title: "control the desktop (screenshot)" });
    expect(calls.map((c) => c.member)).toEqual(["wait"]);
    await api("PATCH", `/api/approvals/${card.id}`, { decision: "run" });
    await app.runner.idle(bot.id);

    expect(calls.map((c) => c.member)).toEqual(["wait", "screenshot", "left_click", "type"]);
    expect(calls[2]).toEqual({ member: "left_click", input: { coordinate: [10, 20] } });
    const blocks = await toolResults(bot.id);
    expect(blocks.map((b) => [b.tool_use_id, b.toolset_name, !!b.is_error])).toEqual([
      ["toolu_c1", "computer", false],
      ["toolu_c2", "computer", false],
      ["toolu_c3", "computer", false],
      ["toolu_c4", "computer", true],
      ["toolu_c5", "computer", true],
    ]);
    expect(blocks[1].content[0]).toMatchObject({ type: "image", source: { type: "base64", media_type: "image/png" } });
    expect(blocks[4].content[0].text).toBe("Not executed: an earlier computer action in this turn failed.");

    // The grant ended with the task.
    await api("POST", `/api/bots/${bot.id}/inbox`, { text: "look again" });
    const again = await waitFor(async () => (await pending()).find((a) => a.botId === bot.id));
    await api("PATCH", `/api/approvals/${again.id}`, { decision: "deny" });
    await app.runner.idle(bot.id);
    expect(calls).toHaveLength(4);
    expect((await toolResults(bot.id)).at(-1)).toMatchObject({ tool_use_id: "toolu_c6", toolset_name: "computer", is_error: true });
  });
});

describe("site grants", () => {
  test("allowed sites are listed and can be removed", async () => {
    const bot = (await api("POST", "/api/bots", { name: "Browser" })).body as BotDTO;
    app.store.addSiteGrant(bot.id, "github.com");
    expect((await api("GET", `/api/bots/${bot.id}`)).body.allowedSites).toEqual(["github.com"]);
    expect((await api("GET", `/api/bots/${bot.id}/site-grants`)).body).toEqual(["github.com"]);
    expect((await api("DELETE", `/api/bots/${bot.id}/site-grants/github.com`)).status).toBe(204);
    expect((await api("DELETE", `/api/bots/${bot.id}/site-grants/github.com`)).status).toBe(404);
  });

  test("browser actions are allowed by the bot's setting, a run grant, or a site grant", () => {
    const bot = { perm_shell: "ask", perm_write: "ask", perm_browser: "ask", perm_desktop: "ask" } as BotRow;
    const none = { run: new Set<string>(), sites: [] as string[] };
    expect(groupAllowed(bot, "browser", none, "github.com")).toBe(false);
    expect(groupAllowed(bot, "browser", { run: new Set(), sites: ["github.com"] }, "github.com")).toBe(true);
    expect(groupAllowed(bot, "browser", { run: new Set(), sites: ["github.com"] }, "evil.example")).toBe(false);
    expect(groupAllowed(bot, "browser", { run: new Set(["browser"]), sites: [] }, "evil.example")).toBe(true);
    expect(groupAllowed({ ...bot, perm_desktop: "allow" }, "desktop", none)).toBe(true);
  });
});
