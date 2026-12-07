// A desktop as video for whoever watches it, made the way a bot's browser's video is made
// (browser-video.ts): by a hidden Chrome of the agent's own, on the computer whose screen it
// is. One way for every system. Chrome takes the screen itself (the same capture a video call
// uses to share a screen), encodes it with what the computer has (its graphics card's encoder
// where there is one) and holds one connection per viewer; the video goes straight to the
// viewer, or through the server's relay. No picture of the screen leaves the computer as a
// picture, and nothing of it passes the server.
//
// Mouse and keyboard come back on the same connection, in OpenBot's own words
// (shared/view-input.ts). The agent checks them itself and applies only those of the viewer
// the server says is in control, with this computer's own driver (drivers/).
//
// Measured before it was built (LESSONS.md, Libraries): a Mac 50 to 55 frames a second with
// its own encoder, Windows 28 with something moving, a Linux server with two cores and no
// graphics card 27 to 29 at under half the load of the program this replaced.
//
// Chrome asks a person which screen to share. Nobody is there, so it is told the screen's
// name (`--auto-select-desktop-capture-source`), and that name is in the language Chrome
// speaks: the hidden Chrome is started speaking English, on a Mac in the way Mac programs
// take it. The request itself needs a person's click, which the agent's own line to that
// Chrome stands in for.

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Browser, type CDPSession, chromium, type Page } from "playwright-core";
import type { RelayIce } from "../shared/relay-ice.ts";
import { MAX_INPUT_CHARS, sizedInput, type ViewInput } from "../shared/view-input.ts";
import { startingAt, VIDEO_ORIGIN } from "./browser-video.ts";
import { type Button, type InputDriver, type Point, parseChord } from "./desktop.ts";
import { X11 } from "./x11.ts";

/** How long the hidden Chrome stays after its last viewer (a view that is opened again finds it there). */
const IDLE_MS = 30_000;
const ANSWER_MS = 15_000;
const START_MS = 20_000;
const STOPPED = "The video of this desktop stopped.";
/** Where the sender starts before it has measured the way, in kbit/s. */
const START_KBPS = 2000;
const FPS = 60;
/** The video's longer side at most: a screen with very many pixels is sent smaller, in its own shape (measured: a Mac's 3024 wide gave 40 frames a second, 1920 wide over 50). */
const LONG_SIDE = 1920;
/** Chrome shows its video as it arrives (measured: otherwise the viewer's browser holds pictures back). */
const SHOW_AT_ONCE = "--force-fieldtrials=WebRTC-ForceSendPlayoutDelay/min_ms:0,max_ms:0/";
/**
 * What Chrome's capture asks an X screen about its windows, by name. On a screen where no
 * program has ever used these names (one in memory, with no window manager) they are unknown,
 * and Chrome ends at the first (measured: "BadAtom", and the hidden Chrome is gone). Saying
 * them once makes them known.
 */
const WINDOW_NAMES = ["WM_STATE", "_NET_WM_WINDOW_TYPE", "_NET_WM_WINDOW_TYPE_NORMAL"];
/** A part of the screen's name in English that is in "Entire screen" and in "Screen 1". */
const SCREEN_NAME = "creen";

export interface ScreenVideoOptions {
  /** The agent's own folder (a Mac's hidden Chrome is started through a small script kept there). */
  home: string;
  /** The browser this computer has (its own, or OpenBot's), or null. */
  executable: () => string | null;
  /** This desktop, in the screen's own points and how many pixels a point is; null when there is none to show. */
  screen: () => { width: number; height: number; scale: number } | null;
  /** This computer's mouse and keyboard. */
  driver: () => InputDriver | null;
  /** The videos that ended by themselves, and why. */
  onEnded: (ids: string[], reason: string) => void;
  log?: (line: string) => void;
  idleMs?: number;
  /** Chrome's sandbox; left out: on, except for a root user, where Chrome refuses it. */
  sandbox?: boolean;
}

interface Told {
  id: string;
  /** over: the system ended the capture, and this Chrome films nothing any more. */
  kind: "input" | "lost" | "over";
  text?: string;
}

