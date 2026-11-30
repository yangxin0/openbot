// The agent loop. Each bot runs at most one loop at a time, working on one of
// its threads (the 1:1 chat, a group chat, requests from another bot) at a
// time. Input goes into the bot's inbox first, tagged with its thread; the
// loop takes it out at the next safe point, so a message sent while the bot
// works is seen right after the current tool calls finish.

import { z } from "zod";
import type { RunState } from "../../shared/api.ts";
import type { ApprovalRequestMessage } from "../../shared/protocol.ts";
import { BROWSER_HALT_TEXT, COMPUTER_HALT_TEXT } from "../../shared/toolsets.ts";
import { type BotRow, type InboxRow, MAIN_THREAD, type MessageRole, type Store } from "../db.ts";
import { approvalDTO, inboxDTO, messageDTO } from "../dto.ts";
import type { Events } from "../events.ts";
import { errorResult, type Hub, type ToolResult } from "../hub.ts";
import type { Calls } from "./calls.ts";
import { contextNote, systemPrompt } from "./context.ts";
import type { Models } from "./providers/index.ts";
import type { ConversationMessage } from "./providers/types.ts";
import {
  type Grants,
  groupAllowed,
  needsApproval,
  type PermissionGroup,
  permissionFor,
  TOOL_BY_NAME,
  type ToolDef,
  toolSpecs,
  toolsFor,
} from "./tools.ts";

/** Model turns allowed in one run before the bot stops and reports. */
const MAX_STEPS = 200;
/** How long an approval card waits: a person chatting may step away; automations should not hang. */
const APPROVAL_TTL_CHAT_MS = 12 * 3600 * 1000;
const APPROVAL_TTL_AUTOMATED_MS = 30 * 60 * 1000;

export type InputSource = "chat" | "routine" | "webhook" | "call" | "group";

export interface InputMeta {
  source: InputSource;
  routineId?: string;
  routineName?: string;
  timezone?: string;
  [key: string]: unknown;
}

/** allow: once; run: for the rest of this run; site: always on this site (browser); always: change the bot's permission. */
export type Decision = "allow" | "run" | "site" | "always" | "deny";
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

/**
 * How one kind of thread ("chat:", "call:") is presented to the model and what
 * happens to the bot's replies there. The main thread needs no handler.
 */
export interface ThreadHandler {
  prefix: string;
  /** Short name of the thread for lists in the UI. */
  title(bot: BotRow, threadId: string): string;
  /** A system-prompt section for this thread; keep it stable so caching works. */
  systemNote(bot: BotRow, threadId: string): string;
  /** The bot ended its turn with this reply. */
  onReply?(bot: BotRow, threadId: string, text: string): void;
  /** The run ended without a reply (an error, or the user stopped the bot). */
  onFailure?(bot: BotRow, threadId: string, reason: string): void;
}

interface ActiveRun {
  botId: string;
  userId: string;
  threadId: string;
  abort: AbortController;
  state: RunState;
  automated: boolean;
  approvals: Map<string, (outcome: Outcome) => void>;
  /** Permissions granted for this run only. */
  grants: Set<string>;
}

export class Runner {
  private runs = new Map<string, ActiveRun>();
  private idleWaiters = new Map<string, (() => void)[]>();
  private handlers: ThreadHandler[] = [];
  /** The page each bot's browser shows, from the last browser result (for per-site approvals). */
  private browserUrls = new Map<string, string>();
  routines: RoutineService | null = null;
  calls: Calls | null = null;

  constructor(
    private store: Store,
    private hub: Hub,
    private events: Events,
    private models: Models,
  ) {}

  addThreadHandler(handler: ThreadHandler) {
    this.handlers.push(handler);
  }

  handlerFor(threadId: string): ThreadHandler | undefined {
    return this.handlers.find((h) => threadId.startsWith(h.prefix));
  }

