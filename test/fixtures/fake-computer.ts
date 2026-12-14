// A server with one owner and a computer that a test plays: it hears every message, and answers
// tool calls the way the test says.

import { type App, type StartOptions, startApp } from "../../src/server/app.ts";
import { loadConfig } from "../../src/server/config.ts";
import type { BotDTO, ServerEvent } from "../../src/shared/api.ts";
import { PROTOCOL_VERSION, type ToolCallMessage } from "../../src/shared/protocol.ts";

export async function waitFor<T>(fn: () => Promise<T | undefined | null | false> | T | undefined | null | false, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await Bun.sleep(20);
  }
  throw new Error("timed out");
}

export interface FakeComputer {
  app: App;
  computerId: string;
  /** Its token, for what it sends by its own requests (pictures, files). */
  token: string;
  /** What it says it can do. */
  caps: typeof CAPS;
  /** What the owner's other devices hear. */
  events: ServerEvent[];
  /** Everything the server sent the computer. */
  got: any[];
  /** How a tool call ends; undefined leaves it running. */
  onCall: (call: ToolCallMessage) => { text: string; picture?: string; isError?: boolean; meta?: { url?: string } } | undefined;
  /** Hears everything the server sends the computer (a test that shows video answers offers here: video-peer.ts). */
  heard: ((msg: any) => void) | null;
  api(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }>;
  bot(name: string, over?: object): Promise<BotDTO>;
  send(msg: object): void;
  connect(caps?: object): Promise<void>;
  disconnect(): Promise<void>;
  cookie(): string;
  stop(): Promise<void>;
}

const CAPS = {
  tools: ["shell", "screenshot"],
  acp: [{ id: "codex", name: "Codex", command: "codex-acp", status: "ready" }],
  browser: { engine: "chrome", executable: "/x" },
  desktop: {
    driver: "x11",
    width: 1280,
    height: 800,
    scale: 1,
    screen: true,
    input: true,
    // Cua Driver runs on it, with one of its tools (src/shared/desktop.ts).
    tools: [{ name: "click", description: "Click.", inputSchema: { type: "object", properties: { element_token: { type: "string" } } } }],
  },
  view: true,
  // It can show its desktop as video (a test that wants the video itself plays the computer's end: desktop-video-page.test.ts).
  stream: true,
};

export async function fakeComputer(opts: StartOptions = {}): Promise<FakeComputer> {
  const app = await startApp(
    {
      ...loadConfig({}),
      port: 0,
      host: "127.0.0.1",
      dbPath: ":memory:",
      mockModel: true,
      defaultModel: "mock/scripted",
    },
    opts,
  );
  let cookie = "";
  let ws: WebSocket;
  const api: FakeComputer["api"] = async (method, path, body) => {
    const res = await fetch(app.url + path, {
      method,
      headers: { "content-type": "application/json", cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const sc = res.headers.get("set-cookie");
    if (sc) cookie = sc.split(";")[0];
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  await api("POST", "/api/users", { username: "owner", password: "password123" });
  const { body: pair } = await api("POST", "/api/pairing-codes", {});
  const enrolled = (await api("POST", "/api/computers", { code: pair.code, name: "mac-mini" })).body;
  const online = async (want: boolean) => waitFor(async () => (await api("GET", "/api/computers")).body[0]?.online === want);

  const f: FakeComputer = {
    app,
    computerId: enrolled.computerId,
    token: enrolled.token,
    caps: CAPS,
    events: [],
    got: [],
    onCall: (call) => ({ text: `${call.tool} done` }),
    heard: null,
    api,
    bot: async (name, over = {}) => (await api("POST", "/api/bots", { name, computerId: enrolled.computerId, ...over })).body,
    send: (msg) => ws.send(JSON.stringify(msg)),
    connect: async (caps = {}) => {
      ws = new WebSocket(`${app.url.replace("http", "ws")}/api/computer/ws`, {
        headers: { authorization: `Bearer ${enrolled.token}` },
      } as any);
      ws.onmessage = async (ev) => {
        const m = JSON.parse(String(ev.data));
        f.got.push(m);
        f.heard?.(m);
        if (m.t !== "tool.call") return;
        const r = f.onCall(m);
        if (!r) return;
        const content: object[] = [{ type: "text", text: r.text }];
        // A picture goes by its own upload, as an agent sends one; the result names it.
        if (r.picture) {
          const res = await fetch(`${app.url}/api/computer/pictures`, {
            method: "POST",
            headers: { authorization: `Bearer ${enrolled.token}`, "content-type": "image/png" },
            body: Buffer.from(r.picture, "base64"),
          });
          content.push({ type: "image", mediaType: "image/png", picture: (await res.json()).id });
        }
        f.send({ t: "tool.result", id: m.id, isError: r.isError ?? false, content, meta: r.meta });
      };
      await new Promise((r) => {
        ws.onopen = r;
      });
      f.send({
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
        capabilities: { ...CAPS, ...caps },
      });
      await online(true);
    },
    disconnect: async () => {
      ws.close();
      await online(false);
    },
    cookie: () => cookie,
    stop: async () => {
      ws?.close();
      await app.stop();
    },
  };
  app.events.listen((_user, e) => f.events.push(e));
  await f.connect();
  return f;
}
