// The live view: a bot's owner watches its browser, or the desktop of its computer, and can
// take it over (the canvas's "Watching a bot work" and "Live view as video" boards).
//
// What they see is video, and it does not pass through here: it goes from the computer to the
// viewer itself, or through the relay, and their mouse and keyboard go back the same way. The
// server introduces the two (a viewer's offer, the computer's answer, each side's own name for
// the relay) and decides everything else: who may watch, who is in control, and when control
// ends.
//
// A viewer is never left waiting without a reason. The computer's word on why a browser has
// a picture or not (`view.state`) is passed on and told to who joins; a computer that says
// nothing ends the view; and every ending says whether trying again can help (`again`), which
// the page then does by itself.

import type { ServerWebSocket } from "bun";
import type {
  BrowserTab,
  FocusField,
  PageDialog,
  Part,
  RelaySide,
  StreamAnswerMessage,
  StreamEndedMessage,
  ViewCopiedMessage,
  ViewEndMessage,
  ViewFocusMessage,
  ViewState,
  ViewStateMessage,
} from "../shared/protocol.ts";
import { newId, partsOff, type Store } from "./db.ts";
import type { Hub } from "./hub.ts";
import type { Relay } from "./relay.ts";
import { TAB_ID } from "./tabs.ts";

export type ViewSource = "browser" | "desktop";

export interface ViewerSocketData {
  kind: "viewer";
  userId: string;
  /** The session this viewer signed in with (its token's hash); the view ends with it. */
  session: string;
  botId: string;
  source: ViewSource;
  /** The tab of the browser they look at; null: wherever the bot is. */
  tab: string | null;
  /** The page this connection belongs to, by a name that page made up when it opened; null: it said none. */
  viewer: string | null;
}

/** A computer that says nothing this long after `view.start` is not answering. */
const SILENCE_MS = 10_000;
/** Control without a key or a move goes back to the bot after this long. */
const CONTROL_IDLE_MS = 5 * 60_000;
const MAX_COPY = 100_000;
/** A computer that does not answer a view's offer this long is not answering. */
const ANSWER_MS = 20_000;
const MAX_OFFER_CHARS = 100_000;
/** A viewer whose video ended on the computer is not asked for a new one more often than this. */
const RENEW_MS = 1000;

export interface ViewTimes {
  silenceMs: number;
  controlIdleMs?: number;
  answerMs?: number;
  renewMs?: number;
}
const STATES: ViewState[] = ["live", "no-browser", "not-responding", "dialog"];
const DIALOGS: PageDialog["type"][] = ["alert", "confirm", "prompt", "beforeunload"];

/**
 * A bot has its own browser, so a browser stream belongs to one bot; each tab somebody looks at
 * (and "wherever the bot is") is a stream of its own. A computer has one desktop for all its
 * bots, so its desktop stream is shared by whoever watches any of them. Control is of the whole
 * screen: one person in control of a bot's browser, whichever tab they look at, or of a desktop.
 */
interface Stream {
  id: string;
  /** The bot whose browser this is; for a desktop, the bot the first viewer came through. */
  botId: string;
  computerId: string;
  source: ViewSource;
  tab: string | null;
  viewers: Set<ServerWebSocket<ViewerSocketData>>;
  /** The viewer who took over the mouse and keyboard; the bot waits meanwhile. */
  controller: ServerWebSocket<ViewerSocketData> | null;
  /** Runs out when the controller does nothing. */
  idle: ReturnType<typeof setTimeout> | null;
  /** What the controller's typing goes into. */
  field: FocusField;
  /** What the computer last said about a browser's picture; told to viewers who join. */
  state: ViewState;
  /** With the state "dialog": what the page asks. */
  dialog: PageDialog | null;
  /** Runs out when the computer never answers `view.start`. */
  silence: ReturnType<typeof setTimeout> | null;
}

/**
 * Each viewer has a video of their own, made on the computer: a desktop's by the programs that
 * ship with OpenBot, a browser's by that browser. The server only passes on the viewer's offer
 * and the computer's answer, and gives each side its own name for the relay.
 */