interface PageApi {
  start(width: number, height: number, fps: number): Promise<{ width: number; height: number }>;
  /** The answer; null when the capture is over: no video can be made of it. */
  offer(id: string, sdp: string, ice: RTCIceServer[]): Promise<string | null>;
  end(id: string): void;
}

interface Host {
  browser: Browser;
  page: Page;
  cdp: CDPSession;
  api: string;
  /** It films nothing any more, and is gone or going (`over` below). */
  over?: boolean;
}

/**
 * The video stopped on this computer by itself, through no fault of the view's: its hidden
 * Chrome ended, or the system ended that Chrome's capture. Asked again, a new one starts.
 */
export class VideoStopped extends Error {
  readonly again = true;
  constructor() {
    super(STOPPED);
  }
}

function within<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(what)), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/**
 * A Mac's Chrome takes its language the way Mac programs do: as two words after everything
 * else it is started with. What starts the hidden Chrome takes no such words, so it starts
 * this small script instead, which adds them.
 */
function inEnglish(home: string): string {
  const dir = join(home, "bin");
  const script = join(dir, "chrome-in-english");
  const text = '#!/bin/sh\nexec "$OPENBOT_CHROME" "$@" -AppleLanguages "(en)"\n';
  if (!existsSync(script) || readFileSync(script, "utf8") !== text) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(script, text, { mode: 0o755 });
    chmodSync(script, 0o755);
  }
  return script;
}

/** What is held on this computer for whoever is in control: let go when control ends. */
export interface Held {
  buttons: Map<Button, Point>;
  mods: string[];
  /** What the wheel has turned that did not yet make a whole notch. */
  wheel: { x: number; y: number };
}
export const nothingHeld = (): Held => ({ buttons: new Map(), mods: [], wheel: { x: 0, y: 0 } });

/** One thing a viewer's hand did, done on this computer's desktop. */
export async function applyToDesktop(d: InputDriver, input: ViewInput, held: Held): Promise<void> {
  switch (input.kind) {
    case "move":
      return d.move(input);
    case "down": {
      const button = input.button ?? "left";
      // Keys held with the press (a Shift click) go down before it, and come up with its release.
      const mods = parseChord((input.mods ?? []).join("+"));
      if (mods.length) await d.key(mods, true);
      held.mods = mods;
      held.buttons.set(button, input);
      return d.button(input, button, true, input.count ?? 1);
    }
    case "up": {
      const button = input.button ?? "left";
      held.buttons.delete(button);
      await d.button(input, button, false, input.count ?? 1);
      if (held.mods.length) await d.key(held.mods, false);
      held.mods = [];
      return;
    }
    case "click":
      return d.click(input, input.button ?? "left", input.count ?? 1, []);
    case "scroll": {
      // The viewer says how far in pixels; a wheel turns in notches. What is left over is kept for the next turn.
      const per = d.wheelPixels ?? 60;
      held.wheel.x += input.dx;
      held.wheel.y += input.dy;
      const [nx, ny] = [Math.trunc(held.wheel.x / per), Math.trunc(held.wheel.y / per)];
      if (nx === 0 && ny === 0) return;
      held.wheel.x -= nx * per;
      held.wheel.y -= ny * per;
      return d.scroll(input, nx, ny, []);
    }
    case "type":
      return d.type(input.text);
    case "key": {
      const keys = parseChord(input.key);
      if (keys.length) await d.key(keys, "press");
    }
  }
}

/** Everything that is held is let go: a button never stays down behind someone who left. */
export async function letGo(d: InputDriver, held: Held): Promise<void> {
  for (const [button, at] of [...held.buttons]) await d.button(at, button, false).catch(() => {});
  if (held.mods.length) await d.key(held.mods, false).catch(() => {});
  held.buttons.clear();
  held.mods = [];
  held.wheel = { x: 0, y: 0 };
}

export class ScreenVideo {
  private host: Promise<Host> | null = null;
  /** The hidden Chrome that runs and films, once it has started. */
  private live: Host | null = null;
  private videos = new Set<string>();
  /** Whoever asks for a video and has no answer yet: what becomes of their Chrome meanwhile, their own asking tells them. */
  private asking = new Set<string>();
  private idle: ReturnType<typeof setTimeout> | null = null;
  private controller: string | null = null;
  private held = nothingHeld();
  /** Input is applied one after another, in the order it came. */
  private applying: Promise<void> = Promise.resolve();
  private log: (line: string) => void;

