import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createProviderEntry, Models } from "../src/server/agent/models.ts";
import { Runner } from "../src/server/agent/runner.ts";
import { loadConfig } from "../src/server/config.ts";
import { type BotRow, Store, sha256 } from "../src/server/db.ts";
import { messageDTO } from "../src/server/dto.ts";
import { Events } from "../src/server/events.ts";
import { Hub } from "../src/server/hub.ts";
import type { ServerEvent } from "../src/shared/api.ts";
import { storeChat, toolCall, userMessage } from "./fixtures/messages.ts";
import { type Step, scriptedModel } from "./fixtures/scripted-model.ts";

/** Gives the bot a model whose turns the test scripts. */
function scripted(steps: Step[]) {
  const model = scriptedModel(steps);
  models.add(model.entry);
  store.updateBot(bot.id, { model: "scripted/any" });
  bot = store.bot(bot.id)!;
  return model;
}

/** The last line of the last user message a request carried (pi keeps a message's texts as one). */
const lastWords = (context: { messages: readonly any[] }) => {
  const user = [...context.messages].reverse().find((m) => m.role === "user");
  const parts = typeof user?.content === "string" ? [{ type: "text", text: user.content }] : (user?.content ?? []);
  return String(parts.filter((c: any) => c.type === "text").at(-1)?.text ?? "")
    .split("\n")
    .at(-1) as string;
};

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

/** The rows a chat shows (the store gives no others), and what each holds: pi's message, or a notice's parts. */
const shown = (threadId = "main") => store.messages(bot.id, { threadId });
const roles = () => shown().map((m) => m.role);
const contents = () =>
  shown().map((m) => {
    const stored = JSON.parse(m.content_json);
    return stored.type === "message" ? stored.message : stored;
  });

async function send(text: string) {
  runner.submit(bot, text, { source: "chat", timezone: "Europe/Rome" });
  await runner.idle(bot.id);
}

