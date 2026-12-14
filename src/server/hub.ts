// The hub keeps the one live WebSocket of every connected computer and sends
// tool calls down it. A call to an offline computer fails at once: the server
// never waits for a computer to come back.

import type { ServerWebSocket } from "bun";
import { cleanLabel, isBrowserWhy } from "../shared/browser-steps.ts";
import { computerBroke, computerOff } from "../shared/computer-off.ts";
import { cleanDesktopTools, cleanNote, type DesktopNote } from "../shared/desktop.ts";
import {
  type AgentStatus,
  type AgentStepsMessage,
  type ApprovalRequestMessage,
  type ApprovalResponseMessage,
  BASIC_CAPABILITIES,
  type BotFile,
  type BrowserMeta,
  type ComputerCapabilities,
  type ComputerToolName,
  type ComputerToServer,
  HEARTBEAT_TIMEOUT_SECONDS,
  type PictureType,
  parseJson,
  type SentResultContent,
  type ServerToComputer,
  SUPPORTED_PROTOCOLS,
  type ToolCallContext,
  type ToolResultContent,
} from "../shared/protocol.ts";
import { botFileOf, newId, type Store } from "./db.ts";
import type { Events } from "./events.ts";
import type { Tabs } from "./tabs.ts";
import type { Views } from "./views.ts";
import type { Ways } from "./ways.ts";

export interface ComputerSocketData {
  kind: "computer";
  computerId: string;
  userId: string;
}

export interface ToolResult {
  isError: boolean;
  content: ToolResultContent[];
  meta?: { url?: string; title?: string; desktop?: DesktopNote; browser?: BrowserMeta; files?: BotFile[] };
}

export type ApprovalHandler = (req: ApprovalRequestMessage) => Promise<Pick<ApprovalResponseMessage, "allow" | "scope">>;

interface Connection {
  ws: ServerWebSocket<ComputerSocketData>;
  lastHeard: number;
  ready: boolean;
}

/** A picture a computer sent by its own upload, waiting for the result that names it. */
interface KeptPicture {
  computerId: string;
  mediaType: PictureType;
  bytes: Uint8Array;
  at: number;
}

/** How long a picture waits for the result that names it. */
const PICTURE_KEEP_MS = 10 * 60_000;
/** What the pictures of one computer may weigh while they wait. */
const PICTURES_MAX_BYTES = 32 * 1024 * 1024;
const NO_PICTURE = "(A picture from the computer did not arrive.)";
/** How long after its connection broke a computer is said to be coming back. */
const COMING_BACK_MS = 60_000;
/** The close code of an agent that says goodbye (it stops). */
const GOODBYE = 1000;

interface PendingCall {
  computerId: string;
  botId: string;
  tool: ComputerToolName;
  resolve: (r: ToolResult) => void;
  onOutput?: (chunk: string) => void;
  onSteps?: (msg: AgentStepsMessage) => void;
  onApproval?: ApprovalHandler;
  timer: ReturnType<typeof setTimeout>;
}

export class Hub {
  private conns = new Map<string, Connection>();
  /** The live view relay (set by Views). */
  views: Views | null = null;
  /** What tabs bots' browsers have open (set by Tabs). */
  tabs: Tabs | null = null;
  ways: Ways | null = null;
  private pending = new Map<string, PendingCall>();
  private pictures = new Map<string, KeptPicture>();
  /** When each computer's last connection broke, without its agent saying goodbye. */
  private broke = new Map<string, number>();
  private sweeper: ReturnType<typeof setInterval>;

  constructor(
    private store: Store,
    private events: Events,
  ) {
    this.sweeper = setInterval(() => this.sweep(), 5_000);
  }

  stop() {
    clearInterval(this.sweeper);
    for (const c of this.conns.values()) c.ws.close(1001, "server stopping");
  }

  isOnline(computerId: string): boolean {
    return this.conns.get(computerId)?.ready ?? false;
  }

  lastSeen(computerId: string): number | null {
    const c = this.conns.get(computerId);
    if (c) return c.lastHeard;
    return this.store.computer(computerId)?.last_seen_at ?? null;
  }

  // ---------- socket lifecycle ----------

