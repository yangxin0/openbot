import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import type { BotDTO, MessageDTO, ServerEvent } from "../src/shared/api.ts";
import { SOFT_SHAPES } from "../src/shared/pictures.ts";
import { PROTOCOL_VERSION, type ServerToComputer } from "../src/shared/protocol.ts";

let app: App;
let cookie = "";

async function api(method: string, path: string, data?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(app.url + path, {
    method,
    headers: { "content-type": "application/json", cookie, ...headers },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const setCookie = res.headers.get("set-cookie");
  if (setCookie) cookie = setCookie.split(";")[0];
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

/** A fake computer agent: answers shell calls with a fixed marker. */
async function fakeComputer(token: string, marker: string) {
  const ws = new WebSocket(`${app.url.replace("http", "ws")}/api/computer/ws`, { headers: { authorization: `Bearer ${token}` } } as any);
  const calls: ServerToComputer[] = [];
  ws.onmessage = (ev) => {
    const msg = JSON.parse(String(ev.data)) as ServerToComputer;
    calls.push(msg);
    if (msg.t === "tool.call") {
      ws.send(JSON.stringify({ t: "tool.output", id: msg.id, chunk: "working..." }));
      ws.send(
        JSON.stringify({
          t: "tool.result",
          id: msg.id,
          isError: false,
          content: [{ type: "text", text: `${marker}:${msg.input.command}` }],
        }),
      );
    }
  };
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  ws.send(
    JSON.stringify({
      t: "hello",
      protocol: PROTOCOL_VERSION,
      info: {
        hostname: marker,
        platform: "linux",
        arch: "x64",
        release: "6",
        username: "u",
        homedir: "/home/u",
        shell: "/bin/bash",
        agentVersion: "test",
      },
    }),
  );
  while (!calls.some((c) => c.t === "welcome")) await Bun.sleep(5);
  return { ws, calls };
}

async function waitFor<T>(fn: () => Promise<T | undefined> | T | undefined, ms = 3000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v !== undefined && v !== null && v !== false) return v as T;
    await Bun.sleep(20);
  }
  throw new Error("timed out");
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
});

afterAll(async () => {
  await app.stop();
});

describe("accounts", () => {
  test("the first account signs up and becomes admin; then sign-up closes", async () => {
    expect((await api("GET", "/api/session")).body).toEqual({ user: null, signupOpen: true });
    const res = await api("POST", "/api/users", { username: "alice", password: "correct horse" });
    expect(res.status).toBe(201);
    expect(res.body.user).toMatchObject({ username: "alice", isAdmin: true });
    const saved = cookie;
    cookie = "";
    expect((await api("POST", "/api/users", { username: "eve", password: "12345678" })).status).toBe(403);
    expect((await api("POST", "/api/session", { username: "alice", password: "wrong pass" })).status).toBe(401);
    cookie = saved;
  });

  test("requests need a session, JSON and the same origin", async () => {
    expect((await api("GET", "/api/bots", undefined, { cookie: "" })).status).toBe(401);
    expect((await api("POST", "/api/bots", { name: "x" }, { origin: "https://evil.example" })).status).toBe(403);
    expect((await api("POST", "/api/bots", { name: "x" }, { "content-type": "text/plain" })).status).toBe(415);
  });
});

