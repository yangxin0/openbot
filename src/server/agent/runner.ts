// The agent loop. Each bot runs at most one loop at a time. Input (chat,
// routines, webhooks) goes into the bot's inbox first; the loop takes it out
// at the next safe point, so a message sent while the bot works is seen right
// after the current tool calls finish.

import { z } from "zod";
import type { RunState } from "../../shared/api.ts";
import { type BotRow, type InboxRow, MAIN_THREAD, type MessageRole, type Store } from "../db.ts";
import { approvalDTO, inboxDTO, messageDTO } from "../dto.ts";
import type { Events } from "../events.ts";
import { errorResult, type Hub, type ToolResult } from "../hub.ts";
import { contextNote, systemPrompt } from "./context.ts";
import type { Models } from "./providers/index.ts";
import type { ConversationMessage } from "./providers/types.ts";
import { needsApproval, TOOL_BY_NAME, type ToolDef, toolSpecs } from "./tools.ts";

/** Model turns allowed in one run before the bot stops and reports. */
const MAX_STEPS = 200;
/** How long an approval card waits: a person chatting may step away; automations should not hang. */
const APPROVAL_TTL_CHAT_MS = 12 * 3600 * 1000;
const APPROVAL_TTL_AUTOMATED_MS = 30 * 60 * 1000;

export type InputSource = "chat" | "routine" | "webhook";

export interface InputMeta {
  source: InputSource;
  routineId?: string;
  routineName?: string;
  timezone?: string;
  [key: string]: unknown;
}

export type Decision = "allow" | "always" | "deny";
type Outcome = Decision | "expired" | "cancelled";

/** Implemented by the routine scheduler; lets bots manage their own routines. */
export interface RoutineService {
  createForBot(
    bot: BotRow,
    input: { name: string; cron: string; timezone?: string; prompt: string },
  ): { id: string; nextRunAt: number | null };
  describeForBot(botId: string): string;
  deleteForBot(botId: string, id: string): boolean;
}

interface ActiveRun {
  botId: string;
  userId: string;
  abort: AbortController;
  state: RunState;
  failed: boolean;
  automated: boolean;
  approvals: Map<string, (outcome: Outcome) => void>;
}

export class Runner {
  private runs = new Map<string, ActiveRun>();
  private idleWaiters = new Map<string, (() => void)[]>();
  routines: RoutineService | null = null;

  constructor(
    private store: Store,
    private hub: Hub,
    private events: Events,
    private models: Models,
  ) {}

  /** Called once at startup: repairs interrupted runs and resumes queued input. */
  start() {
    this.store.expireStaleApprovals();
    for (const bot of this.store.allBots()) this.repair(bot.id);
    for (const botId of this.store.botsWithInbox()) this.kick(botId);
  }

  state(botId: string): RunState {
    return this.runs.get(botId)?.state ?? "idle";
  }

  /** Resolves when the bot has no active run (used by tests and shutdown). */
  idle(botId: string): Promise<void> {
    if (!this.runs.has(botId)) return Promise.resolve();
    return new Promise((resolve) => {
      const list = this.idleWaiters.get(botId) ?? [];
      list.push(resolve);
      this.idleWaiters.set(botId, list);
    });
  }

  submit(bot: BotRow, text: string, meta: InputMeta): InboxRow {
    if (meta.timezone && meta.source === "chat") this.store.setUserTimezone(bot.user_id, meta.timezone);
    const row = this.store.addInbox(bot.id, text, meta);
    this.emitInbox(bot);
    this.kick(bot.id);
    return row;
  }

  /** Removes a queued input the bot has not picked up yet. */
  unqueue(bot: BotRow, inboxId: number): boolean {
    if (!this.store.inbox(bot.id).some((i) => i.id === inboxId)) return false;
    this.store.deleteInbox([inboxId]);
    this.emitInbox(bot);
    return true;
  }

  stop(botId: string): boolean {
    const run = this.runs.get(botId);
    if (!run) return false;
    run.abort.abort();
    return true;
  }

