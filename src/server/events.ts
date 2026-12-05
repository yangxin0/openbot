// The live connection to a person's apps. Each app holds one WebSocket (`/api/ws`) and says
// first how far it is ("hello": the number of the last change it has). The server sends what
// it missed, or everything fresh when that cannot be done, then "now live", and from there
// each change as it happens, numbered (changes.ts). Both sides give a sign of life, so a dead
// connection is noticed on either end (the canvas's "Messages on every device" board).

import type { Server, ServerWebSocket } from "bun";
import type { AppFrame, BotDTO, ComputerDTO, FreshCopy, Have, NowLive, ServerEvent, WordsSoFar } from "../shared/api.ts";
import { numbered } from "../shared/changes.ts";
import { Changes, type Shape } from "./changes.ts";

export interface BrowserSocketData {
  kind: "browser";
  userId: string;
  /** When the app last said anything. */
  heard?: number;
  /** It said where it is, and gets every change from there. */
  following?: boolean;
}

type BrowserSocket = ServerWebSocket<BrowserSocketData>;

export type EventListener = (userId: string, event: ServerEvent) => void;

/** What the connection asks of the rest of the server: how things are right now. */
export interface LiveSource {
  /** Everything a person's apps keep live. */
  fresh(userId: string): Omit<FreshCopy, "type" | "list" | "seq">;
  /** One of the person's bots; null when it is gone. */
  bot(userId: string, botId: string): BotDTO | null;
  computer(userId: string, computerId: string): ComputerDTO | null;
  /** Their bots that work right now. */
  working(userId: string): NowLive["working"];
  /** What their bots are saying right now, so far. */
  words(userId: string): WordsSoFar[];
}

export interface LiveTimes {
  /** How often the server gives a sign of life; an app answers each one. */
  aliveMs: number;
  /** After this long without a word, the other side counts as gone. */
  silentMs: number;
}

const TIMES: LiveTimes = { aliveMs: 15_000, silentMs: 40_000 };

/** A desktop app counts as in use this long after it last said so (it says so every 30 seconds). */
const PRESENCE_MS = 90_000;

const ALIVE = JSON.stringify({ type: "alive" });

const isHave = (v: unknown): v is Have =>
  typeof v === "object" && v !== null && typeof (v as Have).list === "string" && Number.isInteger((v as Have).seq);

/** What a later change of the same kind replaces, and what a change is forgotten with (changes.ts). */
function shapeOf(e: ServerEvent): Shape {
  switch (e.type) {
    case "message":
      return { scopes: [`bot:${e.botId}`, `thread:${e.botId}|${e.message.threadId}`] };
    case "messages.cleared":
    case "bot.state":
      return { scopes: [`bot:${e.botId}`] };
    case "inbox":
    case "memories.changed":
    case "routines.changed":
    case "channels.changed":
    case "browser.tabs":
    case "bot.read":
      return { key: `${e.type}:${e.botId}`, scopes: [`bot:${e.botId}`] };
    case "bot":
      return { key: `bot:${e.bot.id}` };
    case "bot.removed":
      return { key: `bot:${e.botId}` };
    case "computer":
      return { key: `computer:${e.computer.id}` };
    case "computer.removed":
      return { key: `computer:${e.computerId}` };
    case "approval":
      return { key: `approval:${e.approval.id}`, scopes: [`bot:${e.approval.botId}`] };
    case "approval.resolved":
      return { key: `approval:${e.approvalId}`, scopes: [`bot:${e.botId}`] };
    case "vault.request":
      return { key: `vault.request:${e.request.id}`, scopes: [`bot:${e.request.botId}`] };
    case "vault.request.resolved":
      return { key: `vault.request:${e.requestId}`, scopes: [`bot:${e.botId}`] };
    case "agent.run":
      return { key: `agent.run:${e.run.id}`, scopes: [`bot:${e.run.botId}`] };
    case "user.changed":
      return { key: "user" };
    case "sections":
      return { key: "sections" };
    default:
      return {};
  }
}

export class Events {
  private server: Server<unknown> | null = null;
  private source: LiveSource | null = null;
  private listeners = new Set<EventListener>();
  private changes = new Changes();
  private sockets = new Set<BrowserSocket>();
  private times: LiveTimes;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(times: Partial<LiveTimes> = {}) {
    this.times = { ...TIMES, ...times };
  }

