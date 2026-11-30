import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Calls } from "../src/server/agent/calls.ts";
import { Models } from "../src/server/agent/providers/index.ts";
import type { ModelProvider, TurnRequest, TurnResult } from "../src/server/agent/providers/types.ts";
import { Runner } from "../src/server/agent/runner.ts";
import { loadConfig } from "../src/server/config.ts";
import { type BotRow, Store, sha256 } from "../src/server/db.ts";
import { Events } from "../src/server/events.ts";
import { Hub } from "../src/server/hub.ts";
import type { ModelOption } from "../src/shared/api.ts";

let store: Store;
let hub: Hub;
let models: Models;
let runner: Runner;
let calls: Calls;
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
  calls = new Calls(store, runner, hub, events);
  runner.calls = calls;
  runner.addThreadHandler(calls);
  userId = store.createUser("owner", "x", true).id;
});

afterEach(() => {
  hub.stop();
  store.close();
});

/** Sends a chat message to a bot and waits until every bot is idle. */
async function chat(bot: BotRow, text: string, bots: BotRow[]) {
  runner.submit(bot, text, { source: "chat" });
  for (let i = 0; i < 200; i++) {
    await Bun.sleep(5);
    if (bots.every((b) => runner.state(b.id) === "idle" && store.inbox(b.id).length === 0)) return;
  }
  throw new Error("bots did not settle");
}

const toolResults = (bot: BotRow, threadId = "main") =>
  store
    .messages(bot.id, { threadId })
    .flatMap((m) => JSON.parse(m.content_json))
    .filter((b: any) => b.type === "tool_result")
    .map((b: any) => ({ text: b.content.map((c: any) => c.text).join("\n"), isError: !!b.is_error }));

describe("ask_bot", () => {
  test("a bot asks another bot and gets its answer", async () => {
    const alpha = makeBot("Alpha");
    const bee = makeBot("Bee");
    await chat(alpha, "/ask Bee /remember the deploy key is in the vault", [alpha, bee]);

    expect(store.memories(bee.id).map((m) => m.text)).toEqual(["the deploy key is in the vault"]);
    const [result] = toolResults(alpha);
    expect(result.isError).toBe(false);
    expect(result.text).toStartWith("Bee replied:\n");
    expect(result.text).toContain("Saved to memory");

    // Bee kept the request in its own thread for Alpha, with a note on who asks.
    const thread = `call:${alpha.id}`;
    const msgs = store.messages(bee.id, { threadId: thread });
    expect(JSON.parse(msgs[0].content_json)[1].text).toStartWith("[Request from Alpha]\n");
    expect(runner.threadTitle(bee, thread)).toBe("Requests from Alpha");
    expect(store.messages(bee.id)).toHaveLength(0); // its chat with the user is untouched

    const [call] = store.callsOf(alpha.id);
    expect(call).toMatchObject({ caller_bot_id: alpha.id, callee_bot_id: bee.id, status: "done", depth: 1 });
    expect(call.reply).toContain("Saved to memory");
  });

  test("unknown bots and calls to yourself are refused", async () => {
    const alpha = makeBot("Alpha");
    await chat(alpha, "/ask Nobody hi", [alpha]);
    await chat(alpha, "/ask alpha hi", [alpha]);
    const [unknown, self] = toolResults(alpha);
    expect(unknown).toEqual({ text: 'No bot named "Nobody". Use list_bots to see the names.', isError: true });
    expect(self.text).toBe("You cannot ask yourself.");
  });

  test("a call back to a bot that is waiting is refused instead of deadlocking", async () => {
    const alpha = makeBot("Alpha");
    const bee = makeBot("Bee");
    await chat(alpha, "/ask Bee /ask Alpha are you there?", [alpha, bee]);
    const [beeResult] = toolResults(bee, `call:${alpha.id}`);
    expect(beeResult.isError).toBe(true);
    expect(beeResult.text).toContain("Alpha is waiting for your answer");
    expect(toolResults(alpha)[0].text).toStartWith("Bee replied:");
  });

  test("calls nest at most three deep", async () => {
    const [a, b, c, d] = ["A1", "B2", "C3", "D4"].map((n) => makeBot(n));
    const e = makeBot("E5");
    await chat(a, "/ask B2 /ask C3 /ask D4 /ask E5 hello", [a, b, c, d, e]);
    const dResult = toolResults(d, `call:${c.id}`)[0];
    expect(dResult.text).toContain("at most 3 deep");
    expect(store.messages(e.id, { threadId: `call:${d.id}` })).toHaveLength(0);
    expect(store.callsOf(c.id).find((x) => x.caller_bot_id === c.id)?.depth).toBe(3);
  });

  test("list_bots shows the other bots with their computers", async () => {
    const alpha = makeBot("Alpha");
    const bee = makeBot("Bee");
    const box = store.createComputer(userId, "vps-tokyo", sha256("t"));
    store.updateBot(bee.id, { computer_id: box.id });
    await chat(alpha, "/bots", [alpha]);
    const [r] = toolResults(alpha);
    expect(r.text).toContain('- Bee: works on "vps-tokyo"');
    expect(r.text).toContain("offline");
    expect(r.text).toContain("Role: Bee role");
    expect(r.text).not.toContain("Alpha");
  });
});

