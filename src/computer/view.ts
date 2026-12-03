// Live view on the computer: frames of a bot's browser (Chrome's screencast)
// or of the desktop (captures), sent over the one socket only while the
// server asks. At most two frames are unacknowledged and no more than `fps`
// go out a second; a frame that must wait is replaced by newer ones, so the
// view never lags behind and nothing piles up.
//
// A view must never just wait. Chrome sends a screencast frame only when the
// page repaints, so a browser view runs a loop that ends every case in a
// picture or a reason: it waits for the bot's browser to open, follows its
// tabs, takes a screenshot when no frame comes, and asks the page a question
// every two seconds to tell a page that is stuck from one that is still.

import type { CDPSession, Page } from "playwright-core";
import type {
  ComputerToServer,
  FocusField,
  PageDialog,
  ViewInputMessage,
  ViewStartMessage,
  ViewState,
  ViewTabMessage,
} from "../shared/protocol.ts";
import { type BrowserManager, VIEWPORT } from "./browser.ts";
import type { Desktop } from "./desktop.ts";
import { focusedField, selectedText } from "./focus.ts";

const MAX_IN_FLIGHT = 2;
const MAX_FPS = 4;
const MAX_DESKTOP_FPS = 2;
/**
 * While the owner uses the screen (input in the last few seconds) it has to feel like one:
 * more pictures a second, and more of them on their way at once.
 */
const ACTING_MS = 4000;
const ACTING_FPS = 12;
const ACTING_IN_FLIGHT = 4;
const ACTING_DESKTOP_MS = 160;
/** Acknowledgements can get lost; frames older than this count as delivered. */
const ACK_WAIT_MS = 5000;
/** How often a browser view looks at the bot's browser. */
const TICK_MS = 500;
/** How often the page is asked whether it still answers, and how long it may take. */
const ASK_EVERY_MS = 2000;
const ANSWER_MS = 2500;
/** No screencast frame this long after attaching: take a screenshot instead. */
const FIRST_FRAME_MS = 1500;
/** Desktop captures that may fail in a row before the view ends. */
const MAX_FAILED_CAPTURES = 3;
/** Take over: how long one click or key may take, and how many may wait. */
const INPUT_MS = 5000;
const MAX_QUEUED_INPUTS = 30;

interface Frame {
  mime: "image/jpeg";
  data: string;
  width: number;
  height: number;
}

interface Stream {
  msg: ViewStartMessage;
  seq: number;
  acked: number;
  lastSent: number;
  /** The newest frame that had to wait. */
  waiting: Frame | null;
  timer: ReturnType<typeof setTimeout> | null;
  /** The newest picture, sent again when a viewer joins or missed it. */
  last: Frame | null;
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
  /** The button they hold down, and where: let go when the view ends. */
  down: { x: number; y: number; button: "left" | "right" } | null;
  /** What their typing goes into, as last told. */
  field: FocusField;
  /** Look at it once, though nobody acts (someone just took control). */
  look: boolean;
  stop(): void;
}

type ViewInput = ViewInputMessage["input"];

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

export class ViewManager {
  private streams = new Map<string, Stream>();

  constructor(
    private send: (msg: ComputerToServer) => void,
    private browser: () => BrowserManager | undefined,
    private desktop: () => Desktop | undefined,
    private log: (line: string) => void = () => {},
  ) {}

  start(msg: ViewStartMessage) {
    this.stop(msg.id);
    const st: Stream = {
      msg,
      seq: 0,
      acked: 0,
      lastSent: 0,
      waiting: null,
      timer: null,
      last: null,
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
      if (msg.source === "desktop") this.desktopStream(st);
      else this.browserStream(st);
    } catch (err) {
      this.end(st, `The view could not start: ${text(err)}`);
    }
  }

  stop(id: string) {
    const st = this.streams.get(id);
    if (!st) return;
    this.streams.delete(id);
    if (st.timer) clearTimeout(st.timer);
    st.stop();
    // Whoever left may have had a button or keys down; the bot must not go on with them held.
    void st.inputs.then(() => {
      if (st.down) return within(this.apply(st, { kind: "up", ...st.down }), INPUT_MS).catch(() => {});
    });
  }

  ack(id: string, seq: number) {
    const st = this.streams.get(id);
    if (!st) return;
    st.acked = Math.max(st.acked, seq);
    this.flush(st);
  }

  /** A viewer joined or missed the newest picture: send it again. */
  refresh(id: string) {
    const st = this.streams.get(id);
    if (st) st.look = true;
    if (st?.last) this.offer(st, st.last);
  }

  /** The owner, in control, opens or closes a tab, or sends the one they look at somewhere. */
  async tab(msg: ViewTabMessage) {
    const st = this.streams.get(msg.id);
    if (st?.msg.source !== "browser") return;
    st.actedAt = Date.now();
    const tab = msg.action === "close" ? msg.tab : st.msg.tab;
    await this.browser()
      ?.ownerTab(st.msg.botId, msg.action, { tab, url: msg.url })
      .catch((err) => this.log(`live view tab: ${text(err)}`));
  }

  stopAll() {
    for (const id of [...this.streams.keys()]) this.stop(id);
  }

