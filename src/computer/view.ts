// Live view on the computer: frames of a bot's browser (Chrome's screencast)
// or of the desktop (captures), sent over the one socket only while the
// server asks. At most two frames are unacknowledged and no more than `fps`
// go out a second; a frame that must wait is replaced by newer ones, so the
// view never lags behind and nothing piles up.

import type { CDPSession, Page } from "playwright-core";
import type { ComputerToServer, ViewInputMessage, ViewStartMessage } from "../shared/protocol.ts";
import type { BrowserManager } from "./browser.ts";
import type { Desktop } from "./desktop.ts";

const MAX_IN_FLIGHT = 2;
const MAX_FPS = 4;
const MAX_DESKTOP_FPS = 2;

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
  stop(): void;
}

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
    const st: Stream = { msg, seq: 0, acked: 0, lastSent: 0, waiting: null, timer: null, stop: () => {} };
    this.streams.set(msg.id, st);
    const run = msg.source === "desktop" ? this.desktopStream(st) : this.browserStream(st);
    run.catch((err) => this.end(st, `The view could not start: ${err instanceof Error ? err.message : String(err)}`));
  }

  stop(id: string) {
    const st = this.streams.get(id);
    if (!st) return;
    this.streams.delete(id);
    if (st.timer) clearTimeout(st.timer);
    st.stop();
  }

  ack(id: string, seq: number) {
    const st = this.streams.get(id);
    if (!st) return;
    st.acked = Math.max(st.acked, seq);
    this.flush(st);
  }

  stopAll() {
    for (const id of [...this.streams.keys()]) this.stop(id);
  }

  /** The owner took over: their input goes to the bot's tab or the desktop. */
  async input(id: string, input: ViewInputMessage["input"]) {
    const st = this.streams.get(id);
    if (!st) return;
    try {
      if (st.msg.source === "browser") {
        const page = this.browser()?.activePage(st.msg.botId);
        if (!page) return;
        if (input.kind === "click") await page.mouse.click(input.x, input.y, { button: input.button ?? "left" });
        else if (input.kind === "scroll") {
          await page.mouse.move(input.x, input.y);
          await page.mouse.wheel(input.dx, input.dy);
        } else if (input.kind === "type") await page.keyboard.type(input.text);
        else await page.keyboard.press(input.key);
      } else {
        await this.desktop()?.control(input);
      }
    } catch (err) {
      this.log(`live view input: ${err instanceof Error ? err.message : err}`);
    }
  }

  // ---------- sources ----------

  private async browserStream(st: Stream) {
    const bm = this.browser();
    const first = bm?.activePage(st.msg.botId);
    if (!bm || !first) return this.end(st, "The bot has not opened its browser yet.");
    let page: Page | null = null;
    let cdp: CDPSession | null = null;
    const detach = async () => {
      const old = cdp;
      cdp = null;
      await old?.send("Page.stopScreencast").catch(() => {});
      await old?.detach().catch(() => {});
    };
    const attach = async (p: Page) => {
      await detach();
      page = p;
      const session = await p.context().newCDPSession(p);
      cdp = session;
      session.on(
        "Page.screencastFrame",
        (f: { data: string; sessionId: number; metadata: { deviceWidth: number; deviceHeight: number } }) => {
          void session.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
          // Frames from the middle of a navigation can come without a size; skip them.
          if (cdp !== session || !(f.metadata.deviceWidth > 0 && f.metadata.deviceHeight > 0)) return;
          // Width and height are the page's viewport: the coordinates input uses.
          this.offer(st, {
            mime: "image/jpeg",
            data: f.data,
            width: Math.round(f.metadata.deviceWidth),
            height: Math.round(f.metadata.deviceHeight),
          });
        },
      );
      await session.send("Page.startScreencast", {
        format: "jpeg",
        quality: 60,
        maxWidth: st.msg.maxWidth,
        maxHeight: st.msg.maxWidth,
        everyNthFrame: 1,
      });
    };
    await attach(first);
    // Follow the bot to whatever tab it switches to.
    const follow = setInterval(() => {
      const now = bm.activePage(st.msg.botId);
      if (!now) return this.end(st, "The bot's browser closed.");
      if (now !== page) void attach(now).catch((err) => this.log(`live view: ${err}`));
    }, 500);
    st.stop = () => {
      clearInterval(follow);
      void detach();
    };
  }

  private async desktopStream(st: Stream) {
    const d = this.desktop();
    if (!d?.canView) return this.end(st, "This computer does not let OpenBot see its screen.");
    let busy = false;
    const tick = async () => {
      if (busy || !this.streams.has(st.msg.id) || st.seq - st.acked >= MAX_IN_FLIGHT) return;
      busy = true;
      try {
        this.offer(st, await d.frame(st.msg.maxWidth));
      } catch (err) {
        this.end(st, `Could not capture the screen: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        busy = false;
      }
    };
    const timer = setInterval(tick, 1000 / Math.min(MAX_DESKTOP_FPS, Math.max(0.2, st.msg.fps)));
    void tick();
    st.stop = () => clearInterval(timer);
  }

  // ---------- pacing ----------

  /** A new frame: sent now if allowed, otherwise kept (replacing any older waiting one). */
  private offer(st: Stream, frame: Frame) {
    st.waiting = frame;
    this.flush(st);
  }

  private flush(st: Stream) {
    if (!st.waiting || !this.streams.has(st.msg.id) || st.seq - st.acked >= MAX_IN_FLIGHT) return;
    const gap = 1000 / Math.min(MAX_FPS, Math.max(0.2, st.msg.fps));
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

  private end(st: Stream, reason: string) {
    if (!this.streams.has(st.msg.id)) return;
    this.stop(st.msg.id);
    this.send({ t: "view.end", id: st.msg.id, reason });
  }
}