  stopAll() {
    for (const run of this.runs.values()) run.abort.abort();
  }

  /** Clears a bot's conversation. Refused while the bot is working. */
  clear(bot: BotRow): boolean {
    if (this.runs.has(bot.id)) return false;
    this.store.clearMessages(bot.id);
    this.events.toUser(bot.user_id, { type: "messages.cleared", botId: bot.id });
    return true;
  }

  resolveApproval(userId: string, approvalId: string, decision: Decision): boolean {
    const row = this.store.approval(approvalId);
    if (row?.status !== "pending") return false;
    const bot = this.store.bot(row.bot_id);
    if (!bot || bot.user_id !== userId) return false;
    const finish = this.runs.get(bot.id)?.approvals.get(approvalId);
    if (!finish) {
      this.store.resolveApproval(approvalId, "expired");
      this.events.toUser(userId, { type: "approval.resolved", botId: bot.id, approvalId, status: "expired" });
      return false;
    }
    finish(decision);
    return true;
  }

  // ---------- the loop ----------

  private kick(botId: string) {
    if (this.runs.has(botId)) return;
    const bot = this.store.bot(botId);
    if (!bot) return;
    const run: ActiveRun = {
      botId,
      userId: bot.user_id,
      abort: new AbortController(),
      state: "running",
      failed: false,
      automated: false,
      approvals: new Map(),
    };
    this.runs.set(botId, run);
    this.setState(run, "running");
    this.loop(run)
      .catch((err) => console.error(`[runner] ${botId}:`, err))
      .finally(() => {
        this.runs.delete(botId);
        this.setState(run, "idle");
        for (const resolve of this.idleWaiters.get(botId) ?? []) resolve();
        this.idleWaiters.delete(botId);
        // Input that arrived after the last check starts a new run.
        if (!run.abort.signal.aborted && !run.failed && this.store.inbox(botId).length > 0) this.kick(botId);
      });
  }

  private async loop(run: ActiveRun) {
    const { botId } = run;
    let resume = false;
    try {
      for (let step = 0; ; step++) {
        if (run.abort.signal.aborted) break;
        if (!resume) {
          this.drainInbox(run);
          if (this.store.lastConversationMessage(botId)?.role !== "user") break;
        }
        resume = false;
        if (step >= MAX_STEPS) {
          this.notice(botId, `Stopped after ${MAX_STEPS} model turns in one run. Send a message to continue.`);
          break;
        }
        const bot = this.store.bot(botId);
        if (!bot) break; // deleted while running

        const { provider, model } = this.models.resolve(bot.model);
        this.events.toUser(bot.user_id, { type: "delta.reset", botId });
        const result = await provider.turn({
          model,
          system: systemPrompt(bot, this.store.memories(botId)),
          messages: this.conversation(botId),
          tools: toolSpecs(),
          effort: bot.effort,
          signal: run.abort.signal,
          onText: (text) => this.events.toUser(bot.user_id, { type: "delta", botId, kind: "text", text }),
          onThinking: (text) => this.events.toUser(bot.user_id, { type: "delta", botId, kind: "thinking", text }),
          onReset: () => this.events.toUser(bot.user_id, { type: "delta.reset", botId }),
        });

        const content = result.content.length ? result.content : [{ type: "text", text: "(The model returned an empty reply.)" }];
        this.addMessage(bot, "assistant", content, {
          model: bot.model,
          stopReason: result.stopReason,
          ...(result.note ? { note: result.note } : {}),
        });
        if (result.note) this.notice(botId, result.note);

        const toolUses = content.filter((b: any) => b.type === "tool_use");
        if (toolUses.length > 0) {
          let results: unknown[];
          if (result.stopReason === "max_tokens" || result.stopReason === "refusal") {
            const why =
              result.stopReason === "max_tokens"
                ? "Not run: your reply hit the output limit and this tool call was cut off. Retry with smaller input (for example, write a large file in parts)."
                : "Not run: the reply was declined.";
            results = toolUses.map((tu: any) => toolResultBlock(tu.id, errorResult(why)));
          } else {
            results = await Promise.all(toolUses.map((tu: any) => this.execTool(run, tu)));
          }
          // Input that arrived while the tools ran rides along with their results.
          const extra = this.takeInbox(run);
          this.addMessage(bot, "user", [...results, ...extra.blocks], extra.meta);
          continue;
        }
        if (result.stopReason === "pause_turn") resume = true; // a server tool paused; continue the same turn
      }
    } catch (err) {
      if (!run.abort.signal.aborted) {
        run.failed = true;
        const message = describeError(err);
        this.notice(botId, `Error: ${message}`);
        this.events.toUser(run.userId, { type: "error", botId, message });
      }
    } finally {
      this.repair(botId);
      if (run.abort.signal.aborted) {
        this.notice(botId, "Stopped.");
        // Queued messages stay visible in the chat; the bot answers them with the next message.
        this.drainInbox(run);
      }
    }
  }

