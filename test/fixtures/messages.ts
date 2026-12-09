// pi's messages, whole, for tests that write a chat into the store themselves.

import type { AssistantMessage, ImageContent, Message, TextContent, ToolResultMessage, UserMessage } from "@earendil-works/pi-ai";
import { CURRENT_SESSION_VERSION, type SessionEntry, SessionManager } from "@earendil-works/pi-coding-agent";
import type { MessageRow, Store } from "../../src/server/db.ts";
import { messageDTO } from "../../src/server/dto.ts";

const USAGE = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

/** Somebody's message. */
export const userMessage = (text: string): UserMessage => ({ role: "user", content: [{ type: "text", text }], timestamp: 0 });

/** A bot's words. */
export const botMessage = (text: string): AssistantMessage => ({
  role: "assistant",
  content: [{ type: "text", text }],
  api: "faux",
  provider: "mock",
  model: "scripted",
  usage: USAGE,
  stopReason: "stop",
  timestamp: 0,
});

/** A bot's tool call. */
export const toolCall = (id: string, name: string, args: Record<string, unknown>): AssistantMessage => ({
  ...botMessage(""),
  content: [{ type: "toolCall", id, name, arguments: args as never }],
  stopReason: "toolUse",
});

/** A tool's result. */
export const toolResult = (
  toolCallId: string,
  toolName: string,
  content: (TextContent | ImageContent)[],
  isError = false,
): ToolResultMessage => ({
  role: "toolResult",
  toolCallId,
  toolName,
  content,
  isError,
  timestamp: 0,
});

/**
 * Stores messages in a thread as a bot's run stores them: each as pi's session entry, after the thread's
 * entries so far. Returns the rows (tell them to apps with `runner.tell`).
 */
export function storeChat(store: Store, botId: string, messages: Message[], threadId = "main"): MessageRow[] {
  const entries = store.conversation(botId, threadId).map((r) => JSON.parse(r.content_json) as SessionEntry);
  const cwd = "/nonexistent-openbot-test";
  const sm = entries.length
    ? SessionManager.inMemory(cwd, undefined, [
        { type: "session", version: CURRENT_SESSION_VERSION, id: crypto.randomUUID(), timestamp: new Date().toISOString(), cwd },
        ...entries,
      ])
    : SessionManager.inMemory(cwd);
  return messages.map((m) => {
    const entry = sm.getEntry(sm.appendMessage(m))!;
    return store.addMessage(botId, m.role, entry, undefined, threadId);
  });
}

/** A thread as the apps get it (pi's own entries stay on the server), each message's parts as its input was given. */
export function chatOf(store: Store, botId: string, threadId = "main") {
  return store.messages(botId, { threadId }).map(messageDTO);
}