  open(ws: ServerWebSocket<ComputerSocketData>) {
    const { computerId } = ws.data;
    this.broke.delete(computerId);
    const old = this.conns.get(computerId);
    if (old) {
      // The agent dropped whatever it was doing when its connection broke, and this server may
      // hear of the old socket's end only later, and then no longer as this computer's: what
      // depended on the old connection ends here, now.
      this.gone(computerId, old.lastHeard);
      old.ws.close(4000, "replaced by a newer connection");
    }
    this.conns.set(computerId, { ws, lastHeard: Date.now(), ready: false });
  }

  /** A computer's connection is over: the tools that waited for it are answered, and its views, tabs and way checks end. */
  private gone(computerId: string, lastHeard: number) {
    this.store.touchComputer(computerId, lastHeard);
    for (const [id, p] of this.pending) {
      if (p.computerId === computerId) {
        this.finish(
          id,
          errorResult(
            "The computer disconnected before the tool finished (it may have restarted or lost its network). What the tool was doing may have happened: check before you do it again.",
          ),
        );
      }
    }
    // What it sent for those results is not wanted any more.
    for (const [id, p] of this.pictures) if (p.computerId === computerId) this.pictures.delete(id);
    this.views?.computerGone(computerId);
    this.tabs?.computerGone(computerId);
    this.ways?.computerGone(computerId);
  }

  message(ws: ServerWebSocket<ComputerSocketData>, raw: string | Buffer) {
    const conn = this.conns.get(ws.data.computerId);
    if (!conn || conn.ws !== ws) return;
    conn.lastHeard = Date.now();
    const msg = parseJson<ComputerToServer>(raw);
    if (!msg || typeof msg !== "object") return;

    switch (msg.t) {
      case "hello": {
        if (!SUPPORTED_PROTOCOLS.includes(msg.protocol)) {
          ws.close(4002, `protocol ${msg.protocol} is not supported (server speaks ${SUPPORTED_PROTOCOLS.join(", ")})`);
          return;
        }
        this.store.updateComputerInfo(ws.data.computerId, msg.info);
        this.store.setComputerCapabilities(ws.data.computerId, sanitizeCapabilities(msg.capabilities));
        conn.ready = true;
        const row = this.store.computer(ws.data.computerId);
        this.send(ws, { t: "welcome", computerId: ws.data.computerId, name: row?.name ?? "" });
        this.events.computer(ws.data.userId, ws.data.computerId);
        return;
      }
      case "ping":
        this.send(ws, { t: "pong" });
        return;
      case "capabilities":
        this.store.setComputerCapabilities(ws.data.computerId, sanitizeCapabilities(msg.capabilities));
        this.events.computer(ws.data.userId, ws.data.computerId);
        return;
      case "tool.output": {
        const p = this.pending.get(msg.id);
        if (p && p.computerId === ws.data.computerId) p.onOutput?.(String(msg.chunk));
        return;
      }
      case "agent.steps": {
        const p = this.pending.get(msg.id);
        if (p && p.computerId === ws.data.computerId) p.onSteps?.(msg);
        return;
      }
      case "tool.result": {
        // Its pictures are taken even when nobody waits for it any more (it ran out of time, it was stopped):
        // left, they would count against what the computer may send for ten minutes.
        const content = (Array.isArray(msg.content) ? msg.content : []).map((c) => this.received(ws.data.computerId, c));
        const p = this.pending.get(msg.id);
        if (!p || p.computerId !== ws.data.computerId) return;
        const meta =
          msg.meta && typeof msg.meta === "object"
            ? {
                url: str(msg.meta.url, 2000) || undefined,
                title: str(msg.meta.title) || undefined,
                desktop: cleanNote((msg.meta as { desktop?: unknown }).desktop),
                browser: cleanBrowserMeta((msg.meta as { browser?: unknown }).browser),
                files: p.tool === "send_files" ? this.sentFiles(msg.id, (msg.meta as { files?: unknown }).files) : undefined,
              }
            : undefined;
        this.finish(msg.id, { isError: Boolean(msg.isError), content, meta });
        return;
      }
      case "browser.tabs":
        this.tabs?.heard(ws.data.computerId, msg);
        return;
      case "stream.answer":
        this.views?.streamAnswer(ws.data.computerId, msg);
        return;
      case "way.answer":
        this.ways?.answered(ws.data.computerId, msg);
        return;
      case "way.failed":
        this.ways?.failed(ws.data.computerId, msg);
        return;
      case "stream.ended":
        this.views?.streamEnded(ws.data.computerId, msg);
        return;
      case "view.end":
        this.views?.ended(ws.data.computerId, msg);
        return;
      case "view.state":
        this.views?.state(ws.data.computerId, msg);
        return;
      case "view.focus":
        this.views?.focus(ws.data.computerId, msg);
        return;
      case "view.copied":
        this.views?.copied(ws.data.computerId, msg);
        return;
      case "approval.request": {
        const p = this.pending.get(msg.callId);
        const answer = (allow: boolean, scope: ApprovalResponseMessage["scope"] = "once") =>
          this.send(ws, { t: "approval.response", id: String(msg.id), allow, scope });
        if (!p || p.computerId !== ws.data.computerId || !p.onApproval) return answer(false);
        p.onApproval({
          ...msg,
          title: str(msg.title, 500),
          detail: str(msg.detail, 4000) || undefined,
          site: str(msg.site, 300) || undefined,
        })
          .then((r) => answer(r.allow, r.scope))
          .catch(() => answer(false));
        return;
      }
    }
  }