  attach(server: Server<unknown>, source: LiveSource) {
    this.server = server;
    this.source = source;
    this.timer = setInterval(() => this.signsOfLife(), this.times.aliveMs);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** In-process listeners (the notifier, and tests). */
  listen(fn: EventListener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Desktop apps whose person is at the computer: per socket, until when that holds. */
  private presence = new Map<object, { userId: string; until: number }>();

  socketOpened(ws: BrowserSocket) {
    ws.data.heard = Date.now();
    this.sockets.add(ws);
  }

  /**
   * A message from an app: where it is ("hello"), a sign of life, or a desktop app saying
   * whether its person is at the computer.
   */
  message(ws: BrowserSocket, raw: string | Buffer) {
    ws.data.heard = Date.now();
    let msg: Partial<AppFrame> & { have?: unknown; active?: unknown };
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (msg?.type === "hello") this.hello(ws, msg.have);
    if (msg?.type !== "presence" || typeof msg.active !== "boolean") return;
    if (msg.active) this.presence.set(ws, { userId: ws.data.userId, until: Date.now() + PRESENCE_MS });
    else this.presence.delete(ws);
  }

  socketClosed(ws: BrowserSocket) {
    this.sockets.delete(ws);
    this.presence.delete(ws);
  }

  /**
   * An app says how far it is. It gets what it missed, in order, or everything fresh; then
   * "now live", and from there every change. All in one go: nothing can happen in between.
   */
  private hello(ws: BrowserSocket, have: unknown) {
    if (ws.data.following || !this.source) return;
    const userId = ws.data.userId;
    const missed = isHave(have) && have.list === this.changes.list ? this.changes.after(userId, have.seq) : null;
    const seq = this.changes.last(userId);
    if (missed) for (const json of missed) ws.send(json, true);
    else {
      const fresh: FreshCopy = { type: "fresh", list: this.changes.list, seq, ...this.source.fresh(userId) };
      ws.send(JSON.stringify(fresh), true);
    }
    const live: NowLive = {
      type: "live",
      seq,
      working: this.source.working(userId),
      words: this.source.words(userId),
      silentMs: this.times.silentMs,
    };
    ws.send(JSON.stringify(live), true);
    ws.subscribe(topicFor(userId));
    ws.data.following = true;
  }

  /** "Still here" to every app; one that has said nothing for too long is gone. */
  private signsOfLife() {
    const now = Date.now();
    for (const ws of this.sockets) {
      if (now - (ws.data.heard ?? now) > this.times.silentMs) ws.close(4000, "No sign of life");
      else ws.send(ALIVE);
    }
  }

  /** A desktop app of this person is open and they are at the computer. */
  desktopInUse(userId: string): boolean {
    const now = Date.now();
    for (const p of this.presence.values()) if (p.userId === userId && p.until > now) return true;
    return false;
  }

  /** Whether the person has an app open right now. */
  hasViewers(userId: string): boolean {
    for (const ws of this.sockets) if (ws.data.userId === userId) return true;
    return false;
  }

  toUser(userId: string, event: ServerEvent) {
    for (const fn of this.listeners) fn(userId, event);
    if (!numbered(event.type)) return this.publish(userId, JSON.stringify(event));
    // What was sent about something deleted is not sent again to an app that catches up.
    if (event.type === "messages.cleared") this.changes.forget(userId, `thread:${event.botId}|${event.threadId}`);
    if (event.type === "bot.removed") this.changes.forget(userId, `bot:${event.botId}`);
    this.publish(userId, this.changes.add(userId, event, shapeOf(event)));
  }

  /** A bot is new, changed or deleted: its owner's apps get it as it is now. */
  bot(userId: string, botId: string) {
    if (!this.source) return;
    const bot = this.source.bot(userId, botId);
    this.toUser(userId, bot ? { type: "bot", bot } : { type: "bot.removed", botId });
  }

  /** A computer is new, changed, connected, gone away or removed. */
  computer(userId: string, computerId: string) {
    if (!this.source) return;
    const computer = this.source.computer(userId, computerId);
    this.toUser(userId, computer ? { type: "computer", computer } : { type: "computer.removed", computerId });
  }

  private publish(userId: string, json: string) {
    // Compressed for apps that take it: events are JSON, and a long answer shrinks to a fraction.
    this.server?.publish(topicFor(userId), json, true);
  }
}

export function topicFor(userId: string) {
  return `user:${userId}`;
}