interface Video {
  id: string;
  ws: ServerWebSocket<ViewerSocketData>;
  computerId: string;
  /** The browser stream it shows (the viewer may move to another tab's); null for a desktop. */
  view: string | null;
  /** Runs out when the computer does not answer the offer. */
  waiting: ReturnType<typeof setTimeout> | null;
  at: number;
}

export class Views {
  private streams = new Map<string, Stream>();
  private videos = new Map<string, Video>();
  /** Viewers who get a new video in a moment (theirs ended on the computer). */
  private renewing = new Map<ServerWebSocket<ViewerSocketData>, ReturnType<typeof setTimeout>>();
  /** Forbid a viewer every direct way to the computer, so its video goes through the relay (tests). */
  relayOnly = false;
  /** Told when the owner takes a bot's browser: what the server knew about its page is old. */
  taken: ((botId: string, source: ViewSource) => void) | null = null;

  constructor(
    private store: Store,
    private hub: Hub,
    private times: ViewTimes = { silenceMs: SILENCE_MS },
    private relay: () => Relay | null = () => null,
  ) {
    hub.views = this;
  }

  /** A viewer connected (the HTTP layer checked that it is the bot's owner). */
  open(ws: ServerWebSocket<ViewerSocketData>) {
    const { botId, source } = ws.data;
    // The same page connected anew (its network changed, say). Its old connection is dead, and this server may go on
    // believing in it for two minutes: retired here, so that what it held is not held from its own owner.
    if (ws.data.viewer) {
      for (const s of [...this.streams.values()]) {
        for (const old of [...s.viewers]) {
          if (old === ws || old.data.viewer !== ws.data.viewer || old.data.session !== ws.data.session) continue;
          this.close(old);
          old.close(1000, "the same page connected anew");
        }
      }
    }
    const bot = this.store.bot(botId);
    // `again`: waiting can help, so the page tries again by itself.
    const end = (reason: string, again = false) => {
      ws.send(JSON.stringify({ type: "end", reason, again }));
      ws.close(1000, "view ended");
    };
    if (!bot?.computer_id) return end("This bot has no computer.");
    if (!this.hub.isOnline(bot.computer_id)) return end("The computer is offline.", true);
    const row = this.store.computer(bot.computer_id);
    if (row && partsOff(row).includes(source)) return end(`The ${source} of this computer is turned off.`);
    const caps = this.store.capabilitiesOf(bot.computer_id);
    if (!caps.view) return end("This computer does not offer the live view (turned off, or an older agent).");
    if (source === "browser" && !caps.browser) return end("This computer has no browser.");
    if (source === "desktop" && !caps.desktop?.screen) return end("This computer does not let OpenBot see its screen.");
    // A desktop is shown as video and as nothing else; the programs that make it ship with OpenBot's app.
    if (source === "desktop" && !caps.stream) return end("This computer cannot show its desktop as video.");
    // A tab that closed meanwhile: the view follows the bot.
    if (ws.data.tab && !this.isTab(botId, ws.data.tab)) ws.data.tab = null;
    this.join(ws, bot.computer_id);
  }

