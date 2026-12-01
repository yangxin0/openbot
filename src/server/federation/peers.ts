// Other OpenBot servers this one knows: their keys (pinned the first time),
// and whether the admin allows or blocks them. Every request from another
// server goes through `verify`.

import type { FederatedServerRow, Store } from "../db.ts";
import { checkSignature, type Identity, serverUrl, signRequest, type WellKnown } from "./identity.ts";

export type FederationMode = "off" | "allowlist" | "open";

export class FederationError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 401 | 403 | 404 | 409 | 502 = 403,
  ) {
    super(message);
  }
}

export class Peers {
  /** Signatures seen recently, to refuse replays. */
  private seen = new Map<string, number>();

  constructor(
    private store: Store,
    readonly identity: Identity,
    private settings: { mode: FederationMode; insecure: boolean; ownUrl: () => string; name: () => string },
  ) {}

  /** The server console changes who may connect. */
  setMode(mode: FederationMode) {
    this.settings.mode = mode;
  }

  get mode(): FederationMode {
    return this.settings.ownUrl() ? this.settings.mode : "off";
  }

  wellKnown(): WellKnown {
    return {
      name: this.settings.name(),
      url: this.settings.ownUrl(),
      publicKey: this.identity.publicKey,
      protocol: 1,
      federation: this.mode,
    };
  }

  /** Fetches another server's public document. */
  async discover(raw: string): Promise<WellKnown> {
    const url = serverUrl(raw);
    if (!url) throw new FederationError("That is not a server address.", 400);
    if (url.startsWith("http:") && !this.settings.insecure) throw new FederationError("Other servers must use HTTPS.", 400);
    let doc: WellKnown;
    try {
      const res = await fetch(`${url}/.well-known/openbot`, { signal: AbortSignal.timeout(10_000) });
      doc = (await res.json()) as WellKnown;
    } catch {
      throw new FederationError(`Could not reach ${url}.`, 502);
    }
    if (typeof doc?.publicKey !== "string" || serverUrl(doc.url ?? "") !== url)
      throw new FederationError(`${url} is not an OpenBot server.`, 502);
    return doc;
  }

  /** The admin adds a server: its key is fetched and pinned, and it is allowed. */
  async add(raw: string): Promise<FederatedServerRow> {
    const doc = await this.discover(raw);
    const url = serverUrl(doc.url)!;
    const known = this.store.federatedServer(url);
    if (known && known.public_key !== doc.publicKey) {
      throw new FederationError(`${url} now shows a different key than before. Remove it first if that is expected.`, 409);
    }
    return this.store.saveFederatedServer({
      url,
      name: String(doc.name ?? url).slice(0, 100),
      public_key: doc.publicKey,
      status: "allowed",
    });
  }

  /**
   * A server this one wants to talk to (to join a chat there): known, or
   * looked up and pinned now. Allowed only if the admin's rules allow it.
   */
  async pin(raw: string): Promise<FederatedServerRow> {
    const url = serverUrl(raw);
    if (!url) throw new FederationError("That is not a server address.", 400);
    let row = this.store.federatedServer(url);
    if (!row) {
      const doc = await this.discover(url);
      row = this.store.saveFederatedServer({
        url,
        name: String(doc.name ?? url).slice(0, 100),
        public_key: doc.publicKey,
        status: this.mode === "open" ? "allowed" : "pending",
      });
    }
    if (row.status === "blocked") throw new FederationError(`${url} is blocked here.`, 403);
    if (row.status === "pending") throw new FederationError(`${url} is waiting for the admin's approval here.`, 403);
    return row;
  }

  /** The pinned key of a known server. */
  publicKeyOf(url: string): string | null {
    return this.store.federatedServer(url)?.public_key ?? null;
  }

  /**
   * Checks who sent a request. Unknown servers are looked up (their key is
   * then pinned) and allowed in open mode, or kept waiting for the admin in
   * allowlist mode. Blocked servers and changed keys are refused.
   */
  async verify(req: Request, path: string, body: string): Promise<FederatedServerRow> {
    if (this.mode === "off") throw new FederationError("This server does not take part in chats across servers.", 403);
    const from = serverUrl(req.headers.get("x-openbot-server") ?? "");
    if (!from) throw new FederationError("The request is not signed.", 401);
    let peer = this.store.federatedServer(from);
    if (peer?.status === "blocked") throw new FederationError("This server is blocked here.", 403);
    if (!peer) {
      // A guest behind NAT cannot be looked up; then the key it presents is pinned.
      const doc = await this.discover(from).catch((err) => {
        const presented = req.headers.get("x-openbot-key");
        if (presented && /^[\w-]{43}$/.test(presented)) return { name: from, publicKey: presented };
        throw err;
      });
      peer = this.store.saveFederatedServer({
        url: from,
        name: String(doc.name ?? from).slice(0, 100),
        public_key: doc.publicKey,
        status: this.mode === "open" ? "allowed" : "pending",
      });
    }
    const check = checkSignature(req.headers, req.method, path, body, peer.public_key);
    if (!check.ok) throw new FederationError(check.reason, 401);
    this.forgetOld();
    if (this.seen.has(check.sig)) throw new FederationError("This request was already received.", 401);
    this.seen.set(check.sig, Date.now() + 10 * 60_000);
    if (peer.status === "pending") throw new FederationError("This server is waiting for the admin's approval here.", 403);
    this.store.touchFederatedServer(from);
    return peer;
  }

  /** A signed request to another server. */
  async request(peerUrl: string, method: string, path: string, body?: unknown): Promise<Response> {
    const text = body === undefined ? "" : JSON.stringify(body);
    return fetch(`${peerUrl}${path}`, {
      method,
      headers: { "content-type": "application/json", ...signRequest(this.identity, this.settings.ownUrl(), method, path, text) },
      body: body === undefined ? undefined : text,
      signal: AbortSignal.timeout(15_000),
    });
  }

  private forgetOld() {
    const now = Date.now();
    for (const [sig, until] of this.seen) if (until < now) this.seen.delete(sig);
  }
}
