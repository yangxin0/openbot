// The computer's end of a view's video, for tests of the web app's page: a page in the test's
// Chrome that answers a viewer's offer with a real, moving video and writes down whatever
// arrives on the connection's channels. It stands where a bot's own browser is (which makes
// the video of its page) or the two programs that make a desktop's; those are tried with the
// real things in browser-video.test.ts and by scripts/try-screen-stream.ts.

import type { Browser, Page } from "playwright-core";
import type { ServerToComputer } from "../../src/shared/protocol.ts";
import { relayIce } from "../../src/shared/relay-ice.ts";
import { KEYS_CHANNEL, POINTER_CHANNEL } from "../../src/shared/view-input.ts";

export interface VideoPeer {
  page: Page;
  /** Answers a viewer's offer: a video of its own for that viewer. */
  answer(id: string, sdp: string, ice?: RTCIceServer[]): Promise<string>;
  /** What arrived, in order: whose video, the channel, and the words (or the bytes, as numbers). */
  arrived(): Promise<[string, string, string | number[]][]>;
  /** Says something to a viewer on a channel of its video, once that is open. */
  say(id: string, text: string, channel?: string): Promise<void>;
  /** Ends a viewer's video without a word, as a network that drops. */
  drop(id: string): Promise<void>;
  /** How many videos are connected right now. */
  connected(): Promise<number>;
  /** A new picture this often, in milliseconds; 0: none at all, with every connection left standing. */
  pace(ms: number): Promise<void>;
}

/** The browser this is made in must allow loopback addresses in WebRTC (`--allow-loopback-in-peer-connection`). */
export async function videoPeer(browser: Browser, size = { width: 1280, height: 800 }): Promise<VideoPeer> {
  const page = await browser.newPage();
  await page.evaluate(
    ([width, height]) => {
      const w = window as any;
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const g = canvas.getContext("2d") as CanvasRenderingContext2D;
      let n = 0;
      const draw = () => {
        g.fillStyle = `hsl(${n++ % 360} 60% 50%)`;
        g.fillRect(0, 0, width, height);
      };
      let drawing = setInterval(draw, 33);
      // (A canvas sends a picture only when it was drawn on.)
      w.pace = (ms: number) => {
        clearInterval(drawing);
        if (ms > 0) drawing = setInterval(draw, ms);
      };
      const stream = canvas.captureStream(30);
      w.got = [];
      w.videos = new Map();
      w.answer = async (id: string, sdp: string, ice: RTCIceServer[]) => {
        w.videos.get(id)?.pc.close();
        const pc = new RTCPeerConnection({ iceServers: ice });
        const video = { pc, channels: new Map<string, RTCDataChannel>() };
        w.videos.set(id, video);
        pc.ondatachannel = (e) => {
          e.channel.binaryType = "arraybuffer";
          video.channels.set(e.channel.label, e.channel);
          e.channel.onmessage = (m) => w.got.push([id, e.channel.label, typeof m.data === "string" ? m.data : [...new Uint8Array(m.data)]]);
        };
        await pc.setRemoteDescription({ type: "offer", sdp });
        const t = pc.getTransceivers().find((x) => x.receiver.track.kind === "video") as RTCRtpTransceiver;
        t.direction = "sendonly";
        // Its own size from the first picture on, as a screen's video has: a place in it is then a place on the screen.
        const track = (stream.getVideoTracks()[0] as MediaStreamTrack).clone();
        track.contentHint = "detail";
        await t.sender.replaceTrack(track);
        await pc.setLocalDescription(await pc.createAnswer());
        for (let i = 0; i < 60 && pc.iceGatheringState !== "complete"; i++) await new Promise((r) => setTimeout(r, 50));
        return pc.localDescription?.sdp;
      };
      w.say = async (id: string, text: string, label: string) => {
        for (let i = 0; i < 200; i++) {
          const channel = w.videos.get(id)?.channels.get(label);
          if (channel?.readyState === "open") return void channel.send(text);
          await new Promise((r) => setTimeout(r, 25));
        }
        throw new Error(`no open channel ${label} for ${id}`);
      };
      w.drop = (id: string) => w.videos.get(id)?.pc.close();
      w.connected = () => [...w.videos.values()].filter((v: any) => v.pc.connectionState === "connected").length;
    },
    [size.width, size.height] as const,
  );
  return {
    page,
    answer: (id, sdp, ice = []) => page.evaluate(([i, s, c]) => (window as any).answer(i, s, c), [id, sdp, ice] as const),
    arrived: () => page.evaluate(() => (window as any).got),
    say: (id, text, channel = KEYS_CHANNEL) => page.evaluate(([i, t, c]) => (window as any).say(i, t, c), [id, text, channel] as const),
    drop: (id) => page.evaluate((i) => (window as any).drop(i), id),
    connected: () => page.evaluate(() => (window as any).connected()),
    pace: (ms) => page.evaluate((every) => (window as any).pace(every), ms),
  };
}