  /**
   * Puts a viewer on the stream of what they look at, starting it when nobody else looks at it.
   * `video`: they get a video of their own (not when they only move to another tab: their
   * video goes along).
   */
  private join(ws: ServerWebSocket<ViewerSocketData>, computerId: string, video = true): Stream {
    const { botId, source, tab } = ws.data;
    const held = this.screen(source, computerId, botId).some((s) => s.controller !== null && s.controller !== ws);
    let stream = this.screen(source, computerId, botId).find((s) => s.tab === tab);
    const running = stream !== undefined;
    if (stream) stream.viewers.add(ws);
    else {
      stream = {
        id: newId("view"),
        botId,
        computerId,
        source,
        tab,
        viewers: new Set([ws]),
        controller: null,
        idle: null,
        field: "none",
        state: "live",
        dialog: null,
        silence: null,
      };
      this.streams.set(stream.id, stream);
      // A desktop's video is asked for by each viewer's own offer; nothing starts on the computer before.
      if (source === "browser") {
        const s = stream;
        s.silence = setTimeout(() => this.endStream(s, "The computer is not answering.", true), this.times.silenceMs);
        s.silence.unref?.();
        this.hub.sendTo(computerId, { t: "view.start", id: s.id, botId, ...(tab ? { tab } : {}) });
      }
    }
    // A browser that is not open has nothing to make a video with; the viewer is asked for an offer when it is.
    const own = video && stream.state !== "no-browser" ? { video: this.videoFor(ws, stream) } : {};
    ws.send(JSON.stringify({ type: "started", source, tab, view: stream.id, ...own }));
    // Joining a view that runs: say where it stands.
    if (running && stream.state !== "live") ws.send(stateOf(stream));
    if (held) ws.send(JSON.stringify({ type: "control", you: false, held: true }));
    return stream;
  }

  /** A viewer gets a video of their own: its id, and this viewer's name for the relay. */
  private videoFor(ws: ServerWebSocket<ViewerSocketData>, s: Stream): { relay: RelaySide | null; relayOnly?: boolean } {
    this.endVideo(ws);
    const id = newId("sv");
    this.videos.set(id, { id, ws, computerId: s.computerId, view: s.source === "browser" ? s.id : null, waiting: null, at: Date.now() });
    return { relay: this.side(id), ...(this.relayOnly ? { relayOnly: true } : {}) };
  }

  private videoOf(ws: ServerWebSocket<ViewerSocketData>): Video | undefined {
    return [...this.videos.values()].find((v) => v.ws === ws);
  }

  /** One side's own name for the relay; the two sides of a video reach each other there and nobody else. */
  private side(id: string): RelaySide | null {
    const relay = this.relay();
    return relay ? { port: relay.port, ...(relay.tcpPort ? { tcpPort: relay.tcpPort } : {}), ...relay.grant(id) } : null;
  }

  /** A viewer's offer for its video goes to the computer, which answers it or says why not. */
  private offer(ws: ServerWebSocket<ViewerSocketData>, sdp: unknown) {
    const video = this.videoOf(ws);
    if (!video || typeof sdp !== "string" || sdp.length === 0 || sdp.length > MAX_OFFER_CHARS) return;
    if (video.waiting) clearTimeout(video.waiting);
    // (A browser that is not open answers no offer, and that is not silence: its viewers' videos,
    // and this wait with them, end the moment the computer says that it is closed.)
    video.waiting = setTimeout(() => this.endViewer(ws, "The computer is not answering.", true), this.times.answerMs ?? ANSWER_MS);
    video.waiting.unref?.();
    this.hub.sendTo(video.computerId, {
      t: "stream.offer",
      id: video.id,
      sdp,
      relay: this.side(video.id),
      ...(video.view !== null ? { view: video.view } : {}),
    });
    // In control already (their video was made anew): this one's mouse and keyboard count.
    if (this.streamOf(ws)?.controller === ws) this.hub.sendTo(video.computerId, { t: "stream.control", id: video.id, on: true });
  }

  /** The computer answered a viewer's offer: the video is on its way to that viewer. */
  streamAnswer(computerId: string, msg: StreamAnswerMessage) {
    const video = this.videos.get(String(msg.id));
    if (video?.computerId !== computerId || typeof msg.sdp !== "string" || msg.sdp.length > MAX_OFFER_CHARS) return;
    if (video.waiting) clearTimeout(video.waiting);
    video.waiting = null;
    video.ws.send(JSON.stringify({ type: "answer", sdp: msg.sdp }));
  }

