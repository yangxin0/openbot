// The live view relay: owner-only viewer sockets, one stream per bot and
// source, frames passed on and acknowledged, slow viewers miss frames, and
// nobody is left waiting without a reason: who joins gets the picture and
// the view's state, every ending says whether trying again can help.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import { Store } from "../src/server/db.ts";
import type { Hub } from "../src/server/hub.ts";
import { cleanInput, Views } from "../src/server/views.ts";
import type { BotDTO } from "../src/shared/api.ts";
import { PROTOCOL_VERSION, type ServerToComputer } from "../src/shared/protocol.ts";

let app: App;
let cookie = "";
let bot: BotDTO;
let computer: WebSocket;
let token = "";
const toComputer: ServerToComputer[] = [];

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

async function waitFor<T>(fn: () => T | undefined | null | false, ms = 3000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = fn();
    if (v) return v;
    await Bun.sleep(10);
  }
  throw new Error("timed out");
}

/** A fake computer agent; `caps` says what it offers. */
async function connectComputer(caps: object) {
  computer = new WebSocket(`${app.url.replace("http", "ws")}/api/computer/ws`, { headers: { authorization: `Bearer ${token}` } } as any);
  computer.onmessage = (ev) => toComputer.push(JSON.parse(String(ev.data)));
  await new Promise((r) => (computer.onopen = r));
  computer.send(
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
      capabilities: { tools: ["shell"], acp: [], browser: { engine: "chrome", executable: "/x" }, desktop: null, ...caps },
    }),
  );
  await waitFor(() => toComputer.some((m) => m.t === "welcome"));
}

interface Viewer {
  ws: WebSocket;
  got: any[];
  closed: boolean;
}

async function viewer(source = "browser", who = cookie): Promise<Viewer> {
  const v: Viewer = {
    ws: new WebSocket(`${app.url.replace("http", "ws")}/api/bots/${bot.id}/view?source=${source}`, {
      headers: { cookie: who, origin: app.url },
    } as any),
    got: [],
    closed: false,
  };
  v.ws.onmessage = (ev) => v.got.push(JSON.parse(String(ev.data)));
  v.ws.onclose = () => {
    v.closed = true;
  };
  await new Promise((resolve, reject) => {
    v.ws.onopen = resolve;
    v.ws.onerror = reject;
  });
  return v;
}

const starts = () => toComputer.filter((m) => m.t === "view.start") as Extract<ServerToComputer, { t: "view.start" }>[];

beforeAll(async () => {
  app = await startApp({
    ...loadConfig({}),
    port: 0,
    host: "127.0.0.1",
    dbPath: ":memory:",
    mockModel: true,
    defaultModel: "mock/scripted",
  });
  await api("POST", "/api/users", { username: "owner", password: "password123" });
  const { body: pair } = await api("POST", "/api/pairing-codes", {});
  const enrolled = (await api("POST", "/api/computers", { code: pair.code })).body;
  token = enrolled.token;
  await connectComputer({ view: true });
  bot = (await api("POST", "/api/bots", { name: "Pal", computerId: enrolled.computerId })).body;
});

afterAll(async () => {
  computer.close();
  await app.stop();
});