  threadTitle(bot: BotRow, threadId: string): string {
    if (threadId === MAIN_THREAD) return "Chat with you";
    return this.handlerFor(threadId)?.title(bot, threadId) ?? threadId;
  }

  /** Called once at startup: repairs interrupted runs and resumes queued input. */
  start() {
    this.store.expireStaleApprovals();
    for (const bot of this.store.allBots()) {
      for (const threadId of this.store.threadsOf(bot.id)) this.repair(bot.id, threadId);
    }
    for (const botId of this.store.botsWithInbox()) this.kick(botId);
  }

  state(botId: string): RunState {
    return this.runs.get(botId)?.state ?? "idle";
  }

  /** The thread the bot is working on, or null when idle. */
  activeThread(botId: string): string | null {
    return this.runs.get(botId)?.threadId ?? null;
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

  submit(bot: BotRow, text: string, meta: InputMeta, threadId: string = MAIN_THREAD): InboxRow {
    if (meta.timezone && meta.source === "chat") this.store.setUserTimezone(bot.user_id, meta.timezone);
    const row = this.store.addInbox(bot.id, text, meta, threadId);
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

  /** Clears one of the bot's threads. Refused while the bot works on it. */
  clear(bot: BotRow, threadId: string = MAIN_THREAD): boolean {
    if (this.runs.get(bot.id)?.threadId === threadId) return false;
    this.store.clearMessages(bot.id, threadId);
    this.events.toUser(bot.user_id, { type: "messages.cleared", botId: bot.id, threadId });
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
      threadId: MAIN_THREAD,
      abort: new AbortController(),
      state: "running",
      automated: false,
      approvals: new Map(),
      grants: new Set(),
    };
    this.runs.set(botId, run);
    this.loop(run)
      .catch((err) => console.error(`[runner] ${botId}:`, err))
      .finally(() => {
        // Cards still open (a tool finished without waiting for them) can no longer matter.
        for (const finish of [...run.approvals.values()]) finish("cancelled");
        this.runs.delete(botId);
        this.setState(run, "idle");
        for (const resolve of this.idleWaiters.get(botId) ?? []) resolve();
        this.idleWaiters.delete(botId);
        // Input that arrived after the last check starts a new run.
        if (!run.abort.signal.aborted && this.store.inbox(botId).length > 0) this.kick(botId);
      });
  }

  /** Works through the bot's threads, oldest queued input first. */
  private async loop(run: ActiveRun) {
    const failed = new Set<string>();
    while (!run.abort.signal.aborted) {
      const next = this.store.inbox(run.botId).find((i) => !failed.has(i.thread_id));
      if (!next) break;
      run.threadId = next.thread_id;
      this.setState(run, "running");
      if (!(await this.runThread(run, next.thread_id))) failed.add(next.thread_id);
    }
    if (run.abort.signal.aborted) this.afterStop(run);
  }

  /** Runs one thread until the bot has answered all its input. False when it failed. */
  private async runThread(run: ActiveRun, threadId: string): Promise<boolean> {
    const { botId } = run;
    const handler = this.handlerFor(threadId);
    let resume = false;
    try {
      for (let step = 0; ; step++) {
        if (run.abort.signal.aborted) return true;
        if (!resume) {
          this.drainInbox(run, threadId);
          if (this.store.lastConversationMessage(botId, threadId)?.role !== "user") return true;
        }
        resume = false;
        if (step >= MAX_STEPS) {
          this.notice(botId, threadId, `Stopped after ${MAX_STEPS} model turns in one run. Send a message to continue.`);
          handler?.onFailure?.(this.store.bot(botId)!, threadId, `the bot stopped after ${MAX_STEPS} model turns`);
          return false;
        }
        const bot = this.store.bot(botId);
        if (!bot) return true; // deleted while running

        const { provider, model } = this.models.resolve(bot.model);
        const note = handler?.systemNote(bot, threadId);
        this.events.toUser(bot.user_id, { type: "delta.reset", botId, threadId });
        const result = await provider.turn({
          model,
          system: systemPrompt(bot, this.store.memories(botId)) + (note ? `\n\n${note}` : ""),
          messages: this.conversation(botId, threadId),
          tools: toolSpecs(this.toolsOf(bot)),
          effort: bot.effort,
          signal: run.abort.signal,
          onText: (text) => this.events.toUser(bot.user_id, { type: "delta", botId, threadId, kind: "text", text }),
          onThinking: (text) => this.events.toUser(bot.user_id, { type: "delta", botId, threadId, kind: "thinking", text }),
          onReset: () => this.events.toUser(bot.user_id, { type: "delta.reset", botId, threadId }),
        });

        const content = result.content.length ? result.content : [{ type: "text", text: "(The model returned an empty reply.)" }];
        this.addMessage(bot, threadId, "assistant", content, {
          model: bot.model,
          stopReason: result.stopReason,
          ...(result.note ? { note: result.note } : {}),
        });
        if (result.note) this.notice(botId, threadId, result.note);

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
            results = await this.execBatch(run, toolUses);
          }
          // Input that arrived while the tools ran rides along with their results.
          const extra = this.takeInbox(run, threadId);
          this.addMessage(bot, threadId, "user", [...results, ...extra.blocks], extra.meta);
          continue;
        }
        if (result.stopReason === "pause_turn") {
          resume = true; // a server tool paused; continue the same turn
          continue;
        }
        // The bot ended its turn: hand the reply to the thread's owner.
        const reply = content
          .filter((b: any) => b.type === "text")
          .map((b: any) => b.text)
          .join("\n")
          .trim();
        handler?.onReply?.(bot, threadId, reply);
      }
    } catch (err) {
      if (run.abort.signal.aborted) return true;
      const message = describeError(err);
      this.notice(botId, threadId, `Error: ${message}`);
      this.events.toUser(run.userId, { type: "error", botId, message });
      const bot = this.store.bot(botId);
      if (bot) handler?.onFailure?.(bot, threadId, message);
      return false;
    } finally {
      this.repair(botId, threadId);
    }
  }

  /**
   * Stop ends all the bot's work: the current thread gets a notice, queued
   * input in every thread is kept in its conversation unanswered, and whoever
   * waits on a thread (a calling bot, a group) hears that the bot was stopped.
   */
  private afterStop(run: ActiveRun) {
    const bot = this.store.bot(run.botId);
    if (!bot) return;
    const threads = new Set([run.threadId, ...this.store.inbox(run.botId).map((i) => i.thread_id)]);
    for (const threadId of threads) {
      this.repair(run.botId, threadId);
      if (threadId === run.threadId) this.notice(run.botId, threadId, "Stopped.");
      this.drainInbox(run, threadId);
      this.handlerFor(threadId)?.onFailure?.(bot, threadId, "the user stopped the bot");
    }
  }

  /** Moves a thread's queued input into its conversation as one new user message. */
  private drainInbox(run: ActiveRun, threadId: string): boolean {
    const items = this.store.inbox(run.botId, threadId);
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
    this.addMessage(bot, threadId, "user", blocks, { inputs: metas });
    this.emitInbox(bot);
    return true;
  }

  /** Takes queued input to send along with tool results. */
  private takeInbox(run: ActiveRun, threadId: string): { blocks: unknown[]; meta: Record<string, unknown> | undefined } {
    const items = this.store.inbox(run.botId, threadId);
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

  private conversation(botId: string, threadId: string): ConversationMessage[] {
    return this.store
      .conversation(botId, threadId)
      .map((m) => ({ role: m.role as "user" | "assistant", content: JSON.parse(m.content_json) }));
  }

  /**
   * After a crash or a stop, the last assistant message may hold tool calls
   * without results. The model APIs reject that, so answer them.
   */
  private repair(botId: string, threadId: string) {
    const last = this.store.lastConversationMessage(botId, threadId);
    if (last?.role !== "assistant") return;
    const content = JSON.parse(last.content_json) as any[];
    const toolUses = content.filter((b) => b.type === "tool_use");
    if (toolUses.length === 0) return;
    const bot = this.store.bot(botId);
    if (!bot) return;
    this.addMessage(
      bot,
      threadId,
      "user",
      toolUses.map((tu) => toolResultBlock(tu.id, errorResult("Not run: the bot was stopped or the server restarted."))),
      { repaired: true },
    );
  }

  // ---------- tools ----------

  /** The tools a bot gets on the computer it is bound to now. */
  private toolsOf(bot: BotRow): ToolDef[] {
    return toolsFor(bot.computer_id ? this.store.capabilitiesOf(bot.computer_id) : null);
  }

  /**
   * Runs one tool call. A call to a member of an Anthropic client toolset
   * arrives as { name: "<member>", toolset_name: "browser" }; it maps to the
   * matching tool with the member as its action, and its result echoes the
   * toolset name.
   */
  private async execTool(run: ActiveRun, toolUse: { id: string; name: string; input: unknown; toolset_name?: string }): Promise<any> {
    const toolset = toolUse.toolset_name;
    const result = (r: ToolResult) => toolResultBlock(toolUse.id, r, toolset);
    const name = toolset ?? toolUse.name;
    const raw = toolset ? { action: toolUse.name, ...((toolUse.input as object) ?? {}) } : (toolUse.input ?? {});
    const def = TOOL_BY_NAME.get(name);
    if (!def) return result(errorResult(`Unknown tool "${toolUse.name}".`));
    const current = this.store.bot(run.botId);
    if (current && !this.toolsOf(current).includes(def)) {
      return result(errorResult(`Your current computer cannot run ${def.name}. Its capabilities may have changed.`));
    }
    const parsed = def.schema.safeParse(raw);
    // Toolset inputs come checked by the API; our schema is only a guide for them.
    if (!parsed.success && !toolset) return result(errorResult(`Invalid input for ${def.name}: ${z.prettifyError(parsed.error)}`));
    const input = (parsed.success ? parsed.data : raw) as Record<string, unknown>;
    let bot = this.store.bot(run.botId);
    if (!bot) return result(errorResult("The bot was deleted."));

    if (def.where === "server") return result(await this.serverTool(run, bot, def, input));

    if (!bot.computer_id) return result(errorResult(NO_COMPUTER));
    if (!this.hub.isOnline(bot.computer_id)) {
      // Fails at once with the offline message; never asks for approval first.
      return result(await this.callComputer(run, bot, toolUse.id, def, input));
    }

    const group = permissionFor(def, input);
    const site = group === "browser" ? siteOf(this.browserUrls.get(bot.id)) : null;
    if (group && needsApproval(bot, def, this.grantsOf(run, bot), site, input)) {
      const title = group === "desktop" ? `control the desktop (${String(input.action ?? "").replace(/_/g, " ")})` : undefined;
      const outcome = await this.askApproval(run, bot, toolUse.id, def.name, input, group, { site, title });
      const refused = refusal(outcome);
      if (refused) return result(errorResult(refused));
      // The user may have rebound the bot while the card was open.
      bot = this.store.bot(run.botId);
      if (!bot?.computer_id) return result(errorResult(NO_COMPUTER));
    }
    return result(await this.callComputer(run, bot, toolUse.id, def, input));
  }

  /**
   * Calls of toolset members in one turn are a batch: run in order and stop at
   * the first failure, answering the rest with the toolset's halt text.
   */
  private async execBatch(run: ActiveRun, toolUses: any[]): Promise<unknown[]> {
    if (!toolUses.some((tu) => tu.toolset_name)) return Promise.all(toolUses.map((tu) => this.execTool(run, tu)));
    const halted = new Set<string>();
    const out: unknown[] = [];
    for (const tu of toolUses) {
      if (tu.toolset_name && halted.has(tu.toolset_name)) {
        const text = tu.toolset_name === "computer" ? COMPUTER_HALT_TEXT : BROWSER_HALT_TEXT;
        out.push(toolResultBlock(tu.id, errorResult(text), tu.toolset_name));
        continue;
      }
      const block = await this.execTool(run, tu);
      if (tu.toolset_name && block.is_error) halted.add(tu.toolset_name);
      out.push(block);
    }
    return out;
  }

  private grantsOf(run: ActiveRun, bot: BotRow): Grants {
    return { run: run.grants, sites: this.store.siteGrants(bot.id) };
  }

  /**
   * A running tool on the computer asks for permission (a coding agent wants
   * to run a command or edit a file). Same rules and cards as the bot's own calls.
   */
  private async computerApproval(
    run: ActiveRun,
    botId: string,
    toolUseId: string,
    req: ApprovalRequestMessage,
  ): Promise<{ allow: boolean; scope: "once" | "run" | "always" }> {
    const bot = this.store.bot(botId);
    if (!bot) return { allow: false, scope: "once" };
    if (req.group === "read") return { allow: true, scope: "once" };
    const site = req.site ?? null;
    if (groupAllowed(bot, req.group, this.grantsOf(run, bot), site)) return { allow: true, scope: "once" };
    const outcome = await this.askApproval(
      run,
      bot,
      toolUseId,
      "computer_request",
      { title: req.title, detail: req.detail ?? null },
      req.group,
      {
        title: req.title,
        site,
      },
    );
    if (refusal(outcome)) return { allow: false, scope: "once" };
    return { allow: true, scope: outcome === "always" ? "always" : outcome === "run" ? "run" : "once" };
  }

  private async callComputer(
    run: ActiveRun,
    bot: BotRow,
    toolUseId: string,
    def: ToolDef,
    input: Record<string, unknown>,
  ): Promise<ToolResult> {
    if (def.where !== "computer" || !bot.computer_id) return errorResult(NO_COMPUTER);
    const result = await this.hub.call({
      computerId: bot.computer_id,
      tool: def.name,
      input: def.toComputer ? def.toComputer(input) : input,
      context: { botId: bot.id, botName: bot.name, workspace: bot.workspace },
      timeoutSeconds: def.timeoutSeconds(input),
      onOutput: (chunk) =>
        this.events.toUser(bot.user_id, { type: "tool.output", botId: bot.id, threadId: run.threadId, toolUseId, chunk }),
      onApproval: (req) => this.computerApproval(run, bot.id, toolUseId, req),
      signal: run.abort.signal,
    });
    if (result.meta?.url) this.browserUrls.set(bot.id, result.meta.url);
    return result;
  }

  private askApproval(
    run: ActiveRun,
    bot: BotRow,
    toolUseId: string,
    tool: string,
    input: Record<string, unknown>,
    group: PermissionGroup,
    extra: { title?: string; site?: string | null } = {},
  ): Promise<Outcome> {
    const ttl = run.automated ? APPROVAL_TTL_AUTOMATED_MS : APPROVAL_TTL_CHAT_MS;
    const row = this.store.createApproval({
      bot_id: bot.id,
      thread_id: run.threadId,
      perm_group: group,
      title: extra.title ?? null,
      site: extra.site ?? null,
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
        const status = refusal(outcome) === null ? "approved" : outcome === "expired" ? "expired" : "denied";
        this.applyGrant(run, bot, group, outcome, extra.site ?? null);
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

  /** Remembers what the user allowed beyond this one action. */
  private applyGrant(run: ActiveRun, bot: BotRow, group: PermissionGroup, outcome: Outcome, site: string | null) {
    if (outcome === "run") run.grants.add(group);
    else if (outcome === "site" && site) this.store.addSiteGrant(bot.id, site);
    else if (outcome === "site") run.grants.add(group);
    else if (outcome === "always") {
      const field = { shell: "perm_shell", write: "perm_write", browser: "perm_browser", desktop: "perm_desktop" }[group] as "perm_shell";
      this.store.updateBot(bot.id, { [field]: "allow" });
      this.events.toUser(bot.user_id, { type: "bots.changed" });
    }
  }

  private async serverTool(run: ActiveRun, bot: BotRow, def: ToolDef, input: Record<string, any>): Promise<ToolResult> {
    const ok = (text: string): ToolResult => ({ isError: false, content: [{ type: "text", text }] });
    switch (def.name) {
      case "list_bots":
        return this.calls ? ok(this.calls.listBots(bot)) : errorResult("Calls between bots are not available on this server.");
      case "ask_bot":
        if (!this.calls) return errorResult("Calls between bots are not available on this server.");
        return this.calls.ask(bot, run.threadId, String(input.bot), String(input.message), run.abort.signal);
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

  private addMessage(bot: BotRow, threadId: string, role: MessageRole, content: unknown, meta?: Record<string, unknown>) {
    const row = this.store.addMessage(bot.id, role, content, meta, threadId);
    this.events.toUser(bot.user_id, { type: "message", botId: bot.id, message: messageDTO(row) });
  }

  private notice(botId: string, threadId: string, text: string) {
    const bot = this.store.bot(botId);
    if (bot) this.addMessage(bot, threadId, "notice", [{ type: "text", text }]);
  }

  private emitInbox(bot: BotRow) {
    this.events.toUser(bot.user_id, { type: "inbox", botId: bot.id, inbox: this.store.inbox(bot.id).map(inboxDTO) });
  }

  private setState(run: ActiveRun, state: RunState) {
    run.state = state;
    this.events.toUser(run.userId, { type: "bot.state", botId: run.botId, state, threadId: state === "idle" ? null : run.threadId });
  }
}

/** The tool-result text for an approval that did not allow the action, or null when it did. */
function refusal(outcome: Outcome): string | null {
  if (outcome === "deny") return "The user denied this action. Do not try it again; ask the user what to do instead.";
  if (outcome === "expired") return "Nobody approved this action in time, so it did not run.";
  if (outcome === "cancelled") return "Cancelled by the user.";
  return null;
}

/** "github.com" for "https://github.com/x"; null when unknown. */
export function siteOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).host || null;
  } catch {
    return null;
  }
}

const NO_COMPUTER =
  "No computer is bound to you, so this tool cannot run. Tell the user they can bind one of their computers in your settings.";

/**
 * A stored tool_result block. Members of an Anthropic client toolset (browser,
 * computer) echo its toolset_name. browser_state blocks are kept as they are:
 * the Anthropic API renders them, and the OpenAI providers turn them into text.
 */
export function toolResultBlock(toolUseId: string, result: ToolResult, toolsetName?: string) {
  const content: Record<string, unknown>[] = result.content.map((c) =>
    c.type === "text"
      ? { type: "text", text: c.text || "(no output)" }
      : c.type === "image"
        ? { type: "image", source: { type: "base64", media_type: c.mediaType, data: c.data } }
        : { ...c },
  );
  // An error result never carries browser_state.
  const kept = result.isError ? content.filter((c) => c.type !== "browser_state") : content;
  if (kept.length === 0) kept.push({ type: "text", text: "(no output)" });
  return {
    type: "tool_result",
    tool_use_id: toolUseId,
    ...(toolsetName ? { toolset_name: toolsetName } : {}),
    ...(result.isError ? { is_error: true } : {}),
    content: kept,
  };
}

function describeSources(metas: InputMeta[]): string {
  const parts = metas.map((m) =>
    m.source === "chat" ? "chat" : m.routineName || m.routineId ? `${m.source} "${m.routineName ?? m.routineId}"` : m.source,
  );
  return [...new Set(parts)].join(", ");
}

function describeError(err: unknown): string {
  if (err instanceof Error) return err.message || err.name;
  return String(err);
}
