// The connection between servers for chats across servers. Like computers,
// guest servers dial out: a guest keeps one WebSocket to each home server it
// has chats on, so a guest behind NAT can take part. The home server never
// connects to guests.
//
// Both sides know who the other is: the guest signs its upgrade request, and
// the home server signs the guest's nonce in its welcome, checked against the
// key the guest pinned. Messages are JSON with a type `t`. A message with an
// `rid` is a request, answered by `{ t: "res", rid, ok, body | error }`.
// Nothing is queued for a server that is not connected: a guest that comes
// back asks for what it missed (its `onConnect` handlers).

import type { ServerWebSocket } from "bun";
import { signRequest, signText, verifyText, welcomeText } from "./identity.ts";
import { FederationError, type Peers } from "./peers.ts";

export interface FedMessage {
  t: string;
  [key: string]: unknown;
}

export interface FederationSocketData {
  kind: "federation";
  /** The guest server's address. */
  peer: string;
  /** The nonce of the guest's signed upgrade request, signed back in the welcome. */
  nonce: string;
}

/** Handles one message type; for requests, the return value is the answer. */
type Handler = (peer: string, msg: FedMessage) => unknown;

const REQUEST_TIMEOUT_MS = 15_000;

export interface HubTiming {
  /** A guest that sends nothing for this long is disconnected. */
  silenceMs: number;
  /** Messages a guest may send per minute; more are refused. */
  perMinute: number;
}

/** Answers a request with the handler's result (or its error). */
async function answer(fn: Handler | undefined, peer: string, msg: FedMessage, reply: (m: FedMessage) => void) {
  const rid = msg.rid;
  try {
    if (!fn) throw new FederationError("Unknown request.", 400);
    const body = await fn(peer, msg);
    if (typeof rid === "string") reply({ t: "res", rid, ok: true, body: body ?? null });
  } catch (err) {
    const status = err && typeof (err as { status?: unknown }).status === "number" ? (err as { status: number }).status : 500;
    if (typeof rid === "string") reply({ t: "res", rid, ok: false, error: err instanceof Error ? err.message : "error", status });
  }
}

/** Home side: the guest servers connected to this one. */
export class FederationHub {
  private sockets = new Map<string, ServerWebSocket<FederationSocketData>>();
  private heard = new Map<string, number>();
  /** Messages per guest in the current minute. */
  private counts = new Map<string, { minute: number; n: number }>();
  private handlers = new Map<string, Handler>();
  private connectHandlers: ((peer: string) => void)[] = [];
  private sweeper: ReturnType<typeof setInterval>;
  private timing: HubTiming;

  constructor(
    private peers: Peers,
    timing: Partial<HubTiming> = {},
  ) {
    this.timing = { silenceMs: 45_000, perMinute: 1200, ...timing };
    this.sweeper = setInterval(() => this.sweep(), Math.min(5_000, this.timing.silenceMs / 3));
  }

  on(type: string, fn: Handler) {
    this.handlers.set(type, fn);
  }

  onConnect(fn: (peer: string) => void) {
    this.connectHandlers.push(fn);
  }

  open(ws: ServerWebSocket<FederationSocketData>) {
    const { peer, nonce } = ws.data;
    const old = this.sockets.get(peer);
    this.sockets.set(peer, ws);
    if (old) old.close(4000, "replaced by a newer connection");
    this.heard.set(peer, Date.now());
    const home = this.peers.wellKnown().url;
    ws.send(JSON.stringify({ t: "welcome", server: home, sig: signText(this.peers.identity, welcomeText(home, peer, nonce)) }));
    for (const fn of this.connectHandlers) fn(peer);
  }

  message(ws: ServerWebSocket<FederationSocketData>, raw: string | Buffer) {
    const peer = ws.data.peer;
    if (this.sockets.get(peer) !== ws) return;
    this.heard.set(peer, Date.now());
    const minute = Math.floor(Date.now() / 60_000);
    const count = this.counts.get(peer);
    if (count?.minute === minute) count.n++;
    else this.counts.set(peer, { minute, n: 1 });
    let msg: FedMessage;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (!msg || typeof msg.t !== "string") return;
    if (msg.t === "ping") return void ws.send(JSON.stringify({ t: "pong" }));
    if ((this.counts.get(peer)?.n ?? 0) > this.timing.perMinute) {
      const rid = typeof msg.rid === "string" ? msg.rid : undefined;
      ws.send(
        JSON.stringify(
          rid
            ? { t: "res", rid, ok: false, error: "Too many messages; try again in a minute." }
            : { t: "error", error: "Too many messages; try again in a minute." },
        ),
      );
      return;
    }
    void answer(this.handlers.get(msg.t), peer, msg, (m) => ws.send(JSON.stringify(m)));
  }