describe("live view", () => {
  test("only the bot's owner may watch", async () => {
    const mallory = `openbot_session=${app.store.createSession(app.store.createUser("mallory", "x", false).id, 60_000)}`;
    await expect(viewer("browser", mallory)).rejects.toBeDefined();
    await expect(viewer("browser", "")).rejects.toBeDefined();
  });

  test("frames reach every viewer of one stream and are acknowledged; the last viewer leaving stops it", async () => {
    const a = await viewer();
    await waitFor(() => a.got.some((m) => m.type === "started"));
    const start = await waitFor(() => starts()[0]);
    expect(start).toMatchObject({ botId: bot.id, source: "browser", maxWidth: 1280, fps: 2 });

    const b = await viewer();
    await waitFor(() => b.got.some((m) => m.type === "started"));
    expect(starts()).toHaveLength(1);
    // The computer sends a picture only when it changes: for who joins, it is asked for again.
    await waitFor(() => toComputer.find((m) => m.t === "view.refresh" && m.id === start.id));

    computer.send(JSON.stringify({ t: "view.frame", id: start.id, seq: 1, mime: "image/jpeg", data: "AAAA", width: 640, height: 400 }));
    for (const v of [a, b]) {
      const f = await waitFor(() => v.got.find((m) => m.type === "frame"));
      expect(f).toEqual({ type: "frame", seq: 1, mime: "image/jpeg", width: 640, height: 400, data: "AAAA" });
    }
    await waitFor(() => toComputer.find((m) => m.t === "view.ack" && m.seq === 1));

    a.ws.close();
    await Bun.sleep(50);
    expect(toComputer.some((m) => m.t === "view.stop")).toBe(false);
    b.ws.close();
    await waitFor(() => toComputer.find((m) => m.t === "view.stop" && m.id === start.id));
    // A frame for a stopped stream is answered with another stop.
    computer.send(JSON.stringify({ t: "view.frame", id: start.id, seq: 2, mime: "image/jpeg", data: "AAAA", width: 1, height: 1 }));
    await waitFor(() => toComputer.filter((m) => m.t === "view.stop").length >= 2);
  });

  test("the computer can end a view; a view needs what it shows", async () => {
    const v = await viewer();
    const start = await waitFor(() => starts().at(-1)!.id !== starts()[0].id && starts().at(-1));
    computer.send(JSON.stringify({ t: "view.end", id: start.id, reason: "The browser was closed." }));
    await waitFor(() => v.closed);
    expect(v.got.at(-1)).toEqual({ type: "end", reason: "The browser was closed.", again: false });

    const desk = await viewer("desktop");
    await waitFor(() => desk.closed);
    expect(desk.got.at(-1)).toEqual({ type: "end", reason: "This computer does not let OpenBot see its screen.", again: false });
  });

  test("why there is no picture is passed on, and told to a viewer who joins", async () => {
    const a = await viewer();
    await waitFor(() => a.got.some((m) => m.type === "started"));
    const start = starts().at(-1)!;
    computer.send(JSON.stringify({ t: "view.state", id: start.id, state: "no-browser" }));
    await waitFor(() => a.got.find((m) => m.type === "state"));
    computer.send(JSON.stringify({ t: "view.state", id: start.id, state: "made up" }));
    computer.send(JSON.stringify({ t: "view.state", id: start.id, state: "not-responding" }));
    await waitFor(() => a.got.filter((m) => m.type === "state").length === 2);
    expect(a.got.filter((m) => m.type === "state")).toEqual([
      { type: "state", state: "no-browser" },
      { type: "state", state: "not-responding" },
    ]);

    const b = await viewer();
    await waitFor(() => b.got.find((m) => m.type === "state"));
    expect(b.got).toEqual([
      { type: "started", source: "browser" },
      { type: "state", state: "not-responding" },
    ]);
    a.ws.close();
    b.ws.close();
    await waitFor(() => toComputer.find((m) => m.t === "view.stop" && m.id === start.id));
  });

  test("an older agent, or a computer going away, ends the view", async () => {
    const v = await viewer();
    await waitFor(() => v.got.some((m) => m.type === "started"));
    computer.close();
    await waitFor(() => v.closed);
    // Waiting can help here: the page tries again by itself.
    expect(v.got.at(-1)).toEqual({ type: "end", reason: "The computer disconnected.", again: true });
    const offline = await viewer();
    await waitFor(() => offline.closed);
    expect(offline.got.at(-1)).toEqual({ type: "end", reason: "The computer is offline.", again: true });

    await connectComputer({});
    const old = await viewer();
    await waitFor(() => old.closed);
    expect(old.got.at(-1).reason).toContain("does not offer the live view");
    expect(old.got.at(-1).again).toBe(false);
  });
});

