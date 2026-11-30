import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Calls } from "../src/server/agent/calls.ts";
import { findMentions, GroupError, Groups, MAX_ROUND_REPLIES } from "../src/server/agent/groups.ts";
import { Models } from "../src/server/agent/providers/index.ts";
import type { ModelProvider, TurnRequest, TurnResult } from "../src/server/agent/providers/types.ts";
import { Runner } from "../src/server/agent/runner.ts";
import { loadConfig } from "../src/server/config.ts";
import { type BotRow, type ChatRow, Store } from "../src/server/db.ts";
import { Events } from "../src/server/events.ts";
import { Hub } from "../src/server/hub.ts";
import type { ModelOption } from "../src/shared/api.ts";

let store: Store;
let hub: Hub;
let models: Models;
let runner: Runner;
let groups: Groups;
let userId: string;

function makeBot(name: string, model = "mock/scripted"): BotRow {
  return store.createBot({
    user_id: userId,
    name,
    color: "#000",
    instructions: `${name} role`,
    model,
    effort: "high",
    computer_id: null,
    workspace: `~/OpenBot/${name}`,
    perm_shell: "ask",
    perm_write: "ask",
  });
}

beforeEach(() => {
  store = new Store(":memory:");
  const events = new Events();
  hub = new Hub(store, events);
  models = new Models({ ...loadConfig({}), mockModel: true });
  runner = new Runner(store, hub, events, models);
  const calls = new Calls(store, runner, hub, events);
  runner.calls = calls;
  runner.addThreadHandler(calls);
  groups = new Groups(store, runner, events);
  runner.addThreadHandler(groups);
  userId = store.createUser("alex", "x", true).id;
});

afterEach(() => {
  hub.stop();
  store.close();
});

async function settle() {
  for (let i = 0; i < 400; i++) {
    await Bun.sleep(5);
    const bots = store.botsOf(userId);
    if (bots.every((b) => runner.state(b.id) === "idle" && store.inbox(b.id).length === 0)) return;
  }
  throw new Error("bots did not settle");
}

const transcript = (chat: ChatRow) => store.chatMessages(chat.id).map((m) => `${groups.dto(m).author.name || "-"}: ${m.text}`);

describe("mentions", () => {
  test("names match case-insensitively at word boundaries", () => {
    const [ops, data, dataBot] = ["Ops", "Data", "Data Bot"].map((n) => makeBot(n));
    expect(findMentions("@ops can you check?", [ops, data])).toEqual([ops.id]);
    expect(findMentions("email me@ops.dev", [ops])).toEqual([]);
    expect(findMentions("@Opsy hi", [ops])).toEqual([]);
    expect(findMentions("@Data Bot and @Ops", [ops, data, dataBot])).toEqual([dataBot.id, ops.id]);
    expect(findMentions("thanks @all", [ops, data])).toEqual([ops.id, data.id]);
  });
});