/** A model that never answers until its run is stopped. */
class Hanging implements ModelProvider {
  readonly id = "hang";
  readonly label = "Hang";
  async listModels(): Promise<ModelOption[]> {
    return [];
  }
  turn(req: TurnRequest): Promise<TurnResult> {
    return new Promise((_r, reject) => req.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
  }
}

/** A model that asks Bee twice in one turn, then ends. */
class Twice implements ModelProvider {
  readonly id = "twice";
  readonly label = "Twice";
  async listModels(): Promise<ModelOption[]> {
    return [];
  }
  async turn(req: TurnRequest): Promise<TurnResult> {
    if (req.messages.at(-1)!.content.some((b: any) => b.type === "tool_result"))
      return { content: [{ type: "text", text: "ok" }], stopReason: "end_turn" };
    return {
      content: [
        { type: "tool_use", id: "toolu_a", name: "ask_bot", input: { bot: "Bee", message: "one" } },
        { type: "tool_use", id: "toolu_b", name: "ask_bot", input: { bot: "Bee", message: "two" } },
      ],
      stopReason: "tool_use",
    };
  }
}

describe("ask_bot limits", () => {
  test("a call gives up when the other bot does not answer in time", async () => {
    models.add(new Hanging());
    calls.timeoutMs = 60;
    const alpha = makeBot("Alpha");
    const bee = makeBot("Bee", "hang/x");
    runner.submit(alpha, "/ask Bee hello", { source: "chat" });
    for (let i = 0; i < 100 && runner.state(alpha.id) !== "idle"; i++) await Bun.sleep(10);
    expect(toolResults(alpha)[0].text).toContain("did not answer within");
    expect(store.callsOf(alpha.id)[0]).toMatchObject({ status: "failed", error: "no answer in time" });
    runner.stop(bee.id);
    await runner.idle(bee.id);
  });

  test("one open request per pair of bots", async () => {
    models.add(new Twice());
    const alpha = makeBot("Alpha", "twice/x");
    const bee = makeBot("Bee");
    await chat(alpha, "go", [alpha, bee]);
    const results = toolResults(alpha);
    expect(results.filter((r) => r.text.startsWith("Bee replied:"))).toHaveLength(1);
    expect(results.find((r) => r.isError)?.text).toContain("already have a request open with Bee");
  });

  test("stopping the caller cancels its open call", async () => {
    models.add(new Hanging());
    const alpha = makeBot("Alpha");
    const bee = makeBot("Bee", "hang/x");
    runner.submit(alpha, "/ask Bee hello", { source: "chat" });
    await Bun.sleep(30);
    runner.stop(alpha.id);
    await runner.idle(alpha.id);
    expect(toolResults(alpha)[0].text).toBe("Cancelled: you were stopped.");
    expect(store.callsOf(alpha.id)[0]).toMatchObject({ status: "failed", error: "the calling bot was stopped" });
    runner.stop(bee.id);
    await runner.idle(bee.id);
  });

  test("stopping the bot that was asked fails the call at once", async () => {
    models.add(new Hanging());
    const alpha = makeBot("Alpha");
    const bee = makeBot("Bee", "hang/x");
    runner.submit(alpha, "/ask Bee hello", { source: "chat" });
    await Bun.sleep(30);
    runner.stop(bee.id);
    await runner.idle(bee.id);
    for (let i = 0; i < 100 && runner.state(alpha.id) !== "idle"; i++) await Bun.sleep(10);
    expect(toolResults(alpha)[0].text).toBe("Bee could not answer: the user stopped the bot.");
  });

  test("calls left open by a previous server process are marked failed", () => {
    const alpha = makeBot("Alpha");
    const bee = makeBot("Bee");
    store.createCall({
      user_id: userId,
      caller_bot_id: alpha.id,
      callee_bot_id: bee.id,
      thread_id: `call:${alpha.id}`,
      request: "x",
      depth: 1,
    });
    calls.start();
    expect(store.callsOf(alpha.id)[0]).toMatchObject({ status: "failed", error: "the server restarted" });
  });
});