  /**
   * The owner took over: their input goes to the bot's tab or the desktop, one
   * after another (a click, then typing, must land in that order). Nothing is
   * sent to a page that is stuck, and input far ahead of a slow page is dropped.
   * Scrolling and pointer moves that wait are folded together (a trackpad or a drag sends
   * dozens a second, which must not push clicks and keys out of the queue), but only while
   * nothing else was queued after them: a move after a release is not a move before it.
   */
  input(id: string, input: ViewInput): Promise<void> {
    const st = this.streams.get(id);
    if (st && input.kind === "dialog") {
      // Not in turn: what the owner did before may be waiting for this very answer.
      if (st.state !== "dialog") return Promise.resolve();
      st.actedAt = Date.now();
      const answer = this.browser()?.answerDialog(st.msg.botId, input.accept, input.text, st.msg.tab) ?? Promise.resolve();
      return answer.catch((err) => this.log(`live view input: ${text(err)}`));
    }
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
    if (st.msg.source === "desktop") return void (await this.desktop()?.control(input));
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
      st.last = null;
      st.waiting = null;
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
          void session.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
          // Frames from the middle of a navigation can come without a size; skip them.
          if (cdp !== session || !(f.metadata.deviceWidth > 0 && f.metadata.deviceHeight > 0)) return;
          frames++;
          // Width and height are the page's viewport: the coordinates input uses.
          this.offer(st, {
            mime: "image/jpeg",
            data: f.data,
            width: Math.round(f.metadata.deviceWidth),
            height: Math.round(f.metadata.deviceHeight),
          });
        },
      );
      try {
        await within(
          session.send("Page.startScreencast", {
            format: "jpeg",
            quality: 60,
            maxWidth: st.msg.maxWidth,
            maxHeight: st.msg.maxWidth,
            everyNthFrame: 1,
          }),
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
    const snapshot = async (session: CDPSession, p: Page) => {
      const shot = await within(session.send("Page.captureScreenshot", { format: "jpeg", quality: 60 }), ANSWER_MS);
      if (cdp !== session) return;
      const size = p.viewportSize() ?? VIEWPORT;
      frames++;
      this.offer(st, { mime: "image/jpeg", data: shot.data, width: size.width, height: size.height });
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
          st.last = null;
          st.waiting = null;
          return this.say(st, "no-browser");
        }
        // The page asks something and stands still: no picture, no answer, until it is answered.
        const dialog = bm.dialogOf(st.msg.botId, st.msg.tab);
        if (dialog) {
          if (open) asked = Date.now(); // a question asked before is answered only after it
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
          await snapshot(session, now);
        }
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

  private desktopStream(st: Stream) {
    const d = this.desktop();
    if (!d?.canView) return this.end(st, "This computer does not let OpenBot see its screen.");
    let failed = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const every = 1000 / Math.min(MAX_DESKTOP_FPS, Math.max(0.2, st.msg.fps));
    // One capture after another, sooner while the owner uses the screen.
    const tick = async () => {
      timer = null;
      if (!this.streams.has(st.msg.id)) return;
      if (!this.full(st)) {
        try {
          this.offer(st, await d.frame(st.msg.maxWidth));
          failed = 0;
        } catch (err) {
          // One failed capture (the screen was locking, say) is not the end.
          if (++failed >= MAX_FAILED_CAPTURES) return this.end(st, `Could not capture the screen: ${text(err)}`);
        }
      }
      if (this.streams.has(st.msg.id)) timer = setTimeout(tick, this.acting(st) ? Math.min(every, ACTING_DESKTOP_MS) : every);
    };
    void tick();
    st.stop = () => {
      if (timer) clearTimeout(timer);
    };
  }

  // ---------- pacing ----------

  /** A new frame: sent now if allowed, otherwise kept (replacing any older waiting one). */
  private offer(st: Stream, frame: Frame) {
    st.last = frame;
    st.waiting = frame;
    this.flush(st);
  }

  /** The owner is using the screen right now. */
  private acting(st: Stream): boolean {
    return Date.now() - st.actedAt < ACTING_MS;
  }

  /** Whether as many frames as allowed still wait for their acknowledgement. */
  private full(st: Stream): boolean {
    if (st.seq - st.acked < (this.acting(st) ? ACTING_IN_FLIGHT : MAX_IN_FLIGHT)) return false;
    if (Date.now() - st.lastSent < ACK_WAIT_MS) return true;
    // Acknowledgements that never come must not stop the view for good.
    st.acked = st.seq;
    return false;
  }

  private flush(st: Stream) {
    if (!st.waiting || !this.streams.has(st.msg.id) || this.full(st)) return;
    const gap = 1000 / (this.acting(st) ? ACTING_FPS : Math.min(MAX_FPS, Math.max(0.2, st.msg.fps)));
    const wait = st.lastSent + gap - Date.now();
    if (wait > 0) {
      st.timer ??= setTimeout(() => {
        st.timer = null;
        this.flush(st);
      }, wait);
      return;
    }
    const f = st.waiting;
    st.waiting = null;
    st.lastSent = Date.now();
    this.send({ t: "view.frame", id: st.msg.id, seq: ++st.seq, mime: f.mime, data: f.data, width: f.width, height: f.height });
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
