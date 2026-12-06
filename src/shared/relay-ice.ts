// What a side of a live view gives its WebRTC connection so that it can use the server's
// relay (the canvas's "Live view as video" board): where to ask "at which address do you see
// me?", and where to send when no direct way exists, with this side's own name and password.

import type { RelaySide } from "./protocol.ts";

export interface RelayIce {
  urls: string[];
  username?: string;
  credential?: string;
}

/**
 * The relay is on the host this side already reaches the server at (as a URL writes it: an
 * IPv6 address in brackets). A server without a relay gives nothing: only the two sides' own
 * addresses are tried then.
 */
export function relayIce(host: string, relay: RelaySide | null): RelayIce[] {
  if (!relay) return [];
  const { username, credential } = relay;
  const ways: RelayIce[] = [];
  if (relay.port) ways.push({ urls: [`stun:${host}:${relay.port}`, `turn:${host}:${relay.port}?transport=udp`], username, credential });
  // An entry of its own: a side that cannot speak to a relay over TCP then loses only this one.
  if (relay.tcpPort) ways.push({ urls: [`turn:${host}:${relay.tcpPort}?transport=tcp`], username, credential });
  return ways;
}
