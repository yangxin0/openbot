// The live screen view: a bot's owner watches its browser or desktop. The
// computer sends frames over its one socket, only while someone watches; the
// server passes them to each viewer's own WebSocket and keeps none.
//
// Nothing is ever queued: the computer keeps at most a couple of frames
// unacknowledged, and a viewer that falls behind simply misses frames.

import type { ServerWebSocket } from "bun";
import type { ViewEndMessage, ViewFrameMessage } from "../shared/protocol.ts";
import { newId, type Store } from "./db.ts";
import type { Hub } from "./hub.ts";

export type ViewSource = "browser" | "desktop";

export interface ViewerSocketData {
  kind: "viewer";
  userId: string;
  botId: string;
  source: ViewSource;
}

/** A viewer with more than this waiting to be sent misses frames. */
const MAX_VIEWER_BUFFER = 1_000_000;
const MAX_FRAME_CHARS = 3_000_000;

interface Stream {
  id: string;
  botId: string;
  computerId: string;
  source: ViewSource;
  viewers: Set<ServerWebSocket<ViewerSocketData>>;
  /** The viewer who took over the mouse and keyboard; the bot waits meanwhile. */
  controller: ServerWebSocket<ViewerSocketData> | null;
  sent: number;
  dropped: number;
}

export class Views {
  private streams = new Map<string, Stream>();

  constructor(
    private store: Store,
    private hub: Hub,
  ) {
    hub.views = this;
  }

  /** A viewer connected (the HTTP layer checked that it is the bot's owner). */
  open(ws: ServerWebSocket<ViewerSocketData>) {
    const { botId, source } = ws.data;
    const bot = this.store.bot(botId);
    const end = (reason: string) => {
      ws.send(JSON.stringify({ type: "end", reason }));
      ws.close(1000, "view ended");
    };
    if (!bot?.computer_id) return end("This bot has no computer.");
    if (!this.hub.isOnline(bot.computer_id)) return end("The computer is offline.");
    const caps = this.store.capabilitiesOf(bot.computer_id);
    if (!caps.view) return end("This computer does not offer the live view (turned off, or an older agent).");
    if (source === "browser" && !caps.browser) return end("This computer has no browser.");
    if (source === "desktop" && !caps.desktop?.screen) return end("This computer does not let OpenBot see its screen.");

    let stream = [...this.streams.values()].find((s) => s.botId === botId && s.source === source && s.computerId === bot.computer_id);
    if (!stream) {
      stream = { id: newId("view"), botId, computerId: bot.computer_id, source, viewers: new Set(), controller: null, sent: 0, dropped: 0 };
      this.streams.set(stream.id, stream);
      this.hub.sendTo(bot.computer_id, { t: "view.start", id: stream.id, botId, source, maxWidth: 1280, fps: 2 });
    }
    stream.viewers.add(ws);
    ws.send(JSON.stringify({ type: "started", source }));
  }

  close(ws: ServerWebSocket<ViewerSocketData>) {
    for (const s of this.streams.values()) {
      if (!s.viewers.delete(ws)) continue;
      // Leaving gives control back.
      if (s.controller === ws) this.setController(s, null);
      if (s.viewers.size > 0) continue;
      // The last viewer left: the computer stops capturing.
      this.streams.delete(s.id);
      this.hub.sendTo(s.computerId, { t: "view.stop", id: s.id });
    }
  }

  /** A frame from the computer: passed to every viewer that keeps up, then acknowledged. */
  frame(computerId: string, msg: ViewFrameMessage) {
    const s = this.streams.get(String(msg.id));
    if (!s || s.computerId !== computerId) {
      // A stream nobody watches any more.
      this.hub.sendTo(computerId, { t: "view.stop", id: String(msg.id) });
      return;
    }
    const mime = msg.mime === "image/png" ? "image/png" : "image/jpeg";
    if (typeof msg.data !== "string" || msg.data.length > MAX_FRAME_CHARS) return;
    const out = JSON.stringify({
      type: "frame",
      seq: Number(msg.seq) || 0,
      mime,
      width: Number(msg.width) || 0,
      height: Number(msg.height) || 0,
      data: msg.data,
    });
    for (const v of s.viewers) {
      if (v.getBufferedAmount() > MAX_VIEWER_BUFFER) {
        s.dropped++;
        continue;
      }
      v.send(out);
      s.sent++;
    }
    this.hub.sendTo(computerId, { t: "view.ack", id: s.id, seq: Number(msg.seq) || 0 });
  }

