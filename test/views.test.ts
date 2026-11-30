// The live view relay: owner-only viewer sockets, one stream per bot and
// source, frames passed on and acknowledged, slow viewers miss frames, and
// views end when the computer ends them or goes away.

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
      capabilities: { tools: ["shell"], acp: [], browser: { engine: "chrome", executable: "/x", headed: false }, desktop: null, ...caps },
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
    expect(v.got.at(-1)).toEqual({ type: "end", reason: "The browser was closed." });

    const desk = await viewer("desktop");
    await waitFor(() => desk.closed);
    expect(desk.got.at(-1).reason).toBe("This computer does not let OpenBot see its screen.");
  });

  test("an older agent, or a computer going away, ends the view", async () => {
    const v = await viewer();
    await waitFor(() => v.got.some((m) => m.type === "started"));
    computer.close();
    await waitFor(() => v.closed);
    expect(v.got.at(-1)).toEqual({ type: "end", reason: "The computer disconnected." });

    await connectComputer({});
    const old = await viewer();
    await waitFor(() => old.closed);
    expect(old.got.at(-1).reason).toContain("does not offer the live view");
  });
});

describe("slow viewers", () => {
  test("a viewer that falls behind misses frames; the computer is acknowledged anyway", () => {
    const store = new Store(":memory:");
    const sent: ServerToComputer[] = [];
    const hub = { views: null, isOnline: () => true, sendTo: (_c: string, m: ServerToComputer) => sent.push(m) } as unknown as Hub;
    const user = store.createUser("u", "x", true);
    const c = store.createComputer(user.id, "box", "hash");
    store.setComputerCapabilities(c.id, {
      tools: [],
      acp: [],
      browser: { engine: "chrome", executable: "/x", headed: false },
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
    const views = new Views(store, hub);
    const fast = {
      data: { kind: "viewer", userId: user.id, botId: b.id, source: "browser" },
      got: [] as string[],
      send(m: string) {
        this.got.push(m);
      },
      close() {},
      getBufferedAmount: () => 0,
    };
    const slow = {
      ...fast,
      got: [] as string[],
      send(m: string) {
        this.got.push(m);
      },
      getBufferedAmount: () => 5_000_000,
    };
    views.open(fast as any);
    views.open(slow as any);
    const id = (sent.find((m) => m.t === "view.start") as { id: string }).id;
    views.frame(c.id, { t: "view.frame", id, seq: 7, mime: "image/jpeg", data: "AAAA", width: 1, height: 1 });
    expect(fast.got.filter((m) => m.includes('"frame"'))).toHaveLength(1);
    expect(slow.got.filter((m) => m.includes('"frame"'))).toHaveLength(0);
    expect(views.stats(b.id)).toEqual({ sent: 1, dropped: 1 });
    expect(sent.at(-1)).toEqual({ t: "view.ack", id, seq: 7 });
    store.close();
  });
});
