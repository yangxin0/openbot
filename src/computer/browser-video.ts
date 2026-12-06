// A bot's browser watched as video (the canvas's "Live view as video" board).
//
// The bot's browser stays hidden, so its page can only be had as single pictures (Chrome's
// screencast). The live view is video and nothing else, so each new picture is turned into
// video on this computer and sent the way a desktop's video goes: straight to the owner's
// device, or through the server's relay. What turns it into video is the bot's own browser:
// Chrome has the video encoder and the connection, and it is already running. Nothing else is
// started and nothing else has to be on the computer.
//
// This is the computer's end: a page of OpenBot's own inside the bot's browser (`ownPage`; no
// tab, the bot cannot reach it). It is answered by the agent and never fetched from anywhere,
// and whatever else it asks for is refused. It holds one connection per viewer. The agent
// gives it the pictures of the tab each viewer looks at; what a viewer's mouse and keyboard
// say arrives on the same connection and is handed to the agent, which checks and applies it.
//
// Learned on the way (measured on Chrome 158, numbers in LESSONS.md): the viewer's browser
// holds video back to smooth it unless the sender says not to (the browser's start flag in
// browser.ts); a sender starts so low that a first picture of a page full of text takes two
// seconds, unless it is told where to start; and the page may use the microphone, which it
// never opens, because only then does Chrome offer every address of the computer instead of
// the one its traffic leaves by.

import type { CDPSession, Page } from "playwright-core";
import type { RelayIce } from "../shared/relay-ice.ts";
import { KEYS_CHANNEL, MAX_INPUT_CHARS } from "../shared/view-input.ts";
import type { BrowserManager } from "./browser.ts";

/** An address that exists nowhere: the page is answered by the agent itself. HTTPS, so the page may do what secure pages may. */
export const VIDEO_ORIGIN = "https://video.openbot.invalid";
/** How long the page stays after its last viewer (a view that is opened again finds it there). */
const IDLE_MS = 30_000;
/** How long the page may take with one picture, or with an answer. */
const PICTURE_MS = 2000;
const ANSWER_MS = 15_000;
/** Where the sender starts before it has measured the way, in kbit/s. */
const START_KBPS = 2000;

/** What the page tells the agent. */
interface Told {
  id: string;
  kind: "input" | "lost";
  text?: string;
}

/** What the agent calls in the page. */
interface PageApi {
  offer(id: string, view: string, sdp: string, ice: RTCIceServer[]): Promise<string>;
  point(id: string, view: string): void;
  frame(view: string, n: number, data: string): Promise<void>;
  again(view: string): boolean;
  forget(view: string, n: number): void;
  end(id: string): void;
}

interface Host {
  botId: string;
  page: Page;
  cdp: CDPSession;
  /** The page's own object that takes the agent's calls. */
  api: string;
  videos: Set<string>;
  idle: ReturnType<typeof setTimeout> | null;
}