describe("computers and bots", () => {
  const tokens: string[] = [];
  const computerIds: string[] = [];

  test("two computers enroll with pairing codes", async () => {
    for (const name of ["laptop", "server"]) {
      const pair = await api("POST", "/api/pairing-codes", { name });
      expect(pair.body.code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
      const enroll = await api("POST", "/api/computers", { code: pair.body.code.toLowerCase() }, { cookie: "" });
      expect(enroll.status).toBe(201);
      expect(enroll.body.name).toBe(name);
      tokens.push(enroll.body.token);
      computerIds.push(enroll.body.computerId);
      // A code works once.
      expect((await api("POST", "/api/computers", { code: pair.body.code }, { cookie: "" })).status).toBe(403);
    }
    const list = await api("GET", "/api/computers");
    expect(list.body.map((c: any) => [c.name, c.online])).toEqual([
      ["laptop", false],
      ["server", false],
    ]);
  });

  test("each bot runs its tools on its own computer, and rebinding moves it", async () => {
    const laptop = await fakeComputer(tokens[0], "LAPTOP");
    const server = await fakeComputer(tokens[1], "SERVER");
    const list = await api("GET", "/api/computers");
    expect(list.body.every((c: any) => c.online)).toBe(true);
    expect(list.body[0].hostname).toBe("LAPTOP");

    const bots: BotDTO[] = [];
    for (const [name, computerId] of [
      ["Writer", computerIds[0]],
      ["Ops", computerIds[1]],
    ]) {
      const res = await api("POST", "/api/bots", { name, computerId, permissions: { shell: "allow" } });
      expect(res.status).toBe(201);
      expect(res.body.workspace).toBe(`~/OpenBot/${name.toLowerCase()}`);
      bots.push(res.body);
    }

    const lastAssistant = async (botId: string) => {
      const res = await api("GET", `/api/bots/${botId}/messages`);
      const msgs = res.body.messages as MessageDTO[];
      const last = msgs[msgs.length - 1];
      const state = (await api("GET", `/api/bots/${botId}`)).body.state;
      return state === "idle" && last?.role === "assistant" && last.content[0].text ? last.content[0].text : undefined;
    };

    await api("POST", `/api/bots/${bots[0].id}/inbox`, { text: "/sh whoami" });
    await api("POST", `/api/bots/${bots[1].id}/inbox`, { text: "/sh uptime" });
    expect(await waitFor(() => lastAssistant(bots[0].id))).toContain("LAPTOP:whoami");
    expect(await waitFor(() => lastAssistant(bots[1].id))).toContain("SERVER:uptime");

    const call = laptop.calls.find((c) => c.t === "tool.call");
    expect(call).toMatchObject({ tool: "shell", context: { botName: "Writer", workspace: "~/OpenBot/writer" } });

    // Rebind the writer to the server computer.
    expect((await api("PATCH", `/api/bots/${bots[0].id}`, { computerId: computerIds[1] })).status).toBe(200);
    await api("POST", `/api/bots/${bots[0].id}/inbox`, { text: "/sh hostname" });
    expect(
      await waitFor(async () => ((await lastAssistant(bots[0].id))?.includes("hostname") ? lastAssistant(bots[0].id) : undefined)),
    ).toContain("SERVER:hostname");

    laptop.ws.close();
    server.ws.close();
    await waitFor(async () => (await api("GET", "/api/computers")).body.every((c: any) => !c.online));
  });

  test("a bot cannot bind another user's computer", async () => {
    const saved = cookie;
    cookie = "";
    app.store.createUser("mallory", "x", false);
    // Sign in as mallory through a session created directly.
    const mallory = app.store.userByName("mallory")!;
    cookie = `openbot_session=${app.store.createSession(mallory.id, 60_000)}`;
    const res = await api("POST", "/api/bots", { name: "Thief", computerId: computerIds[0] });
    expect(res.status).toBe(404);
    expect((await api("GET", "/api/computers")).body).toEqual([]);
    cookie = saved;
  });

  test("approval cards: allow once, then always", async () => {
    const comp = await fakeComputer(tokens[0], "LAPTOP");
    const seen: ServerEvent[] = [];
    const off = app.events.listen((_u, e) => seen.push(e));
    const bot = (await api("POST", "/api/bots", { name: "Careful", computerId: computerIds[0] })).body as BotDTO;
    expect(bot.permissions.shell).toBe("ask");

    await api("POST", `/api/bots/${bot.id}/inbox`, { text: "/sh ls" });
    const approval = await waitFor(async () => (await api("GET", "/api/approvals")).body[0]);
    expect(approval).toMatchObject({ botId: bot.id, tool: "shell", input: { command: "ls" } });
    expect((await api("GET", "/api/bots")).body.find((b: BotDTO) => b.id === bot.id).state).toBe("waiting_approval");

    expect((await api("PATCH", `/api/approvals/${approval.id}`, { decision: "always" })).status).toBe(200);
    await app.runner.idle(bot.id);
    expect((await api("GET", "/api/bots")).body.find((b: BotDTO) => b.id === bot.id).permissions.shell).toBe("allow");
    expect(seen.some((e) => e.type === "tool.output" && e.chunk === "working...")).toBe(true);

    // Answering the same card again changes nothing: the first answer stands.
    const again = await api("PATCH", `/api/approvals/${approval.id}`, { decision: "deny" });
    expect(again.status).toBe(200);
    expect(again.body.status).toBe("approved");
    off();
    comp.ws.close();
  });

  test("a computer reports its capabilities, and updates them later", async () => {
    const ws = new WebSocket(`${app.url.replace("http", "ws")}/api/computer/ws`, {
      headers: { authorization: `Bearer ${tokens[1]}` },
    } as any);
    await new Promise((r) => (ws.onopen = r));
    const info = {
      hostname: "h",
      platform: "linux",
      arch: "x64",
      release: "6",
      username: "u",
      homedir: "/home/u",
      shell: "/bin/sh",
      agentVersion: "t",
    };
    const caps = {
      tools: ["shell", "read_file"],
      acp: [{ id: "codex", name: "Codex", command: "codex-acp", status: "ready" }],
      browser: null,
      desktop: null,
    };
    ws.send(JSON.stringify({ t: "hello", protocol: PROTOCOL_VERSION, info, capabilities: caps }));
    const server = await waitFor(async () => {
      const list = (await api("GET", "/api/computers")).body;
      const c = list.find((x: any) => x.id === computerIds[1]);
      return c?.online && c.capabilities.acp.length ? c : undefined;
    });
    expect(server.capabilities).toEqual({ ...caps, view: false, tabs: false, stream: false, way: false });
    ws.send(JSON.stringify({ t: "capabilities", capabilities: { ...caps, acp: [] } }));
    await waitFor(async () => {
      const list = (await api("GET", "/api/computers")).body;
      return list.find((x: any) => x.id === computerIds[1]).capabilities.acp.length === 0 || undefined;
    });

    // Its owner asks it to look again, at one agent or at everything.
    const asked: any[] = [];
    ws.onmessage = (e) => asked.push(JSON.parse(String(e.data)));
    const checks = `/api/computers/${computerIds[1]}/checks`;
    expect((await api("POST", checks, {})).status).toBe(202);
    expect((await api("POST", checks, { agent: "codex" })).status).toBe(202);
    expect((await api("POST", checks, { agent: "../x" })).status).toBe(400);
    await waitFor(async () => asked.length === 2 || undefined);
    expect(asked).toEqual([{ t: "check" }, { t: "check", agent: "codex" }]);
    ws.close();
    await waitFor(async () => (await api("POST", checks, {})).status === 409 || undefined);
  });

  test("an agent that speaks an older protocol is told to update: its pictures would come inside its socket", async () => {
    const ws = new WebSocket(`${app.url.replace("http", "ws")}/api/computer/ws`, {
      headers: { authorization: `Bearer ${tokens[1]}` },
    } as any);
    const closed = new Promise<number>((r) => (ws.onclose = (e) => r(e.code)));
    await new Promise((r) => (ws.onopen = r));
    const info = {
      hostname: "old",
      platform: "linux",
      arch: "x64",
      release: "5",
      username: "u",
      homedir: "/",
      shell: "sh",
      agentVersion: "0.1.0",
    };
    ws.send(JSON.stringify({ t: "hello", protocol: 2, info, capabilities: { tools: ["shell"], acp: [], browser: null, desktop: null } }));
    // The agent reads 4002 as "update the OpenBot computer agent" and stops trying.
    expect(await closed).toBe(4002);
    const c = (await api("GET", "/api/computers")).body.find((x: any) => x.id === computerIds[1]);
    expect(c.online).toBe(false);
  });

  test("an unknown computer token is refused", async () => {
    const res = await fetch(`${app.url}/api/computer/ws`, { headers: { authorization: "Bearer nope", upgrade: "websocket" } });
    expect(res.status).toBe(401);
  });
});

describe("REST conventions", () => {
  test("creates answer 201 with a Location, deletes 204, wrong verbs 405", async () => {
    const res = await fetch(`${app.url}/api/bots`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ name: "Temp" }),
    });
    expect(res.status).toBe(201);
    const bot = (await res.json()) as BotDTO;
    expect(res.headers.get("location")).toBe(`/api/bots/${bot.id}`);
    expect((await api("GET", `/api/bots/${bot.id}`)).body.name).toBe("Temp");

    expect((await api("DELETE", `/api/bots/${bot.id}/run`)).status).toBe(404); // not running
    expect((await api("DELETE", `/api/bots/${bot.id}/messages`)).status).toBe(204);
    const wrong = await fetch(`${app.url}/api/bots/${bot.id}/run`, { method: "GET", headers: { cookie } });
    expect(wrong.status).toBe(405);
    expect(wrong.headers.get("allow")).toBe("DELETE");
    expect((await api("DELETE", `/api/bots/${bot.id}`)).status).toBe(204);
    expect((await api("GET", `/api/bots/${bot.id}`)).status).toBe(404);
  });

  test("signing out ends the session", async () => {
    const saved = cookie;
    expect((await api("POST", "/api/session", { username: "alice", password: "correct horse" })).status).toBe(201);
    expect((await api("GET", "/api/users/me")).body.username).toBe("alice");
    expect((await api("DELETE", "/api/session")).status).toBe(204);
    expect((await api("GET", "/api/users/me")).status).toBe(401);
    cookie = saved;
  });

  test("an app without a page gets its session in the answer; a page gets only the cookie", async () => {
    const saved = cookie;
    // The phone app: no Origin; it keeps the session and sends it as the cookie.
    const phone = await api("POST", "/api/session", { username: "alice", password: "correct horse" });
    expect(phone.status).toBe(201);
    expect(phone.body.token).toEqual(expect.any(String));
    cookie = "";
    const me = await api("GET", "/api/users/me", undefined, { cookie: `openbot_session=${phone.body.token}` });
    expect(me.body.username).toBe("alice");
    // A page says where it comes from; its scripts never see the session.
    const page = await api("POST", "/api/session", { username: "alice", password: "correct horse" }, { origin: app.url });
    expect(page.status).toBe(201);
    expect(page.body.token).toBeUndefined();
    cookie = saved;
  });
});

