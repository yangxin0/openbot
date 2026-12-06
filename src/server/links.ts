// Links on the server: a device of a computer's owner and that computer look for a way to
// each other (the canvas's "Live view as video" board). The server only introduces them: it
// checks that the device is the owner's, gives each end a name and password for the relay,
// and passes on what the two say while they connect. What they send afterwards never comes
// here, except through the relay, which cannot read it.
//
// A link lasts as long as its device's socket. It ends with what it depends on: the device
// leaving or being signed out, the computer going away or being removed.

import type { ServerWebSocket } from "bun";
import { cleanSignal, type LinkRelay, type LinkSignalMessage, type LinkStateMessage } from "../shared/protocol.ts";
import { newId, type Store } from "./db.ts";
import type { Hub } from "./hub.ts";
import type { Relay } from "./relay.ts";

export interface LinkSocketData {
  kind: "link";
  userId: string;
  /** The session this device signed in with (its token's hash); the link ends with it. */
  session: string;
  computerId: string;
}

/** Devices that reconnect make new links before their old ones are gone. */
const MAX_PER_COMPUTER = 8;

interface Link {
  id: string;
  computerId: string;
  ws: ServerWebSocket<LinkSocketData>;
  /** How the two ends reached each other, once the computer said so. */
  way: "direct" | "relay" | null;
}

export class Links {
  private links = new Map<string, Link>();
  /** Forbid every direct way, so links go through the relay (tests). */
  relayOnly = false;

  constructor(
    private store: Store,
    private hub: Hub,
    private relay: () => Relay | null,
  ) {
    hub.links = this;
  }

  /** A device connected (the HTTP layer checked that the computer is its user's). */
  open(ws: ServerWebSocket<LinkSocketData>) {
    const { computerId } = ws.data;
    // `again`: trying later can help.
    const end = (reason: string, again = false) => {
      ws.send(JSON.stringify({ type: "end", reason, again }));
      ws.close(1000, "link ended");
    };
    if (!this.hub.isOnline(computerId)) return end("The computer is offline.", true);
    if (!this.store.capabilitiesOf(computerId).link) return end("This computer cannot be reached directly.");
    if ([...this.links.values()].filter((l) => l.computerId === computerId).length >= MAX_PER_COMPUTER) {
      return end("Too many connections to this computer.", true);
    }
    const id = newId("link");
    const relay = this.relay();
    // Each end gets a name and password of its own; they work only for this link.
    const side = (): LinkRelay | null => (relay ? { port: relay.port, ...relay.grant(id) } : null);
    const only = this.relayOnly ? { relayOnly: true } : {};
    this.links.set(id, { id, computerId, ws, way: null });
    ws.send(JSON.stringify({ type: "hello", id, relay: side(), ...only }));
    this.hub.sendTo(computerId, { t: "link.open", id, relay: side(), ...only });
  }

  /** What a device says to the computer's end while they connect. */
  message(ws: ServerWebSocket<LinkSocketData>, raw: string | Buffer) {
    const link = this.of(ws);
    if (!link) return;
    let msg: { type?: unknown; signal?: unknown } | null = null;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }
    const signal = msg?.type === "signal" ? cleanSignal(msg.signal) : null;
    if (signal) this.hub.sendTo(link.computerId, { t: "link.signal", id: link.id, signal });
  }

  /** The device left: the computer closes its end. */
  close(ws: ServerWebSocket<LinkSocketData>) {
    const link = this.of(ws);
    if (!link) return;
    this.forget(link);
    this.hub.sendTo(link.computerId, { t: "link.close", id: link.id });
  }

  /** What the computer's end says to the device. */
  signal(computerId: string, msg: LinkSignalMessage) {
    const link = this.links.get(String(msg.id));
    const signal = cleanSignal(msg.signal);
    if (link?.computerId === computerId && signal) link.ws.send(JSON.stringify({ type: "signal", signal }));
  }

  /** The computer says a link is connected (and which way), or over on its side. */
  state(computerId: string, msg: LinkStateMessage) {
    const link = this.links.get(String(msg.id));
    if (link?.computerId !== computerId) return;
    if (msg.state === "connected") link.way = msg.way === "relay" ? "relay" : "direct";
    else if (msg.state === "closed")
      this.end(link, typeof msg.reason === "string" ? msg.reason.slice(0, 300) : "The connection ended.", true);
  }

  /** The computer disconnected: its links end, and may be made again when it is back. */
  computerGone(computerId: string) {
    for (const link of [...this.links.values()]) if (link.computerId === computerId) this.end(link, "The computer disconnected.", true);
  }

  /** The computer was removed from the account. */
  computerRemoved(computerId: string) {
    for (const link of [...this.links.values()]) {
      if (link.computerId !== computerId) continue;
      this.hub.sendTo(computerId, { t: "link.close", id: link.id });
      this.end(link, "This computer was removed from OpenBot.", false);
    }
  }

  /** Devices of this user were signed out: a link opened with a session that is gone ends. */
  sessionsChanged(userId: string) {
    const live = new Set(this.store.sessionsOf(userId).map((s) => s.token_hash));
    for (const link of [...this.links.values()]) {
      if (link.ws.data.userId !== userId || live.has(link.ws.data.session)) continue;
      this.hub.sendTo(link.computerId, { t: "link.close", id: link.id });
      this.end(link, "This device was signed out.", false);
    }
  }

  /** The links to a computer and how each is connected (tests and logs). */
  ways(computerId: string): ("direct" | "relay" | null)[] {
    return [...this.links.values()].filter((l) => l.computerId === computerId).map((l) => l.way);
  }

  private of(ws: ServerWebSocket<LinkSocketData>): Link | undefined {
    return [...this.links.values()].find((l) => l.ws === ws);
  }

  private forget(link: Link) {
    this.links.delete(link.id);
    this.relay()?.revoke(link.id);
  }

  private end(link: Link, reason: string, again: boolean) {
    if (!this.links.has(link.id)) return;
    this.forget(link);
    link.ws.send(JSON.stringify({ type: "end", reason, again }));
    link.ws.close(1000, "link ended");
  }
}
