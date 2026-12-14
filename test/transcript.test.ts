import { describe, expect, test } from "bun:test";
import { bubbleColors, fileDay, itemsOf, routineWhen, stepsWords, userWords } from "../src/client/transcript.ts";
import type { MessageDTO } from "../src/shared/api.ts";

let id = 0;
const T0 = Date.UTC(2026, 11, 1, 9, 0);
const msg = (role: MessageDTO["role"], content: any[], secondsIn: number): MessageDTO => ({
  id: ++id,
  threadId: "main",
  role,
  content,
  meta: null,
  createdAt: T0 + secondsIn * 1000,
});
/** A tool's result: a message of its own (pi's), as the chat reads it. */
const result = (toolCallId: string, text: string, secondsIn: number, isError = false): MessageDTO => ({
  ...msg("toolResult", [{ type: "text", text }], secondsIn),
  toolCallId,
  isError,
});
const resultsOf = (messages: MessageDTO[]) => {
  const map = new Map<string, any>();
  for (const m of messages) if (m.role === "toolResult" && m.toolCallId) map.set(m.toolCallId, m);
  return map;
};

describe("the transcript", () => {
  test("steps fold between bubbles; calls and routine runs become markers; close replies join up", () => {
    const messages = [
      msg("user", [{ type: "text", text: "Write the notes." }], 0),
      msg("assistant", [{ type: "toolCall", id: "a", name: "shell", arguments: { command: "git log" } }], 2),
      result("a", "ok", 5),
      msg(
        "assistant",
        [
          { type: "text", text: "Read them." },
          { type: "toolCall", id: "b", name: "ask_bot", arguments: { bot: "Ops", message: "When?" } },
        ],
        26,
      ),
      result("b", "Thursday.", 40),
      msg(
        "assistant",
        [
          { type: "text", text: "Dated Thursday." },
          { type: "text", text: "Anything else?" },
        ],
        44,
      ),
      msg("user", [{ type: "text", text: '[Routine "Flight check" (0 8 * * 1-5)]\nCheck the flights.' }], 4000),
      msg("notice", [{ type: "text", text: "Error: overloaded" }], 4001),
    ];
    const items = itemsOf(messages, resultsOf(messages));
    expect(items.map((i) => i.kind)).toEqual([
      "time",
      "user",
      "steps",
      "bot",
      "marker",
      "marker",
      "bot",
      "bot",
      "time",
      "marker",
      "notice",
    ]);
    const steps = items.find((i) => i.kind === "steps") as any;
    expect(steps.steps.length).toBe(1);
    expect(steps.end - steps.start).toBe(24_000);
    const [asked, answered] = items.filter((i) => i.kind === "marker") as any[];
    expect([asked.before, asked.bot, answered.after]).toEqual(["Asked", "Ops", "answered"]);
    const bots = items.filter((i) => i.kind === "bot") as any[];
    expect([bots[1].joinDown, bots[2].joinUp, bots[0].joinDown]).toEqual([true, true, false]);
    expect((items.at(-2) as any).bot).toBe("Flight check");
  });

  test("a routine the bot makes shows as a card", () => {
    const messages = [
      msg(
        "assistant",
        [{ type: "toolCall", id: "r", name: "routine_create", arguments: { name: "Daily", cron: "0 8 * * *", prompt: "x" } }],
        0,
      ),
      result("r", "Created. Next run: 2026-12-02T08:00:00.000Z", 1),
    ];
    const card = itemsOf(messages, resultsOf(messages)).find((i) => i.kind === "routine") as any;
    expect(card).toMatchObject({ name: "Daily", cron: "0 8 * * *", nextRunAt: Date.UTC(2026, 11, 2, 8) });
  });

  test("files the bot sent show under its next words: the pictures, then the other files; after the steps when no words follow", () => {
    const sent = (toolCallId: string, files: object[], secondsIn: number): MessageDTO => ({
      ...result(toolCallId, "Sent your user rates.png (1 KB): they show with your answer.", secondsIn),
      files: files as never,
    });
    const png = { id: "bf_1", name: "rates.png", mediaType: "image/png", bytes: 900, width: 12, height: 8, url: "/api/bots/b/files/bf_1" };
    const csv = { id: "bf_2", name: "rates.csv", mediaType: "text/csv", bytes: 40, url: "/api/bots/b/files/bf_2" };
    const messages = [
      msg("user", [{ type: "text", text: "Send me the rates." }], 0),
      msg("assistant", [{ type: "toolCall", id: "s1", name: "send_files", arguments: { paths: ["rates.png", "rates.csv"] } }], 1),
      sent("s1", [png, csv], 2),
      msg("assistant", [{ type: "text", text: "Here they are." }], 3),
      msg("user", [{ type: "text", text: "And again, alone." }], 10),
      msg("assistant", [{ type: "toolCall", id: "s2", name: "send_files", arguments: { paths: ["rates.png"] } }], 11),
      sent("s2", [png], 12),
    ];
    const items = itemsOf(messages, resultsOf(messages)).filter((i) => i.kind !== "time");
    expect(items.map((i) => i.kind)).toEqual(["user", "steps", "bot", "botfiles", "user", "steps", "botfiles"]);
    expect(items[3]).toMatchObject({
      pictures: [{ type: "url", url: png.url, media_type: "image/png", bytes: 900, width: 12, height: 8 }],
      files: [{ type: "url", url: csv.url, media_type: "text/csv", bytes: 40, name: "rates.csv" }],
    });
    expect((items[6] as any).files).toEqual([]);
  });

  test("your bubbles take the bot's colour, deepened until white text reads clearly", () => {
    expect(bubbleColors("#ffc800")).toEqual({ background: "#ffc800", color: "#141414" });
    const violet = bubbleColors("#8b5cf6");
    expect(violet.color).toBe("#fff");
    expect(violet.background).not.toBe("#8b5cf6");
    expect(bubbleColors("#3d3d3d")).toEqual({ background: "#3d3d3d", color: "#fff" });
  });
});

