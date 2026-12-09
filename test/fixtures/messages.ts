// pi's messages, whole, for tests that write a chat into the store themselves.

import type { AssistantMessage, ImageContent, TextContent, ToolResultMessage, UserMessage } from "@earendil-works/pi-ai";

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
