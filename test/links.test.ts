// Links on the server (src/server/links.ts; the canvas's "Live view as video" board): the
// server introduces a device and a computer to each other and passes on what they say while
// they connect. Here the computer is a stand-in that writes down what it is told; the two
// ends really meeting is in test/link.test.ts and test/e2e-link.test.ts.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import { METHOD } from "../src/server/stun.ts";
import { type LinkRelay, type LinkSignal, PROTOCOL_VERSION, type ServerToComputer } from "../src/shared/protocol.ts";
import { relaySide } from "./relay-side.ts";

let app: App;
let cookie = "";
let other = "";
let computerId = "";
let computer: Awaited<ReturnType<typeof fakeComputer>>;

async function waitFor<T>(fn: () => T | undefined | null | false, ms = 3000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = fn();
    if (v) return v;
    await Bun.sleep(10);
  }
  throw new Error("timed out");
}

const api = async (method: string, path: string, body?: unknown, as = cookie) => {
  const res = await fetch(app.url + path, {
    method,
    headers: { cookie: as, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers };
};

/** A new account and its sign-in; anyone after the first needs the first one's invitation. */
async function signUp(username: string, invitedBy?: string): Promise<string> {
  const invite = invitedBy ? (await api("POST", "/api/invites", undefined, invitedBy)).body.url.split("#/invite/")[1] : undefined;
  const res = await api("POST", "/api/users", { username, password: "password123", ...(invite ? { invite } : {}) }, "");
  expect(res.status).toBe(201);
  return (res.headers.get("set-cookie") ?? "").split(";")[0]!;
}

/** A computer that writes down what the server tells it. */
async function fakeComputer(token: string, capabilities: object) {
  const ws = new WebSocket(`${app.url.replace("http", "ws")}/api/computer/ws`, { headers: { authorization: `Bearer ${token}` } } as any);
  const got: ServerToComputer[] = [];
  ws.onmessage = (ev) => got.push(JSON.parse(String(ev.data)));
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  const info = {
    hostname: "box",
    platform: "linux",
    arch: "x64",
    release: "6",
    username: "u",
    homedir: "/home/u",
    shell: "/bin/bash",
    agentVersion: "test",
  };
  ws.send(
    JSON.stringify({
      t: "hello",
      protocol: PROTOCOL_VERSION,
      info,
      capabilities: { tools: [], acp: [], browser: null, desktop: null, ...capabilities },
    }),
  );
  await waitFor(() => got.some((m) => m.t === "welcome"));
  return { ws, got, links: () => got.filter((m) => m.t.startsWith("link.")) };
}

async function enroll(capabilities: object) {
  const pair = await api("POST", "/api/pairing-codes", {});
  const done = await api("POST", "/api/computers", { code: pair.body.code }, "");
  return { id: done.body.computerId as string, computer: await fakeComputer(done.body.token, capabilities) };
}

/** A device's end of a link, as the app opens it. */
function device(id = computerId, as = cookie, origin = app.url) {
  const ws = new WebSocket(`${app.url.replace("http", "ws")}/api/computers/${id}/link`, {
    headers: { cookie: as, origin },
  } as any);
  const got: any[] = [];
  let closed = false;
  let refused = false;
  ws.onmessage = (ev) => got.push(JSON.parse(String(ev.data)));
  ws.onclose = () => {
    closed = true;
  };
  ws.onerror = () => {
    refused = true;
  };
  return { ws, got, isClosed: () => closed, isRefused: () => refused, say: (m: unknown) => ws.send(JSON.stringify(m)) };
}

const offer: LinkSignal = { sdp: { type: "offer", sdp: "v=0\r\n" } };
const answer: LinkSignal = { sdp: { type: "answer", sdp: "v=0\r\n" } };
const address: LinkSignal = {
  candidate: {
    candidate: "candidate:1 1 udp 2122260223 192.0.2.7 50000 typ host",
    sdpMid: "0",
    sdpMLineIndex: 0,
    usernameFragment: "abcd",
  },
};

beforeAll(async () => {
  app = await startApp({
    ...loadConfig({}),
    port: 0,
    host: "127.0.0.1",
    dbPath: ":memory:",
    mockModel: true,
    defaultModel: "mock/scripted",
  });
  cookie = await signUp("owner");
  other = await signUp("other", cookie);
  const made = await enroll({ link: true });
  computerId = made.id;
  computer = made.computer;
});

afterAll(async () => {
  await app.stop();
});

describe("a link through the server", () => {
  test("only the owner's signed-in device gets one", async () => {
    const stranger = device(computerId, "");
    const notMine = device(computerId, other);
    const noSuch = device("computer_nope");
    // A page of another site, in the owner's browser, carries the owner's sign-in but not this origin.
    const elsewhere = device(computerId, cookie, "http://elsewhere.example");
    await waitFor(() => stranger.isClosed() && notMine.isClosed() && noSuch.isClosed() && elsewhere.isClosed());
    expect([stranger.got, notMine.got, noSuch.got, elsewhere.got]).toEqual([[], [], [], []]);
    expect(computer.links()).toEqual([]);
  });

  test("both ends are told of it, each with its own name for the relay, which the relay accepts", async () => {
    const d = device();
    const hello = await waitFor(() => d.got[0]);
    const open = (await waitFor(() => computer.links().at(-1))) as { t: "link.open"; id: string; relay: LinkRelay };
    expect(hello.type).toBe("hello");
    expect(open.t).toBe("link.open");
    expect(open.id).toBe(hello.id);
    expect(hello.relay.port).toBe(app.relay!.port);
    expect(open.relay.port).toBe(app.relay!.port);
    expect(hello.relay.username).not.toBe(open.relay.username);
    expect(hello.relayOnly).toBeUndefined();
    expect((open as { relayOnly?: boolean }).relayOnly).toBeUndefined();

    // The names work at the relay, for this link, until it ends.
    const [a, b] = [await relaySide(app.relay!.port), await relaySide(app.relay!.port)];
    expect(await a.join(hello.relay)).toBeGreaterThan(0);
    expect(await b.join(open.relay)).toBeGreaterThan(0);
    expect(app.relay!.sides).toBe(2);
    d.ws.close();
    await waitFor(() => app.relay!.sides === 0);
    expect((await a.ask(METHOD.refresh))?.cls).not.toBe(2);
    a.close();
    b.close();
    await waitFor(() => computer.links().at(-1)?.t === "link.close");
    expect(computer.links().at(-1)).toEqual({ t: "link.close", id: hello.id });
  });

  test("what the two say while they connect is passed on, and nothing else", async () => {
    const d = device();
    const hello = await waitFor(() => d.got[0]);
    const before = computer.links().length;
    computer.ws.send(JSON.stringify({ t: "link.signal", id: hello.id, signal: offer }));
    expect(await waitFor(() => d.got[1])).toEqual({ type: "signal", signal: offer });

    d.say({ type: "signal", signal: answer });
    d.say({ type: "signal", signal: address });
    d.say({ type: "signal", signal: { candidate: null } });
    // Not passed on: no signal at all, a description of an unknown kind, an address that is too long, not JSON.
    d.say({ type: "signal", signal: { hello: "there" } });
    d.say({ type: "signal", signal: { sdp: { type: "rollback", sdp: "" } } });
    d.say({ type: "signal", signal: { candidate: { candidate: "x".repeat(3000) } } });
    d.say({ type: "anything" });
    d.ws.send("not json");
    d.say({ type: "signal", signal: answer });
    await waitFor(() => computer.links().length === before + 4);
    await Bun.sleep(100);
    expect(computer.links().slice(before)).toEqual([
      { t: "link.signal", id: hello.id, signal: answer },
      { t: "link.signal", id: hello.id, signal: address },
      { t: "link.signal", id: hello.id, signal: { candidate: null } },
      { t: "link.signal", id: hello.id, signal: answer },
    ]);

    // A computer cannot speak into a link that is not one of its own.
    const made = await enroll({ link: true });
    made.computer.ws.send(JSON.stringify({ t: "link.signal", id: hello.id, signal: offer }));
    made.computer.ws.send(JSON.stringify({ t: "link.state", id: hello.id, state: "closed" }));
    await Bun.sleep(100);
    expect(d.got).toHaveLength(2);
    expect(d.isClosed()).toBe(false);
    made.computer.ws.close();
    d.ws.close();
  });

  test("the server knows which way a link took, and a link that ends on the computer ends for the device", async () => {
    const d = device();
    const hello = await waitFor(() => d.got[0]);
    expect(app.links.ways(computerId)).toEqual([null]);
    computer.ws.send(JSON.stringify({ t: "link.state", id: hello.id, state: "connected", way: "relay" }));
    await waitFor(() => app.links.ways(computerId)[0] === "relay");
    computer.ws.send(JSON.stringify({ t: "link.state", id: hello.id, state: "closed", reason: "No way to the device was found." }));
    expect(await waitFor(() => d.got[1])).toEqual({ type: "end", reason: "No way to the device was found.", again: true });
    await waitFor(() => d.isClosed());
    expect(app.links.ways(computerId)).toEqual([]);
  });

  test("a computer that cannot be reached directly, or is off, says so at once", async () => {
    const plain = await enroll({});
    const d = device(plain.id);
    expect(await waitFor(() => d.got[0])).toEqual({ type: "end", reason: "This computer cannot be reached directly.", again: false });
    plain.computer.ws.close();
    await waitFor(() => !app.hub.isOnline(plain.id));
    const off = device(plain.id);
    expect(await waitFor(() => off.got[0])).toEqual({ type: "end", reason: "The computer is offline.", again: true });
    expect(plain.computer.links()).toEqual([]);
  });

  test("a computer has room for eight links", async () => {
    const made = await enroll({ link: true });
    const all = Array.from({ length: 8 }, () => device(made.id));
    await waitFor(() => all.every((d) => d.got[0]?.type === "hello"));
    const ninth = device(made.id);
    expect(await waitFor(() => ninth.got[0])).toEqual({ type: "end", reason: "Too many connections to this computer.", again: true });
    all[0]!.ws.close();
    await waitFor(() => app.links.ways(made.id).length === 7);
    const next = device(made.id);
    expect((await waitFor(() => next.got[0])).type).toBe("hello");
    for (const d of [...all, next]) d.ws.close();
    made.computer.ws.close();
  });

  test("a link ends with what it depends on: the computer, the device's sign-in, the computer being removed", async () => {
    // The computer goes away: the device may try again.
    const gone = await enroll({ link: true });
    const d1 = device(gone.id);
    await waitFor(() => d1.got[0]);
    gone.computer.ws.close();
    expect(await waitFor(() => d1.got[1])).toEqual({ type: "end", reason: "The computer disconnected.", again: true });

    // The device is signed out: its link ends for good, and the computer closes its end.
    const login = await api("POST", "/api/session", { username: "owner", password: "password123" }, "");
    const second = (login.headers.get("set-cookie") ?? "").split(";")[0]!;
    const d2 = device(computerId, second);
    const hello = await waitFor(() => d2.got[0]);
    const mine = device();
    await waitFor(() => mine.got[0]);
    expect((await api("DELETE", "/api/session", undefined, second)).status).toBe(204);
    expect(await waitFor(() => d2.got[1])).toEqual({ type: "end", reason: "This device was signed out.", again: false });
    await waitFor(() => computer.links().some((m) => m.t === "link.close" && m.id === hello.id));
    expect(mine.isClosed()).toBe(false);

    // The computer is removed from the account.
    expect((await api("DELETE", `/api/computers/${computerId}`)).status).toBe(204);
    expect(await waitFor(() => mine.got[1])).toEqual({ type: "end", reason: "This computer was removed from OpenBot.", again: false });
    expect(app.relay!.sides).toBe(0);
  });

  test("with direct ways forbidden, both ends are told so", async () => {
    const made = await enroll({ link: true });
    app.links.relayOnly = true;
    const d = device(made.id);
    expect((await waitFor(() => d.got[0])).relayOnly).toBe(true);
    expect(((await waitFor(() => made.computer.links()[0])) as { relayOnly?: boolean }).relayOnly).toBe(true);
    app.links.relayOnly = false;
    d.ws.close();
    made.computer.ws.close();
  });
});
