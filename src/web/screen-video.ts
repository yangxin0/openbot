// A screen watched as video (the canvas's "Live view as video" board): this device's side of
// the connection, for a computer's desktop and for a bot's browser alike. The video comes from
// the computer itself, directly when the two find a way to each other, otherwise through the
// server's relay; mouse and keyboard go back the same way, on two channels of the same
// connection. The server only passes on this side's offer and the computer's answer.
//
// The offer is sent once this side knows all its own addresses, its place in the relay among
// them: the other side learns addresses only from the offer, and the relay hands data only
// between two sides that know each other's place.
//
// What the two channels carry is OpenBot's own words for what a hand does
// (shared/view-input.ts), for a desktop and for a browser alike: the computer's agent checks
// them itself and applies them, only for whoever the server says is in control.

import type { RelaySide } from "../shared/protocol.ts";
import { relayIce } from "../shared/relay-ice.ts";
import { KEYS_CHANNEL, POINTER_CHANNEL, picturedView, type ViewInput, withSize } from "../shared/view-input.ts";

/** How long this side may take to find its own addresses before it offers what it has. */
const GATHER_MS = 2000;
/** How long the two may take to find a way to each other once the computer has answered. */
const FIND_MS = 15_000;

/** What the view sends while its owner is in control, in the picture's own coordinates. */
export type ScreenInput = ViewInput;

export interface ScreenVideo {
  /** The computer's answer to this side's offer. */
  answer(sdp: string): void;
  /** Mouse or keyboard, for a picture of this size. */
  input(input: ScreenInput, size: { width: number; height: number }): void;
  close(): void;
}

export interface ScreenVideoOptions {
  /** Whose screen it is: that decides what takes the mouse and keyboard on the other side. */
  source: "browser" | "desktop";
  relay: RelaySide | null;
  /** Forbid every direct way (tests). */
  relayOnly?: boolean;
  /** This side's offer, for the server to pass on. */
  offer: (sdp: string) => void;
  /** The video, once the computer sends it. */
  onVideo: (stream: MediaStream) => void;
  /** The connection broke for good, or no way to the computer was found at all ("none"). */
  onLost: (why: "broke" | "none") => void;
  /** A browser's video shows this view (this tab) now: said once each time it changes. */
  onPictured?: (view: string) => void;
}

export function watchScreen(opts: ScreenVideoOptions): ScreenVideo {
  const pc = new RTCPeerConnection({
    iceServers: relayIce(location.hostname, opts.relay),
    ...(opts.relayOnly ? { iceTransportPolicy: "relay" as const } : {}),
  });
  let closed = false;
  // What the other side sends: video.
  pc.addTransceiver("video", { direction: "recvonly" });
  const browser = opts.source === "browser";
  // Where the pointer is may be lost on the way: the next place is already coming.
  const pointer = pc.createDataChannel(POINTER_CHANNEL, { ordered: false, maxRetransmits: 0 });
  // Everything else arrives, and in order: a button that went down comes up, a click lands where the pointer was put.
  const keys = pc.createDataChannel(KEYS_CHANNEL);
  keys.onmessage = (e) => {
    const view = browser ? picturedView(e.data) : null;
    if (view !== null && !closed) opts.onPictured?.(view);
  };

  pc.ontrack = (e) => {
    if (e.track.kind !== "video") return;
    // Shown as it arrives: nothing is held back to smooth it.
    try {
      (e.receiver as RTCRtpReceiver & { jitterBufferTarget?: number }).jitterBufferTarget = 0;
    } catch {}
    opts.onVideo(e.streams[0] ?? new MediaStream([e.track]));
  };
  /** It stood once: what ends it then is a break, not a way that was never found. */
  let stood = false;
  let finding: ReturnType<typeof setTimeout> | undefined;
  pc.onconnectionstatechange = () => {
    if (closed) return;
    if (pc.connectionState === "connected") {
      stood = true;
      clearTimeout(finding);
    } else if (pc.connectionState === "failed" || pc.connectionState === "closed") opts.onLost(stood ? "broke" : "none");
  };

  void (async () => {
    await pc.setLocalDescription(await pc.createOffer());
    const until = Date.now() + GATHER_MS;
    while (pc.iceGatheringState !== "complete" && Date.now() < until && !closed) await new Promise((r) => setTimeout(r, 30));
    if (!closed && pc.localDescription) opts.offer(pc.localDescription.sdp);
  })().catch(() => !closed && opts.onLost("none"));

  return {
    answer(sdp) {
      if (closed) return;
      pc.setRemoteDescription({ type: "answer", sdp }).catch(() => !closed && opts.onLost("none"));
      // A view never just waits: tries that are never answered do not say so by themselves for a long time.
      clearTimeout(finding);
      finding = setTimeout(() => !closed && !stood && opts.onLost("none"), FIND_MS);
    },
    input(input, size) {
      if (closed) return;
      // The agent on the other side takes it as it is said here, with the size its place counts in.
      const channel = input.kind === "move" ? pointer : keys;
      if (channel.readyState === "open") channel.send(withSize(input, size));
    },
    close() {
      if (closed) return;
      closed = true;
      clearTimeout(finding);
      pc.close();
    },
  };
}
