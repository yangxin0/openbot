// A link: a direct connection between one of a person's devices and one of their computers,
// for the live view as video (the canvas's "Live view as video" board). Both ends build the
// same settings from what the server tells them.

import type { LinkRelay } from "./protocol.ts";

/** The settings of a WebRTC connection (the part of RTCConfiguration that is used). */
export interface LinkIce {
  iceServers: { urls: string; username?: string; credential?: string }[];
  iceTransportPolicy?: "relay";
}

/**
 * Where an end asks "at which address do you see me?" and where it sends when no direct way
 * exists: the server's relay, on the host this end already reaches the server at (as a URL
 * writes it: an IPv6 address in brackets). Without a relay only the ends' own addresses are
 * tried. `relayOnly` forbids every direct way (tests).
 */
export function linkIce(host: string, relay: LinkRelay | null, relayOnly = false): LinkIce {
  if (!relay) return { iceServers: [] };
  return {
    iceServers: [
      { urls: `stun:${host}:${relay.port}` },
      { urls: `turn:${host}:${relay.port}?transport=udp`, username: relay.username, credential: relay.credential },
    ],
    ...(relayOnly ? { iceTransportPolicy: "relay" as const } : {}),
  };
}

/** What the two ends say to each other on a link's channel. */
export type LinkMessage = { t: "ping"; n: number } | { t: "pong"; n: number };

/** The name of a link's one channel for messages. */
export const LINK_CHANNEL = "openbot";
