// The live connection (`/api/ws`): an app says how far it is and gets the rest, numbered, on
// the same connection; both sides give a sign of life (the canvas's "Messages on every device"
// board). Played here by a plain socket; test/chat-sync.test.ts does it with the app.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { SESSION_COOKIE } from "../src/server/auth.ts";
import { Changes, KEEP } from "../src/server/changes.ts";
import type { BotDTO, Have } from "../src/shared/api.ts";
import { follow } from "../src/shared/changes.ts";
import { type FakeComputer, fakeComputer, waitFor } from "./fixtures/fake-computer.ts";

const ALIVE = 150;
const SILENT = 500;

let f: FakeComputer;

beforeAll(async () => {
  f = await fakeComputer({ live: { aliveMs: ALIVE, silentMs: SILENT } });
});

afterAll(() => f.stop());

interface Client {
  ws: WebSocket;
  /** Everything heard, except signs of life. */
  got: any[];
  /** Signs of life heard. */
  alive: number;
  closed: { code: number } | null;
  /** How far it is, as an app would keep it. */
  have: Have | null;
  hello(have: Have | null): void;
  /** Heard "now live". */
  live(): Promise<any>;
  close(): Promise<void>;
}

/** An app's side of the connection. `answers`: whether it answers the server's signs of life. */
async function connect(opts: { answers?: boolean; cookie?: string } = {}): Promise<Client> {
  const ws = new WebSocket(`${f.app.url.replace("http", "ws")}/api/ws`, {
    headers: { cookie: opts.cookie ?? f.cookie(), origin: f.app.url },
  } as any);
  const c: Client = {
    ws,
    got: [],
    alive: 0,
    closed: null,
    have: null,
    hello: (have) => ws.send(JSON.stringify({ type: "hello", have })),
    live: () => waitFor(() => c.got.find((m) => m.type === "live")),
    close: async () => {
      ws.close();
      await waitFor(() => c.closed);
    },
  };
  let live = false;
  ws.onmessage = (ev) => {
    const m = JSON.parse(String(ev.data));
    if (m.type === "alive") {
      c.alive++;
      if (opts.answers !== false) ws.send(JSON.stringify({ type: "alive" }));
      return;
    }
    c.got.push(m);
    if (m.type === "fresh") c.have = { list: m.list, seq: m.seq };
    else if (m.type === "live") live = true;
    else if (typeof m.seq === "number") {
      // An app never meets a number it cannot follow.
      expect(follow(c.have, live, m.seq)).toBe("apply");
      c.have = { list: c.have!.list, seq: m.seq };
    }
  };
  ws.onclose = (ev) => {
    c.closed = { code: ev.code };
  };
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  return c;
}

const numbers = (c: Client) => c.got.filter((m) => typeof m.seq === "number" && m.type !== "fresh" && m.type !== "live").map((m) => m.seq);
const say = async (bot: BotDTO, text: string) => {
  await f.api("POST", `/api/bots/${bot.id}/inbox`, { text });
  await f.app.runner.idle(bot.id);
};
const texts = (c: Client) =>
  c.got
    .filter((m) => m.type === "message" && m.message.role === "assistant")
    .map((m) => m.message.content.find((b: any) => b.type === "text")?.text);

