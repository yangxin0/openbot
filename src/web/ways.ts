// Is there a direct way between this device and each of your computers? (The canvas's "Live
// view as video" board, "How a view starts".)
//
// Found out when the app starts, when its network changes and when a computer comes on, so
// that a view opened later knows which way its video takes: direct, or through the server's
// relay from its first moment. Finding out needs no video. The app makes the beginning of a
// connection as for any direct one (its offer says every address it has, also the one the
// server sees it at), the computer answers with its own, and both try them all at once; the
// app only watches whether one of its tries is answered, and ends it.
//
// What is found is kept in memory on this device and nowhere else, and nothing on screen
// says it. A computer that cannot be asked (off, an older agent) has no answer: its views
// try every way, as they would without any of this.

import { api } from "../client/api.ts";
import type { ComputerDTO } from "../shared/api.ts";

export type Way = "direct" | "server";

/** How long this device's addresses may take to be known, and how long a direct way may take to answer. */
const GATHER_MS = 1500;
const FIND_MS = 4000;

const found = new Map<string, Way>();
/** Computers waiting for their check, in order; `running`: the one being checked now. */
const queue: string[] = [];
let running: string | null = null;
/** Asked again while it ran (the network changed meanwhile): once more when it is done. */
const again = new Set<string>();
let relay: Promise<{ port: number }> | null = null;

/** The way found to a computer, or null when it is not known (yet). */
export const wayTo = (computerId: string | undefined): Way | null => (computerId ? (found.get(computerId) ?? null) : null);

/** Checks the way to every computer that is on and can be asked: the app started, or its network changed. */
export function checkWays(computers: ComputerDTO[]) {
  for (const c of computers) checkWay(c);
}

/** Checks the way to one computer; one that is off or cannot be asked has none on record. */
export function checkWay(c: ComputerDTO) {
  if (!c.online || !c.capabilities.way || typeof RTCPeerConnection === "undefined") return void found.delete(c.id);
  if (running === c.id) return void again.add(c.id);
  if (!queue.includes(c.id)) queue.push(c.id);
  void next();
}

/** Signed out, or another server: nothing found is kept. */
export function forgetWays() {
  found.clear();
  queue.length = 0;
  again.clear();
  relay = null;
}

async function next() {
  if (running !== null) return;
  const id = queue.shift();
  if (id === undefined) return;
  running = id;
  try {
    const way = await find(id);
    if (way) found.set(id, way);
    else found.delete(id);
  } finally {
    running = null;
    if (again.delete(id) && !queue.includes(id)) queue.push(id);
    void next();
  }
}

/** One check: "direct" when a try of this device's was answered by the computer, "server" when none was; null when it could not be asked. */
async function find(computerId: string): Promise<Way | null> {
  let pc: RTCPeerConnection | null = null;
  try {
    // Where to ask "at which address do you see me?": the server's relay. Asked once.
    relay ??= api.get<{ port: number }>("/api/relay");
    const { port } = await relay.catch(() => {
      relay = null;
      return { port: 0 };
    });
    pc = new RTCPeerConnection({ iceServers: port ? [{ urls: `stun:${location.hostname}:${port}` }] : [] });
    const conn = pc;
    conn.createDataChannel("way");
    await conn.setLocalDescription(await conn.createOffer());
    const until = Date.now() + GATHER_MS;
    while (conn.iceGatheringState !== "complete" && Date.now() < until) await new Promise((r) => setTimeout(r, 30));
    const answer = await api.post<{ sdp: string }>(`/api/computers/${computerId}/way-checks`, { sdp: conn.localDescription?.sdp ?? "" });
    await conn.setRemoteDescription({ type: "answer", sdp: answer.sdp });
    return await new Promise<Way>((resolve) => {
      const timer = setTimeout(() => resolve("server"), FIND_MS);
      const look = () => {
        const s = conn.iceConnectionState;
        if (s !== "connected" && s !== "completed" && s !== "failed") return;
        clearTimeout(timer);
        resolve(s === "failed" ? "server" : "direct");
      };
      conn.addEventListener("iceconnectionstatechange", look);
      look();
    });
  } catch {
    // Not asked (the computer went off, the server was not reached): not known.
    return null;
  } finally {
    pc?.close();
  }
}
