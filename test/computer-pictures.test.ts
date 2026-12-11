// A picture from a computer never holds its connection (PLAN 158). On the mini (11 Dec 2026) a bot's
// screenshot was a 1.1 MB PNG, its link to the server carried 36 KB a second, and the picture went
// inside the agent's one socket: the heartbeats waited behind it, the server heard nothing for 45 s
// and dropped the computer in the middle of the bot's task. Each picture goes by its own upload now,
// and the result names it.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServerWebSocket } from "bun";
import { Connection } from "../src/computer/connection.ts";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import { Store, sha256 } from "../src/server/db.ts";
import { Events } from "../src/server/events.ts";
import { type ComputerSocketData, Hub } from "../src/server/hub.ts";
import { BASIC_CAPABILITIES, type ComputerInfo, PROTOCOL_VERSION } from "../src/shared/protocol.ts";
import { base64, noisePng } from "./png.ts";
import { type SlowLink, slowLink } from "./slow-link.ts";

async function waitFor<T>(what: string, fn: () => T | undefined | null | false, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = fn();
    if (v) return v;
    await Bun.sleep(20);
  }
  throw new Error(`timed out waiting for ${what}`);
}

describe("a picture from a computer, on a slow link", () => {
  let app: App;
  let link: SlowLink;
  let agent: Connection;
  let dir: string;
  let computerId = "";
  const token = "computer-token-for-pictures";
  const heard: number[] = [];

  beforeAll(async () => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "openbot-pictures-")));
    app = await startApp({
      ...loadConfig({}),
      host: "127.0.0.1",
      port: 0,
      dbPath: ":memory:",
      mockModel: true,
      defaultModel: "mock/scripted",
    });
    const user = app.store.createUser("owner", "password123", true);
    computerId = app.store.createComputer(user.id, "laptop", sha256(token)).id;
    // When the server hears the computer's heartbeat.
    const message = app.hub.message.bind(app.hub);
    app.hub.message = (ws, raw) => {
      if (String(raw).includes('"t":"ping"')) heard.push(performance.now());
      message(ws, raw);
    };
    link = await slowLink(app.url);
    agent = new Connection(
      { server: link.url, computerId, name: "laptop", token },
      { hostname: "laptop", platform: process.platform } as ComputerInfo,
      BASIC_CAPABILITIES,
      () => {},
      () => {},
    );
    agent.start();
    await waitFor("the computer to connect", () => app.hub.isOnline(computerId));
  });

  afterAll(async () => {
    agent?.stop();
    link?.stop();
    await app?.stop();
    rmSync(dir, { recursive: true, force: true });
  }, 20_000);

  test("while a picture is on its way, the server still hears the computer at once, and the picture arrives whole", async () => {
    // About 100 KB that cannot be made smaller: 6 s on this link, as the mini's screenshot took 31 s and more on its.
    const png = noisePng(240, 140);
    writeFileSync(join(dir, "shot.png"), png);
    link.set({ bytesPerSecond: 16_000, delayMs: 100 });
    link.reset();
    // The picture goes direct, as the socket does, whatever proxy the environment names.
    const names = ["HTTP_PROXY", "http_proxy", "NO_PROXY", "no_proxy"] as const;
    const env = Object.fromEntries(names.map((n) => [n, process.env[n]]));
    Object.assign(process.env, { HTTP_PROXY: "http://127.0.0.1:9", http_proxy: "http://127.0.0.1:9", NO_PROXY: "", no_proxy: "" });
    let r: Awaited<ReturnType<Hub["call"]>>;
    let waited = 0;
    try {
      const result = app.hub.call({
        computerId,
        tool: "read_file",
        input: { path: join(dir, "shot.png") },
        context: { botId: "b", botName: "Bot", workspace: dir },
        timeoutSeconds: 60,
      });
      await waitFor("the picture to be on its way", () => link.bytes.up > 20_000);
      const before = heard.length;
      const sent = performance.now();
      (agent as unknown as { send(msg: object): void }).send({ t: "ping" });
      await waitFor("the server to hear the heartbeat", () => heard.length > before, 20_000);
      waited = heard[before] - sent;
      r = await result;
    } finally {
      for (const n of names) {
        if (env[n] === undefined) delete process.env[n];
        else process.env[n] = env[n];
      }
    }
    // Behind the picture it waited for the rest of it (seconds here; past 45 s on the mini).
    expect(waited).toBeLessThan(1500);
    expect(r.isError).toBe(false);
    expect(r.content).toEqual([{ type: "image", mediaType: "image/png", data: base64(png) }]);
    console.log(`heartbeat heard ${Math.round(waited)} ms after it was sent; ${link.bytes.up} bytes up for a ${png.length}-byte picture`);
  }, 40_000);

  test("only the computer itself can send a picture, and only a picture", async () => {
    const send = (headers: Record<string, string>, body: Uint8Array | string) =>
      fetch(`${app.url}/api/computer/pictures`, { method: "POST", headers, body: typeof body === "string" ? body : Buffer.from(body) });
    const png = noisePng(8, 8);
    expect((await send({ "content-type": "image/png" }, png)).status).toBe(401);
    expect((await send({ authorization: "Bearer someone-else", "content-type": "image/png" }, png)).status).toBe(401);
    const asText = await send({ authorization: `Bearer ${token}`, "content-type": "text/plain" }, "hello");
    expect(asText.status).toBe(415);
    expect(await asText.json()).toEqual({ error: "Send a PNG, JPEG, GIF or WebP picture." });
    // A text that says it is a picture is not one.
    expect((await send({ authorization: `Bearer ${token}`, "content-type": "image/png" }, "not a picture")).status).toBe(415);
    const ok = await send({ authorization: `Bearer ${token}`, "content-type": "image/png" }, png);
    expect(ok.status).toBe(201);
    expect((await ok.json()).id).toMatch(/^pic_\w+$/);
    // A computer that is not connected has no result to name it with.
    const away = app.store.createComputer(app.store.computer(computerId)!.user_id, "away", sha256("away-token")).id;
    expect(away).toBeTruthy();
    const offline = await send({ authorization: "Bearer away-token", "content-type": "image/png" }, png);
    expect(offline.status).toBe(409);
    expect(await offline.json()).toEqual({ error: "This computer is not connected." });
  });

  test("a picture's bytes say what it is: a JPEG named .png goes as a JPEG", async () => {
    const jpeg = await smallJpeg();
    writeFileSync(join(dir, "photo.png"), jpeg);
    link.set({ bytesPerSecond: Number.POSITIVE_INFINITY, delayMs: 0 });
    const r = await app.hub.call({
      computerId,
      tool: "read_file",
      input: { path: join(dir, "photo.png") },
      context: { botId: "b", botName: "Bot", workspace: dir },
      timeoutSeconds: 30,
    });
    expect(r.content).toEqual([{ type: "image", mediaType: "image/jpeg", data: base64(jpeg) }]);
  });

  // PLAN 158a, through the real server: a broken connection is told as one that comes back.
  test("a bot that uses the computer right after its connection broke is told it comes back by itself", async () => {
    link.cut();
    await waitFor("the server to see the computer gone", () => !app.hub.isOnline(computerId));
    const r = await app.hub.call({
      computerId,
      tool: "shell",
      input: {},
      context: { botId: "b", botName: "Bot", workspace: dir },
      timeoutSeconds: 30,
    });
    expect((r.content[0] as { text: string }).text).toContain("connects again by itself");
    await waitFor("the agent to connect again", () => app.hub.isOnline(computerId), 10_000);
  });
});

