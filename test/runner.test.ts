import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Models } from "../src/server/agent/providers/index.ts";
import type { ModelProvider, TurnRequest, TurnResult } from "../src/server/agent/providers/types.ts";
import { Runner } from "../src/server/agent/runner.ts";
import { loadConfig } from "../src/server/config.ts";
import { type BotRow, Store, sha256 } from "../src/server/db.ts";
import { Events } from "../src/server/events.ts";
import { Hub } from "../src/server/hub.ts";
import type { ModelOption, ServerEvent } from "../src/shared/api.ts";

/** A provider whose replies the test scripts turn by turn. */
class ScriptedProvider implements ModelProvider {
  readonly id = "scripted";
  readonly label = "Scripted";
  requests: TurnRequest[] = [];
  constructor(private replies: ((req: TurnRequest) => Promise<TurnResult> | TurnResult)[]) {}
  async listModels(): Promise<ModelOption[]> {
    return [];
  }
  async turn(req: TurnRequest): Promise<TurnResult> {
    this.requests.push(req);
    const next = this.replies.shift();
    if (!next) return { content: [{ type: "text", text: "done" }], stopReason: "end_turn" };
    return next(req);
  }
}

let store: Store;
let events: Events;
let hub: Hub;
let models: Models;
let runner: Runner;
let bot: BotRow;
let seen: ServerEvent[];

beforeEach(() => {
  store = new Store(":memory:");
  events = new Events();
  seen = [];
  events.listen((_u, e) => seen.push(e));
  hub = new Hub(store, events);
  models = new Models({ ...loadConfig({}), mockModel: true });
  runner = new Runner(store, hub, events, models);
  const user = store.createUser("alice", "x", true);
  bot = store.createBot({
    user_id: user.id,
    name: "Helper",
    color: "#336699",
    instructions: "Be brief.",
    model: "mock/scripted",
    effort: "high",
    computer_id: null,
    workspace: "~/OpenBot/helper",
    perm_shell: "ask",
    perm_write: "ask",
  });
});

afterEach(() => {
  hub.stop();
  store.close();
});

const roles = () => store.messages(bot.id).map((m) => m.role);
const contents = () => store.messages(bot.id).map((m) => JSON.parse(m.content_json));

async function send(text: string) {
  runner.submit(bot, text, { source: "chat", timezone: "Europe/Rome" });
  await runner.idle(bot.id);
}

