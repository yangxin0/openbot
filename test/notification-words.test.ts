// Where a notification leads (src/client/notifications.ts): the server's links (notifier.ts) read back.

import { expect, test } from "bun:test";
import { notificationChat } from "../src/client/notifications.ts";

test("a bot's chat, or one of its other conversations", () => {
  expect(notificationChat("#/bots/bot_abc123")).toEqual({ botId: "bot_abc123" });
  // notifier.ts encodes a thread's id; the main one is the chat itself.
  expect(notificationChat(`#/bots/bot_abc123/threads/${encodeURIComponent("call:bot_x")}`)).toEqual({
    botId: "bot_abc123",
    threadId: "call:bot_x",
  });
  expect(notificationChat("#/bots/bot_abc123/threads/main")).toEqual({ botId: "bot_abc123" });
});

test("anything else leads nowhere", () => {
  for (const url of [
    "#/settings",
    "#/bots/",
    "#/bots/a/b",
    "https://example.com/#/bots/x",
    42,
    undefined,
    null,
    "#/bots/x/threads/%E0%A4%A",
  ])
    expect(notificationChat(url)).toBeNull();
});
