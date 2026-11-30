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
      stream = { id: newId("view"), botId, computerId: bot.computer_id, source, viewers: new Set(), sent: 0, dropped: 0 };
      this.streams.set(stream.id, stream);
      this.hub.sendTo(bot.computer_id, { t: "view.start", id: stream.id, botId, source, maxWidth: 1280, fps: 2 });
    }
    stream.viewers.add(ws);
    ws.send(JSON.stringify({ type: "started", source }));
  }

  close(ws: ServerWebSocket<ViewerSocketData>) {
    for (const s of this.streams.values()) {
      if (!s.viewers.delete(ws) || s.viewers.size > 0) continue;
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

  /** How many frames went out and how many viewers missed (tests and logs). */
  stats(botId: string): { sent: number; dropped: number } | null {
    const s = [...this.streams.values()].find((x) => x.botId === botId);
    return s ? { sent: s.sent, dropped: s.dropped } : null;
  }

  private endStream(s: Stream, reason: string) {
    this.streams.delete(s.id);
    for (const v of s.viewers) {
      v.send(JSON.stringify({ type: "end", reason }));
      v.close(1000, "view ended");
    }
  }
}
