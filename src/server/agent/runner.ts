// The agent loop. Each bot runs at most one loop at a time, working on one of
// its threads (the 1:1 chat, requests from another bot, a channel) at a
// time. Input goes into the bot's inbox first, tagged with its thread; the
// loop takes it out at the next safe point, so a message sent while the bot
// works is seen right after the current tool calls finish.

import { z } from "zod";
import type { ApprovalDTO, RunState, WordsSoFar } from "../../shared/api.ts";
import { fileBlock, type SentFile } from "../../shared/message-files.ts";
import { type ApprovalRequestMessage, type BrowserTab, mapBrowserState } from "../../shared/protocol.ts";
import { type Redaction, Redactor } from "../../shared/redact.ts";
import { BROWSER_HALT_TEXT, COMPUTER_HALT_TEXT } from "../../shared/toolsets.ts";
import { type AgentRuns, taskTitle } from "../agent-runs.ts";
import { type BotRow, type InboxRow, MAIN_THREAD, type MessageRole, type MessageRow, type Store, type VaultItemRow } from "../db.ts";
import { approvalDTO, inboxDTO, messageDTO, vaultRequestDTO } from "../dto.ts";
import type { Events } from "../events.ts";
import { errorResult, type Hub, type ToolResult } from "../hub.ts";
import { type Vault, VaultError } from "../vault.ts";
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
import { findPlaceholders, SECRET_FIELDS, substitute, VAULT_FIELDS, type VaultRef } from "./vault-use.ts";

/** Model turns allowed in one run before the bot stops and reports. */
const MAX_STEPS = 200;
/** How long an approval card waits: a person chatting may step away; automations should not hang. */
const APPROVAL_TTL_CHAT_MS = 12 * 3600 * 1000;
const APPROVAL_TTL_AUTOMATED_MS = 30 * 60 * 1000;
/** Tools that work on the bot's browser: they wait while its owner has it. */
const BROWSER_TOOLS: ReadonlySet<string> = new Set(["browser", "browser_dialog", "restart_browser"]);

export type InputSource = "chat" | "routine" | "webhook" | "call" | "channel";

/** Pictures sent with input (from the composer or a channel) become images for the model. */
function imageBlocks(metas: InputMeta[]): unknown[] {
  return metas.flatMap((m) =>
    Array.isArray(m.images)
      ? (m.images as { mediaType: string; data: string }[]).map((img) => ({
          type: "image",
          source: { type: "base64", media_type: img.mediaType, data: img.data },
        }))
      : [],
  );
}

/** Text files sent with input become documents the model reads whole. */
function fileBlocksOf(metas: InputMeta[]): unknown[] {
  return metas.flatMap((m) => (Array.isArray(m.files) ? (m.files as SentFile[]).map(fileBlock) : []));
}

/** What a stored message remembers of its inputs: all but what its blocks hold already (pictures, files). */
const inputsOf = (metas: InputMeta[]) => metas.map(({ images: _images, files: _files, ...m }) => m);

export interface InputMeta {
  source: InputSource;
  /** Someone other than the bot's owner asked for this (a person or another owner's bot). */
  directedBy?: string;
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
 * How one kind of thread ("call:", "ext:") is presented to the model and what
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
  /** The bot's state changed while it works on this thread. */
  onState?(bot: BotRow, threadId: string, state: RunState): void;
  /** An approval card was opened for work on this thread (channels show it as buttons). */
  onApproval?(bot: BotRow, threadId: string, approval: ApprovalDTO): void;
  onApprovalResolved?(bot: BotRow, threadId: string, approvalId: string, status: string): void;
}

interface ActiveRun {
  /** Its own id: Stop names the run it means, so one that arrives late never stops a later run. */
  id: string;
  botId: string;
  userId: string;
  threadId: string;
  abort: AbortController;
  state: RunState;
  automated: boolean;
  approvals: Map<string, (outcome: Outcome) => void>;
  /** Permissions granted for this run only. */
  grants: Set<string>;
  /** Vault items the user allowed for the rest of this run. */
  vaultGrants: Set<string>;
  /** Who other than the owner asked for the work on the current thread; every action needs the owner's approval. */
  directedBy: string | null;
  /** Open vault requests (masked cards), by id. */
  vaultRequests: Map<string, (outcome: VaultRequestOutcome) => void>;
  /** What the bot is saying right now, so far: an app that connects in the middle is told (events.ts). */
  words: { text: string; thinking: string };
}

type VaultRequestOutcome = "fulfilled" | "declined" | "expired" | "cancelled";