describe("threads", () => {
  test("a bot lists its threads and each thread's messages", async () => {
    const bot = (await api("POST", "/api/bots", { name: "Threaded" })).body as BotDTO;
    await api("POST", `/api/bots/${bot.id}/inbox`, { text: "hello" });
    await app.runner.idle(bot.id);
    app.runner.submit(app.store.bot(bot.id)!, "from another bot", { source: "call" }, "call:bot_other");
    await app.runner.idle(bot.id);

    const threads = (await api("GET", `/api/bots/${bot.id}/threads`)).body;
    expect(threads.map((t: any) => [t.id, t.kind, t.messageCount])).toEqual([
      ["main", "main", 2],
      ["call:bot_other", "call", 2],
    ]);
    expect(threads[0].title).toBe("Chat with you");

    const page = (await api("GET", `/api/bots/${bot.id}/threads/${encodeURIComponent("call:bot_other")}/messages`)).body;
    expect(page.messages.map((m: MessageDTO) => m.threadId)).toEqual(["call:bot_other", "call:bot_other"]);
    // The main chat does not show other threads.
    expect((await api("GET", `/api/bots/${bot.id}/messages`)).body.messages).toHaveLength(2);
    expect((await api("GET", `/api/bots/${bot.id}/threads/nope/messages`)).status).toBe(404);
  });
});

