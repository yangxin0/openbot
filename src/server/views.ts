// The live screen view: a bot's owner watches its browser or desktop. The
// computer sends frames over its one socket, only while someone watches; the
// server passes them to each viewer's own WebSocket and keeps none.
//
// Nothing is ever queued: the computer keeps at most a couple of frames
// unacknowledged, and a viewer that falls behind simply misses frames.
//
// A viewer is never left waiting without a reason. The computer sends a
// frame only when the picture changes, so whoever joins a running view, or
// missed the newest frame, gets it sent again; the computer's word on why
// there is no picture (`view.state`) is passed on and told to who joins; a
// computer that says nothing ends the view; and every ending says whether
// trying again can help (`again`), which the page then does by itself.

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
  ViewFrameMessage,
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
}

/** A viewer with more than this waiting to be sent misses frames. */
const MAX_VIEWER_BUFFER = 1_000_000;
const MAX_FRAME_CHARS = 3_000_000;
/** A computer that sends neither a frame nor a word this long after `view.start` is not answering. */
const SILENCE_MS = 10_000;
/** How often viewers that missed a frame are looked at again. */
const CATCH_UP_MS = 1000;
/** Control without a key or a move goes back to the bot after this long. */
const CONTROL_IDLE_MS = 5 * 60_000;
const MAX_COPY = 100_000;
/** A computer that does not answer a view's offer this long is not answering. */
const ANSWER_MS = 20_000;
const MAX_OFFER_CHARS = 100_000;

export interface ViewTimes {
  silenceMs: number;
  catchUpMs: number;
  controlIdleMs?: number;
  answerMs?: number;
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
  /** A mouse button the controller holds down (a drag), and where: let go when control ends. */
  held: { x: number; y: number; button: "left" | "right" } | null;
  /** Runs out when the controller does nothing. */
  idle: ReturnType<typeof setTimeout> | null;
  /** What the controller's typing goes into. */
  field: FocusField;
  /** What the computer last said about the picture; told to viewers who join. */
  state: ViewState;
  /** With the state "dialog": what the page asks. */
  dialog: PageDialog | null;
  /** Viewers that missed the newest frame; it is asked for again once they keep up. */
  behind: Set<ServerWebSocket<ViewerSocketData>>;
  catchUp: ReturnType<typeof setTimeout> | null;
  /** Runs out when the computer never answers `view.start`. */
  silence: ReturnType<typeof setTimeout> | null;
  sent: number;
  dropped: number;
}

/**
 * A desktop is watched as video that goes from the computer to the viewer itself, or through
 * the relay (the canvas's "Live view as video" board). The server only passes on the viewer's
 * offer and the computer's answer, and gives each side its own name for the relay.
 */
interface Video {
  id: string;
  ws: ServerWebSocket<ViewerSocketData>;
  computerId: string;
  /** Runs out when the computer does not answer the offer. */
  waiting: ReturnType<typeof setTimeout> | null;
}

export class Views {
  private streams = new Map<string, Stream>();
  private videos = new Map<string, Video>();
  /** Forbid a viewer every direct way to the computer, so its video goes through the relay (tests). */
  relayOnly = false;
  /** Told when the owner takes a bot's browser: what the server knew about its page is old. */
  taken: ((botId: string, source: ViewSource) => void) | null = null;

  constructor(
    private store: Store,
    private hub: Hub,
    private times: ViewTimes = { silenceMs: SILENCE_MS, catchUpMs: CATCH_UP_MS },
    private relay: () => Relay | null = () => null,
  ) {
    hub.views = this;
  }