/**
 * What a computer does for the views of a bot's browser, with the peer as the browser: a view
 * that starts is live, a viewer's offer is answered with video, and the viewer is told which
 * view its video shows (also after it moved to another tab). Give it each message the server
 * sends the computer; `send` is the computer's word back.
 */
export function playBrowser(peer: VideoPeer, send: (msg: object) => void, host = "127.0.0.1") {
  /** `quiet`: a test holds back the word that the video shows another tab now, and says it itself with `tell`. */
  /** `alone`: the computer's end takes no place in the relay (as if it could not reach it), so only a direct way leads to it. */
  const play = { quiet: false, alone: false, last: null as { id: string; view: string } | null, tell: () => Promise.resolve() };
  const pictured = async (id: string, view: string) => {
    play.last = { id, view };
    if (!play.quiet) await peer.say(id, JSON.stringify({ pictured: view })).catch(() => {});
  };
  play.tell = async () => {
    if (play.last) await peer.say(play.last.id, JSON.stringify({ pictured: play.last.view }));
  };
  const heard = async (msg: ServerToComputer) => {
    if (msg.t === "view.start") send({ t: "view.state", id: msg.id, state: "live" });
    else if (msg.t === "stream.offer" && msg.view !== undefined) {
      const sdp = await peer.answer(msg.id, msg.sdp, play.alone ? [] : relayIce(host, msg.relay));
      send({ t: "stream.answer", id: msg.id, sdp });
      await pictured(msg.id, msg.view);
    } else if (msg.t === "stream.view") await pictured(msg.id, msg.view);
  };
  return Object.assign(heard, { play });
}

/** The input a view sent for a bot's browser, as the computer's end got it: each with its place counted in a page of this size. */
export async function browserInputs(peer: VideoPeer, page = { width: 1280, height: 800 }) {
  return (await peer.arrived()).flatMap(([, , data]) => {
    if (typeof data !== "string") return [];
    const said = JSON.parse(data) as { kind: string; x?: number; y?: number; w?: number; h?: number } & Record<string, unknown>;
    const { w, h, ...input } = said;
    if (typeof input.x !== "number" || typeof input.y !== "number" || !w || !h) return [input];
    return [{ ...input, x: Math.round((input.x * page.width) / w), y: Math.round((input.y * page.height) / h) }];
  }) as {
    kind: string;
    x: number;
    y: number;
    button?: string;
    count?: number;
    mods?: string[];
    dx: number;
    dy: number;
    text: string;
    key: string;
  }[];
}

/**
 * A viewer of a bot's browser with nothing of the web app around it: a page that offers as the
 * web app's view does and keeps the newest picture that arrived, so a test can read what the
 * video really shows.
 */