describe("catching up a saved history", () => {
  test("after= gives only newer messages, oldest first; oldestId shows what the server still keeps", async () => {
    const bot = (await api("POST", "/api/bots", { name: "Keeper" })).body as BotDTO;
    for (const text of ["one", "two", "three"]) {
      await api("POST", `/api/bots/${bot.id}/inbox`, { text });
      await app.runner.idle(bot.id);
    }
    const all = (await api("GET", `/api/bots/${bot.id}/messages`)).body;
    const ids = (all.messages as MessageDTO[]).map((m) => m.id);
    expect(ids).toHaveLength(6);
    expect(all.oldestId).toBe(ids[0]);

    // A device that has the first two messages pages forward.
    const page = (await api("GET", `/api/bots/${bot.id}/messages?after=${ids[1]}&limit=2`)).body;
    expect(page.messages.map((m: MessageDTO) => m.id)).toEqual([ids[2], ids[3]]);
    expect(page.hasMore).toBe(true);
    const next = (await api("GET", `/api/bots/${bot.id}/messages?after=${ids[3]}&limit=10`)).body;
    expect(next.messages.map((m: MessageDTO) => m.id)).toEqual([ids[4], ids[5]]);
    expect(next.hasMore).toBe(false);
    expect((await api("GET", `/api/bots/${bot.id}/messages?after=${ids[5]}`)).body).toEqual({
      messages: [],
      hasMore: false,
      oldestId: ids[0],
    });

    // Cleared while the device was away: nothing older than oldestId is kept any more.
    expect((await api("DELETE", `/api/bots/${bot.id}/messages`)).status).toBe(204);
    expect((await api("GET", `/api/bots/${bot.id}/messages?after=${ids[5]}`)).body.oldestId).toBeNull();
    await api("POST", `/api/bots/${bot.id}/inbox`, { text: "four" });
    await app.runner.idle(bot.id);
    const fresh = (await api("GET", `/api/bots/${bot.id}/messages?after=${ids[5]}`)).body;
    expect(fresh.messages).toHaveLength(2);
    expect(fresh.oldestId).toBe(fresh.messages[0].id);
    expect(fresh.oldestId).toBeGreaterThan(ids[5]);

    // Other threads page the same way.
    app.runner.submit(app.store.bot(bot.id)!, "from another bot", { source: "call" }, "call:bot_other");
    await app.runner.idle(bot.id);
    const thread = `/api/bots/${bot.id}/threads/${encodeURIComponent("call:bot_other")}/messages`;
    const call = (await api("GET", thread)).body;
    expect(call.oldestId).toBe(call.messages[0].id);
    expect((await api("GET", `${thread}?after=${call.messages[0].id}`)).body.messages).toHaveLength(1);
  });
});

describe("calls between bots", () => {
  test("a call shows up for both bots", async () => {
    const asker = (await api("POST", "/api/bots", { name: "Asker" })).body as BotDTO;
    const helper = (await api("POST", "/api/bots", { name: "Helper" })).body as BotDTO;
    await api("POST", `/api/bots/${asker.id}/inbox`, { text: "/ask Helper what time is it" });
    await waitFor(async () => {
      const calls = (await api("GET", `/api/bots/${asker.id}/calls`)).body;
      return calls[0]?.status === "done" ? calls : undefined;
    });
    const [call] = (await api("GET", `/api/bots/${helper.id}/calls`)).body;
    expect(call).toMatchObject({ caller: { name: "Asker" }, callee: { name: "Helper" }, request: "what time is it", status: "done" });
    const threads = (await api("GET", `/api/bots/${helper.id}/threads`)).body;
    expect(threads.find((t: any) => t.kind === "call").title).toBe("Requests from Asker");
  });
});

describe("group chats", () => {
  test("are gone", async () => {
    expect((await api("GET", "/api/chats")).status).toBe(404);
    expect((await api("GET", "/api/invitations")).status).toBe(404);
    expect((await api("GET", "/api/servers")).status).toBe(404);
  });
});