  close(ws: ServerWebSocket<FederationSocketData>) {
    if (this.sockets.get(ws.data.peer) === ws) this.sockets.delete(ws.data.peer);
  }

  connected(peer: string): boolean {
    return this.sockets.has(peer);
  }

  /** Sends to a guest server; false when it is not connected (it catches up when it comes back). */
  send(peer: string, msg: FedMessage): boolean {
    const ws = this.sockets.get(peer);
    if (!ws) return false;
    ws.send(JSON.stringify(msg));
    return true;
  }

  /** Disconnects a guest server (after the admin blocked or forgot it). */
  kick(peer: string, reason: string) {
    this.sockets.get(peer)?.close(4001, reason);
  }

  stop() {
    clearInterval(this.sweeper);
    for (const ws of this.sockets.values()) ws.close(1001, "server stopping");
  }

  private sweep() {
    const limit = Date.now() - this.timing.silenceMs;
    for (const [peer, ws] of this.sockets) if ((this.heard.get(peer) ?? 0) < limit) ws.close(4002, "no heartbeat");
  }
}

export interface LinkTiming {
  pingMs: number;
  firstRetryMs: number;
}

interface Link {
  ws: WebSocket | null;
  open: boolean;
  attempt: number;
  heard: number;
  retry: ReturnType<typeof setTimeout> | null;
  ping: ReturnType<typeof setInterval> | null;
  /** Why the last attempt failed, for the admin. */
  error: string | null;
}

