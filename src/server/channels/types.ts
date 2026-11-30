// What a channel adapter (Telegram, Slack, email) provides to the channel
// manager, and what the manager gives it. Adapters only dial out.

import type { Decision } from "../agent/runner.ts";

export type ChannelKind = "telegram" | "slack" | "email" | "fake";

/** A person on the outside service. */
export interface Sender {
  /** Telegram user id, Slack user id, or an email address (lowercase). */
  externalId: string;
  /** A name to show: @username, a display name, or the address. */
  label: string;
}

/** Where a reply goes: a Telegram chat, a Slack thread, an email thread. */
export interface ConversationRef {
  externalId: string;
  title: string;
  /** Whatever the adapter needs to reply (chat id, thread ts, message ids). */
  reply: Record<string, unknown>;
}

export interface Incoming {
  conversation: ConversationRef;
  sender: Sender;
  text: string;
  images?: { mediaType: string; data: string }[];
  /** False when the service says the sender is not who they claim (email without DKIM/SPF). */
  authenticated?: boolean;
}

export interface ApprovalPrompt {
  id: string;
  /** "Allow: <title>?" */
  title: string;
  decisions: Decision[];
}

export interface AdapterContext {
  /** A message arrived. */
  receive(msg: Incoming): void;
  /** Someone pressed an approval button. Returns false when they may not answer it. */
  answer(approvalId: string, decision: Decision, sender: Sender): boolean;
  status(state: "connected" | "error", detail?: string): void;
  log(line: string): void;
  /** A little state the adapter keeps across restarts (email: the last message handled). */
  state: { get(): Record<string, unknown>; set(patch: Record<string, unknown>): void };
}

export interface ChannelAdapter {
  start(ctx: AdapterContext): Promise<void>;
  stop(): Promise<void>;
  send(conversation: ConversationRef, text: string): Promise<void>;
  /** Buttons for an approval; adapters without buttons send a text with a link instead. */
  sendApproval?(conversation: ConversationRef, prompt: ApprovalPrompt): Promise<void>;
  approvalResolved?(conversation: ConversationRef, approvalId: string, status: string): Promise<void>;
}

/** The longest text one message may hold, per service; longer replies are split. */
export function splitText(text: string, max: number): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > max) {
    // Prefer a paragraph, then a line, then a space as the cut.
    let cut = rest.lastIndexOf("\n\n", max);
    if (cut < max / 2) cut = rest.lastIndexOf("\n", max);
    if (cut < max / 2) cut = rest.lastIndexOf(" ", max);
    if (cut < max / 2) cut = max;
    parts.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) parts.push(rest);
  return parts;
}
