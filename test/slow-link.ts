// A slow, lossy link for tests: a relay in front of a test server that limits speed, adds
// delay and cuts connections. Every test before it ran on localhost, where nothing waits; the
// developer's relayed link carried 8 KB a second with 0.6 s per round trip, and the app
// broke there in ways no test had seen (LESSONS.md, "The app was never tried on a slow link").
//
// It works below HTTP, so pages, requests and the live socket all go through it:
//
//   const link = await slowLink(app.url);
//   await page.goto(link.url);     // fast, to get the app itself
//   link.set(RELAYED);             // from here on, the developer's link
//   link.cut();                    // every connection breaks now; new ones work
//
// Both directions share the speed, as on a real link: a big answer holds up a small one.

import type { Socket } from "bun";

export interface LinkSpeed {
  /** Bytes a second in each direction, shared by all connections. */
  bytesPerSecond: number;
  /** Added to every round trip (half on the way there, half on the way back). */
  delayMs: number;
}

export const FAST: LinkSpeed = { bytesPerSecond: Number.POSITIVE_INFINITY, delayMs: 0 };
/** The developer's link through a faraway relay, as measured on 4 Dec 2026. */
export const RELAYED: LinkSpeed = { bytesPerSecond: 8000, delayMs: 600 };

export interface SlowLink {
  /** The server's address through the link. */
  url: string;
  /** Bytes carried so far: `down` to the app, `up` to the server. */
  bytes: { down: number; up: number };
  /** Connections opened so far. */
  connections: number;
  set(speed: LinkSpeed): void;
  /** Starts counting again. */
  reset(): void;
  /** Breaks every connection now; what was on its way is lost. New ones work. */
  cut(): void;
  /** Breaks every connection and refuses new ones, until `up()`. */
  down(): void;
  up(): void;
  /** How long `bytes` take on a link of this speed, in seconds. */
  secondsFor(bytes: number, speed?: LinkSpeed): number;
  stop(): void;
}

type Way = "down" | "up";

interface Half {
  queue: { at: number; data: Uint8Array }[];
  to: Socket<Conn> | null;
  /** The sender is done: close the receiver once the queue is empty. */
  closing: boolean;
}

interface Conn {
  client: Socket<Conn> | null;
  server: Socket<Conn> | null;
  /** From the server to the app, and from the app to the server. */
  down: Half;
  up: Half;
  dead: boolean;
}

/** At most this much is let through at once, so a waiting small answer gets its turn. */
const SLICE = 4096;
const TICK_MS = 10;

export async function slowLink(target: string, speed: LinkSpeed = FAST): Promise<SlowLink> {
  const to = new URL(target);
  const conns = new Set<Conn>();
  let now = speed;
  let refusing = false;
  const allowance: Record<Way, number> = { down: 0, up: 0 };
  let last = performance.now();
  let turn = 0;

  const drop = (c: Conn) => {
    if (c.dead) return;
    c.dead = true;
    conns.delete(c);
    c.down.queue = [];
    c.up.queue = [];
    c.client?.terminate();
    c.server?.terminate();
  };

  const link: SlowLink = {
    url: "",
    bytes: { down: 0, up: 0 },
    connections: 0,
    set(s) {
      now = s;
      allowance.down = 0;
      allowance.up = 0;
    },
    reset() {
      link.bytes.down = 0;
      link.bytes.up = 0;
      link.connections = 0;
    },
    cut() {
      for (const c of [...conns]) drop(c);
    },
    down() {
      refusing = true;
      link.cut();
    },
    up() {
      refusing = false;
    },
    secondsFor: (bytes, s = RELAYED) => bytes / s.bytesPerSecond,
    stop() {
      clearInterval(timer);
      link.cut();
      listener.stop(true);
    },
  };

  /** Lets through what the speed allows of what has waited long enough. */
  const pump = () => {
    const t = performance.now();
    const dt = (t - last) / 1000;
    last = t;
    for (const way of ["down", "up"] as const) {
      // Unused speed does not pile up beyond a quarter of a second.
      allowance[way] = Number.isFinite(now.bytesPerSecond)
        ? Math.min(allowance[way] + now.bytesPerSecond * dt, Math.max(SLICE, now.bytesPerSecond / 4))
        : Number.POSITIVE_INFINITY;
      const list = [...conns];
      let moved = true;
      // Connections take turns, a slice each, until the speed is used up or nothing waits.
      while (moved && allowance[way] >= 1) {
        moved = false;
        for (let i = 0; i < list.length && allowance[way] >= 1; i++) {
          const c = list[(i + turn) % list.length];
          const half = c[way];
          const head = half.queue[0];
          if (c.dead || !half.to || !head || head.at > t) continue;
          const n = Math.min(head.data.length, SLICE, Math.floor(allowance[way]));
          const wrote = half.to.write(head.data, 0, n);
          if (wrote <= 0) continue;
          allowance[way] -= wrote;
          link.bytes[way] += wrote;
          if (wrote >= head.data.length) half.queue.shift();
          else head.data = head.data.subarray(wrote);
          moved = true;
        }
      }
      for (const c of list) {
        const half = c[way];
        if (!c.dead && half.closing && half.to && half.queue.length === 0) {
          half.to.end();
          half.closing = false;
        }
      }
    }
    turn++;
  };

  const take = (c: Conn, way: Way, data: Uint8Array) => {
    if (c.dead) return;
    // The bytes are ours only during this call: keep a copy.
    c[way].queue.push({ at: performance.now() + now.delayMs / 2, data: new Uint8Array(data) });
    if (!Number.isFinite(now.bytesPerSecond) && now.delayMs === 0) pump();
  };

  const listener = Bun.listen<Conn>({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open(client) {
        if (refusing) return client.terminate();
        link.connections++;
        const c: Conn = {
          client,
          server: null,
          down: { queue: [], to: client, closing: false },
          up: { queue: [], to: null, closing: false },
          dead: false,
        };
        client.data = c;
        conns.add(c);
        Bun.connect<Conn>({
          hostname: to.hostname,
          port: Number(to.port),
          data: c,
          socket: {
            data: (_s, data) => take(c, "down", data),
            close: () => {
              c.server = null;
              if (c.dead) return;
              // What the server already sent still arrives, then the app's side closes.
              c.up.queue = [];
              c.up.to = null;
              c.down.closing = true;
            },
            error: () => drop(c),
          },
        }).then(
          (server) => {
            if (c.dead) return server.terminate();
            c.server = server;
            c.up.to = server;
          },
          () => drop(c),
        );
      },
      data: (client, data) => take(client.data, "up", data),
      close(client) {
        const c = client.data;
        if (!c) return;
        c.client = null;
        if (c.dead) return;
        c.down.queue = [];
        c.down.to = null;
        c.up.closing = true;
        if (!c.server && !c.up.queue.length) drop(c);
      },
      error: (client) => client.data && drop(client.data),
    },
  });
  // Closed on both sides: nothing left to carry.
  const timer = setInterval(() => {
    pump();
    for (const c of conns) if (!c.client && !c.server) drop(c);
  }, TICK_MS);
  link.url = `http://127.0.0.1:${listener.port}`;
  return link;
}