describe("agent installer", () => {
  test("serves install.sh and binaries only when binaries exist", async () => {
    const { mkdtempSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dist = mkdtempSync(join(tmpdir(), "openbot-dist-"));
    app.config.distDir = dist;
    expect((await fetch(`${app.url}/install.sh`)).status).toBe(404);
    expect((await api("GET", "/api/config")).body.installer).toBe(false);

    writeFileSync(join(dist, "openbot-computer-linux-x64"), "BINARY");
    expect((await api("GET", "/api/config")).body.installer).toBe(true);
    const script = await (await fetch(`${app.url}/install.sh`)).text();
    expect(script).toContain(`SERVER="${app.url}"`);
    expect(script).not.toContain("__SERVER__");
    const bin = await fetch(`${app.url}/download/openbot-computer-linux-x64`);
    expect(await bin.text()).toBe("BINARY");
    expect((await fetch(`${app.url}/download/..%2Fopenbot.db`)).status).toBe(404);
    expect((await fetch(`${app.url}/download/openbot-computer-darwin-arm64`)).status).toBe(404);
  });

  test("the installer joins, adds what a Linux computer lacks, and starts the agent, whatever the middle step does", async () => {
    const { chmodSync, mkdtempSync, readFileSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dist = mkdtempSync(join(tmpdir(), "openbot-dist-"));
    const home = mkdtempSync(join(tmpdir(), "openbot-home-"));
    app.config.distDir = dist;
    // A stand-in for the agent: it writes down how it was called. Asked to install packages it
    // reads all the input it is given and fails, as a package tool that asks something may.
    const agent = `#!/bin/sh\necho "$@" >> "$HOME/calls"\ncase "$1" in install-packages) cat > /dev/null; exit 1 ;; esac\n`;
    const system = process.platform === "darwin" ? "darwin" : "linux";
    const cpu = process.arch === "arm64" ? "arm64" : "x64";
    writeFileSync(join(dist, `openbot-computer-${system}-${cpu}`), agent);
    chmodSync(join(dist, `openbot-computer-${system}-${cpu}`), 0o755);
    const run = Bun.spawn(["sh", "-c", `curl -fsSL ${app.url}/install.sh | sh -s -- ABCD-EFGH`], {
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, HOME: home, OPENBOT_ALLOW_ROOT: "1" },
    });
    const out = await new Response(run.stdout).text();
    expect(await run.exited).toBe(0);
    const calls = readFileSync(join(home, "calls"), "utf8").trim().split("\n");
    // What a Linux server lacks comes between joining and starting. Its failing stops nothing,
    // and it is not given the script as its input: reading it would swallow every later step.
    expect(calls).toEqual(
      system === "linux"
        ? [`join ${app.url} ABCD-EFGH --no-run`, "install-packages", "install-service"]
        : [`join ${app.url} ABCD-EFGH --no-run`, "install-service"],
    );
    expect(out).toContain("Done. The agent runs in the background");
  }, 30_000);

  test("the install script is valid sh", async () => {
    const proc = Bun.spawn(["sh", "-n", "src/server/assets/install.sh"], { stderr: "pipe" });
    expect(await proc.exited).toBe(0);
  });
});

describe("routines over HTTP", () => {
  test("a webhook routine runs its bot", async () => {
    const bot = (await api("POST", "/api/bots", { name: "Hooked" })).body as BotDTO;
    const r = await api("POST", `/api/bots/${bot.id}/routines`, { name: "Ping", kind: "webhook", prompt: "Say hi." });
    expect(r.status).toBe(201);
    const hook = await fetch(r.body.webhookUrl.replace(/^https?:\/\/[^/]+/, app.url), { method: "POST", body: "hello" });
    expect(hook.status).toBe(202);
    await waitFor(async () => {
      const res = await api("GET", `/api/bots/${bot.id}/messages`);
      return res.body.messages.some((m: MessageDTO) => m.role === "assistant") || undefined;
    });
    const bad = await api("POST", `/api/bots/${bot.id}/routines`, { name: "Bad", kind: "schedule", cron: "nope", prompt: "x" });
    expect(bad.status).toBe(400);
  });
});

describe("pictures in chat input, and unread replies", () => {
  // A 1x1 PNG.
  const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

  test("a message may carry pictures; they reach the conversation as images and stay out of the inbox", async () => {
    const bot = (await api("POST", "/api/bots", { name: "Looker" })).body as BotDTO;
    const sent = await api("POST", `/api/bots/${bot.id}/inbox`, {
      text: "/say I see it",
      images: [{ mediaType: "image/png", data: PIXEL }],
    });
    expect(sent.status).toBe(202);
    expect(sent.body.pictures).toBe(1);
    expect(JSON.stringify(sent.body)).not.toContain(PIXEL);
    const user = await waitFor(async () => {
      const msgs = (await api("GET", `/api/bots/${bot.id}/messages`)).body.messages as MessageDTO[];
      return msgs.find((m) => m.role === "user");
    });
    // The message says where its picture is; the picture itself comes from there.
    const picture = user.content.find((b: any) => b.type === "image");
    expect(JSON.stringify(user)).not.toContain(PIXEL);
    expect(picture.source).toMatchObject({ type: "url", media_type: "image/png" });
    const got = await fetch(app.url + picture.source.url, { headers: { cookie } });
    expect(Buffer.from(await got.arrayBuffer()).toString("base64")).toBe(PIXEL);
    // Only a picture, no words.
    expect((await api("POST", `/api/bots/${bot.id}/inbox`, { text: "", images: [{ mediaType: "image/png", data: PIXEL }] })).status).toBe(
      202,
    );
    // Nothing at all, a picture that is not what it says, too many pictures.
    expect((await api("POST", `/api/bots/${bot.id}/inbox`, { text: "  " })).status).toBe(400);
    expect((await api("POST", `/api/bots/${bot.id}/inbox`, { text: "x", images: [{ mediaType: "image/jpeg", data: PIXEL }] })).status).toBe(
      400,
    );
    const five = Array.from({ length: 5 }, () => ({ mediaType: "image/png", data: PIXEL }));
    expect((await api("POST", `/api/bots/${bot.id}/inbox`, { text: "x", images: five })).status).toBe(400);
  });

  test("bots carry when their newest replies came, for unread counts", async () => {
    const bot = (await api("POST", "/api/bots", { name: "Replier" })).body as BotDTO;
    expect(bot.recentReplies).toEqual([]);
    await api("POST", `/api/bots/${bot.id}/inbox`, { text: "/say one" });
    const replies = await waitFor(async () => {
      const b = (await api("GET", `/api/bots/${bot.id}`)).body as BotDTO;
      return b.recentReplies.length ? b.recentReplies : undefined;
    });
    expect(replies.length).toBe(1);
  });

  test("the server remembers what you read, for every device", async () => {
    const bot = (await api("POST", "/api/bots", { name: "Reader" })).body as BotDTO;
    expect(bot.readAt).toBeNull();
    await api("POST", `/api/bots/${bot.id}/inbox`, { text: "/say hello" });
    const [reply] = await waitFor(async () => {
      const b = (await api("GET", `/api/bots/${bot.id}`)).body as BotDTO;
      return b.recentReplies.length ? b.recentReplies : undefined;
    });
    const seen: any[] = [];
    const off = app.events.listen((_u, e) => seen.push(e));
    const res = await api("PATCH", `/api/bots/${bot.id}`, { readAt: reply });
    expect(res.status).toBe(200);
    expect(res.body.readAt).toBe(reply);
    expect(seen).toContainEqual({ type: "bot.read", botId: bot.id, readAt: reply });
    // A reload (or another device) gets the same mark; it never goes back or past the server's clock.
    expect(((await api("GET", "/api/bots")).body as BotDTO[]).find((b) => b.id === bot.id)?.readAt).toBe(reply);
    expect((await api("PATCH", `/api/bots/${bot.id}`, { readAt: reply - 1000 })).body.readAt).toBe(reply);
    expect((await api("PATCH", `/api/bots/${bot.id}`, { readAt: Date.now() + 3600_000 })).body.readAt).toBeLessThanOrEqual(Date.now());
    expect((await api("PATCH", `/api/bots/${bot.id}`, { readAt: -1 })).status).toBe(400);
    off();
  });

  test("a bot can be pinned, and marked as unread until its chat is opened", async () => {
    const bot = (await api("POST", "/api/bots", { name: "Marked" })).body as BotDTO;
    expect(bot.pinned).toBe(false);
    expect(bot.markedUnread).toBe(false);
    const seen: any[] = [];
    const off = app.events.listen((_u, e) => seen.push(e));
    const told = () =>
      seen.filter((e) => e.type === "bot" && e.bot.id === bot.id).map((e) => ({ pinned: e.bot.pinned, markedUnread: e.bot.markedUnread }));

    // Pinning tells your devices how the bot is now; saying the same again tells nothing.
    expect((await api("PATCH", `/api/bots/${bot.id}`, { pinned: true })).body.pinned).toBe(true);
    expect(told()).toEqual([{ pinned: true, markedUnread: false }]);
    await api("PATCH", `/api/bots/${bot.id}`, { pinned: true });
    expect(told().length).toBe(1);
    expect(((await api("GET", "/api/bots")).body as BotDTO[]).find((b) => b.id === bot.id)?.pinned).toBe(true);
    expect((await api("PATCH", `/api/bots/${bot.id}`, { pinned: false })).body.pinned).toBe(false);
    expect(told().at(-1)).toEqual({ pinned: false, markedUnread: false });

    // Marked as unread; reading the chat (its read mark is set, by any device) takes the mark away.
    expect((await api("PATCH", `/api/bots/${bot.id}`, { unread: true })).body.markedUnread).toBe(true);
    expect(told().at(-1)).toEqual({ pinned: false, markedUnread: true });
    const before = told().length;
    expect((await api("PATCH", `/api/bots/${bot.id}`, { readAt: 1 })).body.markedUnread).toBe(false);
    expect(told().length).toBe(before + 1);

    // "Mark as read" also reads what the bot said so far.
    await api("PATCH", `/api/bots/${bot.id}`, { unread: true });
    const start = Date.now();
    const read = (await api("PATCH", `/api/bots/${bot.id}`, { unread: false })).body as BotDTO;
    expect(read.markedUnread).toBe(false);
    expect(read.readAt).toBeGreaterThanOrEqual(start);
    expect(seen.some((e) => e.type === "bot.read" && e.botId === bot.id && e.readAt >= start)).toBe(true);

    expect((await api("PATCH", `/api/bots/${bot.id}`, { pinned: "yes" })).status).toBe(400);
    expect((await api("PATCH", `/api/bots/${bot.id}`, { unread: 1 })).status).toBe(400);
    off();
  });

  test("sections of the list of bots: made, renamed, put in order, deleted; bots moved and hidden", async () => {
    const seen: any[] = [];
    const off = app.events.listen((_u, e) => seen.push(e));
    const told = () => seen.filter((e) => e.type === "sections").map((e) => e.sections.map((s: { name: string }) => s.name));
    const names = async () => ((await api("GET", "/api/sections")).body as { name: string }[]).map((s) => s.name);
    expect(await names()).toEqual([]);

    const made = await api("POST", "/api/sections", { name: "  Launch " });
    expect(made.status).toBe(201);
    expect(made.body.name).toBe("Launch");
    const where = await fetch(`${app.url}/api/sections`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ name: "Servers" }),
    });
    const servers = (await where.json()) as { id: string };
    expect(where.headers.get("location")).toBe(`/api/sections/${servers.id}`);
    const home = (await api("POST", "/api/sections", { name: "Home" })).body as { id: string };
    expect(await names()).toEqual(["Launch", "Servers", "Home"]);
    // Every change tells your devices all sections, as they are now.
    expect(told().at(-1)).toEqual(["Launch", "Servers", "Home"]);

    expect((await api("PATCH", `/api/sections/${servers.id}`, { name: "Machines" })).body.name).toBe("Machines");
    await api("PATCH", `/api/sections/${home.id}`, { position: 0 });
    expect(await names()).toEqual(["Home", "Launch", "Machines"]);
    await api("PATCH", `/api/sections/${home.id}`, { position: 99 });
    expect(await names()).toEqual(["Launch", "Machines", "Home"]);
    expect(told().at(-1)).toEqual(["Launch", "Machines", "Home"]);
    expect((await api("POST", "/api/sections", { name: " " })).status).toBe(400);
    expect((await api("POST", "/api/sections", { name: "x".repeat(41) })).status).toBe(400);
    expect((await api("PATCH", "/api/sections/sec_none", { name: "No" })).status).toBe(404);
    expect((await api("DELETE", "/api/sections/sec_none")).status).toBe(404);

    // A bot is in one section or none, and can be hidden; both go to your devices with the bot.
    const bot = (await api("POST", "/api/bots", { name: "Sorted" })).body as BotDTO;
    expect(bot.sectionId).toBeNull();
    expect(bot.hidden).toBe(false);
    const botsTold = () =>
      seen.filter((e) => e.type === "bot" && e.bot.id === bot.id).map((e) => ({ sectionId: e.bot.sectionId, hidden: e.bot.hidden }));
    expect((await api("PATCH", `/api/bots/${bot.id}`, { sectionId: made.body.id })).body.sectionId).toBe(made.body.id);
    expect(botsTold().at(-1)).toEqual({ sectionId: made.body.id, hidden: false });
    expect((await api("PATCH", `/api/bots/${bot.id}`, { hidden: true })).body.hidden).toBe(true);
    expect(botsTold().at(-1)).toEqual({ sectionId: made.body.id, hidden: true });
    expect((await api("PATCH", `/api/bots/${bot.id}`, { sectionId: "sec_none" })).status).toBe(400);
    expect((await api("PATCH", `/api/bots/${bot.id}`, { hidden: "no" })).status).toBe(400);

    // Deleting a section deletes no bot: its bots are in no section, and your devices hear it.
    expect((await api("DELETE", `/api/sections/${made.body.id}`)).status).toBe(204);
    expect(await names()).toEqual(["Machines", "Home"]);
    expect(((await api("GET", `/api/bots/${bot.id}`)).body as BotDTO).sectionId).toBeNull();
    expect(botsTold().at(-1)).toEqual({ sectionId: null, hidden: true });
    expect((await api("PATCH", `/api/bots/${bot.id}`, { sectionId: null, hidden: false })).body.hidden).toBe(false);

    // Another person's section is not yours to see, to change or to put a bot in.
    const mine = cookie;
    const mallory = app.store.userByName("mallory")!;
    cookie = `openbot_session=${app.store.createSession(mallory.id, 60_000)}`;
    expect((await api("GET", "/api/sections")).body).toEqual([]);
    expect((await api("PATCH", `/api/sections/${home.id}`, { name: "Theirs" })).status).toBe(404);
    expect((await api("DELETE", `/api/sections/${home.id}`)).status).toBe(404);
    const theirs = (await api("POST", "/api/bots", { name: "Theirs" })).body as BotDTO;
    expect((await api("PATCH", `/api/bots/${theirs.id}`, { sectionId: home.id })).status).toBe(400);
    cookie = mine;
    expect(await names()).toEqual(["Machines", "Home"]);
    await api("DELETE", `/api/sections/${servers.id}`);
    await api("DELETE", `/api/sections/${home.id}`);
    expect(await names()).toEqual([]);
    off();
  });
});

