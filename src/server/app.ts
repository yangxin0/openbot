// Wires the server together: storage, hub, runner, routines and Bun.serve.

import type { Server, ServerWebSocket } from "bun";
import { Calls } from "./agent/calls.ts";
import { Models } from "./agent/providers/index.ts";
import { Runner } from "./agent/runner.ts";
import { AgentRuns } from "./agent-runs.ts";
import { bearerToken, readCookie, SESSION_COOKIE, sameOrigin, sessionUser } from "./auth.ts";
import { emailFactory } from "./channels/email.ts";
import { fakeFactory } from "./channels/fake.ts";
import { type AdapterFactory, Channels } from "./channels/manager.ts";
import { slackFactory } from "./channels/slack.ts";
import { telegramFactory } from "./channels/telegram.ts";
import type { Config } from "./config.ts";
import { applyStoredProxies, applyStoredSettings } from "./console.ts";
import { Store, sha256 } from "./db.ts";
import { type BrowserSocketData, Events, type LiveTimes } from "./events.ts";
import { handleHttp } from "./http.ts";
import { type ComputerSocketData, Hub } from "./hub.ts";
import { type LinkSocketData, Links } from "./links.ts";
import { liveSource } from "./live-state.ts";
import { Apns, Fcm } from "./native-push.ts";
import { Notifier } from "./notifier.ts";
import { loadVapid, Push } from "./push.ts";
import { Relay } from "./relay.ts";
import { Routines } from "./routines.ts";
import { TAB_ID, Tabs } from "./tabs.ts";
import { loadVaultKeys, Vault } from "./vault.ts";
import { type ViewerSocketData, Views } from "./views.ts";

type SocketData = ComputerSocketData | BrowserSocketData | ViewerSocketData | LinkSocketData;

export interface App {
  config: Config;
  store: Store;
  events: Events;
  hub: Hub;
  models: Models;
  runner: Runner;
  routines: Routines;
  calls: Calls;
  vault: Vault;
  channels: Channels;
  push: Push;
  views: Views;
  links: Links;
  tabs: Tabs;
  agentRuns: AgentRuns;
  /** Passes a live view's video on when its two sides find no direct way; null when it is off or could not start. */
  relay: Relay | null;
  /** Why there is no relay, when it was meant to run. */
  relayError: string | null;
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
  /** The live connection's signs of life (tests make them quick). */
  live?: Partial<LiveTimes>;
  development?: boolean;
}

