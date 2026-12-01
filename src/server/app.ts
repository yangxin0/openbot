// Wires the server together: storage, hub, runner, routines and Bun.serve.

import type { Server, ServerWebSocket } from "bun";
import { Calls } from "./agent/calls.ts";
import { Groups } from "./agent/groups.ts";
import { Models } from "./agent/providers/index.ts";
import { Runner } from "./agent/runner.ts";
import { bearerToken, sameOrigin, sessionUser } from "./auth.ts";
import { emailFactory } from "./channels/email.ts";
import { fakeFactory } from "./channels/fake.ts";
import { type AdapterFactory, Channels } from "./channels/manager.ts";
import { slackFactory } from "./channels/slack.ts";
import { telegramFactory } from "./channels/telegram.ts";
import type { Config } from "./config.ts";
import { applyStoredSettings } from "./console.ts";
import { Store } from "./db.ts";
import { type BrowserSocketData, Events, topicFor } from "./events.ts";
import { FederatedChats } from "./federation/chats.ts";
import { loadIdentity } from "./federation/identity.ts";
import { FederationHub, FederationLinks, type FederationSocketData, type HubTiming, type LinkTiming } from "./federation/link.ts";
import { FederationError, Peers } from "./federation/peers.ts";
import { handleHttp } from "./http.ts";
import { type ComputerSocketData, Hub } from "./hub.ts";
import { Apns, Fcm } from "./native-push.ts";
import { Notifier } from "./notifier.ts";
import { loadVapid, Push } from "./push.ts";
import { Routines } from "./routines.ts";
import { loadVaultKeys, Vault } from "./vault.ts";
import { type ViewerSocketData, Views } from "./views.ts";

type SocketData = ComputerSocketData | BrowserSocketData | ViewerSocketData | FederationSocketData;

export interface App {
  config: Config;
  store: Store;
  events: Events;
  hub: Hub;
  models: Models;
  runner: Runner;
  routines: Routines;
  calls: Calls;
  groups: Groups;
  vault: Vault;
  channels: Channels;
  push: Push;
  views: Views;
  peers: Peers;
  /** Home side: guest servers connected here. Guest side: our links to home servers. */
  federation: { hub: FederationHub; links: FederationLinks };
  /** Chats across servers: invitations by address, copies of chats from other servers. */
  fedChats: FederatedChats;
  server: Server<SocketData>;
  /** Base URL the server listens on, for example http://127.0.0.1:8080. */
  url: string;
  stop(): Promise<void>;
}

export interface StartOptions {
  /** Extra routes for Bun.serve (the web UI adds its HTML bundle here). */
  routes?: Record<string, any>;
  /** Replace the configured model providers (tests). */
  models?: Models;
  /** How long phone pushes wait while a desktop app is in use (tests make it short). */
  notifyHoldMs?: number;
  /** Shorter heartbeats and retries for chats across servers (tests). */
  federationTiming?: { hub?: Partial<HubTiming>; links?: Partial<LinkTiming> };
  development?: boolean;
}

