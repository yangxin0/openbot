// Live view on the computer: a bot's browser, for its owner (the canvas's "Watching a bot
// work" and "Live view as video" boards).
//
// A view is of one tab of one bot's browser, or of wherever the bot is. While it is open the
// computer says what there is to see (`view.state`) and gets the tab's pictures from Chrome's
// screencast. The pictures never leave as pictures: they go into the video of whoever watches
// (browser-video.ts), which goes straight to the owner's device or through the relay. What
// the owner's mouse and keyboard say comes back on the same connection and is applied here,
// only while the server says that viewer is in control.
//
// A view must never just wait. Chrome sends a screencast picture only when the page
// repaints, so a view runs a loop that ends every case in a picture or a reason: it waits
// for the bot's browser to open, follows its tabs, takes a screenshot when no picture comes,
// shows the newest picture again while the page sits still, and asks the page a question
// every two seconds to tell a page that is stuck from one that is still.

import type { CDPSession, Page } from "playwright-core";
import type {
  ComputerToServer,
  FocusField,
  PageDialog,
  StreamOfferMessage,
  ViewDialogMessage,
  ViewStartMessage,
  ViewState,
  ViewTabMessage,
} from "../shared/protocol.ts";
import type { RelayIce } from "../shared/relay-ice.ts";
import { sizedInput, type ViewInput } from "../shared/view-input.ts";
import { type BrowserManager, VIEWPORT } from "./browser.ts";
import { BrowserVideo } from "./browser-video.ts";
import { focusedField, selectedText } from "./focus.ts";

/** The owner used the screen in the last few seconds: what their typing goes into is looked at. */
const ACTING_MS = 4000;
/** How good the pictures are that become video. Text stays sharp; the video is as good as its pictures at most. */
const QUALITY = 80;
/** A page that sits still: its newest picture goes into the video again this often. */
const AGAIN_MS = 1000;
/** How often a browser view looks at the bot's browser. */
const TICK_MS = 500;
/** How often the page is asked whether it still answers, and how long it may take. */
const ASK_EVERY_MS = 2000;
const ANSWER_MS = 2500;
/** No screencast picture this long after attaching: take a screenshot instead. */
const FIRST_FRAME_MS = 1500;
/** Take over: how long one click or key may take, and how many may wait. */
const INPUT_MS = 5000;
const MAX_QUEUED_INPUTS = 30;

interface Stream {
  msg: ViewStartMessage;
  /** The newest picture of the tab (a JPEG, base64), for the video of whoever joins; and how many there were. */
  last: string | null;
  n: number;
  /** When a picture last went into the video. */
  shownAt: number;
  /** What was last said about the picture (null: nothing yet), and what the page asks. */
  state: ViewState | null;
  dialog: PageDialog | null;
  /** The owner's input, applied one after another. */
  inputs: Promise<void>;
  queued: number;
  /**
   * The newest input that still waits for its turn, when more of its kind can be folded
   * into it: scrolling is added up, of pointer moves only the last place matters.
   */
  tail: Extract<ViewInput, { kind: "scroll" | "move" }> | null;
  /** When the owner last did something, and the keys they hold with a press. */
  actedAt: number;
  mods: string[];
  /** The button they hold down, and where: let go when control ends. */
  down: { x: number; y: number; button: "left" | "right" } | null;
  /** What their typing goes into, as last told. */
  field: FocusField;
  /** Look at it once, though nobody acts (someone just took control). */
  look: boolean;
  stop(): void;
}

/** Someone who watches: which view their video shows, and whether their mouse and keyboard count. */
interface Viewer {
  botId: string;
  view: string;
  control: boolean;
}

/** No answer in time. */
class Late extends Error {}

/** Fails when the work takes longer than `ms` (a page that is stuck never answers). */
function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Late(`no answer within ${ms} ms`)), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

const text = (err: unknown) => (err instanceof Error ? err.message.split("\n")[0] : String(err));

/** What makes the video of a bot's browser (browser-video.ts). */
export type VideoMaker = Pick<BrowserVideo, "offer" | "point" | "frame" | "again" | "forget" | "end" | "stopAll">;

export class ViewManager {
  private streams = new Map<string, Stream>();
  private viewers = new Map<string, Viewer>();
  /** The video of each bot's browser, made in that browser. */
  private video: VideoMaker;