  /** Moves queued input into the conversation as one new user message. */
  private drainInbox(run: ActiveRun): boolean {
    const items = this.store.inbox(run.botId);
    if (items.length === 0) return false;
    const bot = this.store.bot(run.botId);
    if (!bot) return false;
    const metas = items.map((i) => (i.meta_json ? JSON.parse(i.meta_json) : {})) as InputMeta[];
    run.automated = metas.every((m) => m.source !== "chat");
    const computer = bot.computer_id ? this.store.computer(bot.computer_id) : null;
    const note = contextNote({
      bot,
      computer,
      online: computer ? this.hub.isOnline(computer.id) : false,
      source: describeSources(metas),
      timezone: metas.find((m) => m.timezone)?.timezone ?? this.store.userById(bot.user_id)?.timezone,
    });
    const blocks = [{ type: "text", text: note }, ...items.map((i) => ({ type: "text", text: i.text }))];
    this.store.deleteInbox(items.map((i) => i.id));
    this.addMessage(bot, "user", blocks, { inputs: metas });
    this.emitInbox(bot);
    return true;
  }

  /** Takes queued input to send along with tool results. */
  private takeInbox(run: ActiveRun): { blocks: unknown[]; meta: Record<string, unknown> | undefined } {
    const items = this.store.inbox(run.botId);
    if (items.length === 0) return { blocks: [], meta: undefined };
    const metas = items.map((i) => (i.meta_json ? JSON.parse(i.meta_json) : {})) as InputMeta[];
    const blocks = items.map((i, n) => ({
      type: "text",
      text: metas[n].source === "chat" ? `[The user sent this while you were working]\n${i.text}` : i.text,
    }));
    this.store.deleteInbox(items.map((i) => i.id));
    const bot = this.store.bot(run.botId);
    if (bot) this.emitInbox(bot);
    return { blocks, meta: { inputs: metas } };
  }

  private conversation(botId: string): ConversationMessage[] {
    return this.store.conversation(botId).map((m) => ({ role: m.role as "user" | "assistant", content: JSON.parse(m.content_json) }));
  }

  /**
   * After a crash or a stop, the last assistant message may hold tool calls
   * without results. The model APIs reject that, so answer them.
   */
  private repair(botId: string) {
    const last = this.store.lastConversationMessage(botId);
    if (last?.role !== "assistant") return;
    const content = JSON.parse(last.content_json) as any[];
    const toolUses = content.filter((b) => b.type === "tool_use");
    if (toolUses.length === 0) return;
    const bot = this.store.bot(botId);
    if (!bot) return;
    this.addMessage(
      bot,
      "user",
      toolUses.map((tu) => toolResultBlock(tu.id, errorResult("Not run: the bot was stopped or the server restarted."))),
      { repaired: true },
    );
  }

  // ---------- tools ----------