  /**
   * The computer has no video for a viewer (it could not start, or stopped). With a reason the
   * viewer hears it. Without one it is a browser's video that went with its connection or with
   * the browser itself, which is no trouble to speak of: the viewer is asked for a new offer.
   */
  streamEnded(computerId: string, msg: StreamEndedMessage) {
    const video = this.videos.get(String(msg.id));
    if (video?.computerId !== computerId) return;
    const reason = String(msg.reason ?? "").slice(0, 300);
    const s = video.view !== null ? this.streams.get(video.view) : undefined;
    if (!s || reason || msg.again !== true) return this.endViewer(video.ws, reason || "The view ended.", msg.again === true);
    const wait = Math.max(0, video.at + (this.times.renewMs ?? RENEW_MS) - Date.now());
    this.endVideo(video.ws);
    const ws = video.ws;
    const timer = setTimeout(() => {
      this.renewing.delete(ws);
      const now = this.streamOf(ws);
      if (now?.source === "browser" && now.state !== "no-browser" && !this.videoOf(ws)) this.renew(ws, now);
    }, wait);
    timer.unref?.();
    this.renewing.set(ws, timer);
  }

  /** Asks a viewer for a new offer: a new video of their own. */
  private renew(ws: ServerWebSocket<ViewerSocketData>, s: Stream) {
    ws.send(JSON.stringify({ type: "video", ...this.videoFor(ws, s) }));
  }

  /** A viewer's video is over: the computer ends it, and its names for the relay stop working. */
  private endVideo(ws: ServerWebSocket<ViewerSocketData>) {
    const timer = this.renewing.get(ws);
    if (timer) clearTimeout(timer);
    this.renewing.delete(ws);
    for (const video of [...this.videos.values()]) {
      if (video.ws !== ws) continue;
      this.videos.delete(video.id);
      if (video.waiting) clearTimeout(video.waiting);
      this.relay()?.revoke(video.id);
      this.hub.sendTo(video.computerId, { t: "stream.end", id: video.id });
    }
  }

  /** Ends the view for one viewer, with the reason. */
  private endViewer(ws: ServerWebSocket<ViewerSocketData>, reason: string, again: boolean) {
    ws.send(JSON.stringify({ type: "end", reason, again }));
    this.close(ws);
    ws.close(1000, "view ended");
  }

  /** The streams of one screen: a bot's browser (a stream per tab), or a computer's desktop. */
  private screen(source: ViewSource, computerId: string, botId: string): Stream[] {
    return [...this.streams.values()].filter(
      (s) => s.source === source && s.computerId === computerId && (source === "desktop" || s.botId === botId),
    );
  }

  private streamOf(ws: ServerWebSocket<ViewerSocketData>): Stream | undefined {
    return [...this.streams.values()].find((s) => s.viewers.has(ws));
  }

  /** A viewer looks at another tab (null: wherever the bot is); the bot stays where it is. */
  private look(ws: ServerWebSocket<ViewerSocketData>, tab: string | null) {
    const s = this.streamOf(ws);
    if (s?.source !== "browser" || s.tab === tab) return;
    // In control, the tab they look at is the one they use: control goes along.
    const mine = s.controller === ws;
    if (mine) this.release(s);
    this.leave(s, ws);
    ws.data.tab = tab;
    const next = this.join(ws, s.computerId, false);
    // Their video goes along too: the computer shows the other tab in it, with nothing to connect anew.
    const video = this.videoOf(ws);
    if (video) {
      video.view = next.id;
      this.hub.sendTo(next.computerId, { t: "stream.view", id: video.id, view: next.id });
    } else if (next.state !== "no-browser" && !this.renewing.has(ws)) this.renew(ws, next);
    if (!mine) return;
    next.controller = ws;
    this.used(next);
    ws.send(JSON.stringify({ type: "control", you: true, held: true }));
    ws.send(JSON.stringify({ type: "focus", field: next.field }));
  }

