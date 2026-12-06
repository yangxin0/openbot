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
    const before = starts().length;
    const a = await viewer();
    await waitFor(() => a.got.some((m) => m.type === "started"));
    // The computer hears of the view on its own socket, perhaps a moment after the viewer.
    const start = await waitFor(() => starts()[before]);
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
      { type: "started", source: "browser", tab: null },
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
    const before = starts().length;
    const a = await viewer();
    const b = await viewer();
    await waitFor(() => a.got.some((m) => m.type === "started") && b.got.some((m) => m.type === "started"));
    const start = await waitFor(() => starts()[before]);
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

  test("after the owner had the browser, a click is approved for the site it is on now", async () => {
    const calls = () => toComputer.filter((m) => m.t === "tool.call") as any[];
    const answer = (call: { id: string }, url: string) =>
      computer.send(
        JSON.stringify({ t: "tool.result", id: call.id, isError: false, content: [{ type: "text", text: "ok" }], meta: { url } }),
      );
    const card = async () => {
      for (let i = 0; i < 300; i++) {
        const open = (await api("GET", "/api/approvals")).body as { id: string; site?: string; group: string }[];
        if (open[0]) return open[0];
        await Bun.sleep(10);
      }
      throw new Error("no approval card");
    };
    const click = '/browse left_click {"target":{"type":"coordinate","x":5,"y":5}}';

    // The bot is on a site, and may click there from now on.
    let n = calls().length;
    await api("POST", `/api/bots/${bot.id}/inbox`, { text: '/browse navigate {"url":"https://shop.example/"}' });
    answer(await waitFor(() => calls()[n]), "https://shop.example/");
    await app.runner.idle(bot.id);
    n = calls().length;
    await api("POST", `/api/bots/${bot.id}/inbox`, { text: click });
    const first = await card();
    expect(first).toMatchObject({ group: "browser", site: "shop.example" });
    await api("PATCH", `/api/approvals/${first.id}`, { decision: "site" });
    answer(await waitFor(() => calls()[n]), "https://shop.example/");
    await app.runner.idle(bot.id);

    // The owner takes the browser; the bot's next click waits.
    const v = await viewer();
    await waitFor(() => v.got.some((m) => m.type === "started"));
    v.ws.send(JSON.stringify({ type: "control", take: true }));
    await waitFor(() => app.views.controlled(bot.id, "browser"));
    n = calls().length;
    await api("POST", `/api/bots/${bot.id}/inbox`, { text: click });
    await Bun.sleep(300);
    expect(calls().length).toBe(n);

    // Given back: first a look at where the browser is now (the owner went to another
    // site), then a card for that site. The click itself has not run.
    v.ws.send(JSON.stringify({ type: "control", take: false }));
    const look = await waitFor(() => calls()[n]);
    expect(look).toMatchObject({ tool: "browser", input: { member: "list_tabs" } });
    answer(look, "https://bank.example/login");
    const second = await card();
    expect(second).toMatchObject({ group: "browser", site: "bank.example" });
    expect(calls().length).toBe(n + 1);
    await api("PATCH", `/api/approvals/${second.id}`, { decision: "deny" });
    await app.runner.idle(bot.id);
    expect(calls().length).toBe(n + 1);

    // Still on the site where it may click: no card, the click runs after the look.
    v.ws.send(JSON.stringify({ type: "control", take: true }));
    await waitFor(() => app.views.controlled(bot.id, "browser"));
    n = calls().length;
    await api("POST", `/api/bots/${bot.id}/inbox`, { text: click });
    await Bun.sleep(200);
    v.ws.send(JSON.stringify({ type: "control", take: false }));
    answer(await waitFor(() => calls()[n]), "https://shop.example/cart");
    const ran = await waitFor(() => calls()[n + 1]);
    expect(ran.input).toMatchObject({ member: "left_click" });
    answer(ran, "https://shop.example/cart");
    await app.runner.idle(bot.id);
    v.ws.close();
  });

  test("a device that is signed out stops watching", async () => {
    const res = await fetch(`${app.url}/api/session`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "owner", password: "password123" }),
    });
    const other = res.headers.get("set-cookie")!.split(";")[0];
    const theirs = await viewer("browser", other);
    const mine = await viewer();
    await waitFor(() => theirs.got.some((m) => m.type === "started") && mine.got.some((m) => m.type === "started"));
    expect((await api("DELETE", "/api/sessions")).status).toBe(204); // sign out every other device
    await waitFor(() => theirs.closed);
    expect(theirs.got.at(-1)).toEqual({ type: "end", reason: "This device was signed out.", again: false });
    await Bun.sleep(100);
    expect(mine.closed).toBe(false);
    mine.ws.close();
  });

  test("removing a computer ends its views for good", async () => {
    // A second computer with its own bot, so the others keep theirs.
    const { body: pair } = await api("POST", "/api/pairing-codes", {});
    const extra = (await api("POST", "/api/computers", { code: pair.code })).body;
    const [main, mainToken] = [computer, token];
    token = extra.token;
    await connectComputer({ view: true });
    const second = computer;
    [computer, token] = [main, mainToken];
    const there = (await api("POST", "/api/bots", { name: "There", computerId: extra.computerId })).body as BotDTO;

    const got: any[] = [];
    const ws = new WebSocket(`${app.url.replace("http", "ws")}/api/bots/${there.id}/view?source=browser`, {
      headers: { cookie, origin: app.url },
    } as any);
    ws.onmessage = (ev) => got.push(JSON.parse(String(ev.data)));
    await waitFor(() => got.some((m) => m.type === "started"));
    expect((await api("DELETE", `/api/computers/${extra.computerId}`)).status).toBe(204);
    await waitFor(() => got.find((m) => m.type === "end"));
    expect(got.at(-1)).toEqual({ type: "end", reason: "This computer was removed from OpenBot.", again: false });
    second.close();
  });

  test("a bot that moves to another computer, or is deleted, ends its views here", async () => {
    const before = starts().length;
    const v = await viewer();
    await waitFor(() => v.got.some((m) => m.type === "started"));
    const start = await waitFor(() => starts()[before]);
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
    // Shift with a named key, shortcuts with punctuation, and the plus key itself.
    for (const key of ["Shift+Tab", "Control+/", "Meta+=", "Control++", "Alt+ArrowLeft", "F5"]) {
      expect(cleanInput({ kind: "key", key })).toEqual({ kind: "key", key });
    }
    for (const key of ["Control+", "Hyper+a", "Control+ab cd", ""]) expect(cleanInput({ kind: "key", key })).toBeNull();
    expect(cleanInput({ kind: "scroll", x: -3, y: 1, dx: 0, dy: 10 })).toBeNull();
    // A drag is a press, the way and a release; a double click says so.
    expect(cleanInput({ kind: "down", x: 3, y: 4 })).toEqual({ kind: "down", x: 3, y: 4, button: "left" });
    expect(cleanInput({ kind: "down", x: 3, y: 4, count: 2, mods: ["Shift", "Hyper", "Meta"] })).toEqual({
      kind: "down",
      x: 3,
      y: 4,
      button: "left",
      count: 2,
      mods: ["Meta", "Shift"],
    });
    expect(cleanInput({ kind: "up", x: 3, y: 4, count: 2, mods: ["Shift"] })).toEqual({ kind: "up", x: 3, y: 4, button: "left", count: 2 });
    expect(cleanInput({ kind: "up", x: 9, y: 4, button: "right" })).toEqual({ kind: "up", x: 9, y: 4, button: "right" });
    expect(cleanInput({ kind: "move", x: 5, y: 6, button: "left" })).toEqual({ kind: "move", x: 5, y: 6 });
    expect(cleanInput({ kind: "move", x: -1, y: 6 })).toBeNull();
    expect(cleanInput({ kind: "click", x: 1, y: 2, count: 2 })).toEqual({ kind: "click", x: 1, y: 2, button: "left", count: 2 });
    expect(cleanInput({ kind: "click", x: 1, y: 2, count: 99 })).toEqual({ kind: "click", x: 1, y: 2, button: "left" });
  });
});