  private async execTool(run: ActiveRun, toolUse: { id: string; name: string; input: unknown }): Promise<unknown> {
    const def = TOOL_BY_NAME.get(toolUse.name);
    if (!def) return toolResultBlock(toolUse.id, errorResult(`Unknown tool "${toolUse.name}".`));
    const parsed = def.schema.safeParse(toolUse.input ?? {});
    if (!parsed.success) {
      return toolResultBlock(toolUse.id, errorResult(`Invalid input for ${def.name}: ${z.prettifyError(parsed.error)}`));
    }
    const input = parsed.data as Record<string, unknown>;
    let bot = this.store.bot(run.botId);
    if (!bot) return toolResultBlock(toolUse.id, errorResult("The bot was deleted."));

    if (def.where === "server") return toolResultBlock(toolUse.id, this.serverTool(bot, def, input));

    if (!bot.computer_id) return toolResultBlock(toolUse.id, errorResult(NO_COMPUTER));
    if (!this.hub.isOnline(bot.computer_id)) {
      // Fails at once with the offline message; never asks for approval first.
      return toolResultBlock(toolUse.id, await this.callComputer(run, bot, toolUse.id, def, input));
    }

    if (needsApproval(bot, def)) {
      const outcome = await this.askApproval(run, bot, toolUse.id, def.name, input);
      if (outcome === "deny") {
        return toolResultBlock(
          toolUse.id,
          errorResult("The user denied this action. Do not try it again; ask the user what to do instead."),
        );
      }
      if (outcome === "expired") {
        return toolResultBlock(toolUse.id, errorResult("Nobody approved this action in time, so it did not run."));
      }
      if (outcome === "cancelled") return toolResultBlock(toolUse.id, errorResult("Cancelled by the user."));
      if (outcome === "always") {
        this.store.updateBot(bot.id, def.permission === "shell" ? { perm_shell: "allow" } : { perm_write: "allow" });
        this.events.toUser(bot.user_id, { type: "bots.changed" });
      }
      // The user may have rebound the bot while the card was open.
      bot = this.store.bot(run.botId);
      if (!bot?.computer_id) return toolResultBlock(toolUse.id, errorResult(NO_COMPUTER));
    }
    return toolResultBlock(toolUse.id, await this.callComputer(run, bot, toolUse.id, def, input));
  }

  private callComputer(run: ActiveRun, bot: BotRow, toolUseId: string, def: ToolDef, input: Record<string, unknown>): Promise<ToolResult> {
    if (def.where !== "computer" || !bot.computer_id) return Promise.resolve(errorResult(NO_COMPUTER));
    return this.hub.call({
      computerId: bot.computer_id,
      tool: def.name,
      input,
      context: { botId: bot.id, botName: bot.name, workspace: bot.workspace },
      timeoutSeconds: def.timeoutSeconds(input),
      onOutput: (chunk) => this.events.toUser(bot.user_id, { type: "tool.output", botId: bot.id, toolUseId, chunk }),
      signal: run.abort.signal,
    });
  }