  /** A viewer connected (the HTTP layer checked that it is the bot's owner). */
  open(ws: ServerWebSocket<ViewerSocketData>) {
    const { botId, source } = ws.data;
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

  /** Puts a viewer on the stream of what they look at, starting it when nobody else looks at it. */
  private join(ws: ServerWebSocket<ViewerSocketData>, computerId: string): Stream {
    const { botId, source, tab } = ws.data;
    const started = JSON.stringify({
      type: "started",
      source,
      tab,
      ...(source === "desktop" ? { video: this.videoFor(ws, computerId) } : {}),
    });
    const held = this.screen(source, computerId, botId).some((s) => s.controller !== null && s.controller !== ws);
    const running = this.screen(source, computerId, botId).find((s) => s.tab === tab);
    if (running) {
      // Joining a view that runs: say where it stands, and ask for the picture again
      // (the computer sends one only when it changes).
      running.viewers.add(ws);
      ws.send(started);
      if (running.state !== "live") ws.send(stateOf(running));
      if (held) ws.send(JSON.stringify({ type: "control", you: false, held: true }));
      if (source !== "desktop") this.hub.sendTo(running.computerId, { t: "view.refresh", id: running.id });
      return running;
    }
    const stream: Stream = {
      id: newId("view"),
      botId,
      computerId,
      source,
      tab,
      viewers: new Set([ws]),
      controller: null,
      held: null,
      idle: null,
      field: "none",
      state: "live",
      dialog: null,
      behind: new Set(),
      catchUp: null,
      silence: null,
      sent: 0,
      dropped: 0,
    };
    this.streams.set(stream.id, stream);
    // A desktop's video is asked for by each viewer's own offer; nothing starts on the computer before.
    if (source !== "desktop") {
      stream.silence = setTimeout(() => this.endStream(stream, "The computer is not answering.", true), this.times.silenceMs);
      stream.silence.unref?.();
      this.hub.sendTo(computerId, { t: "view.start", id: stream.id, botId, source, ...(tab ? { tab } : {}), maxWidth: 1280, fps: 2 });
    }
    ws.send(started);
    if (held) ws.send(JSON.stringify({ type: "control", you: false, held: true }));
    return stream;
  }

  /** A viewer of a desktop gets a video of its own: its id, and this viewer's name for the relay. */
  private videoFor(ws: ServerWebSocket<ViewerSocketData>, computerId: string): { relay: RelaySide | null; relayOnly?: boolean } {
    this.endVideo(ws);
    const id = newId("sv");
    this.videos.set(id, { id, ws, computerId, waiting: null });
    return { relay: this.side(id), ...(this.relayOnly ? { relayOnly: true } : {}) };
  }

  /** One side's own name for the relay; the two sides of a video reach each other there and nobody else. */
  private side(id: string): RelaySide | null {
    const relay = this.relay();
    return relay ? { port: relay.port, ...relay.grant(id) } : null;
  }

  /** A viewer's offer for its desktop video goes to the computer, which answers it or says why not. */
  private offer(ws: ServerWebSocket<ViewerSocketData>, sdp: unknown) {
    const video = [...this.videos.values()].find((v) => v.ws === ws);
    if (!video || typeof sdp !== "string" || sdp.length === 0 || sdp.length > MAX_OFFER_CHARS) return;
    if (video.waiting) clearTimeout(video.waiting);
    video.waiting = setTimeout(() => this.endViewer(ws, "The computer is not answering.", true), this.times.answerMs ?? ANSWER_MS);
    video.waiting.unref?.();
    this.hub.sendTo(video.computerId, { t: "stream.offer", id: video.id, sdp, relay: this.side(video.id) });
  }

  /** The computer answered a viewer's offer: the video is on its way to that viewer. */
  streamAnswer(computerId: string, msg: StreamAnswerMessage) {
    const video = this.videos.get(String(msg.id));
    if (video?.computerId !== computerId || typeof msg.sdp !== "string" || msg.sdp.length > MAX_OFFER_CHARS) return;
    if (video.waiting) clearTimeout(video.waiting);
    video.waiting = null;
    video.ws.send(JSON.stringify({ type: "answer", sdp: msg.sdp }));
  }

  /** The computer has no video for a viewer (it could not start, or stopped): the viewer hears why. */
  streamEnded(computerId: string, msg: StreamEndedMessage) {
    const video = this.videos.get(String(msg.id));
    if (video?.computerId !== computerId) return;
    this.endViewer(video.ws, String(msg.reason ?? "The view ended.").slice(0, 300), msg.again === true);
  }

  /** A viewer's video is over: the computer ends its stream, and its names for the relay stop working. */
  private endVideo(ws: ServerWebSocket<ViewerSocketData>) {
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
    const next = this.join(ws, s.computerId);
    if (!mine) return;
    next.controller = ws;
    this.used(next);
    ws.send(JSON.stringify({ type: "control", you: true, held: true }));
    ws.send(JSON.stringify({ type: "focus", field: next.field }));
    this.hub.sendTo(next.computerId, { t: "view.refresh", id: next.id });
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
    s.behind.delete(ws);
    if (s.viewers.size > 0) return;
    // The last viewer left: the computer stops capturing. (A desktop's video ended with its viewer.)
    this.forget(s);
    if (s.source !== "desktop") this.hub.sendTo(s.computerId, { t: "view.stop", id: s.id });
  }

  close(ws: ServerWebSocket<ViewerSocketData>) {
    this.endVideo(ws);
    for (const s of [...this.streams.values()]) {
      if (!s.viewers.has(ws)) continue;
      // Leaving gives control back.
      if (s.controller === ws) this.setController(s, null);
      this.leave(s, ws);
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
    this.heard(s);
    const seq = Number(msg.seq) || 0;
    const mime = msg.mime === "image/png" ? "image/png" : "image/jpeg";
    if (typeof msg.data !== "string" || msg.data.length > MAX_FRAME_CHARS) {
      // Not passed on, but acknowledged: the computer stops sending while frames are unacknowledged.
      s.dropped++;
      this.hub.sendTo(computerId, { t: "view.ack", id: s.id, seq });
      return;
    }
    const out = JSON.stringify({
      type: "frame",
      seq,
      mime,
      width: Number(msg.width) || 0,
      height: Number(msg.height) || 0,
      data: msg.data,
    });
    for (const v of s.viewers) {
      if (v.getBufferedAmount() > MAX_VIEWER_BUFFER) {
        s.dropped++;
        s.behind.add(v);
        continue;
      }
      v.send(out);
      s.behind.delete(v);
      s.sent++;
    }
    if (s.behind.size > 0 && !s.catchUp) this.later(s);
    this.hub.sendTo(computerId, { t: "view.ack", id: s.id, seq });
  }

  /** The computer says why a view has a picture or not (the browser is not open, the page is stuck). */
  state(computerId: string, msg: ViewStateMessage) {
    const s = this.streams.get(String(msg.id));
    if (!s || s.computerId !== computerId || !STATES.includes(msg.state)) return;
    this.heard(s);
    s.state = msg.state;
    s.dialog = msg.state === "dialog" ? cleanDialog(msg.dialog) : null;
    for (const v of s.viewers) v.send(stateOf(s));
  }

  /** The computer ended a stream for good (it may not show the screen, capture keeps failing). */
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
   * A message from a viewer: take or give back control, or input while in
   * control (clicks, scrolling, typing, keys in the frame's coordinates).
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
    // In control of a desktop, mouse and keyboard go with the video, not through here: the viewer
    // says that they are still in use, so the five quiet minutes count from the last of them.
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
    if (s.source === "browser" && s.controller === ws && typeof msg.type === "string" && msg.type.startsWith("tab.")) {
      this.used(s);
      const to = (action: "new" | "close" | "go", more: object = {}) =>
        this.hub.sendTo(s.computerId, { t: "view.tab", id: s.id, action, ...more });
      if (msg.type === "tab.new") to("new");
      else if (msg.type === "tab.close" && typeof msg.tab === "string" && TAB_ID.test(msg.tab)) to("close", { tab: msg.tab });
      else if (msg.type === "tab.go" && typeof msg.url === "string" && msg.url.length <= 2000) to("go", { url: msg.url });
      return;
    }
    if (msg.type !== "input" || s.controller !== ws || s.source === "desktop") return;
    const input = cleanInput(msg.input);
    if (!input) return;
    this.used(s);
    if (input.kind === "down") s.held = { x: input.x, y: input.y, button: input.button ?? "left" };
    else if (input.kind === "up") s.held = null;
    else if (input.kind === "move" && s.held) s.held = { ...s.held, x: input.x, y: input.y };
    this.hub.sendTo(s.computerId, { t: "view.input", id: s.id, input });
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

  /**
   * Whoever had control may have left in the middle of a drag: the button is let go, or the
   * bot would go on with a mouse that is still pressed.
   */
  private release(s: Stream) {
    if (s.held && s.source !== "desktop") this.hub.sendTo(s.computerId, { t: "view.input", id: s.id, input: { kind: "up", ...s.held } });
    s.held = null;
    s.controller = null;
    if (s.idle) clearTimeout(s.idle);
    s.idle = null;
  }

  private setController(s: Stream, ws: ServerWebSocket<ViewerSocketData> | null) {
    const before = s.controller;
    this.release(s);
    s.controller = ws;
    if (ws) {
      this.used(s);
      ws.send(JSON.stringify({ type: "focus", field: s.field }));
      // The computer looks at what the keyboard goes to while someone acts, and when asked.
      if (s.source !== "desktop") this.hub.sendTo(s.computerId, { t: "view.refresh", id: s.id });
    }
    for (const x of this.screen(s.source, s.computerId, s.botId))
      for (const v of x.viewers) v.send(JSON.stringify({ type: "control", you: v === ws, held: ws !== null }));
    // The computer tells the bot what its owner changed in its browser.
    if (s.source === "browser" && Boolean(ws) !== Boolean(before))
      this.hub.sendTo(s.computerId, { t: "browser.control", botId: s.botId, on: ws !== null });
    if (ws) this.taken?.(s.botId, s.source);
  }

  /** How many frames went out and how many viewers missed (tests and logs). */
  stats(botId: string): { sent: number; dropped: number } | null {
    const s = [...this.streams.values()].find((x) => x.botId === botId);
    return s ? { sent: s.sent, dropped: s.dropped } : null;
  }

  /** The computer answered `view.start`. */
  private heard(s: Stream) {
    if (s.silence) clearTimeout(s.silence);
    s.silence = null;
  }

  /**
   * A viewer that missed a frame may have missed the last one for a long time (a page
   * that sits still sends no more): once it keeps up again, the picture is asked for again.
   */
  private catchUp(s: Stream) {
    s.catchUp = null;
    if (!this.streams.has(s.id)) return;
    let ready = false;
    for (const v of s.behind) {
      if (v.getBufferedAmount() > MAX_VIEWER_BUFFER) continue;
      s.behind.delete(v);
      ready = true;
    }
    if (ready) this.hub.sendTo(s.computerId, { t: "view.refresh", id: s.id });
    if (s.behind.size > 0) this.later(s);
  }

  private later(s: Stream) {
    s.catchUp = setTimeout(() => this.catchUp(s), this.times.catchUpMs);
    s.catchUp.unref?.();
  }

  private forget(s: Stream) {
    this.streams.delete(s.id);
    this.heard(s);
    if (s.catchUp) clearTimeout(s.catchUp);
    s.catchUp = null;
    if (s.idle) clearTimeout(s.idle);
    s.idle = null;
  }

  private endStream(s: Stream, reason: string, again: boolean) {
    if (!this.streams.has(s.id)) return;
    if (s.controller) this.setController(s, null);
    this.forget(s);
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

type ViewInput = import("../shared/protocol.ts").ViewInputMessage["input"];
const MODS = ["Control", "Meta", "Alt", "Shift"];
const KEY = /^(?:(?:Control|Meta|Alt|Shift)\+){0,4}(?:[A-Za-z][A-Za-z0-9]{1,20}|[\x21-\x7e])$/;

/** Checks a viewer's input before it reaches the computer. */
export function cleanInput(raw: any): ViewInput | null {
  const n = (v: unknown, max = 20_000) => (typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= max ? v : null);
  if (!raw || typeof raw !== "object") return null;
  switch (raw.kind) {
    case "click":
    case "down":
    case "up":
    case "move": {
      const x = n(raw.x);
      const y = n(raw.y);
      if (x === null || y === null || x < 0 || y < 0) return null;
      if (raw.kind === "move") return { kind: "move", x, y };
      const button = raw.button === "right" ? "right" : "left";
      // The second press of a double click (or the third of a triple) says so.
      const count = raw.count === 2 || raw.count === 3 ? { count: raw.count as number } : {};
      if (raw.kind !== "down") return { kind: raw.kind, x, y, button, ...count };
      const mods = Array.isArray(raw.mods) ? MODS.filter((m) => raw.mods.includes(m)) : [];
      return { kind: "down", x, y, button, ...count, ...(mods.length ? { mods } : {}) };
    }
    case "scroll": {
      const [x, y, dx, dy] = [n(raw.x), n(raw.y), n(raw.dx, 5000), n(raw.dy, 5000)];
      if (x === null || y === null || x < 0 || y < 0 || dx === null || dy === null) return null;
      return { kind: "scroll", x, y, dx, dy };
    }
    case "dialog":
      if (typeof raw.accept !== "boolean") return null;
      return { kind: "dialog", accept: raw.accept, ...(typeof raw.text === "string" ? { text: raw.text.slice(0, 2000) } : {}) };
    case "type":
      return typeof raw.text === "string" && raw.text.length > 0 && raw.text.length <= 2000 ? { kind: "type", text: raw.text } : null;
    case "key":
      // Modifiers, then one key: a named one (Enter, ArrowUp, F5) or one printable character,
      // so shortcuts with punctuation (Control+/, Meta+=) pass too.
      return typeof raw.key === "string" && KEY.test(raw.key) ? { kind: "key", key: raw.key } : null;
    default:
      return null;
  }
}