describe("group chats", () => {
  test("a chat has 2 to 8 of the user's own bots and a lead among them", () => {
    const bots = ["A", "B", "C", "D", "E", "F", "G", "H", "I"].map((n) => makeBot(n));
    expect(() => groups.create(userId, "x", [bots[0].id])).toThrow(GroupError);
    expect(() =>
      groups.create(
        userId,
        "x",
        bots.map((b) => b.id),
      ),
    ).toThrow("2 to 8");
    expect(() => groups.create(userId, "x", [bots[0].id, bots[1].id], bots[2].id)).toThrow("lead must be a member");
    const other = store.createUser("eve", "x", false);
    const foreign = store.createBot({ ...store.bot(bots[0].id)!, user_id: other.id });
    expect(() => groups.create(userId, "x", [bots[0].id, foreign.id])).toThrow("No such bot");
    const chat = groups.create(userId, "Launch", [bots[0].id, bots[1].id]);
    expect(groups.lead(chat)?.id).toBe(bots[0].id);
  });

  test("a message with no mention goes to the lead only", async () => {
    const lead = makeBot("Lead");
    const ops = makeBot("Ops");
    const chat = groups.create(userId, "Launch", [lead.id, ops.id]);
    groups.post(chat, "hello team", userId);
    await settle();
    expect(transcript(chat)).toEqual(["alex: hello team", "Lead: Echo: hello team"]);
    expect(store.messages(ops.id, { threadId: `chat:${chat.id}` })).toHaveLength(0);
    // The lead's own thread shows what it was given.
    const input = JSON.parse(store.messages(lead.id, { threadId: `chat:${chat.id}` })[0].content_json);
    expect(input[1].text).toBe('[Group chat "Launch"]\nalex (your user): hello team');
  });

  test("a mentioned bot answers instead of the lead", async () => {
    const lead = makeBot("Lead");
    const ops = makeBot("Ops");
    const chat = groups.create(userId, "Launch", [lead.id, ops.id]);
    groups.post(chat, "@Ops status?", userId);
    await settle();
    expect(transcript(chat)).toEqual(["alex: @Ops status?", "Ops: Echo: @Ops status?"]);
  });

  test("a bot hands work to another bot by mentioning it, and bots catch up on what they missed", async () => {
    class Handoff implements ModelProvider {
      readonly id = "handoff";
      readonly label = "Handoff";
      async listModels(): Promise<ModelOption[]> {
        return [];
      }
      async turn(): Promise<TurnResult> {
        return { content: [{ type: "text", text: "@Ops /remember the release is on Friday" }], stopReason: "end_turn" };
      }
    }
    models.add(new Handoff());
    const lead = makeBot("Lead", "handoff/x");
    const ops = makeBot("Ops");
    const chat = groups.create(userId, "Launch", [lead.id, ops.id]);
    groups.post(chat, "please plan the release", userId);
    await settle();
    expect(store.memories(ops.id).map((m) => m.text)).toEqual(["the release is on Friday"]);
    const lines = transcript(chat);
    expect(lines[1]).toBe("Lead: @Ops /remember the release is on Friday");
    expect(lines[2]).toStartWith("Ops: Tool result:");

    // Ops saw the user's message and the lead's handoff in one input.
    const thread = `chat:${chat.id}`;
    const first = JSON.parse(store.messages(ops.id, { threadId: thread })[0].content_json)[1].text;
    expect(first).toBe('[Group chat "Launch"]\nalex (your user): please plan the release\nLead: @Ops /remember the release is on Friday');

    // Next time Ops gets only what is new.
    groups.post(chat, "@Ops thanks", userId);
    await settle();
    const inputs = store
      .messages(ops.id, { threadId: thread })
      .filter((m) => m.role === "user")
      .map((m) => JSON.parse(m.content_json))
      .filter((c) => c[0].type === "text");
    expect(inputs.at(-1)![1].text).toBe('[Group chat "Launch"]\nalex (your user): @Ops thanks');
  });

  test("a new member sees only what is said after it joins", async () => {
    const lead = makeBot("Lead");
    const ops = makeBot("Ops");
    const late = makeBot("Late");
    const chat = groups.create(userId, "Launch", [lead.id, ops.id]);
    groups.post(chat, "secret plans", userId);
    await settle();
    groups.addMember(chat, late.id, userId);
    groups.post(chat, "@Late welcome", userId);
    await settle();
    const input = JSON.parse(store.messages(late.id, { threadId: `chat:${chat.id}` })[0].content_json)[1].text;
    expect(input).toBe('[Group chat "Launch"]\nalex (your user): @Late welcome');
  });

  test("bots that keep mentioning each other pause after the reply limit", async () => {
    class PingPong implements ModelProvider {
      readonly id = "pingpong";
      readonly label = "PingPong";
      async listModels(): Promise<ModelOption[]> {
        return [];
      }
      async turn(req: TurnRequest): Promise<TurnResult> {
        const me = /You are (\w+)/.exec(req.system)![1];
        return { content: [{ type: "text", text: `@${me === "Ping" ? "Pong" : "Ping"} your turn` }], stopReason: "end_turn" };
      }
    }
    models.add(new PingPong());
    const ping = makeBot("Ping", "pingpong/x");
    const pong = makeBot("Pong", "pingpong/x");
    const chat = groups.create(userId, "Loop", [ping.id, pong.id]);
    groups.post(chat, "start", userId);
    await settle();
    const msgs = store.chatMessages(chat.id);
    expect(msgs.filter((m) => m.author_kind === "bot")).toHaveLength(MAX_ROUND_REPLIES);
    expect(msgs.at(-1)!.author_kind).toBe("notice");
    expect(msgs.at(-1)!.text).toContain("paused");

    // A new user message starts a new round.
    groups.post(chat, "again", userId);
    await settle();
    expect(store.chatMessages(chat.id).filter((m) => m.author_kind === "bot")).toHaveLength(MAX_ROUND_REPLIES * 2);
  });

  test("failures and stops show up in the chat", async () => {
    class Fails implements ModelProvider {
      readonly id = "fails";
      readonly label = "Fails";
      async listModels(): Promise<ModelOption[]> {
        return [];
      }
      async turn(): Promise<TurnResult> {
        throw new Error("model overloaded");
      }
    }
    class Hangs implements ModelProvider {
      readonly id = "hangs";
      readonly label = "Hangs";
      async listModels(): Promise<ModelOption[]> {
        return [];
      }
      turn(req: TurnRequest): Promise<TurnResult> {
        return new Promise((_r, reject) => req.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
      }
    }
    models.add(new Fails());
    models.add(new Hangs());
    const broken = makeBot("Broken", "fails/x");
    const slow = makeBot("Slow", "hangs/x");
    const chat = groups.create(userId, "Trouble", [broken.id, slow.id]);
    groups.post(chat, "hi", userId);
    await settle();
    expect(transcript(chat).at(-1)).toBe("-: Broken could not answer: model overloaded.");

    groups.post(chat, "@Slow take your time", userId);
    await Bun.sleep(20);
    expect(groups.stop(chat, userId)).toBe(true);
    await settle();
    expect(transcript(chat).at(-1)).toBe("-: Slow stopped.");
    expect(groups.stop(chat, userId)).toBe(false);
  });

  test("members can leave, but a chat keeps at least two; the lead passes on", () => {
    const [a, b, c] = ["A", "B", "C"].map((n) => makeBot(n));
    const chat = groups.create(userId, "Trio", [a.id, b.id, c.id], a.id);
    groups.removeMember(chat, a.id, userId);
    expect(groups.lead(store.chat(chat.id)!)?.id).toBe(b.id);
    expect(() => groups.removeMember(store.chat(chat.id)!, b.id, userId)).toThrow("at least 2");
  });

  test("deleting a chat removes the members' threads for it", async () => {
    const lead = makeBot("Lead");
    const ops = makeBot("Ops");
    const chat = groups.create(userId, "Gone", [lead.id, ops.id]);
    groups.post(chat, "hello", userId);
    await settle();
    groups.delete(chat);
    expect(store.chat(chat.id)).toBeNull();
    expect(store.messages(lead.id, { threadId: `chat:${chat.id}` })).toHaveLength(0);
  });
});