  /** A bot's tabs changed: nobody is left looking at one that closed, and a new one opened by whoever is in control is theirs. */
  tabsChanged(botId: string, tabs: BrowserTab[] | null, before: BrowserTab[] | null) {
    for (const s of [...this.streams.values()]) {
      if (s.source !== "browser" || s.botId !== botId || s.tab === null || tabs?.some((t) => t.id === s.tab)) continue;
      for (const v of [...s.viewers]) this.look(v, null);
    }
    const fresh = tabs && before ? tabs.filter((t) => !before.some((b) => b.id === t.id)).at(-1) : undefined;
    const controller = [...this.streams.values()].find((s) => s.source === "browser" && s.botId === botId && s.controller)?.controller;
    if (fresh && controller) this.look(controller, fresh.id);
  }

  /** Whether a bot's browser has this tab (set by the app; without it any is believed). */
  isTab: (botId: string, tab: string) => boolean = () => true;

  private leave(s: Stream, ws: ServerWebSocket<ViewerSocketData>) {
    s.viewers.delete(ws);
    if (s.viewers.size > 0) return;
    // The last viewer left: the computer stops looking at that tab. (A desktop has nothing to stop: its video ended with its viewer.)
    this.forget(s);
    if (s.source === "browser") this.hub.sendTo(s.computerId, { t: "view.stop", id: s.id });
  }

  close(ws: ServerWebSocket<ViewerSocketData>) {
    for (const s of [...this.streams.values()]) {
      if (!s.viewers.has(ws)) continue;
      // Leaving gives control back.
      if (s.controller === ws) this.setController(s, null);
      this.leave(s, ws);
    }
    this.endVideo(ws);
  }

  /** The computer says why a view has a picture or not (the browser is not open, the page is stuck). */
  state(computerId: string, msg: ViewStateMessage) {
    const s = this.streams.get(String(msg.id));
    if (!s || s.computerId !== computerId || !STATES.includes(msg.state)) return;
    this.heard(s);
    const was = s.state;
    s.state = msg.state;
    s.dialog = msg.state === "dialog" ? cleanDialog(msg.dialog) : null;
    for (const v of s.viewers) v.send(stateOf(s));
    // A browser makes its own video: it goes when the browser closes, and whoever watches is
    // asked for a new offer when it is open again.
    if (msg.state === "no-browser" && was !== "no-browser") for (const v of s.viewers) this.endVideo(v);
    else if (was === "no-browser" && msg.state !== "no-browser") for (const v of s.viewers) this.renew(v, s);
  }

  /** The computer ended a stream for good (it has no browser, the view could not start). */
  ended(computerId: string, msg: ViewEndMessage) {
    const s = this.streams.get(String(msg.id));
    if (!s || s.computerId !== computerId) return;
    this.endStream(s, String(msg.reason ?? "The view ended.").slice(0, 300), false);
  }

  /**
   * The bot moved to another computer or was deleted: whoever watched through it stops.
   * (A desktop stream others still watch through another bot goes on for them.)
   */
  botChanged(botId: string, reason: string, again: boolean) {
    this.drop((v) => v.data.botId === botId, reason, again);
  }

  /** The computer was removed from the account: its views end for good. */
  computerRemoved(computerId: string) {
    for (const s of [...this.streams.values()]) {
      if (s.computerId === computerId) this.endStream(s, "This computer was removed from OpenBot.", false);
    }
  }

  /** Its owner turned a part of a computer off: whoever watches it stops. */
  partOff(computerId: string, part: Part) {
    for (const s of [...this.streams.values()]) {
      if (s.computerId === computerId && s.source === part) this.endStream(s, `The ${part} of this computer was turned off.`, false);
    }
  }

  /** Devices of this user were signed out: a view opened with a session that is gone ends. */
  sessionsChanged(userId: string) {
    const live = new Set(this.store.sessionsOf(userId).map((s) => s.token_hash));
    this.drop((v) => v.data.userId === userId && !live.has(v.data.session), "This device was signed out.", false);
  }

  /** Ends the view for some viewers; a stream nobody watches any more stops on the computer. */
  private drop(which: (v: ServerWebSocket<ViewerSocketData>) => boolean, reason: string, again: boolean) {
    for (const s of [...this.streams.values()]) {
      for (const v of [...s.viewers]) {
        if (!which(v)) continue;
        v.send(JSON.stringify({ type: "end", reason, again }));
        this.close(v);
        v.close(1000, "view ended");
      }
    }
  }

