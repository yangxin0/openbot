// The live view on the server: owner-only viewer sockets, one stream per bot's tab (or
// desktop), a video of their own for each viewer (their offer to the computer, its answer
// back, each side's own name for the relay), who is in control and for how long, and nobody
// left waiting without a reason: who joins is told the view's state, and every ending says
// whether trying again can help. No picture and no mouse or key passes through here.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import { Store } from "../src/server/db.ts";
import type { Hub } from "../src/server/hub.ts";
import { Views } from "../src/server/views.ts";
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
  computer.onmessage = (ev) => {
    const m = JSON.parse(String(ev.data));
    // The read of the page after a browser script is answered at once; the tests answer the actions.
    if (m.t === "tool.call" && m.input?.member === "read_page") {
      computer.send(JSON.stringify({ t: "tool.result", id: m.id, isError: false, content: [{ type: "text", text: '- heading "Shop"' }] }));
      return;
    }
    toComputer.push(m);
  };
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

async function viewer(source = "browser", who = cookie, page = ""): Promise<Viewer> {
  const v: Viewer = {
    ws: new WebSocket(`${app.url.replace("http", "ws")}/api/bots/${bot.id}/view?source=${source}${page && `&viewer=${page}`}`, {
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

  test("each viewer of a bot's browser has a video of their own, for the view they share; the last one leaving stops it", async () => {
    const a = await viewer();
    const startedA = await waitFor(() => a.got.find((m) => m.type === "started"));
    const start = await waitFor(() => starts()[0]);
    // The computer is told which bot's browser to look at, and nothing about pictures.
    expect(start).toEqual({ t: "view.start", id: start.id, botId: bot.id });
    // With how to reach the relay: its two ports, and a name and password of this viewer's own.
    expect(startedA).toEqual({
      type: "started",
      source: "browser",
      tab: null,
      view: start.id,
      video: {
        relay: { port: app.relay?.port, tcpPort: app.relay?.tcpPort, username: expect.any(String), credential: expect.any(String) },
      },
    });
    expect(app.relay?.tcpPort).toBeGreaterThan(0);

    const b = await viewer();
    await waitFor(() => b.got.some((m) => m.type === "started"));
    expect(starts()).toHaveLength(1);

    // Each one's offer goes to the computer with the view it is of; the answer goes back to that viewer alone.
    const offers = () => toComputer.filter((m) => m.t === "stream.offer") as Extract<ServerToComputer, { t: "stream.offer" }>[];
    a.ws.send(JSON.stringify({ type: "offer", sdp: "v=0 from a" }));
    b.ws.send(JSON.stringify({ type: "offer", sdp: "v=0 from b" }));
    await waitFor(() => offers().length === 2);
    expect(offers().map((o) => [o.sdp, o.view])).toEqual([
      ["v=0 from a", start.id],
      ["v=0 from b", start.id],
    ]);
    expect(offers()[0]?.id).not.toBe(offers()[1]?.id);
    computer.send(JSON.stringify({ t: "stream.answer", id: offers()[0]?.id, sdp: "v=0 for a" }));
    await waitFor(() => a.got.find((m) => m.type === "answer"));
    expect(a.got.at(-1)).toEqual({ type: "answer", sdp: "v=0 for a" });
    expect(b.got.some((m) => m.type === "answer")).toBe(false);

    // A picture, should a computer ever send one, goes nowhere: no viewer gets anything of it.
    computer.send(JSON.stringify({ t: "view.frame", id: start.id, seq: 1, mime: "image/jpeg", data: "AAAA", width: 640, height: 400 }));
    await Bun.sleep(80);
    expect([...a.got, ...b.got].some((m) => m.type === "frame")).toBe(false);

    a.ws.close();
    await waitFor(() => toComputer.find((m) => m.t === "stream.end" && m.id === offers()[0]?.id));
    expect(toComputer.some((m) => m.t === "view.stop")).toBe(false);
    b.ws.close();
    await waitFor(() => toComputer.find((m) => m.t === "view.stop" && m.id === start.id));
    await waitFor(() => toComputer.find((m) => m.t === "stream.end" && m.id === offers()[1]?.id));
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
      { type: "started", source: "browser", tab: null, view: start.id, video: { relay: expect.anything() } },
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
  test("one viewer at a time controls: the computer is told whose mouse and keyboard count; leaving gives control back", async () => {
    await connectComputer({ view: true });
    const before = starts().length;
    const from = toComputer.length;
    const a = await viewer();
    const b = await viewer();
    await waitFor(() => a.got.some((m) => m.type === "started") && b.got.some((m) => m.type === "started"));
    await waitFor(() => starts()[before]);
    const said = () => toComputer.slice(from);
    const offers = () => said().filter((m) => m.t === "stream.offer") as Extract<ServerToComputer, { t: "stream.offer" }>[];
    const controls = () => said().filter((m) => m.t === "stream.control") as Extract<ServerToComputer, { t: "stream.control" }>[];
    a.ws.send(JSON.stringify({ type: "offer", sdp: "v=0 a" }));
    await waitFor(() => offers().length === 1);
    b.ws.send(JSON.stringify({ type: "offer", sdp: "v=0 b" }));
    await waitFor(() => offers().length === 2);
    const [videoA, videoB] = offers().map((o) => o.id);

    a.ws.send(JSON.stringify({ type: "control", take: true }));
    await waitFor(() => a.got.find((m) => m.type === "control" && m.you));
    expect(b.got.find((m) => m.type === "control")).toEqual({ type: "control", you: false, held: true });
    expect(app.views.controlled(bot.id, "browser")).toBe(true);
    await waitFor(() => controls().length === 1);
    expect(controls()).toEqual([{ t: "stream.control", id: videoA, on: true }]);

    // Someone who joins now learns that the control is taken.
    const late = await viewer();
    await waitFor(() => late.got.find((m) => m.type === "control"));
    expect(late.got.find((m) => m.type === "control")).toEqual({ type: "control", you: false, held: true });
    late.ws.close();

    // The other one cannot take it, and no mouse or key of anybody's goes through the server.
    b.ws.send(JSON.stringify({ type: "control", take: true }));
    b.ws.send(JSON.stringify({ type: "input", input: { kind: "type", text: "not mine" } }));
    a.ws.send(JSON.stringify({ type: "input", input: { kind: "click", x: 100, y: 200, button: "right" } }));
    a.ws.send(JSON.stringify({ type: "active" }));
    await Bun.sleep(150);
    expect(controls()).toHaveLength(1);
    expect(said().some((m) => (m.t as string) === "view.input")).toBe(false);

    // Their video is made anew (its browser was started again): the new one counts, without a word from them.
    computer.send(JSON.stringify({ t: "stream.ended", id: videoA, reason: "", again: true }));
    await waitFor(() => a.got.find((m) => m.type === "video"), 4000);
    expect(a.closed).toBe(false);
    a.ws.send(JSON.stringify({ type: "offer", sdp: "v=0 a again" }));
    await waitFor(() => offers().length === 3);
    await waitFor(() => controls().length === 2);
    expect(controls().at(-1)).toEqual({ t: "stream.control", id: offers()[2]?.id, on: true });
    expect(videoB).not.toBe(offers()[2]?.id);

    a.ws.close();
    await waitFor(() => b.got.filter((m) => m.type === "control").at(-1)?.held === false);
    expect(app.views.controlled(bot.id, "browser")).toBe(false);
    expect(controls().at(-1)).toEqual({ t: "stream.control", id: offers()[2]?.id, on: false });
    b.ws.close();
  });

  test("the bot's browser actions wait while the owner is in control", async () => {
    const v = await viewer();
    await waitFor(() => v.got.some((m) => m.type === "started"));
    v.ws.send(JSON.stringify({ type: "control", take: true }));
    await waitFor(() => app.views.controlled(bot.id, "browser"));
    const before = toComputer.filter((m) => m.t === "tool.call").length;
    await api("POST", `/api/bots/${bot.id}/inbox`, { text: '/browse await navigate("https://example.com")' });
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

  test("the read of the page after a script waits for nobody: when the owner has the browser then, it says so", async () => {
    const v = await viewer();
    await waitFor(() => v.got.some((m) => m.type === "started"));
    const before = toComputer.filter((m) => m.t === "tool.call").length;
    await api("POST", `/api/bots/${bot.id}/inbox`, { text: "/browse await screenshot()" });
    const call = await waitFor(() => toComputer.filter((m) => m.t === "tool.call")[before]);
    // The owner takes the browser while the action runs; then it ends.
    v.ws.send(JSON.stringify({ type: "control", take: true }));
    await waitFor(() => app.views.controlled(bot.id, "browser"));
    computer.send(
      JSON.stringify({
        t: "tool.result",
        id: (call as { id: string }).id,
        isError: false,
        content: [{ type: "text", text: "Screenshot" }],
      }),
    );
    await app.runner.idle(bot.id);
    const results = (await api("GET", `/api/bots/${bot.id}/messages`)).body.messages.filter(
      (m: { role: string }) => m.role === "toolResult",
    );
    expect(JSON.stringify(results.at(-1).content)).toContain("The page could not be read afterwards: Your user has the browser now.");
    v.ws.send(JSON.stringify({ type: "control", take: false }));
    await waitFor(() => !app.views.controlled(bot.id, "browser"));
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
    const click = "/browse await click({x: 5, y: 5})";

    // The bot is on a site, and may click there from now on.
    let n = calls().length;
    await api("POST", `/api/bots/${bot.id}/inbox`, { text: '/browse await navigate("https://shop.example/")' });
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

  test("a page that connects anew retires its own old connection, through the real server; a name that is none does nothing", async () => {
    await connectComputer({ view: true });
    const first = await viewer("browser", cookie, "page-number-one");
    await waitFor(() => first.got.some((m) => m.type === "started"));
    const again = await viewer("browser", cookie, "page-number-one");
    await waitFor(() => again.got.some((m) => m.type === "started"));
    await waitFor(() => first.closed);
    expect(again.closed).toBe(false);
    // Too short to be a name a page made up: taken as none, and two connections that say none are two pages.
    const one = await viewer("browser", cookie, "x");
    const two = await viewer("browser", cookie, "x");
    await waitFor(() => two.got.some((m) => m.type === "started"));
    await Bun.sleep(200);
    expect(one.closed).toBe(false);
    for (const v of [again, one, two]) v.ws.close();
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
});

describe("the relay alone", () => {
  /** Views over a hub that only records what would go to the computer, with short waits. */
  function relay(
    desktop: { screen: boolean; input: boolean; stream?: boolean } | null = null,
    times: { controlIdleMs?: number; answerMs?: number; renewMs?: number } = {},
  ) {
    const store = new Store(":memory:");
    const sent: ServerToComputer[] = [];
    // What would be stopped on the computer: a tool's calls, by computer.
    const stopped: string[] = [];
    const hub = {
      views: null,
      isOnline: () => true,
      sendTo: (_c: string, m: ServerToComputer) => sent.push(m),
      stopCalls: (c: string, tool: string) => stopped.push(`${c} ${tool}`),
    } as unknown as Hub;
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
    const views = new Views(store, hub, { silenceMs: 60, renewMs: 40, ...times }, () => fakeRelay);
    const socket = (buffered = 0, botId = b.id, source = "browser", session = "s") => ({
      data: { kind: "viewer", userId: user.id, session, botId, source, viewer: null as string | null },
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
    const startId = () => (sent.find((m) => m.t === "view.start") as { id: string }).id;
    /** The computer says what a view shows (its answer to `view.start`). */
    const say = (state: string, id = startId()) => views.state(c.id, { t: "view.state", id, state } as never);
    return { store, sent, views, socket, say, startId, addBot, names, stopped, botId: b.id, computerId: c.id };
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
    // Whoever is in control answers it; the answer goes to the computer, checked. Nobody else's does.
    const answers = () => r.sent.filter((m) => m.t === "view.dialog");
    r.views.message(b as any, JSON.stringify({ type: "dialog", accept: true }));
    r.views.message(a as any, JSON.stringify({ type: "control", take: true }));
    r.views.message(b as any, JSON.stringify({ type: "dialog", accept: true }));
    r.views.message(a as any, JSON.stringify({ type: "dialog", accept: "yes" }));
    expect(answers()).toEqual([]);
    r.views.message(a as any, JSON.stringify({ type: "dialog", accept: true, text: "y".repeat(3000), more: 1 }));
    r.views.message(a as any, JSON.stringify({ type: "dialog", accept: false }));
    expect(answers()).toEqual([
      { t: "view.dialog", id: r.startId(), accept: true, text: "y".repeat(2000) },
      { t: "view.dialog", id: r.startId(), accept: false },
    ]);
    say("live");
    expect(a.got.at(-1)).toEqual({ type: "state", state: "live" });
  });

  test("control without input goes back by itself, and says why; the viewer saying it is still at it starts the time again", async () => {
    const r = relay(null, { controlIdleMs: 120 });
    const [a, b] = [r.socket(), r.socket()];
    r.views.open(a as any);
    r.views.open(b as any);
    r.say("live");
    r.views.message(a as any, JSON.stringify({ type: "offer", sdp: "v=0" }));
    const video = (r.sent.at(-1) as { id: string }).id;
    r.views.message(a as any, JSON.stringify({ type: "control", take: true }));
    for (let i = 0; i < 4; i++) {
      await Bun.sleep(60);
      // Only the controller's word counts: someone else cannot keep it theirs.
      r.views.message((i < 3 ? a : b) as any, JSON.stringify({ type: "active" }));
    }
    expect(r.views.controlled(r.botId, "browser")).toBe(true);
    await Bun.sleep(300);
    expect(r.views.controlled(r.botId, "browser")).toBe(false);
    expect(a.got.slice(-2)).toEqual([{ type: "idle" }, { type: "control", you: false, held: false }]);
    // The computer is told that their mouse and keyboard count no more (what they held down is let go there), and the bot what changed.
    expect(r.sent.slice(-2)).toEqual([
      { t: "stream.control", id: video, on: false },
      { t: "browser.control", botId: r.botId, on: false },
    ]);
    r.store.close();
  });

  test("a browser that is not open has no video: its viewers are asked for an offer when it opens, and their old one is over", async () => {
    const r = relay(null, { answerMs: 60 });
    const a = r.socket();
    r.views.open(a as any);
    const id = r.startId();
    // The first word of the computer: closed. The offer that was already on its way is not waited for.
    r.views.message(a as any, JSON.stringify({ type: "offer", sdp: "v=0" }));
    const first = (r.sent.at(-1) as { id: string }).id;
    r.say("no-browser");
    expect(r.sent.at(-1)).toEqual({ t: "stream.end", id: first });
    expect(r.names.revoked).toEqual([first]);
    await Bun.sleep(120);
    expect(a.closed).toBe(false);
    // Who joins meanwhile gets no video to offer for, and is told why there is no picture.
    const b = r.socket();
    r.views.open(b as any);
    expect(b.got).toEqual([
      { type: "started", source: "browser", view: id },
      { type: "state", state: "no-browser" },
    ]);
    r.views.message(b as any, JSON.stringify({ type: "offer", sdp: "v=0" }));
    expect(r.sent.at(-1)).toEqual({ t: "stream.end", id: first });

    // It opens: both are asked for an offer, each for a video of their own.
    r.say("live");
    const asked = [a, b].map((v) => v.got.at(-1));
    expect(asked[0]).toEqual({ type: "video", relay: { port: 4321, username: expect.any(String), credential: "pw" } });
    expect(asked[1]?.type).toBe("video");
    expect(asked[0]?.relay.username).not.toBe(asked[1]?.relay.username);
    r.views.message(a as any, JSON.stringify({ type: "offer", sdp: "v=0 again" }));
    expect(r.sent.at(-1)).toMatchObject({ t: "stream.offer", sdp: "v=0 again", view: id });
    // An open browser that does not answer an offer is not waited for.
    await Bun.sleep(120);
    expect(a.got.at(-1)).toEqual({ type: "end", reason: "The computer is not answering.", again: true });
    r.views.close(b as any);
    r.store.close();
  });

  test("a page that connects anew takes the place of its own old connection; another window of the same sign-in does not", () => {
    const r = relay(null);
    const control = (ws: { got: any[] }) => ws.got.filter((m) => m.type === "control").at(-1);
    const page = (viewer: string, session = "s") => Object.assign(r.socket(0, r.botId, "browser", session), { viewer });
    const a = page("page-one");
    a.data.viewer = a.viewer;
    r.views.open(a as any);
    r.say("live");
    r.views.message(a as any, JSON.stringify({ type: "control", take: true }));
    expect(control(a)).toEqual({ type: "control", you: true, held: true });
    // The same page again: its network changed, it connected anew, and this server has not heard that its old
    // connection is dead (it may not for two minutes). The old one is retired, and what it held is free.
    const again = page("page-one");
    again.data.viewer = again.viewer;
    r.views.open(again as any);
    expect(a.closed).toBe(true);
    expect(control(again)?.held ?? false).toBe(false);
    r.views.message(again as any, JSON.stringify({ type: "control", take: true }));
    expect(control(again)).toEqual({ type: "control", you: true, held: true });
    // Another window of the same sign-in is someone else as far as control goes: one at a time, as always.
    const other = page("page-two");
    other.data.viewer = other.viewer;
    r.views.open(other as any);
    expect(again.closed).toBe(false);
    expect(control(other)).toEqual({ type: "control", you: false, held: true });
    // And the same name from another sign-in is another page.
    const stranger = page("page-one", "another sign-in");
    stranger.data.viewer = stranger.viewer;
    r.views.open(stranger as any);
    expect(again.closed).toBe(false);
    expect(control(again)).toEqual({ type: "control", you: true, held: true });
    r.store.close();
  });

  test("a view the server ends is stopped on the computer too: nothing there goes on looking for nobody", () => {
    const r = relay(null);
    const a = r.socket();
    r.views.open(a as any);
    r.say("live");
    const id = r.startId();
    // Its owner turns the browser off for bots while they watch it.
    r.views.partOff(r.computerId, "browser");
    expect(a.got.at(-1)).toEqual({ type: "end", reason: "The browser of this computer was turned off.", again: false });
    expect(r.sent.filter((m) => m.t === "view.stop")).toEqual([{ t: "view.stop", id }]);
    // The viewer's socket closing afterwards says it no second time.
    r.views.close(a as any);
    expect(r.sent.filter((m) => m.t === "view.stop").length).toBe(1);
    r.store.close();
  });

  test("a video that ended on the computer without a reason is made anew, not too often; one that failed says why", async () => {
    const r = relay(null, { renewMs: 150 });
    const a = r.socket();
    r.views.open(a as any);
    r.say("live");
    r.views.message(a as any, JSON.stringify({ type: "offer", sdp: "v=0" }));
    const first = (r.sent.at(-1) as { id: string }).id;
    // Another computer's word about it counts for nothing.
    r.views.streamEnded("computer_other", { t: "stream.ended", id: first, reason: "", again: true });
    expect(r.sent.at(-1)).toMatchObject({ t: "stream.offer" });
    r.views.streamEnded(r.computerId, { t: "stream.ended", id: first, reason: "", again: true });
    expect(r.sent.at(-1)).toEqual({ t: "stream.end", id: first });
    // Not at once: a video that keeps ending must not spin. (This one was made a moment ago.)
    await Bun.sleep(70);
    expect(a.got.some((m) => m.type === "video")).toBe(false);
    await waitFor(() => a.got.find((m) => m.type === "video"));
    expect(a.closed).toBe(false);
    r.views.message(a as any, JSON.stringify({ type: "offer", sdp: "v=0 again" }));
    const second = (r.sent.at(-1) as { id: string }).id;
    expect(second).not.toBe(first);

    // It could not start: the viewer hears why, and its view tries again by itself.
    r.views.streamEnded(r.computerId, { t: "stream.ended", id: second, reason: "The picture could not start: no page", again: true });
    expect(a.got.at(-1)).toEqual({ type: "end", reason: "The picture could not start: no page", again: true });
    expect(a.closed).toBe(true);

    // Whoever left before their new video came gets none.
    const b = r.socket();
    r.views.open(b as any);
    r.views.message(b as any, JSON.stringify({ type: "offer", sdp: "v=0" }));
    r.views.streamEnded(r.computerId, { t: "stream.ended", id: (r.sent.at(-1) as { id: string }).id, reason: "", again: true });
    r.views.close(b as any);
    await Bun.sleep(250);
    expect(b.got.some((m) => m.type === "video")).toBe(false);
    r.store.close();
  });

  test("another tab: the viewer's video goes along and the computer is told; in control, control goes along too", () => {
    const r = relay();
    r.views.isTab = () => true;
    const a = r.socket();
    r.views.open(a as any);
    const follow = r.startId();
    r.say("live");
    r.views.message(a as any, JSON.stringify({ type: "offer", sdp: "v=0" }));
    const video = (r.sent.at(-1) as { id: string }).id;
    r.views.message(a as any, JSON.stringify({ type: "control", take: true }));
    r.sent.length = 0;
    r.views.message(a as any, JSON.stringify({ type: "tab", tab: "tab-2" }));
    const start = r.sent.find((m) => m.t === "view.start") as Extract<ServerToComputer, { t: "view.start" }>;
    // In this order: the old view stops, the new one starts, and the video they have shows the new one.
    expect(r.sent).toEqual([
      { t: "view.stop", id: follow },
      { t: "view.start", id: start.id, botId: r.botId, tab: "tab-2" },
      { t: "stream.view", id: video, view: start.id },
    ]);
    // No new video for them to offer for, and they are still in control.
    expect(a.got.filter((m) => m.type === "started").at(-1)).toEqual({ type: "started", source: "browser", tab: "tab-2", view: start.id });
    expect(a.got.some((m) => m.type === "video")).toBe(false);
    expect(r.views.controlled(r.botId, "browser")).toBe(true);
    // An offer made from now on is for the view they are on.
    r.views.message(a as any, JSON.stringify({ type: "offer", sdp: "v=0 later" }));
    expect(r.sent.at(-2)).toMatchObject({ t: "stream.offer", id: video, view: start.id });
    expect(r.sent.at(-1)).toEqual({ t: "stream.control", id: video, on: true });
    r.views.close(a as any);
    r.store.close();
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
      view: expect.any(String),
      video: { relay: { port: 4321, username: expect.any(String), credential: "pw" } },
    });
    expect(va.video.relay.username).not.toBe(vb.video.relay.username);

    const take = JSON.stringify({ type: "control", take: true });
    expect(r.stopped).toEqual([]);
    r.views.message(a as any, take);
    // What bots were doing on that desktop stops at once: one person controls a screen at a time.
    expect(r.stopped).toEqual([`${r.computerId} desktop`]);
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
    // The computer hears who is in control (it applies only their mouse and keyboard), and nothing of the input itself.
    expect(r.sent).toMatchObject([{ t: "stream.control", on: true }]);
    // While they say they are at it, control stays; once they stop, it goes back as before.
    for (let i = 0; i < 4; i++) {
      await Bun.sleep(80);
      say({ type: "active" });
    }
    expect(r.views.controlled(r.botId, "desktop")).toBe(true);
    await Bun.sleep(250);
    expect(r.views.controlled(r.botId, "desktop")).toBe(false);
    expect(v.got.some((m) => m.type === "idle")).toBe(true);
    // Control gone: the computer hears it, and lets go there of whatever they held.
    expect(r.sent).toMatchObject([
      { t: "stream.control", on: true },
      { t: "stream.control", on: false },
    ]);
    expect((r.sent[0] as { id: string }).id).toBe((r.sent[1] as { id: string }).id);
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

  test("a computer that never answers ends the view with a reason, for another try", async () => {
    const silent = relay();
    const v = silent.socket();
    silent.views.open(v as any);
    await waitFor(() => v.closed);
    expect(v.got).toEqual([
      { type: "started", source: "browser", view: expect.any(String), video: { relay: expect.anything() } },
      { type: "end", reason: "The computer is not answering.", again: true },
    ]);
    silent.store.close();

    // A word about the picture is an answer.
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