  constructor(
    private send: (msg: ComputerToServer) => void,
    private browser: () => BrowserManager | undefined,
    private log: (line: string) => void = () => {},
    /** Tests put a stand-in here: `said` is what a viewer's connection says, `lost` that its video ended. */
    video: (said: (id: string, text: string) => void, lost: (id: string) => void) => VideoMaker = (said, lost) =>
      new BrowserVideo(browser, said, lost, log),
  ) {
    this.video = video(
      (id, said) => this.said(id, said),
      (id) => this.lost(id),
    );
  }

  start(msg: ViewStartMessage) {
    this.stop(msg.id);
    const st: Stream = {
      msg,
      last: null,
      n: 0,
      shownAt: 0,
      state: null,
      dialog: null,
      inputs: Promise.resolve(),
      queued: 0,
      tail: null,
      actedAt: 0,
      mods: [],
      down: null,
      field: "none",
      look: false,
      stop: () => {},
    };
    this.streams.set(msg.id, st);
    try {
      this.browserStream(st);
    } catch (err) {
      // In words for people; the fault's own are for the log.
      this.log(`live view: ${text(err)}`);
      this.end(st, "The view could not start.");
    }
  }

  stop(id: string) {
    const st = this.streams.get(id);
    if (!st) return;
    this.streams.delete(id);
    st.stop();
    this.video.forget(st.msg.botId, id, Number.MAX_SAFE_INTEGER);
    this.letGo(st);
  }

  /**
   * Whoever was in control may have had a button or keys down; the bot must not go on with
   * them held. Done here, where they are held: a release sent from elsewhere can come too late.
   */
  private letGo(st: Stream) {
    void st.inputs.then(() => {
      if (st.down) return within(this.apply(st, { kind: "up", ...st.down }), INPUT_MS).catch(() => {});
    });
  }

  // ---------- the video of whoever watches ----------

  /**
   * A viewer asks for the video of a view. While the bot's browser is not open there is
   * nothing to make it with and nothing to answer: the view says so (`view.state`), and the
   * server asks again once it is open.
   */
  async offer(msg: StreamOfferMessage, ice: RelayIce[]) {
    const id = String(msg.id);
    const st = this.streams.get(String(msg.view));
    const failed = (reason: string) => this.send({ t: "stream.ended", id, reason: reason.slice(0, 300), again: true });
    if (!st) return failed("The view is over.");
    if (typeof msg.sdp !== "string" || msg.sdp.length > 100_000)
      return failed("The view asked in a way this computer does not understand.");
    const botId = st.msg.botId;
    if (!this.browser()?.isOpen(botId)) return;
    this.endVideo(id);
    const viewer: Viewer = { botId, view: st.msg.id, control: false };
    this.viewers.set(id, viewer);
    try {
      const sdp = await this.video.offer(botId, id, viewer.view, msg.sdp, ice);
      // Left, or asked again, while the answer was made.
      if (this.viewers.get(id) !== viewer) return;
      this.send({ t: "stream.answer", id, sdp });
      const now = this.streams.get(viewer.view);
      if (now) void this.show(now);
    } catch (err) {
      if (this.viewers.get(id) !== viewer) return;
      this.viewers.delete(id);
      // A browser that closed meanwhile is no failure: the view says that it is not open.
      if (!this.browser()?.isOpen(botId)) return;
      this.log(`browser video: ${text(err)}`);
      failed("The picture could not start.");
    }
  }

  /** The viewer looks at another view of the same browser: their video shows it, and control goes along. */
  point(id: string, view: string) {
    const viewer = this.viewers.get(id);
    const to = this.streams.get(view);
    if (!viewer || !to || to.msg.botId !== viewer.botId || viewer.view === view) return;
    const from = this.streams.get(viewer.view);
    if (viewer.control && from) this.letGo(from);
    viewer.view = view;
    this.video.point(id, view);
    if (viewer.control) to.look = true;
    void this.show(to);
  }

  /** The server says whose mouse and keyboard count. */
  control(id: string, on: boolean) {
    const viewer = this.viewers.get(id);
    if (!viewer || viewer.control === on) return;
    viewer.control = on;
    const st = this.streams.get(viewer.view);
    if (!st) return;
    if (on) st.look = true;
    else this.letGo(st);
  }

  /** The viewer left. */
  endVideo(id: string) {
    const viewer = this.viewers.get(id);
    if (!viewer) return;
    this.viewers.delete(id);
    const st = this.streams.get(viewer.view);
    if (viewer.control && st) this.letGo(st);
    this.video.end(id);
  }

