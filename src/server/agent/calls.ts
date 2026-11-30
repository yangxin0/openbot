// Calls between bots. A bot asks another of its user's bots for help with the
// ask_bot tool; the request goes to the other bot's "call:<caller>" thread, the
// other bot works on its own computer, and its reply becomes the tool result.
//
// A bot that waits for an answer holds its run, so a call that would make two
// bots wait for each other is refused up front (a wait-for graph), as are
// calls nested deeper than MAX_DEPTH.

import type { BotRow, Store } from "../db.ts";
import type { Events } from "../events.ts";
import { errorResult, type Hub, type ToolResult } from "../hub.ts";
import type { Runner, ThreadHandler } from "./runner.ts";

export const MAX_CALL_DEPTH = 3;
export const CALL_TIMEOUT_MS = 30 * 60 * 1000;

interface Pending {
  callId: string;
  callerId: string;
  calleeId: string;
  depth: number;
  finish: (result: ToolResult) => void;
}

export class Calls implements ThreadHandler {
  readonly prefix = "call:";
  /** Open calls by callee thread ("<calleeId> call:<callerId>"). */
  private pending = new Map<string, Pending>();
  timeoutMs = CALL_TIMEOUT_MS;

  constructor(
    private store: Store,
    private runner: Runner,
    private hub: Hub,
    private events: Events,
  ) {}

  start() {
    this.store.failStaleCalls();
  }

  // ---------- ThreadHandler ----------

  title(_bot: BotRow, threadId: string): string {
    const caller = this.store.bot(threadId.slice(this.prefix.length));
    return `Requests from ${caller?.name ?? "a deleted bot"}`;
  }

  systemNote(_bot: BotRow, threadId: string): string {
    const caller = this.store.bot(threadId.slice(this.prefix.length));
    const name = caller?.name ?? "another bot";
    return [
      "# This conversation",
      `Here ${name}, another bot of your user, asks you for help. Each message here is a request from ${name}.`,
      `Do the work on your own computer, then end your turn with a reply that answers the request: your final reply is sent back to ${name}, which is waiting for it.`,
      "Reply with facts and results, not questions, unless you cannot continue without an answer. The user can read this conversation.",
    ].join("\n");
  }

  onReply(bot: BotRow, threadId: string, text: string) {
    const p = this.pending.get(key(bot.id, threadId));
    if (!p) return;
    this.finish(p, "done", text || "(no reply)", null, {
      isError: false,
      content: [{ type: "text", text: `${bot.name} replied:\n${text || "(no reply)"}` }],
    });
  }

  onFailure(bot: BotRow, threadId: string, reason: string) {
    const p = this.pending.get(key(bot.id, threadId));
    if (!p) return;
    this.finish(p, "failed", null, reason, errorResult(`${bot.name} could not answer: ${reason}.`));
  }

  // ---------- tools ----------

  /** The text of list_bots: the user's other bots, their roles and computers. */
  listBots(caller: BotRow): string {
    const others = this.store.botsOf(caller.user_id).filter((b) => b.id !== caller.id);
    if (others.length === 0) return "Your user has no other bots.";
    return others
      .map((b) => {
        const computer = b.computer_id ? this.store.computer(b.computer_id) : null;
        const where = computer
          ? `works on "${computer.name}" (${[computer.platform, computer.arch].filter(Boolean).join(" ") || "unknown OS"}, ${this.hub.isOnline(computer.id) ? "online" : "offline"})`
          : "has no computer";
        const busy = this.runner.state(b.id) === "idle" ? "idle" : "busy";
        const role = b.instructions.trim().split("\n")[0]?.slice(0, 160) || "no role given";
        return `- ${b.name}: ${where}; ${busy}. Role: ${role}`;
      })
      .join("\n");
  }

