import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Models } from "../src/server/agent/models.ts";
import { Runner } from "../src/server/agent/runner.ts";
import { loadConfig } from "../src/server/config.ts";
import { type BotRow, Store } from "../src/server/db.ts";
import { Events } from "../src/server/events.ts";
import { Hub } from "../src/server/hub.ts";
import { RoutineError, Routines, validCron, validTimezone } from "../src/server/routines.ts";

let store: Store;
let hub: Hub;
let runner: Runner;
let routines: Routines;
let bot: BotRow;

beforeEach(() => {
  store = new Store(":memory:");
  const events = new Events();
  hub = new Hub(store, events);
  runner = new Runner(store, hub, events, new Models({ ...loadConfig({}), mockModel: true }));
  routines = new Routines(store, runner, events);
  runner.routines = routines;
  const user = store.createUser("bob", "x", true);
  bot = store.createBot({
    user_id: user.id,
    name: "Reporter",
    color: "#000",
    instructions: "",
    model: "mock/scripted",
    effort: "high",
    computer_id: null,
    workspace: "~/OpenBot/reporter",
    perm_shell: "ask",
    perm_write: "ask",
  });
});

afterEach(() => {
  routines.stop();
  hub.stop();
  store.close();
});

describe("validation", () => {
  test("cron", () => {
    expect(validCron("0 8 * * *", "UTC")).toBe("0 8 * * *");
    expect(validCron("  */15   * * * 1-5 ", "UTC")).toBe("*/15 * * * 1-5");
    expect(validCron("@daily", "UTC")).toBe("@daily");
    expect(() => validCron("* * * * * *", "UTC")).toThrow(RoutineError); // seconds field refused
    expect(() => validCron("61 * * * *", "UTC")).toThrow(RoutineError);
    expect(() => validCron("tomorrow", "UTC")).toThrow(RoutineError);
  });

  test("time zone", () => {
    expect(validTimezone("Europe/Rome")).toBe("Europe/Rome");
    expect(() => validTimezone("Mars/Base")).toThrow(RoutineError);
  });
});

describe("routines", () => {
  test("a schedule routine has a next run time", () => {
    const r = routines.create(bot, { name: "Daily", kind: "schedule", cron: "0 8 * * *", timezone: "Asia/Shanghai", prompt: "Report." });
    const next = routines.nextRun(r.id)!;
    expect(next).toBeGreaterThan(Date.now());
    // 08:00 in Shanghai is 00:00 UTC.
    expect(new Date(next).getUTCHours()).toBe(0);
    const dto = routines.dto(r, "https://bots.example.com");
    expect(dto.webhookUrl).toBeNull();
  });

  test("a paused routine is not scheduled", () => {
    const r = routines.create(bot, { name: "Paused", kind: "schedule", cron: "0 8 * * *", prompt: "x", enabled: false });
    expect(routines.nextRun(r.id)).toBeNull();
    routines.update(r, { enabled: true });
    expect(routines.nextRun(r.id)).not.toBeNull();
  });

  test("firing sends the prompt to the bot", async () => {
    const r = routines.create(bot, { name: "Daily", kind: "schedule", cron: "0 8 * * *", prompt: "Write the report." });
    routines.fire(r);
    await runner.idle(bot.id);
    const user = JSON.parse(store.messages(bot.id)[0].content_json).content;
    expect(user[0].text).toContain('source: routine "Daily"');
    expect(user[1].text).toBe(`[Routine "Daily" (${r.id})]\nWrite the report.`);
    expect(store.routine(r.id)?.last_run_at).not.toBeNull();
  });

  test("a webhook routine wraps the payload as data", async () => {
    const r = routines.create(bot, { name: "GitHub", kind: "webhook", prompt: "Summarize the event." });
    expect(routines.dto(r, "https://x.test").webhookUrl).toMatch(/^https:\/\/x\.test\/hooks\/[\w-]{20,}$/);
    routines.fire(r, '{"action":"opened"}');
    await runner.idle(bot.id);
    const user = JSON.parse(store.messages(bot.id)[0].content_json).content;
    expect(user[1].text).toContain('<webhook-payload>\n{"action":"opened"}\n</webhook-payload>');
  });

  test("a bot can create its own routine with a tool", async () => {
    runner.submit(bot, "/routine 30 7 * * 1-5 | Check the inbox", { source: "chat", timezone: "Europe/Rome" });
    await runner.idle(bot.id);
    const rows = store.routinesOf(bot.id);
    expect(rows.length).toBe(1);
    expect(rows[0]).toMatchObject({ cron: "30 7 * * 1-5", timezone: "Europe/Rome", prompt: "Check the inbox" });
    expect(routines.describeForBot(bot.id)).toContain("Check the inbox");
  });
});