describe("taking over", () => {
  test("one viewer at a time controls; only their input reaches the computer; leaving gives control back", async () => {
    await connectComputer({ view: true });
    const a = await viewer();
    const b = await viewer();
    await waitFor(() => a.got.some((m) => m.type === "started") && b.got.some((m) => m.type === "started"));
    const start = starts().at(-1)!;
    const inputs = () => toComputer.filter((m) => m.t === "view.input");

    b.ws.send(JSON.stringify({ type: "input", input: { kind: "click", x: 5, y: 5 } }));
    a.ws.send(JSON.stringify({ type: "control", take: true }));
    await waitFor(() => a.got.find((m) => m.type === "control" && m.you));
    expect(b.got.find((m) => m.type === "control")).toEqual({ type: "control", you: false, held: true });
    expect(app.views.controlled(bot.id, "browser")).toBe(true);

    // Someone who joins now learns that the control is taken.
    const late = await viewer();
    await waitFor(() => late.got.find((m) => m.type === "control"));
    expect(late.got.find((m) => m.type === "control")).toEqual({ type: "control", you: false, held: true });
    late.ws.close();

    b.ws.send(JSON.stringify({ type: "control", take: true }));
    b.ws.send(JSON.stringify({ type: "input", input: { kind: "type", text: "not mine" } }));
    a.ws.send(JSON.stringify({ type: "input", input: { kind: "click", x: 100, y: 200, button: "right" } }));
    a.ws.send(JSON.stringify({ type: "input", input: { kind: "key", key: "Enter" } }));
    await waitFor(() => inputs().length >= 2);
    expect(inputs()).toEqual([
      { t: "view.input", id: start.id, input: { kind: "click", x: 100, y: 200, button: "right" } },
      { t: "view.input", id: start.id, input: { kind: "key", key: "Enter" } },
    ]);

    a.ws.close();
    await waitFor(() => b.got.filter((m) => m.type === "control").at(-1)?.held === false);
    expect(app.views.controlled(bot.id, "browser")).toBe(false);
    b.ws.close();
  });

  test("the bot's browser actions wait while the owner is in control", async () => {
    const v = await viewer();
    await waitFor(() => v.got.some((m) => m.type === "started"));
    v.ws.send(JSON.stringify({ type: "control", take: true }));
    await waitFor(() => app.views.controlled(bot.id, "browser"));
    const before = toComputer.filter((m) => m.t === "tool.call").length;
    await api("POST", `/api/bots/${bot.id}/inbox`, { text: '/browse navigate {"url":"https://example.com"}' });
    await Bun.sleep(500);
    expect(toComputer.filter((m) => m.t === "tool.call").length).toBe(before);
    expect((await api("GET", `/api/bots/${bot.id}`)).body.state).toBe("waiting_approval");
    v.ws.send(JSON.stringify({ type: "control", take: false }));
    const call = await waitFor(() => toComputer.filter((m) => m.t === "tool.call")[before]);
    expect(call).toMatchObject({ tool: "browser" });
    computer.send(
      JSON.stringify({ t: "tool.result", id: (call as { id: string }).id, isError: false, content: [{ type: "text", text: "ok" }] }),
    );
    await app.runner.idle(bot.id);
    v.ws.close();
  });

  test("a bot that moves to another computer, or is deleted, ends its views here", async () => {
    const v = await viewer();
    await waitFor(() => v.got.some((m) => m.type === "started"));
    const start = starts().at(-1)!;
    const home = bot.computerId;
    await api("PATCH", `/api/bots/${bot.id}`, { computerId: null });
    await waitFor(() => v.closed);
    expect(v.got.at(-1)).toEqual({ type: "end", reason: "The bot moved to another computer.", again: true });
    await waitFor(() => toComputer.find((m) => m.t === "view.stop" && m.id === start.id));
    const none = await viewer();
    await waitFor(() => none.closed);
    expect(none.got.at(-1)).toEqual({ type: "end", reason: "This bot has no computer.", again: false });
    await api("PATCH", `/api/bots/${bot.id}`, { computerId: home });

    const other = (await api("POST", "/api/bots", { name: "Gone", computerId: home })).body as BotDTO;
    const ws = new WebSocket(`${app.url.replace("http", "ws")}/api/bots/${other.id}/view?source=browser`, {
      headers: { cookie, origin: app.url },
    } as any);
    const got: any[] = [];
    ws.onmessage = (ev) => got.push(JSON.parse(String(ev.data)));
    await waitFor(() => got.some((m) => m.type === "started"));
    await api("DELETE", `/api/bots/${other.id}`);
    await waitFor(() => got.find((m) => m.type === "end"));
    expect(got.at(-1)).toEqual({ type: "end", reason: "This bot was deleted.", again: false });
  });

  test("input is checked", () => {
    expect(cleanInput({ kind: "click", x: 1, y: 2 })).toEqual({ kind: "click", x: 1, y: 2, button: "left" });
    expect(cleanInput({ kind: "click", x: -1, y: 2 })).toBeNull();
    expect(cleanInput({ kind: "scroll", x: 1, y: 1, dx: 0, dy: 1e9 })).toBeNull();
    expect(cleanInput({ kind: "type", text: "" })).toBeNull();
    expect(cleanInput({ kind: "key", key: "Control+a" })).toEqual({ kind: "key", key: "Control+a" });
    expect(cleanInput({ kind: "key", key: "rm -rf /;" })).toBeNull();
    expect(cleanInput({ kind: "eval", js: "x" })).toBeNull();
  });
});