describe("runner", () => {
  test("answers a chat message with a context block first", async () => {
    await send("hello");
    expect(roles()).toEqual(["user", "assistant"]);
    // pi keeps one text; the apps get its parts back as they were given.
    const [user, assistant] = shown().map(messageDTO);
    expect(user.content[0].text).toContain("<openbot-context>");
    expect(user.content[0].text).toContain("computer: none bound");
    expect(user.content[0].text).toContain("Europe/Rome");
    expect(user.content[1].text).toBe("hello");
    expect(assistant.content[0].text).toBe("Echo: hello");
    expect(runner.state(bot.id)).toBe("idle");
    expect(store.userById(bot.user_id)?.timezone).toBe("Europe/Rome");
  });

  test("server tools run without a computer", async () => {
    await send("/remember the user likes tea");
    expect(store.memories(bot.id).map((m) => m.text)).toEqual(["the user likes tea"]);
    expect(roles()).toEqual(["user", "assistant", "toolResult", "assistant"]);
    expect(seen.some((e) => e.type === "memories.changed")).toBe(true);
  });

  test("computer tools fail clearly when no computer is bound", async () => {
    await send("/sh ls");
    const toolResult = contents()[2];
    expect(toolResult.role).toBe("toolResult");
    expect(toolResult.isError).toBe(true);
    expect(toolResult.content[0].text).toContain("No computer is bound");
  });

  test("an offline computer fails at once and never asks for approval", async () => {
    const computer = store.createComputer(bot.user_id, "laptop", sha256("t"));
    store.updateBot(bot.id, { computer_id: computer.id });
    bot = store.bot(bot.id)!;
    await send("/sh ls");
    const toolResult = contents()[2];
    expect(toolResult.content[0].text).toContain('"laptop" is offline');
    expect(seen.some((e) => e.type === "approval")).toBe(false);
  });

  test("a message sent mid-run follows the tool results, as the user's next message", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const provider = scripted([
      async () => {
        await gate;
        return { calls: [{ id: "toolu_1", name: "memory_save", input: { text: "x" } }] };
      },
    ]);

    runner.submit(bot, "first", { source: "chat" });
    await Bun.sleep(5);
    runner.submit(bot, "second", { source: "chat" });
    release();
    await runner.idle(bot.id);

    expect(roles()).toEqual(["user", "assistant", "toolResult", "user", "assistant"]);
    expect(contents()[3].content[0].text).toContain("[The user sent this while you were working]\nsecond");
    // The next request carried it, after the tool's result.
    expect(provider.requests.length).toBe(2);
    expect(lastWords(provider.requests[1] as never)).toContain("second");
  });

  test("keeps a bot's words so far while it says them, and no longer once they are a message", async () => {
    let goOn = () => {};
    const midway = new Promise<void>((r) => {
      goOn = r;
    });
    scripted([
      async (turn) => {
        turn.thinking("Let me see. ");
        turn.text("I will ");
        turn.text("remember it.");
        await midway;
        return { calls: [{ id: "toolu_1", name: "memory_save", input: { text: "x" } }] };
      },
    ]);
    // What an app that connects just then would be told, at each message and while the tool runs.
    const told: unknown[] = [];
    events.listen((_u, e) => {
      // Each message a chat shows (pi's own entries are not told), and the memory saved while the tool runs.
      if (e.type === "message" || e.type === "memories.changed") told.push(runner.words(bot.user_id));
    });

    runner.submit(bot, "remember x", { source: "chat" });
    await Bun.sleep(5);
    expect(runner.words(bot.user_id)).toEqual([{ botId: bot.id, threadId: "main", text: "I will remember it.", thinking: "Let me see. " }]);
    expect(runner.words("someone-else")).toEqual([]);
    goOn();
    await runner.idle(bot.id);
    expect(roles()).toEqual(["user", "assistant", "toolResult", "assistant"]);
    // The words are a message from the moment it is stored: never both.
    expect(told.length).toBe(5);
    expect(told.slice(1)).toEqual([[], [], [], []]);
    expect(runner.words(bot.user_id)).toEqual([]);
  });

  test("a provider error is reported once and does not loop", async () => {
    scripted([
      () => {
        throw new Error("boom");
      },
    ]);
    await send("hi");
    expect(roles()).toEqual(["user", "notice"]);
    expect(contents()[1][0].text).toBe("Error: boom");
  });

  test("stop cancels a run and keeps the history valid", async () => {
    // A turn that never ends by itself.
    scripted([() => new Promise(() => {})]);
    runner.submit(bot, "long task", { source: "chat" });
    await Bun.sleep(5);
    expect(runner.stop(bot.id)).toBe(true);
    await runner.idle(bot.id);
    expect(roles()).toEqual(["user", "notice"]);
    expect(contents()[1][0].text).toBe("Stopped.");
  });

  test("startup repairs a tool call left without a result", () => {
    storeChat(store, bot.id, [userMessage("do it"), toolCall("toolu_9", "shell", { command: "ls" })]);
    runner.start();
    expect(roles()).toEqual(["user", "assistant", "toolResult"]);
    expect(contents()[2]).toMatchObject({ role: "toolResult", toolCallId: "toolu_9", isError: true });
  });
});