export class Runner {
  private runs = new Map<string, ActiveRun>();
  private idleWaiters = new Map<string, (() => void)[]>();
  private handlers: ThreadHandler[] = [];
  /** The page each bot's browser shows, from the last browser result (for per-site approvals). */
  private browserUrls = new Map<string, string>();
  /** Bots whose owner had the browser since then (live view): the page may be another. */
  private movedBrowsers = new Set<string>();
  routines: RoutineService | null = null;
  calls: Calls | null = null;
  vault: Vault | null = null;
  /** Live views: while the owner controls the browser or desktop, the bot's actions there wait. */
  views: { controlled(botId: string, source: "browser" | "desktop"): boolean } | null = null;
  /** What tabs bots' browsers have open (set by the app). */
  tabs: { of(botId: string): BrowserTab[] | null } | null = null;
  /** What bots' coding agents do (set by the app). */
  agentRuns: AgentRuns | null = null;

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
    this.store.expireStaleVaultRequests();
    for (const bot of this.store.allBots()) {
      for (const threadId of this.store.threadsOf(bot.id)) this.repair(bot.id, threadId);
    }
    for (const botId of this.store.botsWithInbox()) this.kick(botId);
  }

  state(botId: string): RunState {
    return this.runs.get(botId)?.state ?? "idle";
  }

  /** The id of the bot's run, or null when idle. */
  runId(botId: string): string | null {
    return this.runs.get(botId)?.id ?? null;
  }

  /** The thread the bot is working on, or null when idle. */
  activeThread(botId: string): string | null {
    return this.runs.get(botId)?.threadId ?? null;
  }

  /** A person's bots that work right now. */
  working(userId: string): { botId: string; state: RunState; threadId: string; run: string }[] {
    const out: { botId: string; state: RunState; threadId: string; run: string }[] = [];
    for (const run of this.runs.values()) {
      if (run.userId === userId && run.state !== "idle")
        out.push({ botId: run.botId, state: run.state, threadId: run.threadId, run: run.id });
    }
    return out;
  }

  /** What a person's bots are saying right now, so far. */
  words(userId: string): WordsSoFar[] {
    const out: WordsSoFar[] = [];
    for (const run of this.runs.values()) {
      if (run.userId === userId && (run.words.text || run.words.thinking))
        out.push({ botId: run.botId, threadId: run.threadId, ...run.words });
    }
    return out;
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

  /**
   * Input from the bot's chat that carries its sender's own id (`clientId` in its meta): taken
   * once. Null when it was taken before, and then nothing happens.
   */
  submitOnce(bot: BotRow, sendId: string, text: string, meta: InputMeta): InboxRow | null {
    const row = this.store.addInboxOnce(bot.user_id, sendId, bot.id, text, { ...meta, clientId: sendId }, MAIN_THREAD);
    if (!row) return null;
    if (meta.timezone && meta.source === "chat") this.store.setUserTimezone(bot.user_id, meta.timezone);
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

  /** Stops the bot's run; with `runId`, only if it is still that run (false: nothing to stop). */
  stop(botId: string, runId?: string): boolean {
    const run = this.runs.get(botId);
    if (!run || (runId !== undefined && run.id !== runId)) return false;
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
    // Its last words in the sidebar went with the chat.
    if (threadId === MAIN_THREAD) this.events.bot(bot.user_id, bot.id);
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
      id: crypto.randomUUID().slice(0, 8),
      botId,
      userId: bot.user_id,
      threadId: MAIN_THREAD,
      abort: new AbortController(),
      state: "running",
      automated: false,
      approvals: new Map(),
      grants: new Set(),
      vaultGrants: new Set(),
      vaultRequests: new Map(),
      directedBy: null,
      words: { text: "", thinking: "" },
    };
    this.runs.set(botId, run);
    this.loop(run)
      .catch((err) => console.error(`[runner] ${botId}:`, err))
      .finally(() => {
        // Cards still open (a tool finished without waiting for them) can no longer matter.
        for (const finish of [...run.approvals.values()]) finish("cancelled");
        for (const finish of [...run.vaultRequests.values()]) finish("cancelled");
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
      run.directedBy = null;
      run.grants.delete("others");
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
        const said = (kind: "text" | "thinking", text: string) => {
          run.words[kind] += text;
          this.events.toUser(bot.user_id, { type: "delta", botId, threadId, kind, text });
        };
        const unsaid = () => {
          run.words = { text: "", thinking: "" };
          this.events.toUser(bot.user_id, { type: "delta.reset", botId, threadId });
        };
        unsaid();
        let result: Awaited<ReturnType<typeof provider.turn>>;
        try {
          result = await provider.turn({
            model,
            system: systemPrompt(bot, this.store.memories(botId)) + (note ? `\n\n${note}` : ""),
            messages: this.conversation(botId, threadId),
            tools: toolSpecs(this.toolsOf(bot)),
            effort: bot.effort,
            signal: run.abort.signal,
            onText: (text) => said("text", text),
            onThinking: (text) => said("thinking", text),
            onReset: unsaid,
          });
          this.models.note(provider.id, null);
          if (result.usage) this.store.addUsage(bot.user_id, bot.model, result.usage.input, result.usage.output);
        } catch (err) {
          if (!run.abort.signal.aborted) {
            this.models.note(provider.id, describeError(err));
            this.store.addProblem(provider.label, describeError(err));
          }
          throw err;
        } finally {
          // Said: from here the words are a message, or nothing.
          run.words = { text: "", thinking: "" };
        }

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
   * waits on a thread (a calling bot) hears that the bot was stopped.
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
    run.directedBy ??= metas.find((m) => m.directedBy)?.directedBy ?? null;
    const computer = bot.computer_id ? this.store.computer(bot.computer_id) : null;
    const note = contextNote({
      bot,
      computer,
      online: computer ? this.hub.isOnline(computer.id) : false,
      source: describeSources(metas),
      timezone: metas.find((m) => m.timezone)?.timezone ?? this.store.userById(bot.user_id)?.timezone,
    });
    const blocks = [
      { type: "text", text: note },
      ...items.filter((i) => i.text).map((i) => ({ type: "text", text: i.text })),
      ...imageBlocks(metas),
      ...fileBlocksOf(metas),
    ];
    this.store.deleteInbox(items.map((i) => i.id));
    this.addMessage(bot, threadId, "user", blocks, { inputs: inputsOf(metas) });
    this.emitInbox(bot);
    return true;
  }

  /** Takes queued input to send along with tool results. */
  private takeInbox(run: ActiveRun, threadId: string): { blocks: unknown[]; meta: Record<string, unknown> | undefined } {
    const items = this.store.inbox(run.botId, threadId);
    if (items.length === 0) return { blocks: [], meta: undefined };
    const metas = items.map((i) => (i.meta_json ? JSON.parse(i.meta_json) : {})) as InputMeta[];
    run.directedBy ??= metas.find((m) => m.directedBy)?.directedBy ?? null;
    const blocks = [
      ...items.map((i, n) => ({
        type: "text",
        text: metas[n].source === "chat" ? `[The user sent this while you were working]\n${i.text}` : i.text,
      })),
      ...imageBlocks(metas),
      ...fileBlocksOf(metas),
    ];
    this.store.deleteInbox(items.map((i) => i.id));
    const bot = this.store.bot(run.botId);
    if (bot) this.emitInbox(bot);
    return { blocks, meta: { inputs: inputsOf(metas) } };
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
      return result(errorResult(cannotRun(def)));
    }
    const parsed = def.schema.safeParse(raw);
    // Toolset inputs come checked by the API; our schema is only a guide for them.
    if (!parsed.success && !toolset) return result(errorResult(`Invalid input for ${def.name}: ${z.prettifyError(parsed.error)}`));
    const input = (parsed.success ? parsed.data : raw) as Record<string, unknown>;
    let bot = this.store.bot(run.botId);
    if (!bot) return result(errorResult("The bot was deleted."));

    // Asked by someone other than the owner: every action needs the owner's approval first.
    let ownerApproved = false;
    if (run.directedBy && !run.grants.has("others")) {
      if (def.where === "computer" && (!bot.computer_id || !this.hub.isOnline(bot.computer_id))) {
        return result(await this.callComputer(run, bot, toolUse.id, def, input)); // fails at once
      }
      const title = `${run.directedBy} asks ${bot.name} to use ${def.name}${describeInput(input)}`;
      const outcome = await this.askApproval(run, bot, toolUse.id, def.name, input, "others", { title });
      const refused = refusal(outcome);
      if (refused) {
        return result(errorResult(`${refused} (You were asked by ${run.directedBy}, not by your user, so your user decides.)`));
      }
      ownerApproved = outcome === "allow";
      bot = this.store.bot(run.botId);
      if (!bot) return result(errorResult("The bot was deleted."));
    }

    if (def.where === "server") return result(await this.serverTool(run, bot, def, input, toolUse.id));

    if (!bot.computer_id) return result(errorResult(NO_COMPUTER));
    if (!this.hub.isOnline(bot.computer_id)) {
      // Fails at once with the offline message; never asks for approval first.
      return result(await this.callComputer(run, bot, toolUse.id, def, input));
    }

    const group = permissionFor(def, input);
    const screen = def.name === "computer" ? "desktop" : BROWSER_TOOLS.has(def.name) ? "browser" : null;
    // The approval must be about what is true when the action runs. While the owner has
    // this screen (live view) the action waits, and afterwards the bot may be on another
    // computer and its browser on another site: so wait first, then decide. A card can stay
    // open long enough for the owner to take over meanwhile; then all of it is done again.
    let site: string | null = null;
    for (;;) {
      if (screen && this.views?.controlled(bot.id, screen)) {
        const waited = await this.waitForScreen(run, bot.id, screen);
        if (waited) return result(errorResult(waited));
        bot = this.store.bot(run.botId);
        if (!bot) return result(errorResult("The bot was deleted."));
        if (!bot.computer_id) return result(errorResult(NO_COMPUTER));
        if (!this.hub.isOnline(bot.computer_id)) return result(await this.callComputer(run, bot, toolUse.id, def, input));
      }
      site = group === "browser" ? await this.siteOfAction(run, bot, def, input) : null;
      // An owner who approved this very call (asked by someone else) is not asked twice.
      if (!group || ownerApproved || !needsApproval(bot, def, this.grantsOf(run, bot), site, input)) break;
      const title = group === "desktop" ? `control the desktop (${String(input.action ?? "").replace(/_/g, " ")})` : undefined;
      const outcome = await this.askApproval(run, bot, toolUse.id, def.name, input, group, { site, title });
      const refused = refusal(outcome);
      if (refused) return result(errorResult(refused));
      // The user may have rebound the bot while the card was open.
      bot = this.store.bot(run.botId);
      if (!bot?.computer_id) return result(errorResult(NO_COMPUTER));
      if (!screen || !this.views?.controlled(bot.id, screen)) break;
    }

    // Allowed because of its site: the computer does it only on a page of that site. The page
    // may have moved on since, or the action may name another tab than was thought.
    const only = site && !ownerApproved && !groupAllowed(bot, "browser", this.grantsOf(run, bot)) ? site : undefined;

    // Vault placeholders are filled in after approval, in a copy for the computer only.
    const refs = findPlaceholders(input);
    if (refs.length === 0) return result(await this.callComputer(run, bot, toolUse.id, def, input, input, [], only));
    if (def.name === "code_agent") {
      return result(errorResult("Vault values cannot be given to a coding agent: it is another model and would see them."));
    }
    const filled = await this.fillVault(run, bot, toolUse.id, def.name, input, refs);
    if ("error" in filled) return result(errorResult(filled.error));
    return result(await this.callComputer(run, bot, toolUse.id, def, input, filled.input, filled.redact, only));
  }

  /**
   * Checks each placeholder (the item exists and is shared with this bot),
   * asks the user for items whose policy is "ask", logs every use, and
   * returns the input with values filled in and the values to hide.
   */
  private async fillVault(
    run: ActiveRun,
    bot: BotRow,
    toolUseId: string,
    tool: string,
    input: Record<string, unknown>,
    refs: VaultRef[],
  ): Promise<{ input: Record<string, unknown>; redact: Redaction[] } | { error: string }> {
    if (!this.vault) return { error: "The vault is not available on this server." };
    const items = new Map<string, VaultItemRow>();
    for (const ref of refs) {
      const item = items.get(ref.name) ?? this.store.vaultItemByName(bot.user_id, ref.name);
      if (!item) {
        return {
          error: `There is no vault item "${ref.name}". Call vault_list to see the items you may use, or vault_request to ask the user for it.`,
        };
      }
      if (!this.store.vaultAccess(item.id).includes(bot.id)) {
        return { error: `The vault item "${ref.name}" is not shared with you. Ask the user to allow you on the Vault page.` };
      }
      if (ref.field && !VAULT_FIELDS[item.kind].includes(ref.field)) {
        return { error: `The vault item "${ref.name}" is a ${item.kind}; its fields are ${VAULT_FIELDS[item.kind].join(", ")}.` };
      }
      items.set(ref.name, item);
    }
    const log = (item: VaultItemRow, outcome: string) =>
      this.store.addVaultUse({ item_id: item.id, bot_id: bot.id, bot_name: bot.name, thread_id: run.threadId, tool, outcome });

    const toAsk = [...items.values()].filter((i) => i.policy === "ask" && !run.vaultGrants.has(i.id));
    if (toAsk.length) {
      const title = `use ${toAsk.map((i) => i.name).join(", ")} from the vault in ${tool}`;
      const outcome = await this.askApproval(run, bot, toolUseId, tool, input, "vault", { title });
      const refused = refusal(outcome);
      if (refused) {
        for (const i of toAsk) log(i, "denied");
        return { error: refused };
      }
      if (outcome === "run") for (const i of toAsk) run.vaultGrants.add(i.id);
    }

    const values = new Map<string, string>();
    const redact: Redaction[] = [];
    try {
      for (const ref of refs) {
        const item = items.get(ref.name)!;
        const field = ref.field ?? VAULT_FIELDS[item.kind][0];
        const value =
          field === "username" ? (item.username ?? "") : field === "url" ? (item.url ?? "") : (this.vault.open(item)[field] ?? "");
        values.set(ref.raw, value);
        if (SECRET_FIELDS.has(field)) redact.push({ value, label: ref.raw });
      }
    } catch (err) {
      return { error: err instanceof VaultError ? `The vault could not be read: ${err.message}` : String(err) };
    }
    for (const item of items.values()) log(item, item.policy === "allow" ? "allowed" : "approved");
    return { input: substitute(input, values), redact };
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

  /** Waits while the owner controls a screen; returns an error text if it gives up. */
  private async waitForScreen(run: ActiveRun, botId: string, screen: "browser" | "desktop"): Promise<string | null> {
    const end = Date.now() + 30 * 60_000;
    this.setState(run, "waiting_approval");
    try {
      while (this.views?.controlled(botId, screen)) {
        if (run.abort.signal.aborted) return "Cancelled by the user.";
        if (Date.now() > end) return `The user kept control of the ${screen} for 30 minutes; try again later.`;
        await Bun.sleep(300);
      }
      return null;
    } finally {
      if (!run.abort.signal.aborted && run.approvals.size === 0 && run.vaultRequests.size === 0) this.setState(run, "running");
    }
  }

  /** Hides every value of a user's vault in a text. */
  hider(userId: string): (text: string) => string {
    const redactor = new Redactor(this.allVaultValues(userId));
    return redactor.active ? (text) => redactor.text(text) : (text) => text;
  }

  /** Every secret value in a user's vault, with its placeholder as the label. */
  private allVaultValues(userId: string): Redaction[] {
    if (!this.vault) return [];
    const out: Redaction[] = [];
    for (const item of this.store.vaultItems(userId)) {
      try {
        const field = VAULT_FIELDS[item.kind][0];
        const value = this.vault.open(item)[field];
        if (value) out.push({ value, label: item.kind === "login" ? `{{vault:${item.name}.password}}` : `{{vault:${item.name}}}` });
      } catch {
        // An item this server cannot decrypt cannot leak from it either.
      }
    }
    return out;
  }

  /** The vault items shared with a bot, as placeholders; never values. */
  private vaultList(bot: BotRow): string {
    const items = this.store.vaultItems(bot.user_id).filter((i) => this.store.vaultAccess(i.id).includes(bot.id));
    if (items.length === 0) return "No vault items are shared with you. Use vault_request to ask the user for one.";
    const lines = items.map((i) => {
      const where = i.kind === "login" ? `, ${[i.url, i.username ? `username ${i.username}` : ""].filter(Boolean).join(", ")}` : "";
      const uses = VAULT_FIELDS[i.kind].map((f, n) => (n === 0 ? `{{vault:${i.name}}}` : `{{vault:${i.name}.${f}}}`)).join(", ");
      return `- ${i.name} (${i.kind}${where}): ${uses}; ${i.policy === "ask" ? "each use needs the user's approval" : "allowed without asking"}`;
    });
    return [
      "Vault items you may use. You never see the values: put a placeholder in a computer tool's input and the value is filled in when the tool runs.",
      ...lines,
      'For shell, pass values as environment variables: env {"TOKEN": "{{vault:github-token}}"} and $TOKEN in the command. Vault values cannot go to code_agent.',
    ].join("\n");
  }

  /**
   * Hands a step only a person may do (a CAPTCHA, a sign-in, a payment) to the owner: a card,
   * from which they take over the bot's screen. The bot waits until they say it is done.
   */
  private async handOver(run: ActiveRun, bot: BotRow, toolUseId: string, input: Record<string, any>): Promise<ToolResult> {
    const screen = input.screen === "desktop" ? "desktop" : "browser";
    if (!bot.computer_id) return errorResult(NO_COMPUTER);
    if (!this.hub.isOnline(bot.computer_id)) return errorResult("Your computer is offline, so your user cannot use its screen now.");
    const caps = this.store.capabilitiesOf(bot.computer_id);
    const can = caps.view && (screen === "browser" ? caps.browser !== null : caps.desktop?.screen && caps.desktop.input);
    if (!can) return errorResult(`Your user cannot take over the ${screen} of this computer. Ask them in the chat what to do.`);
    const site = screen === "browser" ? siteOf(this.browserUrls.get(bot.id)) : null;
    const outcome = await this.askApproval(run, bot, toolUseId, "hand_over", { ...input, screen }, "handoff", {
      title: String(input.what).trim(),
      site,
    });
    if (outcome === "deny")
      return errorResult("Your user cannot do this. Do not ask for the same thing again; go on without it or ask in the chat.");
    if (outcome === "expired")
      return errorResult("Your user did not get to it in time. Say so, and stop here if you cannot go on without it.");
    if (outcome === "cancelled") return errorResult("Cancelled by the user.");
    return {
      isError: false,
      content: [
        { type: "text", text: `Your user did it and gave the ${screen} back. It may show something else now: look before you act.` },
      ],
    };
  }

  /** Asks the user to type a missing secret into a masked card; it goes straight to the vault. */
  private vaultRequest(run: ActiveRun, bot: BotRow, toolUseId: string, input: Record<string, any>): Promise<ToolResult> {
    const name = String(input.name);
    if (this.store.vaultItemByName(bot.user_id, name)) {
      return Promise.resolve(
        errorResult(`The vault already has an item "${name}". If you cannot use it, ask the user to share it with you on the Vault page.`),
      );
    }
    const ttl = run.automated ? APPROVAL_TTL_AUTOMATED_MS : APPROVAL_TTL_CHAT_MS;
    const row = this.store.createVaultRequest({
      user_id: bot.user_id,
      bot_id: bot.id,
      thread_id: run.threadId,
      tool_use_id: toolUseId,
      name,
      kind: input.kind,
      url: input.url ?? null,
      username: input.username ?? null,
      reason: String(input.reason),
      expires_at: Date.now() + ttl,
    });
    this.events.toUser(bot.user_id, { type: "vault.request", request: vaultRequestDTO(row) });
    this.setState(run, "waiting_approval");
    return new Promise<ToolResult>((resolve) => {
      const finish = (outcome: VaultRequestOutcome) => {
        if (!run.vaultRequests.delete(row.id)) return;
        clearTimeout(timer);
        run.abort.signal.removeEventListener("abort", onAbort);
        this.store.resolveVaultRequest(row.id, outcome === "cancelled" ? "expired" : outcome);
        this.events.toUser(bot.user_id, { type: "vault.request.resolved", botId: bot.id, requestId: row.id, status: outcome });
        if (run.approvals.size === 0 && run.vaultRequests.size === 0 && !run.abort.signal.aborted) this.setState(run, "running");
        const placeholder = row.kind === "login" ? `{{vault:${name}.password}}` : `{{vault:${name}}}`;
        resolve(
          outcome === "fulfilled"
            ? {
                isError: false,
                content: [
                  { type: "text", text: `The user saved "${name}" to the vault for you. Use ${placeholder} in a computer tool's input.` },
                ],
              }
            : errorResult(outcome === "declined" ? "The user declined to add it." : "No answer; the request expired."),
        );
      };
      const onAbort = () => finish("cancelled");
      const timer = setTimeout(() => finish("expired"), ttl);
      run.abort.signal.addEventListener("abort", onAbort, { once: true });
      run.vaultRequests.set(row.id, finish);
    });
  }

  /** The user answered a vault request (the HTTP layer saved the item first). */
  finishVaultRequest(requestId: string, botId: string, outcome: "fulfilled" | "declined"): boolean {
    const finish = this.runs.get(botId)?.vaultRequests.get(requestId);
    if (!finish) return false;
    finish(outcome);
    return true;
  }

  /** Whether a run still waits for this vault request. */
  waitsForVaultRequest(requestId: string, botId: string): boolean {
    return this.runs.get(botId)?.vaultRequests.has(requestId) ?? false;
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
    signal?: AbortSignal,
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
        signal,
      },
    );
    if (refusal(outcome)) return { allow: false, scope: "once" };
    return { allow: true, scope: outcome === "always" ? "always" : outcome === "run" ? "run" : "once" };
  }

  /**
   * `sent` is what the computer gets (vault values filled in); `redact` lists
   * those values. The computer hides them, and so does the server, before
   * anything reaches the web app or the stored conversation.
   */
  private async callComputer(
    run: ActiveRun,
    bot: BotRow,
    toolUseId: string,
    def: ToolDef,
    input: Record<string, unknown>,
    sent: Record<string, unknown> = input,
    redact: Redaction[] = [],
    site?: string,
  ): Promise<ToolResult> {
    if (def.where !== "computer" || !bot.computer_id) return errorResult(NO_COMPUTER);
    // Its owner may have turned this part of the computer off while a card was open.
    if (!this.toolsOf(bot).includes(def)) return errorResult(cannotRun(def));
    // The computer hides the values of this call; the server hides every value
    // in the owner's vault, so a value that comes back some other way (a file
    // read back, a page that shows it) is caught too.
    const redactor = new Redactor([...redact, ...this.allVaultValues(bot.user_id)]);
    const emit = (chunk: string) => {
      if (chunk) this.events.toUser(bot.user_id, { type: "tool.output", botId: bot.id, threadId: run.threadId, toolUseId, chunk });
    };
    const task = def.name === "code_agent" ? this.beginTask(run, bot, toolUseId, input) : null;
    const signal = task ? AbortSignal.any([run.abort.signal, task.signal]) : run.abort.signal;
    const raw = await this.hub.call({
      computerId: bot.computer_id,
      tool: def.name,
      input: def.toComputer ? def.toComputer(sent) : sent,
      ...(redact.length ? { redact } : {}),
      ...(site ? { site } : {}),
      context: { botId: bot.id, botName: bot.name, workspace: bot.workspace },
      timeoutSeconds: def.timeoutSeconds(input),
      onOutput: (chunk) => emit(redactor.push(chunk)),
      onSteps: (msg) => task && this.agentRuns?.heard(task.id, msg, (t) => redactor.text(t)),
      onApproval: (req) => this.computerApproval(run, bot.id, toolUseId, req, signal),
      signal,
    });
    emit(redactor.flush());
    const hidden = redactor.active ? redactResult(redactor, raw) : raw;
    const result = task ? this.endTask(run, task.id, hidden) : hidden;
    if (result.meta?.url) {
      this.browserUrls.set(bot.id, result.meta.url);
      this.movedBrowsers.delete(bot.id);
    }
    return result;
  }

  /** A bot gives a coding agent a task: its owner can follow it, and stop it. */
  private beginTask(run: ActiveRun, bot: BotRow, toolUseId: string, input: Record<string, unknown>) {
    if (!this.agentRuns || !bot.computer_id) return null;
    const agent = String(input.agent);
    const task = String(input.prompt);
    return this.agentRuns.begin(bot.user_id, {
      bot_id: bot.id,
      computer_id: bot.computer_id,
      agent,
      agent_name: this.store.capabilitiesOf(bot.computer_id).acp.find((a) => a.id === agent)?.name ?? agent,
      thread_id: run.threadId,
      tool_use_id: toolUseId,
      title: taskTitle(input.title, task),
      task,
      folder: bot.workspace,
    });
  }

  private endTask(run: ActiveRun, id: string, result: ToolResult): ToolResult {
    const said = result.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
    if (this.agentRuns?.stopped(id)) {
      this.agentRuns.end(id, "stopped", "Stopped by you.");
      return errorResult(
        "Your user stopped the coding agent. What it had done until then stays. Do not give it the same task again unless they ask.",
      );
    }
    if (run.abort.signal.aborted) this.agentRuns?.end(id, "stopped", "Stopped with the bot.");
    else this.agentRuns?.end(id, result.isError ? "failed" : "done", said);
    return result;
  }

  /** The owner took a bot's screen in the live view: what the server knew about its browser is old. */
  screenTaken(botId: string, screen: "browser" | "desktop") {
    if (screen !== "browser") return;
    this.browserUrls.delete(botId);
    this.movedBrowsers.add(botId);
  }

  /**
   * The site a browser action is about: of the tab it names, or for a page's question of the tab
   * that asks; else of the one the bot is on. A named tab whose page is not known has no site,
   * and the action needs an approval.
   */
  private async siteOfAction(run: ActiveRun, bot: BotRow, def: ToolDef, input: Record<string, unknown>): Promise<string | null> {
    const tabs = this.tabs?.of(bot.id) ?? [];
    const asking = def.name === "browser_dialog" ? tabs.filter((t) => t.needs === "dialog") : [];
    const named = typeof input.tab_id === "string" ? input.tab_id : asking.length && !asking.some((t) => t.active) ? asking[0].id : null;
    if (named === null) return this.siteNow(run, bot);
    return siteOf(tabs.find((t) => t.id === named)?.url);
  }

  /**
   * The site the bot's browser shows now, for per-site approvals. After the owner had the
   * browser it is unknown, so the computer is asked (a look at the tabs, which changes
   * nothing); if that fails it stays unknown, and the action needs an approval.
   */
  private async siteNow(run: ActiveRun, bot: BotRow): Promise<string | null> {
    if (this.movedBrowsers.has(bot.id) && bot.computer_id) {
      const tabs = await this.hub
        .call({
          computerId: bot.computer_id,
          tool: "browser",
          input: { member: "list_tabs", input: {} },
          context: { botId: bot.id, botName: bot.name, workspace: bot.workspace },
          timeoutSeconds: 20,
          signal: run.abort.signal,
        })
        .catch(() => null);
      if (tabs && !tabs.isError && tabs.meta?.url) {
        this.browserUrls.set(bot.id, tabs.meta.url);
        this.movedBrowsers.delete(bot.id);
      }
    }
    return siteOf(this.browserUrls.get(bot.id));
  }

  private askApproval(
    run: ActiveRun,
    bot: BotRow,
    toolUseId: string,
    tool: string,
    input: Record<string, unknown>,
    group: PermissionGroup,
    extra: { title?: string; site?: string | null; signal?: AbortSignal } = {},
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
    this.handlerFor(run.threadId)?.onApproval?.(bot, run.threadId, approvalDTO(row));
    this.setState(run, "waiting_approval");

    return new Promise<Outcome>((resolve) => {
      const finish = (outcome: Outcome) => {
        if (!run.approvals.delete(row.id)) return;
        clearTimeout(timer);
        run.abort.signal.removeEventListener("abort", onAbort);
        extra.signal?.removeEventListener("abort", onAbort);
        const status = refusal(outcome) === null ? "approved" : outcome === "expired" ? "expired" : "denied";
        this.applyGrant(run, bot, group, outcome, extra.site ?? null);
        this.store.resolveApproval(row.id, status);
        this.events.toUser(bot.user_id, { type: "approval.resolved", botId: bot.id, approvalId: row.id, status });
        this.handlerFor(run.threadId)?.onApprovalResolved?.(bot, run.threadId, row.id, status);
        if (run.approvals.size === 0 && run.vaultRequests.size === 0 && !run.abort.signal.aborted) this.setState(run, "running");
        resolve(outcome);
      };
      const onAbort = () => finish("cancelled");
      const timer = setTimeout(() => finish("expired"), ttl);
      run.approvals.set(row.id, finish);
      run.abort.signal.addEventListener("abort", onAbort, { once: true });
      extra.signal?.addEventListener("abort", onAbort, { once: true });
      if (extra.signal?.aborted) onAbort();
    });
  }

  /** Remembers what the user allowed beyond this one action. */
  private applyGrant(run: ActiveRun, bot: BotRow, group: PermissionGroup, outcome: Outcome, site: string | null) {
    if (group === "vault") return; // vault grants are per item (fillVault)
    if (group === "handoff") return; // nothing was allowed: the owner did something themselves
    if (group === "others") {
      if (outcome === "run") run.grants.add("others");
      return;
    }
    if (outcome === "run") run.grants.add(group);
    else if (outcome === "site" && site) {
      this.store.addSiteGrant(bot.id, site);
      this.events.bot(bot.user_id, bot.id);
    } else if (outcome === "site") run.grants.add(group);
    else if (outcome === "always") {
      const field = { shell: "perm_shell", write: "perm_write", browser: "perm_browser", desktop: "perm_desktop" }[group] as "perm_shell";
      this.store.updateBot(bot.id, { [field]: "allow" });
      this.events.bot(bot.user_id, bot.id);
    }
  }

  private async serverTool(run: ActiveRun, bot: BotRow, def: ToolDef, input: Record<string, any>, toolUseId: string): Promise<ToolResult> {
    const ok = (text: string): ToolResult => ({ isError: false, content: [{ type: "text", text }] });
    switch (def.name) {
      case "vault_list":
        return ok(this.vaultList(bot));
      case "vault_request":
        return this.vaultRequest(run, bot, toolUseId, input);
      case "hand_over":
        return this.handOver(run, bot, toolUseId, input);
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
    this.tell(this.store.addMessage(bot.id, role, content, meta, threadId));
  }

  /** Tells the owner's apps of a stored message. */
  tell(row: MessageRow) {
    const bot = this.store.bot(row.bot_id);
    if (bot) this.events.toUser(bot.user_id, { type: "message", botId: bot.id, message: messageDTO(row) });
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
    const working = state !== "idle";
    this.events.toUser(run.userId, {
      type: "bot.state",
      botId: run.botId,
      state,
      threadId: working ? run.threadId : null,
      run: working ? run.id : null,
    });
    const handler = this.handlerFor(run.threadId);
    const bot = handler?.onState ? this.store.bot(run.botId) : null;
    if (bot) handler?.onState?.(bot, run.threadId, state);
  }
}

/** The tool-result text for an approval that did not allow the action, or null when it did. */
const cannotRun = (def: ToolDef) =>
  `Your current computer cannot run ${def.name}. Its capabilities may have changed, or your user turned this off.`;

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
    m.source === "chat"
      ? "chat"
      : m.source === "channel"
        ? `${m.channelKind} from ${m.sender}`
        : m.routineName || m.routineId
          ? `${m.source} "${m.routineName ?? m.routineId}"`
          : m.source,
  );
  return [...new Set(parts)].join(", ");
}

function describeError(err: unknown): string {
  if (err instanceof Error) return err.message || err.name;
  return String(err);
}

/** A tool result with vault values hidden in its text, page titles and URLs. */
function redactResult(r: Redactor, result: ToolResult): ToolResult {
  return {
    ...result,
    content: result.content.map((c) =>
      c.type === "text" ? { ...c, text: r.text(c.text) } : c.type === "browser_state" ? mapBrowserState(c, (s) => r.text(s)) : c,
    ),
    meta: result.meta && {
      ...result.meta,
      url: result.meta.url && r.text(result.meta.url),
      title: result.meta.title && r.text(result.meta.title),
    },
  };
}

/** A short look at a tool input for approval titles: the command, path, or other main field. */
function describeInput(input: Record<string, unknown>): string {
  const main = input.command ?? input.path ?? input.action ?? input.text ?? input.message ?? input.name ?? input.prompt;
  if (typeof main !== "string" || !main) return "";
  return `: ${main.length > 120 ? `${main.slice(0, 120)}…` : main}`;
}