  constructor(private opts: ScreenVideoOptions) {
    this.log = opts.log ?? (() => {});
  }

  /** Whether the hidden Chrome runs (tests, and the agent's own words). */
  get active(): boolean {
    return this.host !== null;
  }

  /** Answers a view's offer with the video of this desktop; starts the hidden Chrome when it does not run. */
  async offer(id: string, sdp: string, ice: RelayIce[]): Promise<string> {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    this.videos.add(id);
    this.asking.add(id);
    this.host ??= this.begin();
    const asked = this.host;
    try {
      const host = await asked;
      const answer = await within(
        this.call<string | null>(host, "offer", [id, startingAt(sdp, START_KBPS), ice], true),
        ANSWER_MS,
        "The computer did not answer in time.",
      );
      // Its capture is over and nobody had said so yet: this Chrome goes.
      if (answer === null) this.over(host);
      // An answer of a Chrome that films nothing is no answer.
      if (answer === null || host.over) throw new VideoStopped();
      if (!this.videos.has(id)) throw new Error("The viewer left.");
      return answer;
    } catch (err) {
      this.videos.delete(id);
      this.rest();
      // The Chrome that was asked ended under the question: the view asks again and gets a new one.
      const host = await asked.catch(() => null);
      throw host?.over ? new VideoStopped() : err;
    } finally {
      this.asking.delete(id);
    }
  }

  /** The server says who is in control: only their mouse and keyboard are applied. */
  control(id: string, on: boolean) {
    if (!this.videos.has(id)) return;
    if (on) this.controller = id;
    else if (this.controller === id) this.release();
  }

  /** A viewer is gone: its connection closes, and what it held is let go. */
  async end(id: string) {
    if (!this.videos.delete(id)) return;
    if (this.controller === id) this.release();
    const host = await this.host?.catch(() => null);
    if (host) await this.call(host, "end", [id]).catch(() => {});
    this.rest();
  }

  async stopAll() {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    this.videos.clear();
    this.release();
    const starting = this.host;
    this.host = null;
    this.live = null;
    const host = await starting?.catch(() => null);
    if (!host) return;
    // Whoever is asking it right now asks again, like anyone whose video stopped.
    host.over = true;
    await host.browser.close().catch(() => {});
  }

  private release() {
    this.controller = null;
    const d = this.opts.driver();
    const held = this.held;
    this.held = nothingHeld();
    if (d) this.applying = this.applying.then(() => letGo(d, held));
  }

  /** With no viewer left the hidden Chrome stays a little, then goes: nothing that can see the screen runs on. */
  private rest() {
    if (this.videos.size > 0 || !this.host || this.idle) return;
    this.idle = setTimeout(() => {
      this.idle = null;
      if (this.videos.size === 0) void this.stopAll();
    }, this.opts.idleMs ?? IDLE_MS);
    this.idle.unref?.();
  }

  /**
   * Starts a hidden Chrome. It is the one that films only if nothing let go of it while it
   * started (`stopAll`): one that was let go must take nothing of the next one with it when it
   * ends. And one that could not start is forgotten at once: asked again, it is started anew.
   */
  private begin(): Promise<Host> {
    const starting: Promise<Host> = this.start().then(
      (host) => {
        if (this.host === starting) this.live = host;
        return host;
      },
      (err) => {
        if (this.host === starting) this.host = null;
        throw err;
      },
    );
    return starting;
  }