export async function videoViewer(browser: Browser, ice: RTCIceServer[] = [], relayOnly = false) {
  const page: Page = await browser.newPage();
  const offer = await page.evaluate(
    async ([pointerName, keysName, servers, only]) => {
      const w = window as any;
      const pc = new RTCPeerConnection({
        iceServers: servers as RTCIceServer[],
        ...(only ? { iceTransportPolicy: "relay" as const } : {}),
      });
      w.pc = pc;
      pc.addTransceiver("video", { direction: "recvonly" });
      pc.addTransceiver("audio", { direction: "recvonly" });
      w.pointer = pc.createDataChannel(pointerName, { ordered: false, maxRetransmits: 0 });
      w.keys = pc.createDataChannel(keysName);
      w.told = [] as string[];
      w.keys.onmessage = (e: MessageEvent) => w.told.push(String(e.data));
      w.seen = 0;
      pc.ontrack = (e) => {
        if (e.track.kind !== "video") return;
        try {
          (e.receiver as any).jitterBufferTarget = 0;
        } catch {}
        const reader = new w.MediaStreamTrackProcessor({ track: e.track }).readable.getReader();
        (async () => {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) return;
            w.newest?.close();
            w.newest = value;
            w.seen++;
          }
        })();
      };
      // The colour at a place of the newest picture, and its size.
      w.look = (x: number, y: number) => {
        const f = w.newest;
        if (!f) return null;
        const c = new OffscreenCanvas(f.displayWidth, f.displayHeight);
        const g = c.getContext("2d") as OffscreenCanvasRenderingContext2D;
        g.drawImage(f, 0, 0);
        const [r, gr, b] = g.getImageData(x, y, 1, 1).data;
        return {
          width: f.displayWidth,
          height: f.displayHeight,
          colour:
            (r as number) > 150
              ? (b as number) > 150
                ? "white"
                : (gr as number) > 150
                  ? "yellow"
                  : "red"
              : (b as number) > 150
                ? "blue"
                : "dark",
        };
      };
      await pc.setLocalDescription(await pc.createOffer());
      const until = Date.now() + 2000;
      while (pc.iceGatheringState !== "complete" && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
      return pc.localDescription?.sdp ?? "";
    },
    [POINTER_CHANNEL, KEYS_CHANNEL, ice, relayOnly] as const,
  );
  return {
    page,
    offer,
    answer: (sdp: string) => page.evaluate((s) => (window as any).pc.setRemoteDescription({ type: "answer", sdp: s }), sdp),
    seen: () => page.evaluate(() => (window as any).seen as number),
    look: (x = 20, y = 20) =>
      page.evaluate(([X, Y]) => (window as any).look(X, Y) as { width: number; height: number; colour: string } | null, [x, y] as const),
    told: () => page.evaluate(() => (window as any).told as string[]),
    /** Says something on one of the connection's channels, as the view does for the owner's mouse and keyboard. */
    says: (text: string, channel: "keys" | "pointer" = "keys") =>
      page.evaluate(([t, c]) => (window as any)[c].send(t), [text, channel] as const),
    state: () => page.evaluate(() => (window as any).pc.connectionState as string),
    stats: () =>
      page.evaluate(async () => {
        const all = [...(await (window as any).pc.getStats()).values()] as any[];
        const video = all.find((r) => r.type === "inbound-rtp" && r.kind === "video");
        return {
          codec: String(all.find((r) => r.id === video?.codecId)?.mimeType ?? ""),
          waitMs: video?.jitterBufferEmittedCount ? (video.jitterBufferDelay / video.jitterBufferEmittedCount) * 1000 : -1,
          // The sum of what each picture waited before it was shown, in seconds, and how many there were.
          waited: Number(video?.jitterBufferDelay ?? 0),
          shown: Number(video?.jitterBufferEmittedCount ?? 0),
        };
      }),
  };
}

export type VideoViewer = Awaited<ReturnType<typeof videoViewer>>;

/**
 * Watches a bot's browser through a real server, as a device of its owner does: the view's
 * socket (with the owner's cookie), and for each video the server offers, a viewer that offers
 * for it and takes the computer's answer.
 */
export function watchThrough(
  appUrl: string,
  cookie: string,
  botId: string,
  browser: Browser,
  opts: { tab?: string; relayOnly?: boolean } = {},
) {
  const got: any[] = [];
  const state: { viewer: VideoViewer | null } = { viewer: null };
  const ws = new WebSocket(`${appUrl.replace("http", "ws")}/api/bots/${botId}/view?source=browser${opts.tab ? `&tab=${opts.tab}` : ""}`, {
    headers: { cookie, origin: appUrl },
  } as any);
  ws.onmessage = async (ev) => {
    const m = JSON.parse(String(ev.data));
    got.push(m);
    const video = m.type === "started" ? m.video : m.type === "video" ? m : null;
    if (video) {
      const old = state.viewer;
      state.viewer = null;
      await old?.page.close().catch(() => {});
      const viewer = await videoViewer(browser, relayIce(new URL(appUrl).hostname, video.relay ?? null), opts.relayOnly === true);
      state.viewer = viewer;
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "offer", sdp: viewer.offer }));
    } else if (m.type === "answer") await state.viewer?.answer(String(m.sdp));
  };
  return {
    ws,
    got,
    /** The viewer of the video it has now (a new one each time the server asks for a new offer). */
    viewer: () => state.viewer,
    /** The newest picture, once there is one. */
    look: async (x = 20, y = 20) => (await state.viewer?.look(x, y).catch(() => null)) ?? null,
    close: () => ws.close(),
  };
}