describe("the relay alone", () => {
  /** Views over a hub that only records what would go to the computer, with short waits. */
  function relay(
    desktop: { screen: boolean; input: boolean; stream?: boolean } | null = null,
    times: { controlIdleMs?: number; answerMs?: number } = {},
  ) {
    const store = new Store(":memory:");
    const sent: ServerToComputer[] = [];
    const hub = { views: null, isOnline: () => true, sendTo: (_c: string, m: ServerToComputer) => sent.push(m) } as unknown as Hub;
    const user = store.createUser("u", "x", true);
    const c = store.createComputer(user.id, "box", "hash");
    store.setComputerCapabilities(c.id, {
      tools: [],
      acp: [],
      browser: { engine: "chrome", executable: "/x" },
      desktop: desktop ? { driver: "macos", width: 1512, height: 982, scale: 2, screen: desktop.screen, input: desktop.input } : null,
      view: true,
      // The programs that make a desktop's video are on this computer, unless a test says otherwise.
      stream: desktop !== null && desktop.stream !== false,
    });
    const addBot = (name: string) =>
      store.createBot({
        user_id: user.id,
        name,
        color: "#000",
        instructions: "",
        model: "m",
        effort: "high",
        computer_id: c.id,
        workspace: "~",
        perm_shell: "ask",
        perm_write: "ask",
      });
    const b = addBot("B");
    // A stand-in for the relay: it writes down the names it gave out and took back.
    const names = { given: [] as string[], revoked: [] as string[] };
    const fakeRelay = {
      port: 4321,
      grant: (view: string) => {
        names.given.push(view);
        return { username: `${view}:${names.given.length}`, credential: "pw" };
      },
      revoke: (view: string) => void names.revoked.push(view),
    } as unknown as import("../src/server/relay.ts").Relay;
    const views = new Views(store, hub, { silenceMs: 60, catchUpMs: 30, ...times }, () => fakeRelay);
    const socket = (buffered = 0, botId = b.id, source = "browser") => ({
      data: { kind: "viewer", userId: user.id, session: "s", botId, source },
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
    return { store, sent, views, socket, frame, startId, addBot, names, botId: b.id, computerId: c.id };
  }

  test("what the page asks is passed on, checked, and told to who joins", () => {
    const r = relay();
    const a = r.socket();
    r.views.open(a as any);
    const say = (state: string, dialog?: unknown) =>
      r.views.state(r.computerId, { t: "view.state", id: r.startId(), state, dialog } as any);
    say("dialog", { type: "prompt", message: "Name?", value: "x", site: "shop.example", extra: 1 });
    const asked = { type: "state", state: "dialog", dialog: { type: "prompt", message: "Name?", value: "x", site: "shop.example" } };
    expect(a.got.at(-1)).toEqual(asked);
    const b = r.socket();
    r.views.open(b as any);
    expect(b.got).toContainEqual(asked);
    say("dialog", { type: "evil", message: 5 });
    expect(a.got.at(-1)).toEqual({ type: "state", state: "dialog", dialog: { type: "alert", message: "" } });
    say("live");
    expect(a.got.at(-1)).toEqual({ type: "state", state: "live" });
    expect(cleanInput({ kind: "dialog", accept: true, text: "y", more: 1 })).toEqual({ kind: "dialog", accept: true, text: "y" });
    expect(cleanInput({ kind: "dialog", accept: "yes" })).toBeNull();
  });

  test("control without input goes back by itself, and says why; input starts the time again", async () => {
    const r = relay(null, { controlIdleMs: 120 });
    const a = r.socket();
    r.views.open(a as any);
    r.frame(r.startId(), 1); // the computer answers
    r.views.message(a as any, JSON.stringify({ type: "control", take: true }));
    for (let i = 0; i < 4; i++) {
      await Bun.sleep(60);
      r.views.message(a as any, JSON.stringify({ type: "input", input: { kind: "move", x: 1, y: 1 } }));
    }
    expect(r.views.controlled(r.botId, "browser")).toBe(true);
    r.views.message(a as any, JSON.stringify({ type: "input", input: { kind: "down", x: 1, y: 1 } }));
    await Bun.sleep(300);
    expect(r.views.controlled(r.botId, "browser")).toBe(false);
    expect(a.got.slice(-2)).toEqual([{ type: "idle" }, { type: "control", you: false, held: false }]);
    // What was held down is let go.
    expect(r.sent.at(-2)).toMatchObject({ t: "view.input", input: { kind: "up" } });
    expect(r.sent.at(-1)).toMatchObject({ t: "browser.control", on: false });
  });

  test("what the controller types into, and what they copied, are theirs alone", () => {
    const r = relay();
    const [a, b] = [r.socket(), r.socket()];
    r.views.open(a as any);
    r.views.open(b as any);
    const id = r.startId();
    // Nobody in control: copied text goes nowhere.
    r.views.copied(r.computerId, { t: "view.copied", id, text: "secret" });
    r.views.message(a as any, JSON.stringify({ type: "control", take: true }));
    r.views.focus(r.computerId, { t: "view.focus", id, field: "password" });
    r.views.focus("other computer", { t: "view.focus", id, field: "text" });
    r.views.copied(r.computerId, { t: "view.copied", id, text: "x".repeat(200_000) });
    const of = (v: any, type: string) => v.got.filter((m: any) => m.type === type);
    expect(of(a, "focus").map((m: any) => m.field)).toEqual(["none", "password"]);
    expect(of(a, "copied").map((m: any) => m.text.length)).toEqual([100_000]);
    expect([...of(b, "focus"), ...of(b, "copied")]).toEqual([]);
    // Who takes control later is told at once.
    r.views.message(a as any, JSON.stringify({ type: "control", take: false }));
    r.views.message(b as any, JSON.stringify({ type: "control", take: true }));
    expect(of(b, "focus")).toEqual([{ type: "focus", field: "password" }]);
  });

  test("a computer has one desktop: its bots' viewers share one control, and each has a video of its own", () => {
    const r = relay({ screen: true, input: true });
    const other = r.addBot("C").id;
    const a = r.socket(0, r.botId, "desktop");
    const b = r.socket(0, other, "desktop");
    r.views.open(a as any);
    r.views.open(b as any);
    // A desktop is video: nothing is captured as pictures, and nothing starts before a viewer asks.
    expect(r.sent).toEqual([]);
    const [va, vb] = [a.got[0], b.got[0]];
    expect(va).toEqual({
      type: "started",
      source: "desktop",
      video: { relay: { port: 4321, username: expect.any(String), credential: "pw" } },
    });
    expect(va.video.relay.username).not.toBe(vb.video.relay.username);

    const take = JSON.stringify({ type: "control", take: true });
    r.views.message(a as any, take);
    // Whoever took the desktop through one bot holds it for every bot of the computer.
    expect(r.views.controlled(r.botId, "desktop")).toBe(true);
    expect(r.views.controlled(other, "desktop")).toBe(true);
    expect(r.views.controlled(other, "browser")).toBe(false);
    r.views.message(b as any, take);
    expect(b.got.filter((m) => m.type === "control").at(-1)).toEqual({ type: "control", you: false, held: true });

    // The first bot moves away: its viewer stops, the other goes on watching the same desktop.
    r.views.botChanged(r.botId, "The bot moved to another computer.", true);
    expect(a.closed).toBe(true);
    expect(b.closed).toBe(false);
    expect(r.views.controlled(other, "desktop")).toBe(false);
    expect(r.sent.filter((m) => m.t === "stream.end")).toHaveLength(1);
    r.views.close(b as any);
    expect(r.sent.filter((m) => m.t === "stream.end")).toHaveLength(2);
    expect(r.sent.some((m) => m.t === "view.start" || m.t === "view.stop")).toBe(false);
    r.store.close();
  });

  test("a viewer's offer goes to the computer and the answer comes back, each side with its own name for the relay", () => {
    const r = relay({ screen: true, input: true });
    const v = r.socket(0, r.botId, "desktop");
    const w = r.socket(0, r.botId, "desktop");
    r.views.open(v as any);
    r.views.open(w as any);
    const say = (who: unknown, m: unknown) => r.views.message(who as any, typeof m === "string" ? m : JSON.stringify(m));
    say(v, { type: "offer", sdp: "v=0 the offer" });
    const offer = r.sent.at(-1) as Extract<ServerToComputer, { t: "stream.offer" }>;
    expect(offer).toEqual({
      t: "stream.offer",
      id: expect.stringMatching(/^sv_/),
      sdp: "v=0 the offer",
      relay: { port: 4321, username: expect.any(String), credential: "pw" },
    });
    // The two names belong to this one video, and are not the same.
    expect(offer.relay?.username.startsWith(`${offer.id}:`)).toBe(true);
    expect(v.got[0].video.relay.username.startsWith(`${offer.id}:`)).toBe(true);
    expect(offer.relay?.username).not.toBe(v.got[0].video.relay.username);

    // Not passed on: no text, nothing at all, far too much.
    for (const bad of [
      { type: "offer", sdp: 7 },
      { type: "offer" },
      { type: "offer", sdp: "" },
      { type: "offer", sdp: "x".repeat(100_001) },
    ])
      say(v, bad);
    expect(r.sent.filter((m) => m.t === "stream.offer")).toHaveLength(1);

    // Another computer cannot answer for this one, and an answer reaches the viewer that asked alone.
    r.views.streamAnswer("computer_other", { t: "stream.answer", id: offer.id, sdp: "not mine" });
    r.views.streamAnswer(r.computerId, { t: "stream.answer", id: "sv_unknown", sdp: "for nobody" });
    r.views.streamAnswer(r.computerId, { t: "stream.answer", id: offer.id, sdp: "v=0 the answer" });
    expect(v.got.filter((m) => m.type === "answer")).toEqual([{ type: "answer", sdp: "v=0 the answer" }]);
    expect(w.got.some((m) => m.type === "answer")).toBe(false);

    // Leaving ends that viewer's stream on the computer, and its names for the relay stop working.
    r.views.close(v as any);
    expect(r.sent.at(-1)).toEqual({ t: "stream.end", id: offer.id });
    expect(r.names.revoked).toEqual([offer.id]);
    expect(w.closed).toBe(false);
    r.views.close(w as any);
    r.store.close();
  });

  test("a computer with no video for a viewer says why, and one that never answers is not waited for", async () => {
    const r = relay({ screen: true, input: true }, { answerMs: 60 });
    const v = r.socket(0, r.botId, "desktop");
    r.views.open(v as any);
    r.views.message(v as any, JSON.stringify({ type: "offer", sdp: "v=0" }));
    const id = (r.sent.at(-1) as { id: string }).id;
    r.views.streamEnded("computer_other", { t: "stream.ended", id, reason: "not mine" });
    expect(v.closed).toBe(false);
    r.views.streamEnded(r.computerId, { t: "stream.ended", id, reason: "The programs that show this desktop could not start: no ports" });
    expect(v.got.at(-1)).toEqual({ type: "end", reason: "The programs that show this desktop could not start: no ports", again: false });
    expect(v.closed).toBe(true);
    expect(r.names.revoked).toEqual([id]);

    // Programs that stopped by themselves start again when asked: the view may try again.
    const w = r.socket(0, r.botId, "desktop");
    r.views.open(w as any);
    r.views.message(w as any, JSON.stringify({ type: "offer", sdp: "v=0" }));
    r.views.streamEnded(r.computerId, {
      t: "stream.ended",
      id: (r.sent.at(-1) as { id: string }).id,
      reason: "The program that shows this desktop stopped.",
      again: true,
    });
    expect(w.got.at(-1)).toEqual({ type: "end", reason: "The program that shows this desktop stopped.", again: true });

    const silent = r.socket(0, r.botId, "desktop");
    r.views.open(silent as any);
    r.views.message(silent as any, JSON.stringify({ type: "offer", sdp: "v=0" }));
    await Bun.sleep(120);
    expect(silent.got.at(-1)).toEqual({ type: "end", reason: "The computer is not answering.", again: true });
    expect(silent.closed).toBe(true);

    // An answer in time is not followed by that ending.
    const fine = r.socket(0, r.botId, "desktop");
    r.views.open(fine as any);
    r.views.message(fine as any, JSON.stringify({ type: "offer", sdp: "v=0" }));
    r.views.streamAnswer(r.computerId, { t: "stream.answer", id: (r.sent.at(-1) as { id: string }).id, sdp: "v=0 a" });
    await Bun.sleep(120);
    expect(fine.closed).toBe(false);
    r.views.close(fine as any);
    r.store.close();
  });

  test("a computer without the programs that make the video says so; its desktop is never shown as pictures", () => {
    const r = relay({ screen: true, input: true, stream: false });
    const v = r.socket(0, r.botId, "desktop");
    r.views.open(v as any);
    expect(v.got).toEqual([{ type: "end", reason: "This computer cannot show its desktop as video.", again: false }]);
    expect(v.closed).toBe(true);
    expect(r.sent).toEqual([]);
    r.store.close();
  });

  test("in control of a desktop, input goes with the video: the server only hears that the viewer is still at it", async () => {
    const r = relay({ screen: true, input: true }, { controlIdleMs: 150 });
    const v = r.socket(0, r.botId, "desktop");
    r.views.open(v as any);
    const say = (m: unknown) => r.views.message(v as any, JSON.stringify(m));
    say({ type: "control", take: true });
    say({ type: "input", input: { kind: "down", x: 10, y: 10 } });
    say({ type: "input", input: { kind: "key", key: "Enter" } });
    expect(r.sent.some((m) => m.t === "view.input")).toBe(false);
    // While they say they are at it, control stays; once they stop, it goes back as before.
    for (let i = 0; i < 4; i++) {
      await Bun.sleep(80);
      say({ type: "active" });
    }
    expect(r.views.controlled(r.botId, "desktop")).toBe(true);
    await Bun.sleep(250);
    expect(r.views.controlled(r.botId, "desktop")).toBe(false);
    expect(v.got.some((m) => m.type === "idle")).toBe(true);
    // Giving back sends nothing to the computer: there is no button of theirs for it to let go.
    expect(r.sent.some((m) => m.t === "view.input" || m.t === "view.refresh")).toBe(false);
    // Someone who is not in control keeps nobody's control alive.
    const other = r.socket(0, r.botId, "desktop");
    r.views.open(other as any);
    say({ type: "control", take: true });
    for (let i = 0; i < 4; i++) {
      await Bun.sleep(80);
      r.views.message(other as any, JSON.stringify({ type: "active" }));
    }
    expect(r.views.controlled(r.botId, "desktop")).toBe(false);
    r.views.close(v as any);
    r.views.close(other as any);
    r.store.close();
  });

  test("a button held when control ends is let go: nobody leaves a mouse pressed", () => {
    const r = relay();
    const v = r.socket();
    r.views.open(v as any);
    const id = r.startId();
    const say = (m: unknown) => r.views.message(v as any, JSON.stringify(m));
    const inputs = () => r.sent.flatMap((m) => (m.t === "view.input" ? [m.input] : []));
    say({ type: "control", take: true });
    say({ type: "input", input: { kind: "down", x: 10, y: 10 } });
    say({ type: "input", input: { kind: "move", x: 40, y: 12 } });
    // The owner gives the screen back in the middle of the drag (or their connection drops).
    say({ type: "control", take: false });
    expect(inputs()).toEqual([
      { kind: "down", x: 10, y: 10, button: "left" },
      { kind: "move", x: 40, y: 12 },
      { kind: "up", x: 40, y: 12, button: "left" },
    ]);
    // A drag that ended by itself needs nothing more.
    say({ type: "control", take: true });
    say({ type: "input", input: { kind: "down", x: 1, y: 1 } });
    say({ type: "input", input: { kind: "up", x: 2, y: 2 } });
    r.views.close(v as any);
    expect(inputs()).toHaveLength(5);
    expect(r.sent.at(-1)).toEqual({ t: "view.stop", id });
    r.store.close();
  });

  test("a desktop that takes no input can be watched but not taken: the bots would only wait", () => {
    const r = relay({ screen: true, input: false });
    const v = r.socket(0, r.botId, "desktop");
    r.views.open(v as any);
    r.views.message(v as any, JSON.stringify({ type: "control", take: true }));
    expect(r.views.controlled(r.botId, "desktop")).toBe(false);
    expect(v.got.some((m) => m.type === "control")).toBe(false);
    r.views.close(v as any);
    r.store.close();
  });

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