  /** The computer ended a stream (for example the browser closed). */
  ended(computerId: string, msg: ViewEndMessage) {
    const s = this.streams.get(String(msg.id));
    if (!s || s.computerId !== computerId) return;
    this.endStream(s, String(msg.reason ?? "The view ended.").slice(0, 300));
  }

  /** The computer disconnected: every view of it ends. */
  computerGone(computerId: string) {
    for (const s of [...this.streams.values()]) if (s.computerId === computerId) this.endStream(s, "The computer disconnected.");
  }

  /**
   * A message from a viewer: take or give back control, or input while in
   * control (clicks, scrolling, typing, keys in the frame's coordinates).
   */
  message(ws: ServerWebSocket<ViewerSocketData>, raw: string | Buffer) {
    const s = [...this.streams.values()].find((x) => x.viewers.has(ws));
    let msg: any;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (!s || !msg || typeof msg !== "object") return;
    if (msg.type === "control") {
      if (msg.take === true && (!s.controller || s.controller === ws)) this.setController(s, ws);
      else if (msg.take === false && s.controller === ws) this.setController(s, null);
      return;
    }
    if (msg.type !== "input" || s.controller !== ws) return;
    const input = cleanInput(msg.input);
    if (input) this.hub.sendTo(s.computerId, { t: "view.input", id: s.id, input });
  }

  /** Whether someone controls this bot's browser or desktop right now. */
  controlled(botId: string, source: ViewSource): boolean {
    return [...this.streams.values()].some((s) => s.botId === botId && s.source === source && s.controller !== null);
  }

  private setController(s: Stream, ws: ServerWebSocket<ViewerSocketData> | null) {
    s.controller = ws;
    for (const v of s.viewers) v.send(JSON.stringify({ type: "control", you: v === ws, held: ws !== null }));
  }

  /** How many frames went out and how many viewers missed (tests and logs). */
  stats(botId: string): { sent: number; dropped: number } | null {
    const s = [...this.streams.values()].find((x) => x.botId === botId);
    return s ? { sent: s.sent, dropped: s.dropped } : null;
  }

  private endStream(s: Stream, reason: string) {
    s.controller = null;
    this.streams.delete(s.id);
    for (const v of s.viewers) {
      v.send(JSON.stringify({ type: "end", reason }));
      v.close(1000, "view ended");
    }
  }
}

type ViewInput = import("../shared/protocol.ts").ViewInputMessage["input"];

/** Checks a viewer's input before it reaches the computer. */
export function cleanInput(raw: any): ViewInput | null {
  const n = (v: unknown, max = 20_000) => (typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= max ? v : null);
  if (!raw || typeof raw !== "object") return null;
  switch (raw.kind) {
    case "click": {
      const x = n(raw.x);
      const y = n(raw.y);
      if (x === null || y === null || x < 0 || y < 0) return null;
      return { kind: "click", x, y, button: raw.button === "right" ? "right" : "left" };
    }
    case "scroll": {
      const [x, y, dx, dy] = [n(raw.x), n(raw.y), n(raw.dx, 5000), n(raw.dy, 5000)];
      if (x === null || y === null || dx === null || dy === null) return null;
      return { kind: "scroll", x, y, dx, dy };
    }
    case "type":
      return typeof raw.text === "string" && raw.text.length > 0 && raw.text.length <= 2000 ? { kind: "type", text: raw.text } : null;
    case "key":
      return typeof raw.key === "string" && /^[\w+ -]{1,40}$/.test(raw.key) ? { kind: "key", key: raw.key } : null;
    default:
      return null;
  }
}