describe("the list of changes", () => {
  test("numbers each person's changes from 1, with no holes", () => {
    const changes = new Changes();
    const seq = (json: string) => JSON.parse(json).seq;
    expect(changes.last("u1")).toBe(0);
    expect(seq(changes.add("u1", { type: "routines.changed", botId: "b" }))).toBe(1);
    expect(seq(changes.add("u1", { type: "memories.changed", botId: "b" }))).toBe(2);
    expect(seq(changes.add("u2", { type: "memories.changed", botId: "c" }))).toBe(1);
    expect(changes.last("u1")).toBe(2);
    expect(changes.after("u1", 0)?.map(seq)).toEqual([1, 2]);
    expect(changes.after("u1", 1)?.map(seq)).toEqual([2]);
    expect(changes.after("u1", 2)).toEqual([]);
    // A number this list never gave: nothing can be said about what was missed.
    expect(changes.after("u1", 3)).toBeNull();
    expect(changes.after("u1", -1)).toBeNull();
    expect(changes.after("nobody", 0)).toEqual([]);
    expect(changes.after("nobody", 1)).toBeNull();
  });

  test("a later state of the same thing replaces the earlier one; its number stays taken", () => {
    const changes = new Changes();
    const inbox = (n: number) => ({ type: "inbox" as const, botId: "b", inbox: Array(n).fill({}) as any[] });
    changes.add("u", inbox(1), { key: "inbox:b" });
    changes.add("u", { type: "routines.changed", botId: "b" });
    changes.add("u", inbox(2), { key: "inbox:b" });
    const sent = changes.after("u", 0)!.map((j) => JSON.parse(j));
    expect(sent.map((e) => e.seq)).toEqual([2, 3]);
    expect(sent[1].inbox.length).toBe(2);
    expect(changes.last("u")).toBe(3);
  });

  test("forgets what was sent about a chat that was cleared", () => {
    const changes = new Changes();
    const message = { type: "routines.changed" as const, botId: "b" };
    changes.add("u", message, { scopes: ["thread:b|main"] });
    changes.add("u", message, { scopes: ["thread:b|other"] });
    changes.forget("u", "thread:b|main");
    expect(changes.after("u", 0)!.map((j) => JSON.parse(j).seq)).toEqual([2]);
  });

  test("keeps the recent ones: an app too far behind cannot go on from its number", () => {
    const changes = new Changes();
    for (let i = 0; i < KEEP + 10; i++) changes.add("u", { type: "routines.changed", botId: `b${i}` });
    expect(changes.last("u")).toBe(KEEP + 10);
    expect(changes.after("u", 9)).toBeNull();
    expect(changes.after("u", 10)?.length).toBe(KEEP);
    // And never more than a couple of million characters, however long the answers were.
    const big = new Changes();
    const long = "x".repeat(600_000);
    for (let i = 0; i < 5; i++) big.add("u", { type: "error", botId: "b", message: long });
    expect(big.after("u", 0)).toBeNull();
    expect(big.after("u", 2)?.length).toBe(3);
  });

  test("an app takes the next number, skips what it has, and notices a hole", () => {
    const have = { list: "l", seq: 41 };
    expect(follow(have, true, 42)).toBe("apply");
    expect(follow(have, true, 41)).toBe("old");
    expect(follow(have, true, 7)).toBe("old");
    expect(follow(have, true, 44)).toBe("gap");
    // While it catches up, changes that a later one replaced are left out: numbers may jump.
    expect(follow(have, false, 44)).toBe("apply");
    expect(follow(have, false, 41)).toBe("old");
    expect(follow(null, true, 1)).toBe("gap");
  });
});

