// Live events for the web UI. Each browser tab holds one WebSocket
// (`/api/ws`) subscribed to its user's topic.

import type { Server } from "bun";
import type { ServerEvent } from "../shared/api.ts";

export interface BrowserSocketData {
  kind: "browser";
  userId: string;
}

export type EventListener = (userId: string, event: ServerEvent) => void;

/** A desktop app counts as in use this long after it last said so (it says so every 30 seconds). */
const PRESENCE_MS = 90_000;

export class Events {
  private server: Server<unknown> | null = null;
  private listeners = new Set<EventListener>();

  attach(server: Server<unknown>) {
    this.server = server;
  }

  /** In-process listeners (used by tests). */
  listen(fn: EventListener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Whether the user has an OpenBot tab open right now. */
  /** Desktop apps whose person is at the computer: per socket, until when that holds. */
  private presence = new Map<object, { userId: string; until: number }>();

  /**
   * A message from a browser socket. Only one: the desktop app saying
   * whether its person is at the computer ({ type: "presence", active }).
   */
  message(socket: object, userId: string, raw: string | Buffer) {
    let msg: { type?: unknown; active?: unknown };
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (msg?.type !== "presence" || typeof msg.active !== "boolean") return;
    if (msg.active) this.presence.set(socket, { userId, until: Date.now() + PRESENCE_MS });
    else this.presence.delete(socket);
  }

  socketClosed(socket: object) {
    this.presence.delete(socket);
  }

  /** A desktop app of this person is open and they are at the computer. */
  desktopInUse(userId: string): boolean {
    const now = Date.now();
    for (const p of this.presence.values()) if (p.userId === userId && p.until > now) return true;
    return false;
  }

  hasViewers(userId: string): boolean {
    return (this.server?.subscriberCount(topicFor(userId)) ?? 0) > 0;
  }

  toUser(userId: string, event: ServerEvent) {
    for (const fn of this.listeners) fn(userId, event);
    // Compressed for apps that take it: events are JSON, and a long answer shrinks to a fraction.
    this.server?.publish(topicFor(userId), JSON.stringify(event), true);
  }
}

export function topicFor(userId: string) {
  return `user:${userId}`;
}