export async function startApp(config: Config, opts: StartOptions = {}): Promise<App> {
  const store = new Store(config.dbPath);
  const vault = new Vault(loadVaultKeys(config));
  const events = new Events();
  const hub = new Hub(store, events);
  const models = opts.models ?? new Models(config);
  await models.refresh();
  const runner = new Runner(store, hub, events, models);
  const routines = new Routines(store, runner, events);
  runner.routines = routines;
  const calls = new Calls(store, runner, hub, events);
  runner.calls = calls;
  runner.addThreadHandler(calls);
  const groups = new Groups(store, runner, events);
  runner.addThreadHandler(groups);
  runner.vault = vault;
  // The test channel exists only with the mock model (tests and demos).
  const factories: AdapterFactory[] = [
    telegramFactory(config.telegramApiBase),
    slackFactory(config.slackApiBase),
    emailFactory,
    ...(config.mockModel ? [fakeFactory] : []),
  ];
  const channels = new Channels(store, runner, events, vault, factories, () => config.publicUrl || null);
  runner.addThreadHandler(channels);
  const push = new Push(store, loadVapid(config), config.pushContact, {
    apns: config.apns ? new Apns(config.apns) : null,
    fcm: config.fcm ? new Fcm(config.fcm.serviceAccountFile, config.fcm.api) : null,
  });
  const views = new Views(store, hub);
  runner.views = views;
  // Chats across servers need a public address; without one they stay off.
  const peers = new Peers(store, loadIdentity(config), {
    mode: config.federation,
    insecure: config.federationInsecure,
    ownUrl: () => config.publicUrl,
    name: () => config.serverName || (config.publicUrl ? new URL(config.publicUrl).host : "OpenBot"),
  });
  const federation = {
    hub: new FederationHub(peers, opts.federationTiming?.hub),
    links: new FederationLinks(peers, opts.federationTiming?.links),
  };
  const fedChats = new FederatedChats({
    store,
    groups,
    runner,
    events,
    peers,
    hub: federation.hub,
    links: federation.links,
    insecure: config.federationInsecure,
  });
  const notifier = new Notifier(store, events, push, { holdMs: opts.notifyHoldMs });
  await applyStoredSettings({ store, vault, models, push, peers, config });

  const app = {
    config,
    store,
    events,
    hub,
    models,
    runner,
    routines,
    calls,
    groups,
    vault,
    channels,
    push,
    views,
    peers,
    federation,
    fedChats,
  } as App;

  const server = Bun.serve<SocketData>({
    hostname: config.host,
    port: config.port,
    tls: config.tlsCert && config.tlsKey ? { cert: Bun.file(config.tlsCert), key: Bun.file(config.tlsKey) } : undefined,
    maxRequestBodySize: 4 * 1024 * 1024,
    development: opts.development ?? false,
    routes: opts.routes,
    async fetch(req, srv) {
      const url = new URL(req.url);

      if (url.pathname === "/api/computer/ws") {
        const token = bearerToken(req);
        const computer = token ? store.computerByToken(token) : null;
        if (!computer) return new Response("Unknown computer token", { status: 401 });
        if (srv.upgrade(req, { data: { kind: "computer", computerId: computer.id, userId: computer.user_id } })) return undefined;
        return new Response("WebSocket upgrade expected", { status: 426 });
      }

      if (url.pathname === "/api/ws") {
        const user = sessionUser(store, req);
        if (!user || !sameOrigin(req)) return new Response("Sign in first", { status: 401 });
        if (srv.upgrade(req, { data: { kind: "browser", userId: user.id } })) return undefined;
        return new Response("WebSocket upgrade expected", { status: 426 });
      }

      // Another OpenBot server dials in for chats across servers.
      if (url.pathname === "/federation/ws") {
        try {
          const peer = await peers.verify(req, "/federation/ws", "");
          const nonce = req.headers.get("x-openbot-nonce") ?? "";
          if (srv.upgrade(req, { data: { kind: "federation", peer: peer.url, nonce } })) return undefined;
          return new Response("WebSocket upgrade expected", { status: 426 });
        } catch (err) {
          const status = err instanceof FederationError ? err.status : 500;
          return Response.json({ error: err instanceof Error ? err.message : "error" }, { status });
        }
      }

      // A live view of a bot's browser or desktop: only for the bot's owner.
      const view = /^\/api\/bots\/([\w-]+)\/view$/.exec(url.pathname);
      if (view) {
        const user = sessionUser(store, req);
        const bot = store.bot(view[1]);
        if (!user || !sameOrigin(req)) return new Response("Sign in first", { status: 401 });
        if (!bot || bot.user_id !== user.id) return new Response("No such bot", { status: 404 });
        const source = url.searchParams.get("source") === "desktop" ? "desktop" : "browser";
        if (srv.upgrade(req, { data: { kind: "viewer", userId: user.id, botId: bot.id, source } })) return undefined;
        return new Response("WebSocket upgrade expected", { status: 426 });
      }

      return handleHttp(app, req, url, srv.requestIP(req)?.address ?? "unknown");
    },
    websocket: {
      idleTimeout: 120,
      open(ws: ServerWebSocket<SocketData>) {
        if (ws.data.kind === "computer") hub.open(ws as ServerWebSocket<ComputerSocketData>);
        else if (ws.data.kind === "viewer") views.open(ws as ServerWebSocket<ViewerSocketData>);
        else if (ws.data.kind === "federation") federation.hub.open(ws as ServerWebSocket<FederationSocketData>);
        else ws.subscribe(topicFor(ws.data.userId));
      },
      message(ws: ServerWebSocket<SocketData>, message) {
        if (ws.data.kind === "computer") hub.message(ws as ServerWebSocket<ComputerSocketData>, message);
        else if (ws.data.kind === "viewer") views.message(ws as ServerWebSocket<ViewerSocketData>, message);
        else if (ws.data.kind === "federation") federation.hub.message(ws as ServerWebSocket<FederationSocketData>, message);
        // Event sockets listen; desktop apps also say whether their person is at the computer.
        else if (ws.data.kind === "browser") events.message(ws, ws.data.userId, message);
      },
      close(ws: ServerWebSocket<SocketData>) {
        if (ws.data.kind === "computer") hub.close(ws as ServerWebSocket<ComputerSocketData>);
        else if (ws.data.kind === "viewer") views.close(ws as ServerWebSocket<ViewerSocketData>);
        else if (ws.data.kind === "federation") federation.hub.close(ws as ServerWebSocket<FederationSocketData>);
        else events.socketClosed(ws);
      },
    },
  });

  events.attach(server as Server<unknown>);
  calls.start();
  runner.start();
  routines.start();
  // Channels connect in the background; a broken one shows its error and never blocks startup.
  void channels.startAll();

  app.server = server;
  app.url = `${config.tlsCert ? "https" : "http"}://${config.host === "0.0.0.0" ? "127.0.0.1" : config.host}:${server.port}`;
  fedChats.start();
  app.stop = async () => {
    notifier.stop();
    push.native.apns?.close();
    federation.links.stopAll();
    federation.hub.stop();
    await channels.stopAll();
    routines.stop();
    runner.stopAll();
    hub.stop();
    // Bun 1.3: server.stop(true) never resolves once the server itself has
    // closed a WebSocket (a removed computer, a heartbeat timeout). Do not wait forever.
    await Promise.race([server.stop(true), Bun.sleep(1000)]);
    store.close();
  };
  return app;
}