/** A small JPEG, made by the encoder Playwright ships. */
async function smallJpeg(): Promise<Uint8Array> {
  const bundle = "playwright-core/lib/utilsBundle";
  const { jpegjs } = (await import(bundle)) as {
    jpegjs: { encode(img: { width: number; height: number; data: Uint8Array }, quality: number): { data: Uint8Array } };
  };
  return new Uint8Array(jpegjs.encode({ width: 8, height: 8, data: new Uint8Array(8 * 8 * 4).fill(200) }, 80).data);
}

describe("the agent sending a result's pictures", () => {
  /** A server that answers uploads as `answer` says; `hang` never answers. */
  const serve = (answer: (req: Request) => Response | Promise<Response>) => Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: answer });
  const agentFor = (server: string) =>
    new Connection(
      { server, computerId: "c", name: "c", token: "t" },
      {} as ComputerInfo,
      BASIC_CAPABILITIES,
      () => {},
      () => {},
    );
  const sendPictures = (agent: Connection, content: object[], signal = new AbortController().signal) =>
    (agent as unknown as { sendPictures(c: object[], s: AbortSignal): Promise<object[]> }).sendPictures(content, signal);
  const image = (bytes: Uint8Array) => ({ type: "image", mediaType: "image/png", data: base64(bytes) });

  test("a cancelled call, or a connection that ended, ends the upload of its pictures", async () => {
    let release = () => {};
    const never = new Promise<Response>((r) => {
      release = () => r(new Response("late"));
    });
    const server = serve(() => never);
    try {
      const stop = new AbortController();
      const sending = sendPictures(agentFor(`http://127.0.0.1:${server.port}`), [image(noisePng(4, 4))], stop.signal);
      await Bun.sleep(200);
      stop.abort();
      const ended = await Promise.race([sending, Bun.sleep(2000).then(() => "still uploading")]);
      expect(ended).toEqual([{ type: "text", text: expect.stringMatching(/^\(A picture could not be sent to the server: .+\.\)$/) }]);
    } finally {
      release();
      server.stop(true);
    }
  });

  test("what cannot go is said in the result instead: not a picture, too large for an upload, refused by the server", async () => {
    const asked: string[] = [];
    const server = serve((req) => {
      asked.push(req.headers.get("content-type") ?? "");
      return Response.json({ error: "Too many pictures wait for their results." }, { status: 413 });
    });
    try {
      const huge = new Uint8Array(4 * 1024 * 1024 + 1);
      huge.set(noisePng(2, 2));
      const out = await sendPictures(agentFor(`http://127.0.0.1:${server.port}`), [
        image(new TextEncoder().encode("not a picture")),
        image(huge),
        image(noisePng(4, 4)),
      ]);
      expect(out).toEqual([
        { type: "text", text: "(A picture could not be sent to the server: it is not a PNG, JPEG, GIF or WebP picture.)" },
        { type: "text", text: "(A picture could not be sent to the server: 4194305 bytes, more than one upload takes.)" },
        { type: "text", text: "(A picture could not be sent to the server: Too many pictures wait for their results.)" },
      ]);
      // Only the one that could go was sent.
      expect(asked).toEqual(["image/png"]);
    } finally {
      server.stop(true);
    }
  });
});