  close(ws: ServerWebSocket<ComputerSocketData>, code?: number) {
    const { computerId, userId } = ws.data;
    const conn = this.conns.get(computerId);
    if (!conn || conn.ws !== ws) return; // an older, replaced socket: what it did ended when the newer one came
    this.conns.delete(computerId);
    // Broken (no heartbeat, the network) rather than ended by its agent: the agent comes back by itself.
    if (code !== undefined && code !== GOODBYE) this.broke.set(computerId, Date.now());
    this.gone(computerId, conn.lastHeard);
    this.events.computer(userId, computerId);
  }

  /**
   * Keeps a picture a computer sent by its own upload (`POST /api/computer/pictures`), for the result that will
   * name it: inside the computer's socket a big one held its heartbeats (PLAN 158). Null when that computer's
   * waiting pictures would weigh too much.
   */
  keepPicture(computerId: string, mediaType: PictureType, bytes: Uint8Array): string | null {
    let waiting = 0;
    for (const p of this.pictures.values()) if (p.computerId === computerId) waiting += p.bytes.length;
    if (waiting + bytes.length > PICTURES_MAX_BYTES) return null;
    const id = newId("pic", 16);
    this.pictures.set(id, { computerId, mediaType, bytes, at: Date.now() });
    return id;
  }

  /** A kept picture, for its own computer only and only once. */
  takePicture(computerId: string, id: string): { mediaType: PictureType; data: string } | null {
    const p = this.pictures.get(id);
    if (!p || p.computerId !== computerId) return null;
    this.pictures.delete(id);
    return { mediaType: p.mediaType, data: Buffer.from(p.bytes).toString("base64") };
  }

  /** Forgets the pictures no result named in time. */
  forgetPictures(now = Date.now()) {
    for (const [id, p] of this.pictures) if (p.at < now - PICTURE_KEEP_MS) this.pictures.delete(id);
  }

  /** A part of a result as the computer sent it: each picture is the one it uploaded, nothing else. */
  private received(computerId: string, c: SentResultContent): ToolResultContent {
    if (c?.type !== "image") return c;
    const kept = typeof (c as { picture?: unknown }).picture === "string" ? this.takePicture(computerId, c.picture) : null;
    return kept ? { type: "image", ...kept } : { type: "text", text: NO_PICTURE };
  }

  /** Sends a message to a connected computer; false when it is offline. */
  sendTo(computerId: string, msg: ServerToComputer): boolean {
    const conn = this.conns.get(computerId);
    if (!conn?.ready) return false;
    this.send(conn.ws, msg);
    return true;
  }

  /** Disconnects a computer, for example after its owner removed it. */
  kick(computerId: string, reason: string) {
    this.conns.get(computerId)?.ws.close(4001, reason);
  }

  // ---------- tool calls ----------

