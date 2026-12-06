// A desktop watched as video (the canvas's "Live view as video" board): this device's side of
// the connection. The video comes from the computer itself, directly when the two find a way
// to each other, otherwise through the server's relay; mouse and keyboard go back the same
// way, on two channels of the same connection. The server only passes on this side's offer
// and the computer's answer.
//
// The offer is sent once this side knows all its own addresses, its place in the relay among
// them: the other side learns addresses only from the offer, and the relay hands data only
// between two sides that know each other's place.

import type { RelaySide } from "../shared/protocol.ts";
import { relayIce } from "../shared/relay-ice.ts";
import { keyStroke, modifierKeys, mouseButton, pointerAt, textPackets, wheel, wheelAcross, wheelAmount } from "./stream-input.ts";

/** How long this side may take to find its own addresses before it offers what it has. */
const GATHER_MS = 2000;

/** What the view sends while its owner is in control, in the picture's own coordinates. */
export type ScreenInput =
  | { kind: "move"; x: number; y: number }
  | { kind: "down" | "up" | "click"; x: number; y: number; button?: "left" | "right"; count?: number; mods?: string[] }
  | { kind: "scroll"; x: number; y: number; dx: number; dy: number }
  | { kind: "key"; key: string }
  | { kind: "type"; text: string };

export interface ScreenVideo {
  /** The computer's answer to this side's offer. */
  answer(sdp: string): void;
  /** Mouse or keyboard, for a picture of this size. */
  input(input: ScreenInput, size: { width: number; height: number }): void;
  close(): void;
}

export interface ScreenVideoOptions {
  relay: RelaySide | null;
  /** Forbid every direct way (tests). */
  relayOnly?: boolean;
  /** This side's offer, for the server to pass on. */
  offer: (sdp: string) => void;
  /** The video, once the computer sends it. */
  onVideo: (stream: MediaStream) => void;
  /** The connection could not be made, or broke for good. */
  onLost: () => void;
}

export function watchScreen(opts: ScreenVideoOptions): ScreenVideo {
  const pc = new RTCPeerConnection({
    iceServers: relayIce(location.hostname, opts.relay),
    ...(opts.relayOnly ? { iceTransportPolicy: "relay" as const } : {}),
  });
  let closed = false;
  // What the other side sends: video, and sound (asked for because the other side expects it; the view plays none).
  pc.addTransceiver("video", { direction: "recvonly" });
  pc.addTransceiver("audio", { direction: "recvonly" });
  // Where the pointer is may be lost on the way: the next place is already coming.
  const pointer = pc.createDataChannel("moonlight.control.pointer", { ordered: false, maxRetransmits: 0 });
  // Everything else arrives, and in order: a button that went down comes up, a click lands where the pointer was put.
  const keys = pc.createDataChannel("moonlight.control.keys");
  /** The modifiers that went down with a press, let go with its release. */
  let held: string[] = [];

  pc.ontrack = (e) => {
    if (e.track.kind !== "video") return;
    // Shown as it arrives: nothing is held back to smooth it.
    try {
      (e.receiver as RTCRtpReceiver & { jitterBufferTarget?: number }).jitterBufferTarget = 0;
    } catch {}
    opts.onVideo(e.streams[0] ?? new MediaStream([e.track]));
  };
  pc.onconnectionstatechange = () => {
    if (!closed && (pc.connectionState === "failed" || pc.connectionState === "closed")) opts.onLost();
  };

  void (async () => {
    await pc.setLocalDescription(await pc.createOffer());
    const until = Date.now() + GATHER_MS;
    while (pc.iceGatheringState !== "complete" && Date.now() < until && !closed) await new Promise((r) => setTimeout(r, 30));
    if (!closed && pc.localDescription) opts.offer(pc.localDescription.sdp);
  })().catch(() => !closed && opts.onLost());

  const reliably = (packets: Uint8Array[]) => {
    if (keys.readyState !== "open") return;
    for (const p of packets) keys.send(p as Uint8Array<ArrayBuffer>);
  };

  return {
    answer(sdp) {
      if (closed) return;
      pc.setRemoteDescription({ type: "answer", sdp }).catch(() => !closed && opts.onLost());
    },
    input(input, size) {
      if (closed) return;
      const here = "x" in input ? pointerAt(input.x, input.y, size.width, size.height) : null;
      if (input.kind === "move") {
        if (here && pointer.readyState === "open") pointer.send(here as Uint8Array<ArrayBuffer>);
      } else if (input.kind === "down") {
        held = input.mods ?? [];
        reliably([here as Uint8Array, ...modifierKeys(true, held), mouseButton(true, input.button ?? "left")]);
      } else if (input.kind === "up") {
        reliably([here as Uint8Array, mouseButton(false, input.button ?? "left"), ...modifierKeys(false, held)]);
        held = [];
      } else if (input.kind === "click") {
        reliably([here as Uint8Array, mouseButton(true, input.button ?? "left"), mouseButton(false, input.button ?? "left")]);
      } else if (input.kind === "scroll") {
        // Down on this device is less than zero for the wheel there; to the right is more on both.
        const [up, across] = [wheelAmount(-input.dy), wheelAmount(input.dx)];
        reliably([here as Uint8Array, ...(up ? [wheel(up)] : []), ...(across ? [wheelAcross(across)] : [])]);
      } else if (input.kind === "key") reliably(keyStroke(input.key));
      else if (input.kind === "type") reliably(textPackets(input.text));
    },
    close() {
      if (closed) return;
      closed = true;
      pc.close();
    },
  };
}