  /** What arrived on a viewer's connection: applied only for whoever is in control, and only if it is input. */
  private said(id: string, said: string) {
    const viewer = this.viewers.get(id);
    if (!viewer?.control) return;
    const st = this.streams.get(viewer.view);
    if (!st) return;
    const page = this.browser()?.pageOf(st.msg.botId, st.msg.tab);
    const input = sizedInput(said, page?.viewportSize() ?? VIEWPORT);
    if (input) void this.input(st.msg.id, input);
  }

  /**
   * A viewer's video ended on this computer (its connection broke, or the bot's browser went
   * with the page that made it): the server hears it, and the viewer asks again.
   */
  private lost(id: string) {
    const viewer = this.viewers.get(id);
    if (!viewer) return;
    this.viewers.delete(id);
    const st = this.streams.get(viewer.view);
    if (viewer.control && st) this.letGo(st);
    this.send({ t: "stream.ended", id, reason: "", again: true });
  }

  /** Whoever watches this view gets its newest picture (a viewer joined; the page sits still). */
  private async show(st: Stream) {
    st.shownAt = Date.now();
    const { botId, id } = st.msg;
    if ((await this.video.again(botId, id)) || !st.last || !this.streams.has(id)) return;
    await this.video.frame(botId, id, ++st.n, st.last);
  }

  /** A new picture of the tab: kept for whoever joins, and into the video of whoever watches. */
  private picture(st: Stream, data: string): Promise<void> {
    st.last = data;
    st.shownAt = Date.now();
    return this.video.frame(st.msg.botId, st.msg.id, ++st.n, data);
  }

  /** The owner, in control, opens or closes a tab, or sends the one they look at somewhere. */
  async tab(msg: ViewTabMessage) {
    const st = this.streams.get(msg.id);
    if (!st) return;
    st.actedAt = Date.now();
    const tab = msg.action === "close" ? msg.tab : st.msg.tab;
    await this.browser()
      ?.ownerTab(st.msg.botId, msg.action, { tab, url: msg.url })
      .catch((err) => this.log(`live view tab: ${text(err)}`));
  }

  /** The owner, in control, answers what the page asks. Not in turn: what they did before may be waiting for this very answer. */
  dialog(msg: ViewDialogMessage) {
    const st = this.streams.get(msg.id);
    if (!st) return;
    st.actedAt = Date.now();
    const answer = typeof msg.text === "string" ? msg.text.slice(0, 2000) : undefined;
    // An answer to nothing is dropped where the dialogs are known.
    void this.browser()
      ?.answerDialog(st.msg.botId, msg.accept === true, answer, st.msg.tab)
      .catch((err) => this.log(`live view dialog: ${text(err)}`));
  }

  stopAll() {
    for (const id of [...this.streams.keys()]) this.stop(id);
    this.viewers.clear();
    this.video.stopAll();
  }

  /**
   * The owner took over: their input goes to the bot's tab, one
   * after another (a click, then typing, must land in that order). Nothing is
   * sent to a page that is stuck, and input far ahead of a slow page is dropped.
   * Scrolling and pointer moves that wait are folded together (a trackpad or a drag sends
   * dozens a second, which must not push clicks and keys out of the queue), but only while
   * nothing else was queued after them: a move after a release is not a move before it.
   */
  input(id: string, input: ViewInput): Promise<void> {
    const st = this.streams.get(id);
    if (!st || (st.state !== null && st.state !== "live")) return Promise.resolve();
    st.actedAt = Date.now();
    const tail = st.tail;
    if (tail && tail.kind === input.kind) {
      if (tail.kind === "scroll" && input.kind === "scroll") {
        tail.dx += input.dx;
        tail.dy += input.dy;
      }
      tail.x = input.x;
      tail.y = input.y;
      return st.inputs;
    }
    // A release is never dropped: a button must not stay down.
    if (st.queued >= MAX_QUEUED_INPUTS && input.kind !== "up") return Promise.resolve();
    const next = input.kind === "scroll" || input.kind === "move" ? { ...input } : input;
    st.tail = next.kind === "scroll" || next.kind === "move" ? next : null;
    st.queued++;
    st.inputs = st.inputs
      .then(() => {
        // Its turn: what comes from now on waits as a new one.
        if (st.tail === next) st.tail = null;
        return this.streams.has(id) ? within(this.apply(st, next), INPUT_MS) : undefined;
      })
      .catch((err) => this.log(`live view input: ${text(err)}`))
      .finally(() => {
        st.queued--;
      });
    return st.inputs;
  }