describe("the pictures the server keeps for results", () => {
  let store: Store;
  let hub: Hub;
  let userId = "";

  /** A computer's socket as the hub sees one. */
  const socket = (computerId: string) => {
    const sent: { t: string; id?: string }[] = [];
    const ws = {
      data: { computerId, userId },
      send: (text: string) => void sent.push(JSON.parse(text)),
      close: () => {},
    } as unknown as ServerWebSocket<ComputerSocketData>;
    hub.open(ws);
    hub.message(ws, JSON.stringify({ t: "hello", protocol: PROTOCOL_VERSION, info: {}, capabilities: {} }));
    return { ws, sent };
  };
  const call = (computerId: string) =>
    hub.call({ computerId, tool: "read_file", input: {}, context: { botId: "b", botName: "Bot", workspace: "~" }, timeoutSeconds: 60 });
  const png = noisePng(4, 4);

  beforeAll(() => {
    store = new Store(":memory:");
    hub = new Hub(store, new Events());
    userId = store.createUser("owner", "x", true).id;
  });
  afterAll(() => hub.stop());

  test("a result gets the picture its own computer sent, once; another computer's is not given", async () => {
    const a = store.createComputer(userId, "a", "ta").id;
    const b = store.createComputer(userId, "b", "tb").id;
    const sa = socket(a);
    const sb = socket(b);
    const picture = hub.keepPicture(a, "image/png", png)!;
    const fromB = call(b);
    const idB = sb.sent.find((m) => m.t === "tool.call")!.id;
    hub.message(
      sb.ws,
      JSON.stringify({ t: "tool.result", id: idB, isError: false, content: [{ type: "image", mediaType: "image/png", picture }] }),
    );
    expect((await fromB).content).toEqual([{ type: "text", text: "(A picture from the computer did not arrive.)" }]);
    const fromA = call(a);
    const idA = sa.sent.filter((m) => m.t === "tool.call").at(-1)!.id;
    hub.message(
      sa.ws,
      JSON.stringify({ t: "tool.result", id: idA, isError: false, content: [{ type: "image", mediaType: "image/png", picture }] }),
    );
    expect((await fromA).content).toEqual([{ type: "image", mediaType: "image/png", data: base64(png) }]);
    // Given once: a second result naming it gets nothing.
    const again = call(a);
    const idAgain = sa.sent.filter((m) => m.t === "tool.call").at(-1)!.id;
    hub.message(
      sa.ws,
      JSON.stringify({ t: "tool.result", id: idAgain, isError: false, content: [{ type: "image", mediaType: "image/png", picture }] }),
    );
    expect((await again).content).toEqual([{ type: "text", text: "(A picture from the computer did not arrive.)" }]);
  });

  test("a result nobody waits for any more still takes its pictures, and a computer that goes takes its own", async () => {
    const e = store.createComputer(userId, "e", "te").id;
    const s = socket(e);
    const late = hub.keepPicture(e, "image/png", png)!;
    // The call ran out of time or was stopped: the server waits for no result with this id.
    hub.message(
      s.ws,
      JSON.stringify({
        t: "tool.result",
        id: "call_over",
        isError: false,
        content: [{ type: "image", mediaType: "image/png", picture: late }],
      }),
    );
    expect(hub.takePicture(e, late)).toBeNull();
    const waiting = hub.keepPicture(e, "image/png", png)!;
    hub.close(s.ws);
    expect(hub.takePicture(e, waiting)).toBeNull();
  });

  test("a picture inside a result is not taken: pictures come by their own upload", async () => {
    const c = store.createComputer(userId, "c", "tc").id;
    const s = socket(c);
    const r = call(c);
    const id = s.sent.find((m) => m.t === "tool.call")!.id;
    hub.message(
      s.ws,
      JSON.stringify({ t: "tool.result", id, isError: false, content: [{ type: "image", mediaType: "image/png", data: base64(png) }] }),
    );
    expect((await r).content).toEqual([{ type: "text", text: "(A picture from the computer did not arrive.)" }]);
  });

  test("pictures nobody named are forgotten after ten minutes; a computer can keep only so many at once", () => {
    const d = store.createComputer(userId, "d", "td").id;
    const old = hub.keepPicture(d, "image/png", png)!;
    expect(old).toBeTruthy();
    hub.forgetPictures(Date.now() + 10 * 60_000 + 1);
    expect(hub.takePicture(d, old)).toBeNull();
    const big = new Uint8Array(4_000_000);
    big.set(png);
    const kept: (string | null)[] = [];
    for (let i = 0; i < 10; i++) kept.push(hub.keepPicture(d, "image/png", big));
    // 32 MB waiting at most: the ninth is refused.
    expect(kept.filter(Boolean).length).toBe(8);
    hub.forgetPictures(Date.now() + 10 * 60_000 + 1);
    expect(hub.keepPicture(d, "image/png", big)).toBeTruthy();
  });
});