describe("the relay alone", () => {
  /** Views over a hub that only records what would go to the computer, with short waits. */
  function relay() {
    const store = new Store(":memory:");
    const sent: ServerToComputer[] = [];
    const hub = { views: null, isOnline: () => true, sendTo: (_c: string, m: ServerToComputer) => sent.push(m) } as unknown as Hub;
    const user = store.createUser("u", "x", true);
    const c = store.createComputer(user.id, "box", "hash");
    store.setComputerCapabilities(c.id, {
      tools: [],
      acp: [],
      browser: { engine: "chrome", executable: "/x" },
      desktop: null,
      view: true,
    });
    const b = store.createBot({
      user_id: user.id,
      name: "B",
      color: "#000",
      instructions: "",
      model: "m",
      effort: "high",
      computer_id: c.id,
      workspace: "~",
      perm_shell: "ask",
      perm_write: "ask",
    });
    const views = new Views(store, hub, { silenceMs: 60, catchUpMs: 30 });
    const socket = (buffered = 0) => ({
      data: { kind: "viewer", userId: user.id, botId: b.id, source: "browser" },
      got: [] as any[],
      buffered,
      closed: false,
      send(m: string) {
        this.got.push(JSON.parse(m));
      },
      close() {
        this.closed = true;
      },
      getBufferedAmount() {
        return this.buffered;
      },
    });
    const frame = (id: string, seq: number, data = "AAAA") =>
      views.frame(c.id, { t: "view.frame", id, seq, mime: "image/jpeg", data, width: 1, height: 1 });
    const startId = () => (sent.find((m) => m.t === "view.start") as { id: string }).id;
    return { store, sent, views, socket, frame, startId, botId: b.id, computerId: c.id };
  }

  test("a viewer that falls behind misses frames; the computer is acknowledged anyway", () => {
    const r = relay();
    const fast = r.socket();
    const slow = r.socket(5_000_000);
    r.views.open(fast as any);
    r.views.open(slow as any);
    const id = r.startId();
    r.frame(id, 7);
    expect(fast.got.filter((m) => m.type === "frame")).toHaveLength(1);
    expect(slow.got.filter((m) => m.type === "frame")).toHaveLength(0);
    expect(r.views.stats(r.botId)).toEqual({ sent: 1, dropped: 1 });
    expect(r.sent.at(-1)).toEqual({ t: "view.ack", id, seq: 7 });
    r.views.close(fast as any);
    r.views.close(slow as any);
    r.store.close();
  });

  test("once it keeps up again, the picture it missed is asked for again", async () => {
    const r = relay();
    const slow = r.socket(5_000_000);
    r.views.open(slow as any);
    const id = r.startId();
    r.frame(id, 1);
    await Bun.sleep(80);
    expect(r.sent.some((m) => m.t === "view.refresh")).toBe(false); // still behind
    slow.buffered = 0;
    await waitFor(() => r.sent.find((m) => m.t === "view.refresh"));
    expect(r.sent.filter((m) => m.t === "view.refresh")).toEqual([{ t: "view.refresh", id }]);
    r.views.close(slow as any);
    r.store.close();
  });

  test("a frame too large to pass on is still acknowledged, or the computer would stop sending", () => {
    const r = relay();
    const v = r.socket();
    r.views.open(v as any);
    const id = r.startId();
    r.frame(id, 1, "A".repeat(3_000_001));
    expect(v.got.filter((m) => m.type === "frame")).toHaveLength(0);
    expect(r.sent.at(-1)).toEqual({ t: "view.ack", id, seq: 1 });
    r.views.close(v as any);
    r.store.close();
  });

  test("a computer that never answers ends the view with a reason, for another try", async () => {
    const silent = relay();
    const v = silent.socket();
    silent.views.open(v as any);
    await waitFor(() => v.closed);
    expect(v.got).toEqual([
      { type: "started", source: "browser" },
      { type: "end", reason: "The computer is not answering.", again: true },
    ]);
    silent.store.close();

    // A frame or a word about the picture is an answer.
    const answering = relay();
    const w = answering.socket();
    answering.views.open(w as any);
    answering.views.state(answering.computerId, { t: "view.state", id: answering.startId(), state: "no-browser" });
    await Bun.sleep(120);
    expect(w.closed).toBe(false);
    answering.views.close(w as any);
    answering.store.close();
  });
});