  private async apply(st: Stream, input: ViewInput) {
    if (input.kind === "down") st.down = { x: input.x, y: input.y, button: input.button ?? "left" };
    else if (input.kind === "up") st.down = null;
    else if (input.kind === "move" && st.down) st.down = { ...st.down, x: input.x, y: input.y };
    const page = this.browser()?.pageOf(st.msg.botId, st.msg.tab);
    if (!page) return;
    if (input.kind === "click") {
      await page.mouse.click(input.x, input.y, { button: input.button ?? "left", clickCount: input.count ?? 1 });
    } else if (input.kind === "move") await page.mouse.move(input.x, input.y);
    else if (input.kind === "down") {
      // A press where the pointer is, with the keys held (Shift to extend a selection, say).
      await page.mouse.move(input.x, input.y);
      for (const key of input.mods ?? []) await page.keyboard.down(key);
      st.mods = [...(input.mods ?? [])];
      await page.mouse.down({ button: input.button ?? "left", clickCount: input.count ?? 1 });
    } else if (input.kind === "up") {
      await page.mouse.move(input.x, input.y);
      await page.mouse.up({ button: input.button ?? "left", clickCount: input.count ?? 1 });
      for (const key of st.mods.splice(0)) await page.keyboard.up(key);
    } else if (input.kind === "scroll") {
      await page.mouse.move(input.x, input.y);
      await page.mouse.wheel(input.dx, input.dy);
    } else if (input.kind === "type") await page.keyboard.type(input.text);
    else if (input.kind === "key") {
      // What they copy (or cut) belongs on their own device, as it would on their own screen.
      if (/^(Control|Meta)\+[cCxX]$/.test(input.key)) {
        const copied = await selectedText(page).catch(() => "");
        if (copied) this.send({ t: "view.copied", id: st.msg.id, text: copied });
      }
      await page.keyboard.press(input.key);
    }
  }

  // ---------- sources ----------