/** Guest side: the connections this server keeps to home servers. */
export class FederationLinks {
  private links = new Map<string, Link>();
  private handlers = new Map<string, Handler>();
  private connectHandlers: ((home: string) => void)[] = [];
  private pending = new Map<
    string,
    { home: string; resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();
  private timing: LinkTiming;

  constructor(
    private peers: Peers,
    timing: Partial<LinkTiming> = {},
  ) {
    this.timing = { pingMs: 15_000, firstRetryMs: 1_000, ...timing };
  }

  on(type: string, fn: Handler) {
    this.handlers.set(type, fn);
  }

  /** Runs on every (re)connection: the place to catch up on what was missed. */
  onConnect(fn: (home: string) => void) {
    this.connectHandlers.push(fn);
  }

  /**
   * Keeps a connection to a home server (idempotent). The server is looked
   * up and its key pinned first; the admin's rules decide if it is allowed.
   */
  async ensure(raw: string): Promise<string> {
    if (this.peers.mode === "off") throw new FederationError("This server does not take part in chats across servers.", 403);
    const home = (await this.peers.pin(raw)).url;
    if (!this.links.has(home)) {
      this.links.set(home, { ws: null, open: false, attempt: 0, heard: 0, retry: null, ping: null, error: null });
      this.connect(home);
    }
    return home;
  }

  /** Stops keeping a connection (no chats left there). */
  drop(home: string) {
    const link = this.links.get(home);
    if (!link) return;
    this.links.delete(home);
    this.cleanup(home, link, "The connection was closed.");
    link.ws?.close(1000, "no chats left");
  }

  connected(home: string): boolean {
    return this.links.get(home)?.open ?? false;
  }

  /** The home servers this server keeps connections to, and their state. */
  status(): { url: string; connected: boolean; error: string | null }[] {
    return [...this.links].map(([url, l]) => ({ url, connected: l.open, error: l.error }));
  }

  /** Sends a message; false when the home server is not connected (nothing is queued). */
  send(home: string, msg: FedMessage): boolean {
    const link = this.links.get(home);
    if (!link?.open || !link.ws) return false;
    link.ws.send(JSON.stringify(msg));
    return true;
  }

  /** Waits a little for a link that was just opened (joining a chat); never for one that keeps failing. */
  async connectedSoon(home: string, ms = 5000): Promise<void> {
    const until = Date.now() + ms;
    while (!this.connected(home)) {
      const link = this.links.get(home);
      if (!link || Date.now() > until || (link.attempt > 0 && link.error)) {
        throw new FederationError(link?.error ?? `Could not connect to ${home}.`, 502);
      }
      await Bun.sleep(25);
    }
  }

  /** A request to a home server. Fails at once when it is not connected. */
  request<T = unknown>(home: string, msg: FedMessage, timeoutMs = REQUEST_TIMEOUT_MS): Promise<T> {
    const link = this.links.get(home);
    if (!link?.open || !link.ws) return Promise.reject(new FederationError(`${home} is not connected right now.`, 502));
    const rid = crypto.randomUUID();
    const ws = link.ws;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(rid);
        reject(new FederationError(`${home} did not answer in time.`, 502));
      }, timeoutMs);
      this.pending.set(rid, { home, resolve: resolve as (v: unknown) => void, reject, timer });
      ws.send(JSON.stringify({ ...msg, rid }));
    });
  }

  stopAll() {
    for (const home of [...this.links.keys()]) this.drop(home);
  }

  private connect(home: string) {
    const link = this.links.get(home);
    if (!link) return;
    const path = "/federation/ws";
    const own = this.peers.wellKnown().url;
    const signed = signRequest(this.peers.identity, own, "GET", path);
    const nonce = signed["x-openbot-nonce"];
    const headers = { ...signed, "x-openbot-key": this.peers.identity.publicKey };
    const ws = new WebSocket(`${home.replace(/^http/, "ws")}${path}`, { headers } as unknown as string[]);
    link.ws = ws;
    ws.onmessage = (ev) => {
      if (link.ws !== ws) return;
      link.heard = Date.now();
      let msg: FedMessage;
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (!msg || typeof msg.t !== "string") return;
      if (msg.t === "welcome") return this.welcome(home, link, ws, msg, own, nonce);
      if (!link.open || msg.t === "pong") return;
      if (msg.t === "res") return this.settle(msg);
      void answer(this.handlers.get(msg.t), home, msg, (m) => ws.send(JSON.stringify(m)));
    };
    ws.onclose = (ev) => {
      if (link.ws !== ws) return;
      this.cleanup(home, link, ev.reason || link.error || `Could not connect to ${home}.`);
      if (!this.links.has(home)) return;
      // Back off: 1 s, 2 s, 4 s ... up to five minutes.
      const delay = Math.min(300_000, this.timing.firstRetryMs * 2 ** Math.min(link.attempt++, 9));
      link.retry = setTimeout(() => this.connect(home), delay);
    };
  }

  /** The home server proves who it is by signing our nonce; then the link is open. */
  private welcome(home: string, link: Link, ws: WebSocket, msg: FedMessage, own: string, nonce: string) {
    const key = this.peers.publicKeyOf(home);
    if (!key || typeof msg.sig !== "string" || !verifyText(key, welcomeText(home, own, nonce), msg.sig)) {
      link.error = `${home} did not prove it holds its key; it may not be the server you know.`;
      ws.close(4003, link.error);
      return;
    }
    link.open = true;
    link.attempt = 0;
    link.error = null;
    link.ping = setInterval(() => {
      // A home server that stopped answering is treated as gone; the link reconnects.
      if (Date.now() - link.heard > 3 * this.timing.pingMs) ws.close(4002, "no heartbeat");
      else ws.send(JSON.stringify({ t: "ping" }));
    }, this.timing.pingMs);
    for (const fn of this.connectHandlers) fn(home);
  }

  private settle(msg: FedMessage) {
    const p = typeof msg.rid === "string" ? this.pending.get(msg.rid) : undefined;
    if (!p) return;
    this.pending.delete(msg.rid as string);
    clearTimeout(p.timer);
    if (msg.ok) p.resolve(msg.body);
    else {
      // The other server's status: 403 and 404 mean "not for you" rather than a failure to reach it.
      const status = msg.status === 400 || msg.status === 403 || msg.status === 404 || msg.status === 409 ? msg.status : 502;
      p.reject(new FederationError(String(msg.error ?? "error").slice(0, 500), status));
    }
  }

  private cleanup(home: string, link: Link, reason: string) {
    if (!link.open && link.error === null) link.error = reason;
    link.open = false;
    if (link.ping) clearInterval(link.ping);
    if (link.retry) clearTimeout(link.retry);
    link.ping = null;
    link.retry = null;
    // Requests waiting on this connection fail now rather than wait for it to come back.
    for (const [rid, p] of this.pending) {
      if (p.home !== home) continue;
      this.pending.delete(rid);
      clearTimeout(p.timer);
      p.reject(new FederationError(`${home} disconnected.`, 502));
    }
  }
}