function within<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} took longer than ${ms} ms`)), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

export class BrowserVideo {
  /** The page in each bot's browser, while someone watches it. */
  private hosts = new Map<string, Promise<Host>>();
  /** Which bot's page each viewer's video is in. */
  private videos = new Map<string, string>();

  constructor(
    private browser: () => BrowserManager | undefined,
    /** What a viewer's channel said. */
    private onInput: (id: string, text: string) => void,
    /** A viewer's video ended on this side: its connection broke, or the page that made it is gone. */
    private onLost: (id: string, reason: string) => void,
    private log: (line: string) => void = () => {},
    private opts: { idleMs?: number } = {},
  ) {}

  /** Whether this viewer's video exists here. */
  has(id: string): boolean {
    return this.videos.has(id);
  }

  /**
   * A viewer asks for the video of a view of this bot's browser: the answer to its offer.
   * Fails when the bot's browser is not open (there is nothing to make it with).
   */
  async offer(botId: string, id: string, view: string, sdp: string, ice: RelayIce[]): Promise<string> {
    this.end(id);
    const host = await this.host(botId);
    host.videos.add(id);
    this.videos.set(id, botId);
    if (host.idle) clearTimeout(host.idle);
    host.idle = null;
    try {
      return await within(this.call<string>(host, "offer", [id, view, startingAt(sdp, START_KBPS), ice], true), ANSWER_MS, "the answer");
    } catch (err) {
      this.end(id);
      throw err;
    }
  }

  /** The viewer looks at another view of the same browser from now on. */
  point(id: string, view: string) {
    this.tell(this.videos.get(id), "point", [id, view]);
  }

  /**
   * A new picture of a view, for whoever watches it. Over when the page has taken it, so the
   * next one is asked for only then and none pile up.
   */
  async frame(botId: string, view: string, n: number, data: string): Promise<void> {
    const host = await this.hosts.get(botId)?.catch(() => null);
    if (!host || host.videos.size === 0) return;
    await within(this.call(host, "frame", [view, n, data], true), PICTURE_MS, "a picture").catch(() => {});
  }

  /**
   * Shows the newest picture of a view again (a page that sits still sends none, and a video
   * that lost something on the way can only be mended with a picture). False when the page has
   * none of that view.
   */
  async again(botId: string, view: string): Promise<boolean> {
    const host = await this.hosts.get(botId)?.catch(() => null);
    if (!host || host.videos.size === 0) return true;
    return (await this.call<boolean>(host, "again", [view]).catch(() => true)) === true;
  }

  /**
   * A view's pictures are of another tab from now on, or it is over: what was kept of it goes,
   * and so does any picture numbered lower than `n` that is still being made ready.
   */
  forget(botId: string, view: string, n: number) {
    this.tell(botId, "forget", [view, n]);
  }

  /** The viewer left. */
  end(id: string) {
    const botId = this.videos.get(id);
    if (!botId) return;
    this.videos.delete(id);
    this.tell(botId, "end", [id]);
    void this.hosts
      .get(botId)
      ?.then((host) => {
        host.videos.delete(id);
        this.rest(host);
      })
      .catch(() => {});
  }

  /** Everything ends (the agent stops, or lost its server). */
  stopAll() {
    this.videos.clear();
    for (const [botId, host] of [...this.hosts]) {
      this.hosts.delete(botId);
      void host.then((h) => this.close(h)).catch(() => {});
    }
  }

  // ---------- the page ----------

  private host(botId: string): Promise<Host> {
    let host = this.hosts.get(botId);
    if (!host) {
      host = this.start(botId);
      this.hosts.set(botId, host);
      host.catch(() => this.hosts.get(botId) === host && this.hosts.delete(botId));
    }
    return host;
  }

  private async start(botId: string): Promise<Host> {
    const page = await this.browser()?.ownPage(botId);
    if (!page) throw new Error("the bot's browser is not open");
    try {
      // The page asks for nothing from anywhere; whatever it did ask for is refused.
      await page.route("**/*", (route) =>
        route.request().url() === `${VIDEO_ORIGIN}/`
          ? route.fulfill({ contentType: "text/html", body: "<!doctype html><title>OpenBot</title>" })
          : route.abort("blockedbyclient"),
      );
      // Never opened: with it, Chrome offers every address of this computer (see the top).
      await page.context().grantPermissions(["microphone"], { origin: VIDEO_ORIGIN });
      await page.exposeBinding("openbotTell", (_source, msg: Told) => this.told(msg));
      await page.goto(`${VIDEO_ORIGIN}/`);
      await page.evaluate(videoPage, [KEYS_CHANNEL, MAX_INPUT_CHARS] as const);
      const cdp = await page.context().newCDPSession(page);
      const { result } = await cdp.send("Runtime.evaluate", { expression: "window.openbotVideo" });
      if (!result.objectId) throw new Error("the page did not start");
      const host: Host = { botId, page, cdp, api: result.objectId, videos: new Set(), idle: null };
      // Gone without being asked to (the bot's browser closed, restarted or crashed): its videos are over.
      const gone = () => this.gone(host);
      page.on("close", gone);
      page.on("crash", gone);
      return host;
    } catch (err) {
      await page.close().catch(() => {});
      throw err;
    }
  }

  /** One call of the page's own object, with plain values; `wait`: until what it started is done. */
  private async call<T>(host: Host, method: keyof PageApi, args: unknown[], wait = false): Promise<T> {
    const answer = await host.cdp.send("Runtime.callFunctionOn", {
      objectId: host.api,
      functionDeclaration: `function(...a){return this.${method}(...a)}`,
      arguments: args.map((value) => ({ value })),
      returnByValue: true,
      awaitPromise: wait,
    });
    if (answer.exceptionDetails) throw new Error(answer.exceptionDetails.exception?.description?.split("\n")[0] ?? "the page failed");
    return answer.result.value as T;
  }

  /** A call nobody waits for. */
  private tell(botId: string | undefined, method: keyof PageApi, args: unknown[]) {
    if (!botId) return;
    void this.hosts
      .get(botId)
      ?.then((host) => this.call(host, method, args))
      .catch(() => {});
  }

  private told(msg: Told) {
    const id = String(msg?.id ?? "");
    if (msg.kind === "input" && typeof msg.text === "string") this.onInput(id, msg.text);
    else if (msg.kind === "lost") {
      this.end(id);
      this.onLost(id, "The connection to the computer was lost.");
    }
  }

  /** With no viewer left the page stays a little, then goes. */
  private rest(host: Host) {
    if (host.videos.size > 0 || host.idle) return;
    host.idle = setTimeout(() => {
      host.idle = null;
      if (host.videos.size > 0) return;
      void this.hosts.get(host.botId)?.then((now) => {
        if (now !== host) return;
        this.hosts.delete(host.botId);
        this.close(host);
      });
    }, this.opts.idleMs ?? IDLE_MS);
    host.idle.unref?.();
  }

  private close(host: Host) {
    if (host.idle) clearTimeout(host.idle);
    host.idle = null;
    void host.page.close().catch(() => {});
  }

  private gone(host: Host) {
    void this.hosts.get(host.botId)?.then((now) => {
      if (now !== host) return;
      this.hosts.delete(host.botId);
      if (host.idle) clearTimeout(host.idle);
      for (const id of [...host.videos]) {
        if (this.videos.get(id) !== host.botId) continue;
        this.videos.delete(id);
        this.log(`browser video: the page of ${host.botId} is gone`);
        this.onLost(id, "");
      }
      host.videos.clear();
    });
  }
}

/**
 * A sender starts very low until it has measured the way: 300 kbit/s, at which the first
 * picture of a page full of text took two seconds to arrive. An offer can say where the sender
 * is to start instead, in the words of each way to code video it lists; they are written into
 * the viewer's offer before the page that sends gets it.
 */
export function startingAt(sdp: string, kbps: number): string {
  const hint = `x-google-start-bitrate=${kbps}`;
  const video = sdp.search(/^m=video /m);
  if (video < 0) return sdp;
  const next = sdp.slice(video + 1).search(/^m=/m);
  const end = next < 0 ? sdp.length : video + 1 + next;
  let part = sdp.slice(video, end);
  for (const [, type] of part.matchAll(/^a=rtpmap:(\d+) (?:VP8|VP9|AV1|H264)\//gm)) {
    const has = new RegExp(`^(a=fmtp:${type} [^\\r\\n]*)`, "m");
    part = has.test(part)
      ? part.replace(has, `$1;${hint}`)
      : part.replace(new RegExp(`^(a=rtpmap:${type} [^\\r\\n]*)`, "m"), `$1\r\na=fmtp:${type} ${hint}`);
  }
  return sdp.slice(0, video) + part + sdp.slice(end);
}

/**
 * What runs inside the page. It is sent to the page as text, so it uses nothing from outside
 * itself.
 */
export function videoPage([keysName, maxChars]: readonly [string, number]) {
  const page = window as unknown as {
    openbotTell(msg: Told): void;
    openbotVideo: PageApi;
    MediaStreamTrackGenerator: new (init: { kind: "video" }) => MediaStreamTrack & { writable: WritableStream<VideoFrame> };
  };
  interface Video {
    pc: RTCPeerConnection;
    writer: WritableStreamDefaultWriter<VideoFrame>;
    view: string;
    keys: RTCDataChannel | null;
    /** The view whose picture went into this video since it was pointed there, and the one the viewer was told of. */
    shown: string | null;
    said: string | null;
    over: boolean;
  }
  const videos = new Map<string, Video>();
  /** The newest picture of each view, and its number (pictures are made ready side by side: an older one must not come last). */
  const last = new Map<string, VideoFrame>();
  const newest = new Map<string, number>();

  /** The viewer hears once that what it sees now is the view it asked for. */
  const say = (v: Video) => {
    if (v.shown !== v.view || v.said === v.view || v.keys?.readyState !== "open") return;
    v.said = v.view;
    v.keys.send(JSON.stringify({ pictured: v.view }));
  };

  /** One picture into one viewer's video. Before the connection stands it would go nowhere. */
  const show = (v: Video, picture: VideoFrame) => {
    if (v.over || v.pc.connectionState !== "connected") return;
    const frame = new VideoFrame(picture, { timestamp: Math.round(performance.now() * 1000) });
    v.writer.write(frame).catch(() => frame.close());
    v.shown = v.view;
    say(v);
  };

  const end = (id: string, lost: boolean) => {
    const v = videos.get(id);
    if (!v || v.over) return;
    v.over = true;
    videos.delete(id);
    v.pc.close();
    v.writer.close().catch(() => {});
    if (lost) page.openbotTell({ id, kind: "lost" });
  };

  const bytesOf = (data: string): Uint8Array => {
    const fast = (Uint8Array as unknown as { fromBase64?: (s: string) => Uint8Array }).fromBase64;
    if (fast) return fast(data);
    const raw = atob(data);
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  };

  page.openbotVideo = {
    async offer(id, view, sdp, ice) {
      end(id, false);
      const pc = new RTCPeerConnection({ iceServers: ice });
      const track = new page.MediaStreamTrackGenerator({ kind: "video" });
      // Text has to stay sharp: when the way is narrow, fewer pictures, never blurred ones.
      track.contentHint = "detail";
      const v: Video = { pc, writer: track.writable.getWriter(), view, keys: null, shown: null, said: null, over: false };
      videos.set(id, v);
      pc.ondatachannel = (e) => {
        const channel = e.channel;
        if (channel.label === keysName) {
          v.keys = channel;
          channel.addEventListener("open", () => say(v));
          say(v);
        }
        // What the viewer's mouse and keyboard say: handed on as it is, the agent checks it.
        channel.onmessage = (m) => {
          if (typeof m.data === "string" && m.data.length <= maxChars) page.openbotTell({ id, kind: "input", text: m.data });
        };
      };
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === "connected") {
          // The first picture, without waiting for the page to change. Shown a few times in the
          // first moments: a lone first picture does not always get through (measured: on a
          // page that sat still the view stayed empty for two seconds), and the same picture
          // again costs next to nothing.
          for (const ms of [0, 120, 350, 700])
            setTimeout(() => {
              const picture = last.get(v.view);
              if (picture) show(v, picture);
            }, ms);
        } else if (pc.connectionState === "failed" || pc.connectionState === "closed") end(id, true);
      };
      await pc.setRemoteDescription({ type: "offer", sdp });
      pc.addTrack(track, new MediaStream([track]));
      await pc.setLocalDescription(await pc.createAnswer());
      // AV1 where both sides have it: made for pictures of screens, it needs less than half of
      // what the others need for a page of text (measured).
      const sender = pc.getSenders().find((s) => s.track === track);
      const params = sender?.getParameters();
      const av1 = params?.codecs.find((c) => c.mimeType.toLowerCase() === "video/av1");
      if (sender && params?.encodings[0] && av1) {
        (params.encodings[0] as RTCRtpEncodingParameters & { codec?: unknown }).codec = av1;
        await sender.setParameters(params).catch(() => {});
      }
      // The answer holds all of this side's addresses, its place in the relay among them: the
      // other side learns them from the answer alone.
      const until = Date.now() + 2000;
      while (pc.iceGatheringState !== "complete" && Date.now() < until && !v.over) await new Promise((r) => setTimeout(r, 20));
      if (v.over || !pc.localDescription) throw new Error("the viewer left");
      return pc.localDescription.sdp;
    },
    point(id, view) {
      const v = videos.get(id);
      if (!v || v.view === view) return;
      v.view = view;
      v.shown = null;
      const picture = last.get(view);
      if (picture) show(v, picture);
    },
    async frame(view, n, data) {
      const bitmap = await createImageBitmap(new Blob([bytesOf(data) as BlobPart], { type: "image/jpeg" }));
      if (n < (newest.get(view) ?? 0)) return bitmap.close();
      newest.set(view, n);
      const picture = new VideoFrame(bitmap, { timestamp: Math.round(performance.now() * 1000) });
      bitmap.close();
      last.get(view)?.close();
      last.set(view, picture);
      for (const v of videos.values()) if (v.view === view) show(v, picture);
    },
    again(view) {
      const picture = last.get(view);
      if (!picture) return false;
      for (const v of videos.values()) if (v.view === view) show(v, picture);
      return true;
    },
    forget(view, n) {
      last.get(view)?.close();
      last.delete(view);
      newest.set(view, n);
    },
    end(id) {
      end(id, false);
    },
  };
}