describe("the live connection", () => {
  test("an app that has nothing gets everything fresh, then each change with the next number", async () => {
    const bot = await f.bot("First");
    await say(bot, "before");
    const c = await connect();
    // Nothing comes before it has said where it is.
    await f.api("PATCH", `/api/bots/${bot.id}`, { name: "First bot" });
    await Bun.sleep(100);
    expect(c.got).toEqual([]);

    c.hello(null);
    const live = await c.live();
    const fresh = c.got[0];
    expect(c.got.map((m) => m.type)).toEqual(["fresh", "live"]);
    expect(fresh.user.username).toBe("owner");
    expect(fresh.bots.map((b: BotDTO) => b.name)).toEqual(["First bot"]);
    expect(fresh.bots[0].preview.text).toBe("Echo: before");
    expect(fresh.computers.map((x: any) => x.id)).toEqual([f.computerId]);
    expect(fresh.approvals).toEqual([]);
    expect(fresh.vaultRequests).toEqual([]);
    expect(fresh.inbox).toEqual({});
    expect(fresh.seq).toBeGreaterThan(0);
    expect(live.seq).toBe(fresh.seq);
    expect(live.silentMs).toBe(SILENT);

    await say(bot, "after");
    await waitFor(() => texts(c).includes("Echo: after"));
    const seqs = numbers(c);
    expect(seqs.length).toBeGreaterThan(3);
    expect(seqs).toEqual(seqs.map((_, i) => fresh.seq + 1 + i));
    // The bot's words while they stream have no number.
    expect(c.got.filter((m) => m.type === "delta").every((m) => m.seq === undefined)).toBe(true);
    expect(c.got.some((m) => m.type === "delta")).toBe(true);
    await c.close();
  });

  test("an app that was away says its number and gets exactly what it missed, in order", async () => {
    const bot = await f.bot("Away");
    const first = await connect();
    first.hello(null);
    await first.live();
    await say(bot, "one");
    await waitFor(() => texts(first).includes("Echo: one"));
    const have = first.have!;
    await first.close();

    await say(bot, "two");
    await say(bot, "three");

    const back = await connect();
    back.have = have;
    back.hello(have);
    const live = await back.live();
    expect(back.got.some((m) => m.type === "fresh")).toBe(false);
    expect(texts(back)).toEqual(["Echo: two", "Echo: three"]);
    const seqs = numbers(back);
    expect(seqs[0]).toBeGreaterThan(have.seq);
    expect([...seqs].sort((a, b) => a - b)).toEqual(seqs);
    expect(live.seq).toBe(seqs.at(-1));
    // What waits for the bot changed several times meanwhile: only how it is now is sent.
    expect(back.got.filter((m) => m.type === "inbox").length).toBe(1);

    // From there it goes on live, each change the next number.
    await say(bot, "four");
    await waitFor(() => texts(back).includes("Echo: four"));
    const after = numbers(back).filter((n) => n > live.seq);
    expect(after).toEqual(after.map((_, i) => live.seq + 1 + i));

    // An app that missed nothing gets nothing but "now live".
    const same = await connect();
    same.hello(back.have);
    await same.live();
    expect(same.got.map((m) => m.type)).toEqual(["live"]);
    await Promise.all([back.close(), same.close()]);
  });

  test("an app that cannot go on from its number gets a fresh copy", async () => {
    const c = await connect();
    c.hello(null);
    await c.live();
    const have = c.have!;
    await c.close();

    // A number from another run of the server.
    const other = await connect();
    other.hello({ list: "another-run", seq: have.seq });
    await other.live();
    expect(other.got.map((m) => m.type)).toEqual(["fresh", "live"]);
    // A number the server never gave.
    const ahead = await connect();
    ahead.hello({ list: have.list, seq: have.seq + 1000 });
    await ahead.live();
    expect(ahead.got.map((m) => m.type)).toEqual(["fresh", "live"]);
    // Too far behind: more changes than the server keeps.
    const bot = await f.bot("Busy");
    const owner = f.app.store.bot(bot.id)!.user_id;
    for (let i = 0; i < KEEP + 5; i++) f.app.events.toUser(owner, { type: "memories.changed", botId: `x${i}` });
    const behind = await connect();
    behind.hello(have);
    await behind.live();
    expect(behind.got.map((m) => m.type)).toEqual(["fresh", "live"]);
    await Promise.all([other.close(), ahead.close(), behind.close()]);
  });

  test("a bot or a computer that changes is sent as it is now", async () => {
    const c = await connect();
    c.hello(null);
    await c.live();
    const start = c.have!;
    const bot = await f.bot("Shape");
    const made = await waitFor(() => c.got.find((m) => m.type === "bot" && m.bot.id === bot.id));
    expect(made.bot.name).toBe("Shape");
    expect(made.bot.computerId).toBe(f.computerId);
    // The computer lists the bot now.
    await waitFor(() => c.got.find((m) => m.type === "computer" && m.computer.botIds.includes(bot.id)));

    await f.api("PATCH", `/api/bots/${bot.id}`, { name: "Shaped" });
    await waitFor(() => c.got.find((m) => m.type === "bot" && m.bot.name === "Shaped"));

    await f.connect();
    const online = await waitFor(() => c.got.find((m) => m.type === "computer" && m.computer.online));
    expect(online.computer.id).toBe(f.computerId);
    await f.disconnect();
    await waitFor(() => c.got.findLast((m) => m.type === "computer")?.computer.online === false);

    await f.api("DELETE", `/api/bots/${bot.id}`);
    await waitFor(() => c.got.find((m) => m.type === "bot.removed" && m.botId === bot.id));
    await waitFor(() => c.got.findLast((m) => m.type === "computer")?.computer.botIds.includes(bot.id) === false);
    // An app that was away all that time is not sent a bot that is gone, only that it is gone,
    // and the computer once, as it is now.
    const late = await connect();
    late.have = start;
    late.hello(start);
    await late.live();
    expect(late.got.some((m) => m.type === "fresh")).toBe(false);
    expect(late.got.some((m) => m.type === "bot" && m.bot.id === bot.id)).toBe(false);
    expect(late.got.filter((m) => m.type === "bot.removed" && m.botId === bot.id).length).toBe(1);
    const computers = late.got.filter((m) => m.type === "computer");
    expect(computers.length).toBe(1);
    expect(computers[0].computer).toMatchObject({ id: f.computerId, online: false });
    expect(computers[0].computer.botIds).not.toContain(bot.id);
    await Promise.all([c.close(), late.close()]);
  });

  test("a cleared chat's messages are not sent again", async () => {
    const bot = await f.bot("Cleared");
    const c = await connect();
    c.hello(null);
    await c.live();
    const have = c.have!;
    await c.close();
    await say(bot, "secret words");
    expect((await f.api("DELETE", `/api/bots/${bot.id}/messages`)).status).toBe(204);
    await say(bot, "kept");

    const back = await connect();
    back.have = have;
    back.hello(have);
    await back.live();
    expect(JSON.stringify(back.got)).not.toContain("secret words");
    expect(back.got.some((m) => m.type === "messages.cleared" && m.botId === bot.id)).toBe(true);
    expect(texts(back)).toEqual(["Echo: kept"]);
    await back.close();
  });

  test("an app that connects in the middle of an answer is told the words so far", async () => {
    const bot = await f.bot("Talker");
    const long = Array.from({ length: 60 }, (_, i) => `word${i}`).join(" ");
    const heard: string[] = [];
    const stop = f.app.events.listen((_user, e) => {
      if (e.type === "delta" && e.botId === bot.id) heard.push(e.text);
    });
    await f.api("POST", `/api/bots/${bot.id}/inbox`, { text: `/say ${long}` });
    await waitFor(() => heard.length >= 3);
    const c = await connect();
    c.hello(null);
    const live = await c.live();
    const fresh = c.got.find((m) => m.type === "fresh");
    expect(fresh.bots.find((b: BotDTO) => b.id === bot.id).state).toBe("running");
    const words = live.words.find((w: any) => w.botId === bot.id);
    expect(words.threadId).toBe("main");
    expect(words.text.length).toBeGreaterThan(0);
    expect(long.startsWith(words.text)).toBe(true);
    // With what comes after, the words are whole.
    await f.app.runner.idle(bot.id);
    await waitFor(() => texts(c).includes(long));
    const rest = c.got
      .filter((m) => m.type === "delta" && m.botId === bot.id)
      .map((m) => m.text)
      .join("");
    expect(words.text + rest).toBe(long);
    stop();
    // Said: the words are a message now, and no longer "so far".
    const after = await connect();
    after.hello(null);
    expect((await after.live()).words).toEqual([]);
    await Promise.all([c.close(), after.close()]);
  });

  test("both sides give a sign of life; an app that says nothing is let go", async () => {
    const quiet = await connect({ answers: false });
    const lively = await connect();
    quiet.hello(null);
    lively.hello(null);
    await quiet.live();
    await waitFor(() => quiet.closed, SILENT * 4);
    expect(quiet.closed?.code).toBe(4000);
    expect(quiet.alive).toBeGreaterThanOrEqual(2);
    // The one that answers stays, well past the time the other was given.
    await Bun.sleep(SILENT * 2);
    expect(lively.closed).toBeNull();
    expect(lively.alive).toBeGreaterThanOrEqual(5);
    await lively.close();
  });

  test("only the person's own apps hear their changes", async () => {
    const other = f.app.store.createUser("other", await Bun.password.hash("password123"), false);
    const cookie = `${SESSION_COOKIE}=${f.app.store.createSession(other.id, 60_000)}`;
    const stranger = await connect({ cookie });
    stranger.hello(null);
    await stranger.live();
    expect(stranger.got[0].bots).toEqual([]);
    const before = stranger.got.length;
    const bot = await f.bot("Mine");
    await say(bot, "private");
    await Bun.sleep(100);
    expect(stranger.got.length).toBe(before);
    await stranger.close();
  });
});