describe("runner", () => {
  test("answers a chat message with a context block first", async () => {
    await send("hello");
    expect(roles()).toEqual(["user", "assistant"]);
    const [user, assistant] = contents();
    expect(user[0].text).toContain("<openbot-context>");
    expect(user[0].text).toContain("computer: none bound");
    expect(user[0].text).toContain("Europe/Rome");
    expect(user[1].text).toBe("hello");
    expect(assistant[0].text).toBe("Echo: hello");
    expect(runner.state(bot.id)).toBe("idle");
    expect(store.userById(bot.user_id)?.timezone).toBe("Europe/Rome");
  });

  test("server tools run without a computer", async () => {
    await send("/remember the user likes tea");
    expect(store.memories(bot.id).map((m) => m.text)).toEqual(["the user likes tea"]);
    expect(roles()).toEqual(["user", "assistant", "user", "assistant"]);
    expect(seen.some((e) => e.type === "memories.changed")).toBe(true);
  });

  test("computer tools fail clearly when no computer is bound", async () => {
    await send("/sh ls");
    const toolResult = contents()[2][0];
    expect(toolResult.type).toBe("tool_result");
    expect(toolResult.is_error).toBe(true);
    expect(toolResult.content[0].text).toContain("No computer is bound");
  });

  test("an offline computer fails at once and never asks for approval", async () => {
    const computer = store.createComputer(bot.user_id, "laptop", sha256("t"));
    store.updateBot(bot.id, { computer_id: computer.id });
    bot = store.bot(bot.id)!;
    await send("/sh ls");
    const toolResult = contents()[2][0];
    expect(toolResult.content[0].text).toContain('"laptop" is offline');
    expect(seen.some((e) => e.type === "approval")).toBe(false);
  });

  test("a message sent mid-run rides along with the tool results", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const provider = new ScriptedProvider([
      async () => {
        await gate;
        return { content: [{ type: "tool_use", id: "toolu_1", name: "memory_save", input: { text: "x" } }], stopReason: "tool_use" };
      },
    ]);
    models.add(provider);
    store.updateBot(bot.id, { model: "scripted/any" });
    bot = store.bot(bot.id)!;

    runner.submit(bot, "first", { source: "chat" });
    await Bun.sleep(5);
    runner.submit(bot, "second", { source: "chat" });
    release();
    await runner.idle(bot.id);

    const toolResults = contents()[2];
    expect(toolResults[0].type).toBe("tool_result");
    expect(toolResults[1].text).toContain("[The user sent this while you were working]\nsecond");
    expect(provider.requests.length).toBe(2);
  });

  test("keeps a bot's words so far while it says them, and no longer once they are a message", async () => {
    let goOn = () => {};
    const midway = new Promise<void>((r) => {
      goOn = r;
    });
    const provider = new ScriptedProvider([
      async (req) => {
        req.onThinking("Let me see. ");
        req.onText("I will ");
        req.onText("remember it.");
        await midway;
        return {
          content: [
            { type: "text", text: "I will remember it." },
            { type: "tool_use", id: "toolu_1", name: "memory_save", input: { text: "x" } },
          ],
          stopReason: "tool_use",
        };
      },
    ]);
    models.add(provider);
    store.updateBot(bot.id, { model: "scripted/any" });
    bot = store.bot(bot.id)!;
    // What an app that connects just then would be told, at each message and while the tool runs.
    const told: unknown[] = [];
    events.listen((_u, e) => {
      if (e.type === "message" || e.type === "memories.changed") told.push(runner.words(bot.user_id));
    });

    runner.submit(bot, "remember x", { source: "chat" });
    await Bun.sleep(5);
    expect(runner.words(bot.user_id)).toEqual([{ botId: bot.id, threadId: "main", text: "I will remember it.", thinking: "Let me see. " }]);
    expect(runner.words("someone-else")).toEqual([]);
    goOn();
    await runner.idle(bot.id);
    expect(roles()).toEqual(["user", "assistant", "user", "assistant"]);
    // The words are a message from the moment it is stored: never both.
    expect(told.length).toBe(5);
    expect(told.slice(1)).toEqual([[], [], [], []]);
    expect(runner.words(bot.user_id)).toEqual([]);
  });

  test("a provider error is reported once and does not loop", async () => {
    const provider = new ScriptedProvider([
      () => {
        throw new Error("boom");
      },
    ]);
    models.add(provider);
    store.updateBot(bot.id, { model: "scripted/any" });
    bot = store.bot(bot.id)!;
    await send("hi");
    expect(roles()).toEqual(["user", "notice"]);
    expect(contents()[1][0].text).toBe("Error: boom");
  });

  test("stop cancels a run and keeps the history valid", async () => {
    const provider = new ScriptedProvider([
      (req) =>
        new Promise((_resolve, reject) => {
          req.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        }),
    ]);
    models.add(provider);
    store.updateBot(bot.id, { model: "scripted/any" });
    bot = store.bot(bot.id)!;
    runner.submit(bot, "long task", { source: "chat" });
    await Bun.sleep(5);
    expect(runner.stop(bot.id)).toBe(true);
    await runner.idle(bot.id);
    expect(roles()).toEqual(["user", "notice"]);
    expect(contents()[1][0].text).toBe("Stopped.");
  });

  test("startup repairs a tool call left without a result", () => {
    store.addMessage(bot.id, "user", [{ type: "text", text: "do it" }]);
    store.addMessage(bot.id, "assistant", [{ type: "tool_use", id: "toolu_9", name: "shell", input: { command: "ls" } }]);
    runner.start();
    expect(roles()).toEqual(["user", "assistant", "user"]);
    expect(contents()[2][0]).toMatchObject({ type: "tool_result", tool_use_id: "toolu_9", is_error: true });
  });
});