describe("a turn as pi sends it", () => {
  /** An OpenAI-compatible service that answers "OK" and keeps what it was sent, and the key it came with. */
  const sent: any[] = [];
  const keys: (string | null)[] = [];
  let service: ReturnType<typeof Bun.serve>;
  beforeEach(() => {
    sent.length = 0;
    keys.length = 0;
    service = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        keys.push(req.headers.get("authorization"));
        sent.push(await req.json());
        const chunk = (delta: object, finish: string | null = null) =>
          `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 0, model: "m", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
        return new Response(`${chunk({ role: "assistant", content: "OK" })}${chunk({}, "stop")}data: [DONE]\n\n`, {
          headers: { "content-type": "text/event-stream" },
        });
      },
    });
    models.add(
      createProviderEntry({
        id: "fake",
        type: "openai-chat",
        label: "Fake",
        apiKey: "k",
        baseUrl: `http://127.0.0.1:${service.port}/v1`,
        models: ["m"],
      }),
    );
  });
  afterEach(() => service.stop(true));

  test("a request offers the bot's tools as they are then, with its instructions", async () => {
    store.updateBot(bot.id, { model: "fake/m" });
    bot = store.bot(bot.id)!;
    await send("hello");
    expect(sent).toHaveLength(1);
    const names = (sent[0].tools ?? []).map((t: any) => t.function.name);
    // No computer: the server's tools and the basic ones (which say so), nothing a computer must offer.
    expect(names).toContain("memory_save");
    expect(names).toContain("shell");
    for (const name of ["browser", "computer", "code_agent", "hand_over"]) expect(names).not.toContain(name);
    expect(JSON.stringify(sent[0].messages[0])).toContain("Be brief.");
    // The admin's key, as the provider was set up with it.
    expect(keys).toEqual(["Bearer k"]);
    expect(contents().at(-1).content[0].text).toBe("OK");
  });

  test("a model changed during a run is the one the next turn asks", async () => {
    const first = scripted([
      () => {
        store.updateBot(bot.id, { model: "fake/m" });
        return { calls: [{ id: "toolu_1", name: "memory_save", input: { text: "x" } }] };
      },
    ]);
    await send("remember x");
    expect(first.requests).toHaveLength(1);
    expect(sent).toHaveLength(1);
    expect(roles()).toEqual(["user", "assistant", "toolResult", "assistant"]);
    expect(contents()[3]).toMatchObject({ provider: "fake", model: "m" });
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
    const answer = async (turn: { context: any }) => {
      const last = lastWords(turn.context);
      order.push(last);
      await Bun.sleep(5);
      return { text: `re: ${last}` };
    };
    scripted([answer, answer]);

    runner.submit(bot, "in test", { source: "call" }, "test:1");
    runner.submit(bot, "in main", { source: "chat" });
    await runner.idle(bot.id);

    expect(order).toEqual(["in test", "in main"]);
    expect(shown().map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(shown("test:1").map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(replies).toEqual([["test:1", "re: in test"]]);
    expect(runner.threadTitle(bot, "test:1")).toBe("Test 1");
  });

  test("the thread's note joins the system prompt", async () => {
    const provider = scripted([]);
    runner.submit(bot, "hi", { source: "call" }, "test:7");
    await runner.idle(bot.id);
    expect(JSON.stringify(provider.requests[0])).toContain("You are in test thread test:7.");
    runner.submit(bot, "hi", { source: "chat" });
    await runner.idle(bot.id);
    expect(JSON.stringify(provider.requests[1])).not.toContain("test thread");
  });

  test("a failure in one thread is reported to its handler and does not block the others", async () => {
    scripted([
      () => {
        throw new Error("boom");
      },
    ]);
    runner.submit(bot, "first", { source: "call" }, "test:2");
    runner.submit(bot, "second", { source: "chat" });
    await runner.idle(bot.id);
    expect(failures).toEqual([["test:2", "boom"]]);
    expect(shown().map((m) => m.role)).toEqual(["user", "assistant"]);
  });

  test("stop tells every waiting thread and keeps their input unanswered", async () => {
    scripted([() => new Promise(() => {})]);
    runner.submit(bot, "long job", { source: "call" }, "test:3");
    runner.submit(bot, "also waiting", { source: "call" }, "test:4");
    await Bun.sleep(5);
    expect(runner.activeThread(bot.id)).toBe("test:3");
    runner.stop(bot.id);
    await runner.idle(bot.id);
    expect(failures.map((f) => f[0]).sort()).toEqual(["test:3", "test:4"]);
    expect(store.inbox(bot.id)).toHaveLength(0);
    expect(shown("test:4").map((m) => m.role)).toEqual(["user"]);
    expect(shown("test:3").map((m) => m.role)).toEqual(["user", "notice"]);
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