  call(opts: {
    computerId: string;
    tool: ComputerToolName;
    input: Record<string, unknown>;
    context: ToolCallContext;
    timeoutSeconds: number;
    site?: string;
    redact?: { value: string; label: string }[];
    onOutput?: (chunk: string) => void;
    onSteps?: (msg: AgentStepsMessage) => void;
    onApproval?: ApprovalHandler;
    signal?: AbortSignal;
  }): Promise<ToolResult> {
    const conn = this.conns.get(opts.computerId);
    if (!conn?.ready) {
      const row = this.store.computer(opts.computerId);
      const name = row?.name ?? opts.computerId;
      const broke = this.broke.get(opts.computerId);
      if (broke !== undefined && Date.now() - broke < COMING_BACK_MS) {
        return Promise.resolve(errorResult(computerBroke(name, Math.round((Date.now() - broke) / 1000))));
      }
      const seen = row?.last_seen_at ? `last seen ${new Date(row.last_seen_at).toISOString()}` : "never connected";
      return Promise.resolve(errorResult(computerOff(name, seen)));
    }
    if (opts.signal?.aborted) return Promise.resolve(errorResult("Cancelled by the user."));

    const id = newId("call", 12);
    return new Promise<ToolResult>((resolve) => {
      // The computer enforces the timeout itself; this is the backstop.
      const timer = setTimeout(
        () => {
          this.send(conn.ws, { t: "tool.cancel", id });
          this.finish(
            id,
            errorResult(
              `The tool did not finish within ${opts.timeoutSeconds} seconds. What it was doing may have happened: check before you do it again.`,
            ),
          );
        },
        (opts.timeoutSeconds + 15) * 1000,
      );
      const { computerId, onOutput, onSteps, onApproval } = opts;
      this.pending.set(id, { computerId, botId: opts.context.botId, tool: opts.tool, resolve, onOutput, onSteps, onApproval, timer });
      opts.signal?.addEventListener(
        "abort",
        () => {
          this.send(conn.ws, { t: "tool.cancel", id });
          this.finish(id, errorResult("Cancelled by the user."));
        },
        { once: true },
      );
      this.send(conn.ws, {
        t: "tool.call",
        id,
        tool: opts.tool,
        input: opts.input,
        context: opts.context,
        timeoutSeconds: opts.timeoutSeconds,
        ...(opts.site ? { site: opts.site } : {}),
        ...(opts.redact?.length ? { redact: opts.redact } : {}),
      });
    });
  }

  /**
   * Ends the calls of one tool that run on a computer now: the computer is told to stop each, and each
   * answers `text` at once (the owner took the desktop: what a bot does there must not go on).
   */
  stopCalls(computerId: string, tool: ComputerToolName, text: string) {
    const conn = this.conns.get(computerId);
    for (const [id, p] of [...this.pending]) {
      if (p.computerId !== computerId || p.tool !== tool) continue;
      if (conn) this.send(conn.ws, { t: "tool.cancel", id });
      this.finish(id, errorResult(text));
    }
  }

  private finish(id: string, result: ToolResult) {
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    clearTimeout(p.timer);
    p.resolve(result);
  }

  private send(ws: ServerWebSocket<ComputerSocketData>, msg: ServerToComputer) {
    ws.send(JSON.stringify(msg));
  }

  /** A call that runs now on this computer, for an upload that says it belongs to it. */
  pendingCall(computerId: string, id: string): { botId: string; tool: ComputerToolName } | null {
    const p = this.pending.get(id);
    return p && p.computerId === computerId ? { botId: p.botId, tool: p.tool } : null;
  }

  /**
   * Files no result named in time (a call that failed or was stopped) go, but never a running call's: a call may
   * run longer than the time an upload is kept.
   */
  private forgetUnsentFiles(now: number) {
    this.store.forgetUnsentBotFiles(now - PICTURE_KEEP_MS, [...this.pending.keys()]);
  }

  /** The files a `send_files` result names: only ones uploaded for that call, as the server stored them. */
  private sentFiles(callId: string, named: unknown): BotFile[] | undefined {
    if (!Array.isArray(named)) return undefined;
    const ids = named.flatMap((f) => (typeof (f as { id?: unknown })?.id === "string" ? [(f as { id: string }).id] : []));
    const rows = this.store.botFilesOfCall(callId);
    const files = ids.flatMap((id) => rows.filter((r) => r.id === id && r.thread_id === null).map(botFileOf));
    return files.length ? files : undefined;
  }

  /** Drops connections that have gone quiet, so their state shows as offline. */
  private sweep() {
    this.forgetPictures();
    this.forgetUnsentFiles(Date.now());
    const limit = Date.now() - HEARTBEAT_TIMEOUT_SECONDS * 1000;
    for (const conn of this.conns.values()) {
      if (conn.lastHeard < limit) conn.ws.close(4003, "heartbeat timeout");
    }
  }
}