describe("bot pictures", () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const put = (botId: string, body: BodyInit, type: string, who = cookie) =>
    fetch(`${app.url}/api/bots/${botId}/picture`, { method: "PUT", headers: { "content-type": type, cookie: who }, body });

  test("a new bot gets a soft shape picked from its id; styles and shapes are checked", async () => {
    const bot = (await api("POST", "/api/bots", { name: "Pictured" })).body as BotDTO;
    expect(bot.pictureStyle).toBe("soft");
    expect(SOFT_SHAPES as readonly string[]).toContain(bot.shape);
    expect(bot.pictureUrl).toBeNull();
    expect((await api("GET", `/api/bots/${bot.id}`)).body.shape).toBe(bot.shape); // stable

    const antenna = await api("PATCH", `/api/bots/${bot.id}`, { pictureStyle: "antenna", shape: "gem", color: "#14b8a6" });
    expect(antenna.status).toBe(200);
    expect(antenna.body).toMatchObject({ pictureStyle: "antenna", shape: "gem", color: "#14b8a6" });
    expect((await api("PATCH", `/api/bots/${bot.id}`, { shape: "drop" })).status).toBe(400); // a soft shape, antenna style
    expect((await api("PATCH", `/api/bots/${bot.id}`, { pictureStyle: "soft", shape: "drop" })).body.shape).toBe("drop");
    expect((await api("PATCH", `/api/bots/${bot.id}`, { pictureStyle: "image" })).status).toBe(400); // nothing uploaded
    expect((await api("POST", "/api/bots", { name: "Bad", pictureStyle: "antenna", shape: "cloud" })).status).toBe(400);
  });

  test("you choose a bot as the menu bar icon; deleting it brings the drop back", async () => {
    const bot = (await api("POST", "/api/bots", { name: "Icon" })).body as BotDTO;
    expect((await api("GET", "/api/users/me")).body.trayBot).toBeNull();
    const seen: ServerEvent[] = [];
    const off = app.events.listen((_u, e) => seen.push(e));
    const res = await api("PATCH", "/api/users/me", { trayBot: bot.id });
    expect(res.status).toBe(200);
    expect(res.body.trayBot).toBe(bot.id);
    // Your other devices hear of it.
    expect(seen).toContainEqual({ type: "user.changed", user: res.body });
    off();
    expect((await api("GET", "/api/session")).body.user.trayBot).toBe(bot.id);

    expect((await api("PATCH", "/api/users/me", { trayBot: "bot_nobody" })).status).toBe(404);
    expect((await api("PATCH", "/api/users/me", {})).status).toBe(400);
    const photo = (await api("POST", "/api/bots", { name: "Photo icon" })).body as BotDTO;
    expect((await put(photo.id, PNG, "image/png")).status).toBe(204);
    expect((await api("PATCH", "/api/users/me", { trayBot: photo.id })).status).toBe(400);

    expect((await api("DELETE", `/api/bots/${bot.id}`)).status).toBe(204);
    expect((await api("GET", "/api/users/me")).body.trayBot).toBeNull();
    expect((await api("PATCH", "/api/users/me", { trayBot: null })).body.trayBot).toBeNull();
  });

  test("an uploaded picture is checked, served to its owner and removed again", async () => {
    const bot = (await api("POST", "/api/bots", { name: "Photo" })).body as BotDTO;
    expect((await put(bot.id, "hello", "text/plain")).status).toBe(415);
    expect((await put(bot.id, "not a picture", "image/png")).status).toBe(400);
    expect((await put(bot.id, new Uint8Array(1024 * 1024 + 1), "image/png")).status).toBe(400);
    expect((await put(bot.id, PNG, "image/png")).status).toBe(204);

    const shown = (await api("GET", `/api/bots/${bot.id}`)).body as BotDTO;
    expect(shown.pictureStyle).toBe("image");
    expect(shown.pictureUrl).toMatch(new RegExp(`^/api/bots/${bot.id}/picture\\?v=\\d+$`));
    const img = await fetch(app.url + shown.pictureUrl, { headers: { cookie } });
    expect(img.status).toBe(200);
    expect(img.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await img.arrayBuffer())).toEqual(PNG);
    expect((await fetch(app.url + shown.pictureUrl)).status).toBe(401);

    // Choosing a drawn style keeps the upload; deleting it goes back to soft shapes.
    expect((await api("PATCH", `/api/bots/${bot.id}`, { pictureStyle: "antenna" })).body.pictureUrl).toBeNull();
    expect((await api("PATCH", `/api/bots/${bot.id}`, { pictureStyle: "image" })).body.pictureStyle).toBe("image");
    expect((await api("DELETE", `/api/bots/${bot.id}/picture`)).status).toBe(204);
    expect((await api("GET", `/api/bots/${bot.id}`)).body.pictureStyle).toBe("soft");
    expect((await api("DELETE", `/api/bots/${bot.id}/picture`)).status).toBe(404);
  });

  test("shapes from older designs fall back to one picked from the id", async () => {
    const bot = (await api("POST", "/api/bots", { name: "Old" })).body as BotDTO;
    app.store.updateBot(bot.id, { shape: "screen" });
    const shown = (await api("GET", `/api/bots/${bot.id}`)).body as BotDTO;
    expect(shown.pictureStyle).toBe("soft");
    expect(shown.shape).toBe(bot.shape);
  });
});

