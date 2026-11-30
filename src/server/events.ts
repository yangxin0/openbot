// Live events for the web UI. Each browser tab holds one WebSocket
// (`/api/ws`) subscribed to its user's topic.

import type { Server } from "bun";
import type { ServerEvent } from "../shared/api.ts";

export interface BrowserSocketData {
  kind: "browser";
  userId: string;
}

export type EventListener = (userId: string, event: ServerEvent) => void;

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
  hasViewers(userId: string): boolean {
    return (this.server?.subscriberCount(topicFor(userId)) ?? 0) > 0;
  }

  toUser(userId: string, event: ServerEvent) {
    for (const fn of this.listeners) fn(userId, event);
    this.server?.publish(topicFor(userId), JSON.stringify(event));
  }
}

export function topicFor(userId: string) {
  return `user:${userId}`;
}
