import { describe, expect, test } from "bun:test";
import type { BotDTO, ComputerDTO } from "../src/shared/api.ts";
import { type MoodFacts, moodOf, unreadOf } from "../src/web/moods.ts";

const NOW = Date.UTC(2026, 11, 1, 12);
const HOUR = 3600_000;

const bot = (over: Partial<BotDTO> = {}): BotDTO =>
  ({
    id: "bot_a",
    name: "Writer",
    color: "#8b5cf6",
    pictureStyle: "soft",
    shape: "drop",
    pictureUrl: null,
    preview: { text: "Done.", at: NOW - HOUR, author: null },
    computerId: "cmp_1",
    state: "idle",
    activeThread: null,
    failure: null,
    nextRoutineAt: null,
    createdAt: NOW - 30 * 24 * HOUR,
    ...over,
  }) as BotDTO;

const facts = (over: Partial<MoodFacts> = {}): MoodFacts => ({
  computers: [{ id: "cmp_1", online: true } as ComputerDTO],
  approvals: [],
  vaultRequests: [],
  readAt: { bot_a: NOW },
  now: NOW,
  ...over,
});

describe("a bot's mood", () => {
  test("working, waiting and offline come from its run and its computer", () => {
    expect(moodOf(bot({ state: "running" }), facts())).toBe("working");
    expect(moodOf(bot({ state: "waiting_approval" }), facts())).toBe("waiting");
    expect(moodOf(bot(), facts({ vaultRequests: [{ botId: "bot_a" } as any] }))).toBe("waiting");
    expect(moodOf(bot(), facts({ computers: [{ id: "cmp_1", online: false } as ComputerDTO] }))).toBe("offline");
    // A bot with no computer can still talk: not offline.
    expect(moodOf(bot({ computerId: null }), facts())).toBe("idle");
  });

  test("failed, done, asleep and idle come from its chat and routines", () => {
    expect(moodOf(bot({ failure: "overloaded" }), facts())).toBe("failed");
    expect(moodOf(bot(), facts({ readAt: { bot_a: NOW - 2 * HOUR } }))).toBe("done");
    // Your own last message is not unread.
    expect(moodOf(bot({ preview: { text: "hi", at: NOW - HOUR, author: "you" } }), facts({ readAt: {} }))).toBe("idle");
    const quiet = { text: "Done.", at: NOW - 30 * HOUR, author: null };
    expect(moodOf(bot({ preview: quiet }), facts())).toBe("asleep");
    expect(moodOf(bot({ preview: quiet, nextRoutineAt: NOW + 2 * HOUR }), facts())).toBe("idle");
    // A new bot is not asleep.
    expect(moodOf(bot({ preview: null, createdAt: NOW - HOUR }), facts())).toBe("idle");
  });
});

describe("unread replies", () => {
  test("count the replies since you last looked, nine at most", () => {
    expect(unreadOf(bot({ recentReplies: [] }), {})).toBeNull();
    expect(unreadOf(bot({ recentReplies: [NOW, NOW - HOUR, NOW - 3 * HOUR] }), { bot_a: NOW - 2 * HOUR })).toBe("2");
    expect(unreadOf(bot({ recentReplies: [NOW] }), { bot_a: NOW })).toBeNull();
    expect(unreadOf(bot({ recentReplies: Array.from({ length: 9 }, (_, i) => NOW - i) }), {})).toBe("9+");
  });
});