const str = (v: unknown, max = 300) => (typeof v === "string" ? v.slice(0, max) : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

const AGENT_STATUSES: AgentStatus[] = ["missing", "new", "unchecked", "checking", "ready", "sign-in", "failed"];

/** Keeps only well-formed fields of what a computer reports; protocol 1 sends none. */
export function sanitizeCapabilities(raw: unknown): ComputerCapabilities {
  if (!raw || typeof raw !== "object") return BASIC_CAPABILITIES;
  const r = raw as Record<string, any>;
  // A newer agent also sends files (send_files); an older one never says so, and its bots are not offered it.
  const known = new Set<string>([...BASIC_CAPABILITIES.tools, "send_files"]);
  return {
    tools: Array.isArray(r.tools) ? r.tools.filter((t: unknown) => typeof t === "string" && known.has(t)) : BASIC_CAPABILITIES.tools,
    acp: Array.isArray(r.acp)
      ? r.acp
          .filter((a: any) => a && typeof a.id === "string" && /^[a-z0-9-]{1,32}$/.test(a.id))
          .slice(0, 20)
          .map((a: any) => ({
            id: a.id,
            name: str(a.name, 60) || a.id,
            command: str(a.command),
            // An older agent says nothing about it.
            status: AGENT_STATUSES.includes(a.status) ? a.status : "unchecked",
            ...(a.status === "failed" && a.detail ? { detail: str(a.detail, 600) } : {}),
            ...(a.added === true ? { added: true } : {}),
          }))
      : [],
    browser:
      r.browser && ["chrome", "msedge", "chromium"].includes(r.browser.engine)
        ? {
            engine: r.browser.engine,
            executable: str(r.browser.executable),
            ...(/^\d{1,4}$/.test(String(r.browser.version ?? "")) ? { version: String(r.browser.version) } : {}),
            ...(r.browser.own === true ? { own: true } : {}),
          }
        : null,
    desktop:
      r.desktop && ["macos", "x11", "windows"].includes(r.desktop.driver)
        ? {
            driver: r.desktop.driver,
            width: num(r.desktop.width),
            height: num(r.desktop.height),
            scale: num(r.desktop.scale) || 1,
            screen: Boolean(r.desktop.screen),
            input: Boolean(r.desktop.input),
            ...(r.desktop.own === true ? { own: true } : {}),
            ...(cleanDesktopTools(r.desktop.tools).length ? { tools: cleanDesktopTools(r.desktop.tools) } : {}),
          }
        : null,
    view: r.view === true,
    tabs: r.tabs === true,
    stream: r.stream === true,
    way: r.way === true,
    ...(r.ownBrowser?.state === "getting"
      ? { ownBrowser: { state: "getting" as const, percent: Math.max(0, Math.min(99, Math.floor(num(r.ownBrowser.percent)))) } }
      : r.ownBrowser?.state === "failed"
        ? { ownBrowser: { state: "failed" as const, reason: str(r.ownBrowser.reason, 300) } }
        : r.ownBrowser?.state === "lacks"
          ? { ownBrowser: { state: "lacks" as const, known: r.ownBrowser.known === true } }
          : {}),
    ...(r.ownScreen?.state === "missing"
      ? {
          ownScreen: {
            state: "missing" as const,
            lacks: Array.isArray(r.ownScreen.lacks) ? r.ownScreen.lacks.slice(0, 4).map((n: unknown) => str(n, 40)) : [],
            known: r.ownScreen.known === true,
          },
        }
      : r.ownScreen?.state === "failed"
        ? { ownScreen: { state: "failed" as const, reason: str(r.ownScreen.reason, 300) } }
        : {}),
  };
}

export function errorResult(text: string): ToolResult {
  return { isError: true, content: [{ type: "text", text }] };
}

/** What a browser action told besides its text, with only what it may hold. */
export function cleanBrowserMeta(raw: unknown): BrowserMeta | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const meta: BrowserMeta = {};
  if (isBrowserWhy(r.why)) meta.why = r.why;
  if (typeof r.asks === "string") meta.asks = r.asks.slice(0, 2000);
  if (Array.isArray(r.notes)) meta.notes = r.notes.slice(0, 20).map((n) => str(n, 2000));
  if (typeof r.seen === "boolean") meta.seen = r.seen;
  if (typeof r.asked === "string") meta.asked = r.asked.slice(0, 2000);
  const t = r.target && typeof r.target === "object" ? (r.target as Record<string, unknown>) : null;
  if (t && typeof t.role === "string" && /^[a-z][\w-]{0,39}$/.test(t.role)) {
    const name = typeof t.name === "string" ? cleanLabel(t.name) : "";
    meta.target = { role: t.role, ...(name ? { name } : {}) };
  }
  return Object.keys(meta).length ? meta : undefined;
}