  private askApproval(run: ActiveRun, bot: BotRow, toolUseId: string, tool: string, input: Record<string, unknown>): Promise<Outcome> {
    const ttl = run.automated ? APPROVAL_TTL_AUTOMATED_MS : APPROVAL_TTL_CHAT_MS;
    const row = this.store.createApproval({
      bot_id: bot.id,
      thread_id: MAIN_THREAD,
      tool_use_id: toolUseId,
      tool,
      input_json: JSON.stringify(input),
      expires_at: Date.now() + ttl,
    });
    this.events.toUser(bot.user_id, { type: "approval", approval: approvalDTO(row) });
    this.setState(run, "waiting_approval");

    return new Promise<Outcome>((resolve) => {
      const finish = (outcome: Outcome) => {
        if (!run.approvals.delete(row.id)) return;
        clearTimeout(timer);
        run.abort.signal.removeEventListener("abort", onAbort);
        const status = outcome === "allow" || outcome === "always" ? "approved" : outcome === "expired" ? "expired" : "denied";
        this.store.resolveApproval(row.id, status);
        this.events.toUser(bot.user_id, { type: "approval.resolved", botId: bot.id, approvalId: row.id, status });
        if (run.approvals.size === 0 && !run.abort.signal.aborted) this.setState(run, "running");
        resolve(outcome);
      };
      const onAbort = () => finish("cancelled");
      const timer = setTimeout(() => finish("expired"), ttl);
      run.approvals.set(row.id, finish);
      run.abort.signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  private serverTool(bot: BotRow, def: ToolDef, input: Record<string, any>): ToolResult {
    const ok = (text: string): ToolResult => ({ isError: false, content: [{ type: "text", text }] });
    switch (def.name) {
      case "memory_save": {
        const m = this.store.addMemory(bot.id, String(input.text).trim());
        this.events.toUser(bot.user_id, { type: "memories.changed", botId: bot.id });
        return ok(`Saved to memory as [${m.id}].`);
      }
      case "memory_forget": {
        const done = this.store.deleteMemory(bot.id, String(input.id));
        if (done) this.events.toUser(bot.user_id, { type: "memories.changed", botId: bot.id });
        return done ? ok("Memory deleted.") : errorResult(`No memory with id ${input.id}.`);
      }
      case "routine_create":
      case "routine_list":
      case "routine_delete": {
        if (!this.routines) return errorResult("Routines are not available on this server.");
        try {
          if (def.name === "routine_list") return ok(this.routines.describeForBot(bot.id));
          if (def.name === "routine_delete") {
            return this.routines.deleteForBot(bot.id, String(input.id))
              ? ok("Routine deleted.")
              : errorResult(`No routine with id ${input.id}.`);
          }
          const r = this.routines.createForBot(bot, {
            name: input.name,
            cron: input.cron,
            timezone: input.timezone ?? this.store.userById(bot.user_id)?.timezone ?? undefined,
            prompt: input.prompt,
          });
          return ok(`Routine created with id ${r.id}. Next run: ${r.nextRunAt ? new Date(r.nextRunAt).toISOString() : "never"}.`);
        } catch (err) {
          return errorResult(describeError(err));
        }
      }
      default:
        return errorResult(`Unknown server tool ${def.name}.`);
    }
  }

  // ---------- helpers ----------

  private addMessage(bot: BotRow, role: MessageRole, content: unknown, meta?: Record<string, unknown>) {
    const row = this.store.addMessage(bot.id, role, content, meta);
    this.events.toUser(bot.user_id, { type: "message", botId: bot.id, message: messageDTO(row) });
  }

  private notice(botId: string, text: string) {
    const bot = this.store.bot(botId);
    if (bot) this.addMessage(bot, "notice", [{ type: "text", text }]);
  }

  private emitInbox(bot: BotRow) {
    this.events.toUser(bot.user_id, { type: "inbox", botId: bot.id, inbox: this.store.inbox(bot.id).map(inboxDTO) });
  }

  private setState(run: ActiveRun, state: RunState) {
    run.state = state;
    this.events.toUser(run.userId, { type: "bot.state", botId: run.botId, state });
  }
}

const NO_COMPUTER =
  "No computer is bound to you, so this tool cannot run. Tell the user they can bind one of their computers in your settings.";

export function toolResultBlock(toolUseId: string, result: ToolResult) {
  const content = result.content
    .map((c) =>
      c.type === "text"
        ? { type: "text", text: c.text || "(no output)" }
        : { type: "image", source: { type: "base64", media_type: c.mediaType, data: c.data } },
    )
    .filter(Boolean);
  if (content.length === 0) content.push({ type: "text", text: "(no output)" });
  return { type: "tool_result", tool_use_id: toolUseId, ...(result.isError ? { is_error: true } : {}), content };
}

function describeSources(metas: InputMeta[]): string {
  const parts = metas.map((m) => (m.source === "chat" ? "chat" : `${m.source} "${m.routineName ?? m.routineId ?? ""}"`));
  return [...new Set(parts)].join(", ");
}

function describeError(err: unknown): string {
  if (err instanceof Error) return err.message || err.name;
  return String(err);
}