describe("bot states", () => {
  test("a failed run shows on the bot until the next message; the next routine run is reported", async () => {
    const bot = (await api("POST", "/api/bots", { name: "Fragile" })).body as BotDTO;
    expect(bot.failure).toBeNull();
    expect(bot.nextRoutineAt).toBeNull();
    // A refusal pi does not ask again (it retries an overloaded model: session.test.ts).
    await api("POST", `/api/bots/${bot.id}/inbox`, { text: "/fail the request was refused" });
    const failed = await waitFor(async () => {
      const b = (await api("GET", `/api/bots/${bot.id}`)).body as BotDTO;
      return b.state === "idle" && b.failure ? b : undefined;
    });
    expect(failed.failure).toBe("the request was refused");
    await api("POST", `/api/bots/${bot.id}/inbox`, { text: "hello again" });
    await waitFor(async () => {
      const b = (await api("GET", `/api/bots/${bot.id}`)).body as BotDTO;
      return b.state === "idle" && b.failure === null && b.preview?.text === "Echo: hello again";
    });

    await api("POST", `/api/bots/${bot.id}/routines`, { name: "Daily", kind: "schedule", cron: "0 8 * * *", prompt: "Morning." });
    const next = (await api("GET", `/api/bots/${bot.id}`)).body as BotDTO;
    expect(next.nextRoutineAt).toBeGreaterThan(Date.now());
  });
});