  /** The computer disconnected: every view of it ends, and may start again when it is back. */
  computerGone(computerId: string) {
    for (const s of [...this.streams.values()]) if (s.computerId === computerId) this.endStream(s, "The computer disconnected.", true);
  }

  /**
   * A message from a viewer: their offer for the video, taking or giving back control, tabs,
   * the answer to what a page asks. Their mouse and keyboard do not come here: they go with
   * the video, and the viewer only says now and then that they are still in use (`active`).
   */
  message(ws: ServerWebSocket<ViewerSocketData>, raw: string | Buffer) {
    const s = this.streamOf(ws);
    let msg: any;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (!s || !msg || typeof msg !== "object") return;
    if (msg.type === "offer") return void this.offer(ws, msg.sdp);
    // The five quiet minutes count from the last time the controller said so.
    if (msg.type === "active") return void (s.controller === ws && this.used(s));
    if (msg.type === "control") {
      // Control of a desktop that takes no input would only make the bots wait.
      const can = s.source === "browser" || this.store.capabilitiesOf(s.computerId).desktop?.input === true;
      const free = this.screen(s.source, s.computerId, s.botId).every((x) => !x.controller || x.controller === ws);
      if (msg.take === true && can && free) this.setController(s, ws);
      else if (msg.take === false && s.controller === ws) this.setController(s, null);
      return;
    }
    if (msg.type === "tab") {
      const tab = typeof msg.tab === "string" && TAB_ID.test(msg.tab) ? msg.tab : null;
      if (tab === null || this.isTab(s.botId, tab)) this.look(ws, tab);
      return;
    }
    if (s.source !== "browser" || s.controller !== ws || typeof msg.type !== "string") return;
    if (msg.type.startsWith("tab.")) {
      this.used(s);
      const to = (action: "new" | "close" | "go", more: object = {}) =>
        this.hub.sendTo(s.computerId, { t: "view.tab", id: s.id, action, ...more });
      if (msg.type === "tab.new") to("new");
      else if (msg.type === "tab.close" && typeof msg.tab === "string" && TAB_ID.test(msg.tab)) to("close", { tab: msg.tab });
      else if (msg.type === "tab.go" && typeof msg.url === "string" && msg.url.length <= 2000) to("go", { url: msg.url });
      return;
    }
    // What a page asks with a dialog of its own is answered by whoever is in control.
    if (msg.type === "dialog" && typeof msg.accept === "boolean") {
      this.used(s);
      const text = typeof msg.text === "string" ? { text: msg.text.slice(0, 2000) } : {};
      this.hub.sendTo(s.computerId, { t: "view.dialog", id: s.id, accept: msg.accept, ...text });
    }
  }

  /**
   * Whether someone controls this bot's browser, or the desktop of its computer, right now.
   * The desktop is one for every bot of the computer: whoever took it through one bot's view
   * holds it for all of them.
   */
  controlled(botId: string, source: ViewSource): boolean {
    const held = [...this.streams.values()].filter((s) => s.source === source && s.controller !== null);
    if (held.length === 0) return false;
    if (source === "browser") return held.some((s) => s.botId === botId);
    const computerId = this.store.bot(botId)?.computer_id;
    return held.some((s) => s.computerId === computerId);
  }

  /** What the controller's typing goes into now (theirs alone to know). */
  focus(computerId: string, msg: ViewFocusMessage) {
    const s = this.streams.get(String(msg.id));
    if (!s || s.computerId !== computerId) return;
    s.field = msg.field === "password" || msg.field === "text" ? msg.field : "none";
    s.controller?.send(JSON.stringify({ type: "focus", field: s.field }));
  }

  /** The text the controller copied goes back to them, and to nobody else. */
  copied(computerId: string, msg: ViewCopiedMessage) {
    const s = this.streams.get(String(msg.id));
    if (!s || s.computerId !== computerId || typeof msg.text !== "string") return;
    s.controller?.send(JSON.stringify({ type: "copied", text: msg.text.slice(0, MAX_COPY) }));
  }

