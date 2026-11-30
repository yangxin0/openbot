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