  private async start(): Promise<Host> {
    const executable = this.opts.executable();
    const screen = this.opts.screen();
    if (!executable) throw new Error("This computer has no browser yet, and its desktop is shown with one.");
    if (!screen) throw new Error("This computer does not let OpenBot see its screen.");
    const mac = process.platform === "darwin";
    if (process.platform === "linux") {
      const x = await X11.open();
      try {
        for (const name of WINDOW_NAMES) await x.atom(name);
      } finally {
        x.close();
      }
    }
    const browser = await chromium.launch({
      executablePath: mac ? inEnglish(this.opts.home) : executable,
      env: { ...(process.env as Record<string, string>), OPENBOT_CHROME: executable },
      headless: true,
      // Off only for a root user, where Chrome refuses it.
      chromiumSandbox: this.opts.sandbox ?? process.getuid?.() !== 0,
      args: [
        SHOW_AT_ONCE,
        `--auto-select-desktop-capture-source=${SCREEN_NAME}`,
        // The screen's name is in Chrome's language (a Mac's Chrome is told it another way: `inEnglish`).
        ...(mac ? [] : ["--lang=en-US"]),
      ],
    });
    try {
      const page = await (await browser.newContext()).newPage();
      // The page asks for nothing from anywhere; whatever it did ask for is refused.
      await page.route("**/*", (route) =>
        route.request().url() === `${VIDEO_ORIGIN}/`
          ? route.fulfill({ contentType: "text/html", body: "<!doctype html><title>OpenBot</title>" })
          : route.abort("blockedbyclient"),
      );
      // Never opened: with it, Chrome offers every address of this computer (browser-video.ts).
      await page.context().grantPermissions(["microphone"], { origin: VIDEO_ORIGIN });
      let host: Host | null = null;
      await page.exposeBinding("openbotTell", (_source, msg: Told) => this.told(msg, host));
      await page.goto(`${VIDEO_ORIGIN}/`);
      // Which way the video is encoded, by what was measured on each system (LESSONS.md, Libraries): a Mac makes AV1
      // at a fifth of a core and shows its first picture at once (its H.264 from the graphics card took two seconds
      // more to start); Windows encodes H.264 with the graphics card; on Linux Chrome's own choice was the cheapest.
      const codec = process.platform === "darwin" ? "video/av1" : process.platform === "win32" ? "video/h264" : "";
      await page.evaluate(screenPage, [MAX_INPUT_CHARS, codec] as const);
      const cdp = await page.context().newCDPSession(page);
      const { result } = await cdp.send("Runtime.evaluate", { expression: "window.openbotScreen" });
      if (!result.objectId) throw new Error("the page did not start");
      host = { browser, page, cdp, api: result.objectId };
      // The screen, at its own size: asked for once, and shared by every viewer.
      const [w, h] = [screen.width * screen.scale, screen.height * screen.scale];
      const k = Math.min(1, LONG_SIDE / Math.max(w, h));
      const size = [Math.round((w * k) / 2) * 2, Math.round((h * k) / 2) * 2];
      await within(this.call(host, "start", [...size, FPS], true, true), START_MS, "This computer's screen could not be taken as video.");
      const started = host;
      browser.on("disconnected", () => this.over(started));
      return started;
    } catch (err) {
      await browser.close().catch(() => {});
      throw err;
    }
  }

  /** One call of the page's own object; `gesture`: as if a person had clicked (Chrome asks that of whoever shares a screen). */
  private async call<T>(host: Host, method: keyof PageApi, args: unknown[], wait = false, gesture = false): Promise<T> {
    const answer = await host.cdp.send("Runtime.callFunctionOn", {
      objectId: host.api,
      functionDeclaration: `function(...a){return this.${method}(...a)}`,
      arguments: args.map((value) => ({ value })),
      returnByValue: true,
      awaitPromise: wait,
      userGesture: gesture,
    });
    if (answer.exceptionDetails) throw new Error(answer.exceptionDetails.exception?.description?.split("\n")[0] ?? "the page failed");
    return answer.result.value as T;
  }

  private told(msg: Told, host: Host | null) {
    if (msg?.kind === "over") {
      if (host) this.over(host);
      return;
    }
    const id = String(msg?.id ?? "");
    if (msg.kind === "lost") {
      if (!this.videos.has(id)) return;
      void this.end(id);
      this.opts.onEnded([id], "The connection to the computer was lost.");
      return;
    }
    // Only whoever is in control, and only what is input: checked here, the server never sees it.
    if (msg.kind !== "input" || typeof msg.text !== "string" || id !== this.controller) return;
    const screen = this.opts.screen();
    const d = this.opts.driver();
    const input = screen && d ? sizedInput(msg.text, screen) : null;
    if (!input || !d) return;
    const held = this.held;
    this.applying = this.applying
      .then(() => applyToDesktop(d, input, held))
      .catch((err) => this.log(`desktop input: ${err instanceof Error ? err.message : err}`));
  }