  /** The controller did something: the time without input starts again. */
  private used(s: Stream) {
    if (s.idle) clearTimeout(s.idle);
    s.idle = setTimeout(() => {
      s.controller?.send(JSON.stringify({ type: "idle" }));
      this.setController(s, null);
    }, this.times.controlIdleMs ?? CONTROL_IDLE_MS);
    s.idle.unref?.();
  }

  /** Control ends here. (What its holder held down is let go by the computer, where it is held.) */
  private release(s: Stream) {
    s.controller = null;
    if (s.idle) clearTimeout(s.idle);
    s.idle = null;
  }

  private setController(s: Stream, ws: ServerWebSocket<ViewerSocketData> | null) {
    const before = s.controller;
    this.release(s);
    s.controller = ws;
    // One person controls a screen at a time: what bots are doing on this desktop stops (a step of many
    // presses would go on otherwise); their next desktop step waits until control is given back.
    if (ws && s.source === "desktop") {
      this.hub.stopCalls(
        s.computerId,
        "desktop",
        "Stopped: your user took control of the desktop. Wait until it is given back, then look at the window again before you go on.",
      );
    }
    if (ws) {
      this.used(s);
      ws.send(JSON.stringify({ type: "focus", field: s.field }));
    }
    for (const x of this.screen(s.source, s.computerId, s.botId))
      for (const v of x.viewers) v.send(JSON.stringify({ type: "control", you: v === ws, held: ws !== null }));
    // The computer applies the mouse and keyboard that come with the video of whoever is in control, and of nobody
    // else: for a bot's browser and for a desktop alike.
    const tell = (who: ServerWebSocket<ViewerSocketData> | null, on: boolean) => {
      const video = who ? this.videoOf(who) : undefined;
      if (video) this.hub.sendTo(s.computerId, { t: "stream.control", id: video.id, on });
    };
    if (before !== ws) tell(before, false);
    tell(ws, true);
    if (s.source === "browser") {
      // The computer tells the bot what its owner changed in its browser.
      if (Boolean(ws) !== Boolean(before)) this.hub.sendTo(s.computerId, { t: "browser.control", botId: s.botId, on: ws !== null });
    }
    if (ws) this.taken?.(s.botId, s.source);
  }

  /** The computer answered `view.start`. */
  private heard(s: Stream) {
    if (s.silence) clearTimeout(s.silence);
    s.silence = null;
  }

  private forget(s: Stream) {
    this.streams.delete(s.id);
    this.heard(s);
    if (s.idle) clearTimeout(s.idle);
    s.idle = null;
  }

  private endStream(s: Stream, reason: string, again: boolean) {
    if (!this.streams.has(s.id)) return;
    if (s.controller) this.setController(s, null);
    this.forget(s);
    // The computer stops looking at that tab, as when its last viewer leaves: their sockets close after
    // this, and then the view is no longer known here to stop. (A desktop's videos end one by one, below.)
    if (s.source === "browser") this.hub.sendTo(s.computerId, { t: "view.stop", id: s.id });
    for (const v of s.viewers) {
      this.endVideo(v);
      v.send(JSON.stringify({ type: "end", reason, again }));
      v.close(1000, "view ended");
    }
  }
}

const stateOf = (s: Stream) => JSON.stringify({ type: "state", state: s.state, ...(s.dialog ? { dialog: s.dialog } : {}) });

/** What a page asks, as the computer reports it: known types and bounded text only. */
function cleanDialog(raw: unknown): PageDialog {
  const d = (raw ?? {}) as Record<string, unknown>;
  const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
  const type = DIALOGS.find((t) => t === d.type) ?? "alert";
  return {
    type,
    message: str(d.message, 2000),
    ...(type === "prompt" ? { value: str(d.value, 2000) } : {}),
    ...(d.site ? { site: str(d.site, 200) } : {}),
  };
}