  private browserStream(st: Stream) {
    const bm = this.browser();
    if (!bm) return this.end(st, "This computer has no browser.");
    /** The tab the screencast is attached to, and its DevTools session. */
    let page: Page | null = null;
    let cdp: CDPSession | null = null;
    let attachedAt = 0;
    /** Pictures of this tab since attaching. */
    let frames = 0;
    /** When the page was last asked whether it answers; `open`: no answer yet. */
    let asked = 0;
    let open = false;
    let busy = false;
    let lastError = "";

    const detach = () => {
      const old = cdp;
      cdp = null;
      page = null;
      open = false;
      // Not awaited: a page that is stuck may never answer.
      void old?.send("Page.stopScreencast").catch(() => {});
      void old?.detach().catch(() => {});
    };

    const attach = async (p: Page) => {
      detach();
      // The picture of the tab before is not a picture of this one.
      this.forget(st);
      const session = await within(p.context().newCDPSession(p), ANSWER_MS);
      if (!this.streams.has(st.msg.id)) return void session.detach().catch(() => {});
      cdp = session;
      page = p;
      attachedAt = Date.now();
      frames = 0;
      asked = 0;
      session.on(
        "Page.screencastFrame",
        (f: { data: string; sessionId: number; metadata: { deviceWidth: number; deviceHeight: number } }) => {
          // Chrome sends the next picture once this one is acknowledged: that is done when the
          // video has taken it, so a computer that makes video slowly gets fewer pictures and
          // none pile up.
          const ack = () => void session.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
          // Pictures from the middle of a navigation can come without a size; skip them.
          if (cdp !== session || !(f.metadata.deviceWidth > 0 && f.metadata.deviceHeight > 0)) return ack();
          frames++;
          void this.picture(st, f.data).then(ack, ack);
        },
      );
      try {
        await within(
          // The page as it is, every picture of it: the video has the page's own size.
          session.send("Page.startScreencast", { format: "jpeg", quality: QUALITY, everyNthFrame: 1 }),
          ANSWER_MS,
        );
      } catch (err) {
        // Not attached after all: the next look tries again from the start.
        if (cdp === session) detach();
        throw err;
      }
    };

    /** A question only a page that still runs can answer. */
    const ask = (session: CDPSession) => {
      asked = Date.now();
      open = true;
      const answered = () => {
        if (cdp === session) open = false;
      };
      // An error is an answer too (the page is navigating, say): only silence means stuck.
      session.send("Runtime.evaluate", { expression: "1" }).then(answered, answered);
    };

    /** The screencast sent nothing (it only sends when the page repaints): a screenshot. */
    const snapshot = async (session: CDPSession) => {
      const shot = await within(session.send("Page.captureScreenshot", { format: "jpeg", quality: QUALITY }), ANSWER_MS);
      if (cdp !== session) return;
      frames++;
      await this.picture(st, shot.data);
    };

    const tick = async () => {
      if (busy || !this.streams.has(st.msg.id)) return;
      busy = true;
      try {
        // Also keeps the bot's browser from closing as idle while someone watches.
        const now = bm.pageOf(st.msg.botId, st.msg.tab);
        if (!now) {
          // Not open yet, or closed: the view waits for it. (Of a tab that closed the server
          // hears too, and moves whoever looked at it back to the bot's.)
          detach();
          this.forget(st);
          return this.say(st, "no-browser");
        }
        // The page asks something and stands still: no picture, no answer, until it is answered.
        const dialog = bm.dialogOf(st.msg.botId, st.msg.tab);
        if (dialog) {
          if (open) asked = Date.now(); // a question asked before is answered only after it
          this.still(st);
          return this.say(st, "dialog", dialog);
        }
        // Without a tab of its own the view follows the bot to whatever tab it switches to.
        if (now !== page) {
          try {
            await attach(now);
          } catch (err) {
            // A tab that cannot even be attached to in time does not answer.
            if (err instanceof Late) this.say(st, "not-responding");
            throw err;
          }
        }
        const session = cdp;
        if (!session) return;
        if (!open && Date.now() - asked >= ASK_EVERY_MS) ask(session);
        if (open && Date.now() - asked > ANSWER_MS) return this.say(st, "not-responding");
        // A page that was stuck is live again only once it has answered.
        if (st.state === "not-responding" && open) return;
        this.say(st, "live");
        if (this.acting(st) || st.look) {
          st.look = false;
          const field = await within(focusedField(now), ANSWER_MS).catch(() => st.field);
          if (field !== st.field && this.streams.has(st.msg.id)) {
            st.field = field;
            this.send({ t: "view.focus", id: st.msg.id, field });
          }
        }
        if (frames === 0 && Date.now() - attachedAt > FIRST_FRAME_MS) {
          attachedAt = Date.now(); // if this fails too, try again after the same wait
          await snapshot(session);
        }
        this.still(st);
        lastError = "";
      } catch (err) {
        // Tried again at the next tick; the same trouble is logged once.
        const line = text(err);
        if (line !== lastError) this.log(`live view: ${line}`);
        lastError = line;
      } finally {
        busy = false;
      }
    };

    const timer = setInterval(() => void tick(), TICK_MS);
    void tick();
    st.stop = () => {
      clearInterval(timer);
      detach();
    };
  }

  /** The owner is using the screen right now. */
  private acting(st: Stream): boolean {
    return Date.now() - st.actedAt < ACTING_MS;
  }

  /**
   * A page that sits still sends no picture. Its newest one goes into the video again now and
   * then: a viewer whose video lost something on the way can only be mended with a picture.
   */
  private still(st: Stream) {
    if (st.last && Date.now() - st.shownAt >= AGAIN_MS) void this.show(st);
  }

  /** The view shows another tab from now on, or none: what was kept of the one before goes. */
  private forget(st: Stream) {
    if (st.last === null) return;
    st.last = null;
    this.video.forget(st.msg.botId, st.msg.id, ++st.n);
  }

  /** Tells the server what the view shows now, when that changes. */
  private say(st: Stream, state: ViewState, dialog: PageDialog | null = null) {
    if ((st.state === state && st.dialog === dialog) || !this.streams.has(st.msg.id)) return;
    st.state = state;
    st.dialog = dialog;
    this.send({ t: "view.state", id: st.msg.id, state, ...(dialog ? { dialog } : {}) });
  }

  private end(st: Stream, reason: string) {
    if (!this.streams.has(st.msg.id)) return;
    this.stop(st.msg.id);
    this.send({ t: "view.end", id: st.msg.id, reason });
  }
}