  /**
   * The hidden Chrome films nothing any more: it ended without being asked to, or the system
   * ended its capture. A Mac does that when the screen that is filmed goes away and another
   * takes its place (seen 7 Dec 2026, on a Mac whose screen a remote session replaced half a
   * second after the capture began). Its videos are over and it goes; a view that asks again
   * gets a new one, which takes the screen that is there now.
   */
  private over(host: Host) {
    if (this.live !== host) return;
    this.live = null;
    this.host = null;
    host.over = true;
    // Whoever is asking right now is told by their own question.
    const ids = [...this.videos].filter((id) => !this.asking.has(id));
    for (const id of ids) this.videos.delete(id);
    this.release();
    void host.browser.close().catch(() => {});
    if (ids.length) this.opts.onEnded(ids, STOPPED);
  }
}

/** What runs in the hidden Chrome's one page: the screen's capture, and a connection per viewer. */
export function screenPage([maxChars, codec]: readonly [number, string]) {
  const page = window as unknown as { openbotTell(msg: Told): void; openbotScreen: PageApi };
  let screen: MediaStreamTrack | null = null;
  const videos = new Map<string, { pc: RTCPeerConnection; track: MediaStreamTrack }>();
  const end = (id: string, lost: boolean) => {
    const v = videos.get(id);
    if (!v) return;
    videos.delete(id);
    v.pc.close();
    v.track.stop();
    if (lost) page.openbotTell({ id, kind: "lost" });
  };
  page.openbotScreen = {
    async start(width, height, fps) {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: fps, width, height }, audio: false });
      screen = stream.getVideoTracks()[0] as MediaStreamTrack;
      // Text has to stay sharp: when the way is narrow, fewer pictures, never blurred ones.
      screen.contentHint = "detail";
      // The system can end a capture by itself; nothing films then, and nothing here can take the screen anew.
      screen.addEventListener("ended", () => page.openbotTell({ id: "", kind: "over" }));
      const got = screen.getSettings();
      return { width: got.width ?? 0, height: got.height ?? 0 };
    },
    async offer(id, sdp, ice) {
      end(id, false);
      // Over: said, not thrown. It is nobody's fault, and the agent starts anew.
      if (screen?.readyState !== "live") return null;
      const pc = new RTCPeerConnection({ iceServers: ice });
      // Each viewer has a copy of the one capture: ending one viewer's ends nobody else's.
      const track = screen.clone();
      videos.set(id, { pc, track });
      pc.ondatachannel = (e) => {
        // What the viewer's mouse and keyboard say: handed on as it is, the agent checks it.
        e.channel.onmessage = (m) => {
          if (typeof m.data === "string" && m.data.length <= maxChars) page.openbotTell({ id, kind: "input", text: m.data });
        };
      };
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === "failed" || pc.connectionState === "closed") end(id, true);
      };
      await pc.setRemoteDescription({ type: "offer", sdp });
      pc.addTrack(track, new MediaStream([track]));
      await pc.setLocalDescription(await pc.createAnswer());
      // Which way the video is encoded is the sender's to say, and only like this (browser-video.ts).
      const sender = pc.getSenders().find((s) => s.track === track);
      const params = sender?.getParameters();
      const wanted = codec ? params?.codecs.find((c) => c.mimeType.toLowerCase() === codec) : undefined;
      if (sender && params?.encodings[0] && wanted) {
        (params.encodings[0] as RTCRtpEncodingParameters & { codec?: unknown }).codec = wanted;
        await sender.setParameters(params).catch(() => {});
      }
      // The answer holds all of this side's addresses, its place in the relay among them.
      const until = Date.now() + 2000;
      while (pc.iceGatheringState !== "complete" && Date.now() < until && videos.has(id)) await new Promise((r) => setTimeout(r, 20));
      if (!videos.has(id) || !pc.localDescription) throw new Error("the viewer left");
      return pc.localDescription.sdp;
    },
    end(id) {
      end(id, false);
    },
  };
}