  /** ask_bot: sends the request and waits for the answer. */
  ask(caller: BotRow, callerThread: string, target: string, message: string, signal: AbortSignal): Promise<ToolResult> {
    const callee = this.findBot(caller, target);
    if (!callee) return Promise.resolve(errorResult(`No bot named "${target}". Use list_bots to see the names.`));
    if (callee.id === caller.id) return Promise.resolve(errorResult("You cannot ask yourself."));

    const depth = this.depthOf(caller.id, callerThread) + 1;
    if (depth > MAX_CALL_DEPTH) {
      return Promise.resolve(errorResult(`Calls between bots can be nested at most ${MAX_CALL_DEPTH} deep. Do this part yourself.`));
    }
    if (this.waitsFor(callee.id).has(caller.id)) {
      return Promise.resolve(
        errorResult(`${callee.name} is waiting for your answer to its own request, so it cannot answer you now. Do this part yourself.`),
      );
    }
    const threadId = `${this.prefix}${caller.id}`;
    const k = key(callee.id, threadId);
    if (this.pending.has(k)) {
      return Promise.resolve(errorResult(`You already have a request open with ${callee.name}. Wait for its answer first.`));
    }

    const call = this.store.createCall({
      user_id: caller.user_id,
      caller_bot_id: caller.id,
      callee_bot_id: callee.id,
      thread_id: threadId,
      request: message,
      depth,
    });
    return new Promise<ToolResult>((resolve) => {
      const timer = setTimeout(() => {
        const p = this.pending.get(k);
        if (p)
          this.finish(
            p,
            "failed",
            null,
            "no answer in time",
            errorResult(`${callee.name} did not answer within ${Math.round(this.timeoutMs / 60000)} minutes.`),
          );
      }, this.timeoutMs);
      const onAbort = () => {
        const p = this.pending.get(k);
        if (p) this.finish(p, "failed", null, "the calling bot was stopped", errorResult("Cancelled: you were stopped."));
      };
      signal.addEventListener("abort", onAbort, { once: true });
      this.pending.set(k, {
        callId: call.id,
        callerId: caller.id,
        calleeId: callee.id,
        depth,
        finish: (result) => {
          clearTimeout(timer);
          signal.removeEventListener("abort", onAbort);
          resolve(result);
        },
      });
      this.runner.submit(
        callee,
        `[Request from ${caller.name}]\n${message}`,
        { source: "call", callId: call.id, callerName: caller.name },
        threadId,
      );
    });
  }

  // ---------- helpers ----------

  private finish(p: Pending, status: "done" | "failed", reply: string | null, error: string | null, result: ToolResult) {
    for (const [k, v] of this.pending) if (v === p) this.pending.delete(k);
    this.store.finishCall(p.callId, status, reply, error);
    const callee = this.store.bot(p.calleeId);
    if (callee) this.events.toUser(callee.user_id, { type: "bots.changed" });
    p.finish(result);
  }

  private findBot(caller: BotRow, target: string): BotRow | null {
    const bots = this.store.botsOf(caller.user_id);
    const t = target.trim().replace(/^@/, "").toLowerCase();
    return bots.find((b) => b.id === target.trim()) ?? bots.find((b) => b.name.toLowerCase() === t) ?? null;
  }

  /** How deep in a chain of calls the caller is working right now. */
  private depthOf(botId: string, threadId: string): number {
    if (!threadId.startsWith(this.prefix)) return 0;
    return this.pending.get(key(botId, threadId))?.depth ?? 0;
  }

  /** All bots that `botId` is waiting for, directly or through other bots. */
  private waitsFor(botId: string): Set<string> {
    const seen = new Set<string>();
    const stack = [botId];
    while (stack.length) {
      const id = stack.pop()!;
      for (const p of this.pending.values()) {
        if (p.callerId === id && !seen.has(p.calleeId)) {
          seen.add(p.calleeId);
          stack.push(p.calleeId);
        }
      }
    }
    return seen;
  }
}

function key(calleeId: string, threadId: string): string {
  return `${calleeId} ${threadId}`;
}