export async function startApp(config: Config, opts: StartOptions = {}): Promise<App> {
  const store = new Store(config.dbPath);
  // What was sent a month ago is not sent again: its id can go.
  store.forgetSends(Date.now() - 30 * 24 * 3600_000);
  const vault = new Vault(loadVaultKeys(config));
  const events = new Events(opts.live);
  const hub = new Hub(store, events);
  const models = opts.models ?? new Models(config);
  applyStoredProxies({ store, vault, models }, config.providers);
  await models.refresh();
  const runner = new Runner(store, hub, events, models);
  const routines = new Routines(store, runner, events);
  runner.routines = routines;
  const calls = new Calls(store, runner, hub, events);
  runner.calls = calls;
  runner.addThreadHandler(calls);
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
  const links = new Links(store, hub, () => app.relay);
  runner.views = views;
  views.taken = (botId, source) => runner.screenTaken(botId, source);
  const tabs = new Tabs(store, events, hub);
  runner.tabs = tabs;
  tabs.hide = (userId) => runner.hider(userId);
  tabs.changed = (botId, now, before) => views.tabsChanged(botId, now, before);
  // Without a word about its tabs (an older agent) any is believed; the computer knows better.
  views.isTab = (botId, tab) => tabs.of(botId)?.some((t) => t.id === tab) ?? true;
  const agentRuns = new AgentRuns(store, events);
  runner.agentRuns = agentRuns;
  const notifier = new Notifier(store, events, push, { holdMs: opts.notifyHoldMs });
  await applyStoredSettings({ store, vault, models, push, config });

  const app = {
    config,
    store,
    events,
    hub,
    models,
    runner,
    routines,
    calls,
    vault,
    channels,
    push,
    views,
    links,
    tabs,
    agentRuns,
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

      // A live view of a bot's browser or desktop: only for the bot's owner.
      const view = /^\/api\/bots\/([\w-]+)\/view$/.exec(url.pathname);
      if (view) {
        const user = sessionUser(store, req);
        const bot = store.bot(view[1]);
        if (!user || !sameOrigin(req)) return new Response("Sign in first", { status: 401 });
        if (!bot || bot.user_id !== user.id) return new Response("No such bot", { status: 404 });
        const source = url.searchParams.get("source") === "desktop" ? "desktop" : "browser";
        const session = sha256(readCookie(req, SESSION_COOKIE) ?? "");
        const wanted = url.searchParams.get("tab");
        const tab = source === "browser" && wanted && TAB_ID.test(wanted) ? wanted : null;
        if (srv.upgrade(req, { data: { kind: "viewer", userId: user.id, session, botId: bot.id, source, tab } })) return undefined;
        return new Response("WebSocket upgrade expected", { status: 426 });
      }

      // A link: one of a person's devices and one of their computers look for a way to each other.
      const link = /^\/api\/computers\/([\w-]+)\/link$/.exec(url.pathname);
      if (link) {
        const user = sessionUser(store, req);
        const computer = store.computer(link[1]);
        if (!user || !sameOrigin(req)) return new Response("Sign in first", { status: 401 });
        if (!computer || computer.user_id !== user.id) return new Response("No such computer", { status: 404 });
        const session = sha256(readCookie(req, SESSION_COOKIE) ?? "");
        if (srv.upgrade(req, { data: { kind: "link", userId: user.id, session, computerId: computer.id } })) return undefined;
        return new Response("WebSocket upgrade expected", { status: 426 });
      }

      return handleHttp(app, req, url, srv.requestIP(req)?.address ?? "unknown");
    },
    websocket: {
      idleTimeout: 120,
      // Only what is sent with `compress` is compressed: live events to the apps (events.ts).
      perMessageDeflate: true,
      open(ws: ServerWebSocket<SocketData>) {
        if (ws.data.kind === "computer") hub.open(ws as ServerWebSocket<ComputerSocketData>);
        else if (ws.data.kind === "viewer") views.open(ws as ServerWebSocket<ViewerSocketData>);
        else if (ws.data.kind === "link") links.open(ws as ServerWebSocket<LinkSocketData>);
        // An app first says how far it is; it gets nothing before that (events.ts).
        else events.socketOpened(ws as ServerWebSocket<BrowserSocketData>);
      },
      message(ws: ServerWebSocket<SocketData>, message) {
        if (ws.data.kind === "computer") hub.message(ws as ServerWebSocket<ComputerSocketData>, message);
        else if (ws.data.kind === "viewer") views.message(ws as ServerWebSocket<ViewerSocketData>, message);
        else if (ws.data.kind === "link") links.message(ws as ServerWebSocket<LinkSocketData>, message);
        else if (ws.data.kind === "browser") events.message(ws as ServerWebSocket<BrowserSocketData>, message);
      },
      close(ws: ServerWebSocket<SocketData>) {
        if (ws.data.kind === "computer") hub.close(ws as ServerWebSocket<ComputerSocketData>);
        else if (ws.data.kind === "viewer") views.close(ws as ServerWebSocket<ViewerSocketData>);
        else if (ws.data.kind === "link") links.close(ws as ServerWebSocket<LinkSocketData>);
        else events.socketClosed(ws as ServerWebSocket<BrowserSocketData>);
      },
    },
  });

  events.attach(server as Server<unknown>, liveSource(app));
  calls.start();
  runner.start();
  routines.start();
  // Channels connect in the background; a broken one shows its error and never blocks startup.
  void channels.startAll();

  // The relay listens on the web port's number unless told otherwise (any free port when the
  // web port is any). Without it a view needs a direct way to its computer.
  app.relay = null;
  app.relayError = null;
  if (config.relayPort !== "off") {
    const relay = new Relay();
    try {
      await relay.start(config.relayPort ?? (config.port === 0 ? 0 : (server.port ?? 0)), config.host);
      app.relay = relay;
    } catch (err) {
      app.relayError = err instanceof Error ? err.message : String(err);
    }
  }

  app.server = server;
  app.url = `${config.tlsCert ? "https" : "http"}://${config.host === "0.0.0.0" ? "127.0.0.1" : config.host}:${server.port}`;
  app.stop = async () => {
    events.stop();
    notifier.stop();
    push.native.apns?.close();
    await channels.stopAll();
    routines.stop();
    runner.stopAll();
    hub.stop();
    app.relay?.stop();
    await server.stop(true);
    models.close();
    store.close();
  };
  return app;
}