describe("threads", () => {
  const replies: [string, string][] = [];
  const failures: [string, string][] = [];
  beforeEach(() => {
    replies.length = 0;
    failures.length = 0;
    runner.addThreadHandler({
      prefix: "test:",
      title: (_b, id) => `Test ${id.slice(5)}`,
      systemNote: (_b, id) => `# This conversation\nYou are in test thread ${id}.`,
      onReply: (_b, id, text) => replies.push([id, text]),
      onFailure: (_b, id, reason) => failures.push([id, reason]),
    });
  });

  test("threads keep separate histories and run one at a time, oldest input first", async () => {
    const order: string[] = [];
    const provider = new ScriptedProvider([]);
    provider.turn = async (req) => {
      const last = req.messages[req.messages.length - 1].content.at(-1).text;
      order.push(last);
      await Bun.sleep(5);
      return { content: [{ type: "text", text: `re: ${last}` }], stopReason: "end_turn" };
    };
    models.add(provider);
    store.updateBot(bot.id, { model: "scripted/any" });
    bot = store.bot(bot.id)!;

    runner.submit(bot, "in test", { source: "call" }, "test:1");
    runner.submit(bot, "in main", { source: "chat" });
    await runner.idle(bot.id);

    expect(order).toEqual(["in test", "in main"]);
    expect(store.messages(bot.id).map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(store.messages(bot.id, { threadId: "test:1" }).map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(replies).toEqual([["test:1", "re: in test"]]);
    expect(runner.threadTitle(bot, "test:1")).toBe("Test 1");
  });

  test("the thread's note joins the system prompt", async () => {
    const provider = new ScriptedProvider([]);
    models.add(provider);
    store.updateBot(bot.id, { model: "scripted/any" });
    bot = store.bot(bot.id)!;
    runner.submit(bot, "hi", { source: "call" }, "test:7");
    await runner.idle(bot.id);
    expect(provider.requests[0].system).toContain("You are in test thread test:7.");
    runner.submit(bot, "hi", { source: "chat" });
    await runner.idle(bot.id);
    expect(provider.requests[1].system).not.toContain("test thread");
  });

  test("a failure in one thread is reported to its handler and does not block the others", async () => {
    const provider = new ScriptedProvider([
      () => {
        throw new Error("boom");
      },
    ]);
    models.add(provider);
    store.updateBot(bot.id, { model: "scripted/any" });
    bot = store.bot(bot.id)!;
    runner.submit(bot, "first", { source: "call" }, "test:2");
    runner.submit(bot, "second", { source: "chat" });
    await runner.idle(bot.id);
    expect(failures).toEqual([["test:2", "boom"]]);
    expect(store.messages(bot.id).map((m) => m.role)).toEqual(["user", "assistant"]);
  });

  test("stop tells every waiting thread and keeps their input unanswered", async () => {
    const provider = new ScriptedProvider([
      (req) =>
        new Promise((_r, reject) => {
          req.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        }),
    ]);
    models.add(provider);
    store.updateBot(bot.id, { model: "scripted/any" });
    bot = store.bot(bot.id)!;
    runner.submit(bot, "long job", { source: "call" }, "test:3");
    runner.submit(bot, "also waiting", { source: "call" }, "test:4");
    await Bun.sleep(5);
    expect(runner.activeThread(bot.id)).toBe("test:3");
    runner.stop(bot.id);
    await runner.idle(bot.id);
    expect(failures.map((f) => f[0]).sort()).toEqual(["test:3", "test:4"]);
    expect(store.inbox(bot.id)).toHaveLength(0);
    expect(store.messages(bot.id, { threadId: "test:4" }).map((m) => m.role)).toEqual(["user"]);
    expect(store.messages(bot.id, { threadId: "test:3" }).map((m) => m.role)).toEqual(["user", "notice"]);
  });

  test("approvals belong to the thread that asked", async () => {
    const computer = store.createComputer(bot.user_id, "box", sha256("t2"));
    store.updateBot(bot.id, { computer_id: computer.id });
    bot = store.bot(bot.id)!;
    // Pretend the computer is online so the approval card is created.
    (hub as any).conns.set(computer.id, { ws: { send() {}, close() {} }, lastHeard: Date.now(), ready: true });
    runner.submit(bot, "/sh ls", { source: "call" }, "test:5");
    const approval = await new Promise<any>((resolve) => {
      const off = events.listen((_u, e) => {
        if (e.type === "approval") {
          off();
          resolve(e.approval);
        }
      });
    });
    expect(approval.threadId).toBe("test:5");
    runner.stop(bot.id);
    await runner.idle(bot.id);
    (hub as any).conns.delete(computer.id);
  });
});