describe("folded steps", () => {
  const step = (key: string) => ({ key, kind: "tool" as const, block: { id: key, name: "shell" }, at: T0 });
  test("say how many there were, how long they took, and how many failed: a result says so with pi's isError", () => {
    const results = new Map<string, any>([
      ["a", { role: "toolResult", toolCallId: "a", isError: false }],
      ["b", { role: "toolResult", toolCallId: "b", isError: true }],
    ]);
    expect(stepsWords([step("a"), step("b")], 26_000, results)).toEqual({ count: "2 steps in 26s", failed: "1 failed" });
    expect(stepsWords([step("b")], 0, results)).toEqual({ count: "1 step", failed: "it failed" });
    expect(stepsWords([step("a")], 3_600_000, results)).toEqual({ count: "1 step in 1 h", failed: "" });
  });
});

describe("your messages' words", () => {
  test("the server's notes become labels, and another bot's request is shown apart", () => {
    expect(userWords("Hello")).toEqual({ label: null, body: "Hello", elsewhere: false });
    expect(userWords("[The user sent this while you were working]\nAlso the footer")).toEqual({
      label: "Sent while it was working",
      body: "Also the footer",
      elsewhere: false,
    });
    expect(userWords("[Request from Planner]\nDraft a short post")).toEqual({
      label: "Request from Planner",
      body: "Draft a short post",
      elsewhere: true,
    });
    // Only at the start, and only the server's exact words.
    expect(userWords("See [Request from Planner]\nabove").label).toBeNull();
  });
});

describe("a routine's time", () => {
  test("its schedule in words with the place of its time zone, or its URL", () => {
    expect(routineWhen({ kind: "schedule", cron: "0 8 * * 1-5", timezone: "America/New_York" })).toBe("Weekdays at 8:00 (New York)");
    expect(routineWhen({ kind: "schedule", cron: "5 4 1 * *", timezone: "UTC" })).toBe("5 4 1 * * (UTC)");
    expect(routineWhen({ kind: "webhook", cron: null, timezone: null })).toBe("When its URL is called");
  });
});

test("a day in a saved file's name", () => {
  expect(fileDay(new Date(2026, 11, 2, 23, 59).getTime())).toBe("2026-12-02");
});
