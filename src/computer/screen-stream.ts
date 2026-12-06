// The live view of this computer's desktop, as video (the canvas's "Live view as video"
// board). Two programs that ship with OpenBot make it, unchanged, and run only while someone
// watches:
//
//   Sunshine       captures the screen, encodes it with the system's own video encoder and
//                  applies the mouse and keyboard;
//   Moonlight Web  sends that video to the owner's view over WebRTC.
//
// Both listen on this computer alone (its loopback address), on ports chosen here, with
// passwords that are made at every start and kept in memory. Their settings and state live in
// a folder that is emptied at every start. A view asks for the stream with an offer (what it
// can receive, and its addresses); the answer comes from Moonlight Web, which reaches the view
// directly or through the server's relay, whose names it is given for this view alone.

import { appendFileSync, chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";

/** Where the two programs are on this computer. */
export interface StreamPrograms {
  sunshine: string;
  moonlightWeb: string;
}

/** Where a side asks for its address and what it sends through when no direct way exists. */
export interface StreamIce {
  urls: string[];
  username?: string;
  credential?: string;
}

/** The picture asked for: its size, how many a second, and how much data a second at most. */
export interface StreamMode {
  width: number;
  height: number;
  fps: number;
  kbps: number;
}

export interface ScreenStreamOptions {
  /** How long the programs stay after the last view left (one that is opened again finds them running). */
  idleMs?: number;
  /** How long a program may take to answer after it was started. */
  startMs?: number;
  /** Told when the programs stopped by themselves: these views have no stream any more. */
  onEnded?: (ids: string[], reason: string) => void;
}

const IDLE_MS = 60_000;
const START_MS = 30_000;
const USER = "openbot";
const HOST = "127.0.0.1";

const text = (err: unknown) => (err instanceof Error ? err.message.split("\n")[0] : String(err));
const secret = () => crypto.getRandomValues(new Uint8Array(18)).reduce((s, b) => s + b.toString(16).padStart(2, "0"), "");

/**
 * The programs as OpenBot ships them: named by OPENBOT_STREAM_RUNTIME, or in `stream-runtime`
 * beside the agent's own program (where the desktop app packs both). Null when they are not there.
 */
export function findStreamPrograms(env: Record<string, string | undefined>, platform: string, execPath: string): StreamPrograms | null {
  for (const dir of [env.OPENBOT_STREAM_RUNTIME, join(dirname(execPath), "stream-runtime")]) {
    if (!dir) continue;
    const exe = platform === "win32" ? ".exe" : "";
    const sunshine =
      platform === "darwin"
        ? join(dir, "sunshine", "Sunshine.app", "Contents", "MacOS", "sunshine")
        : join(dir, "sunshine", `sunshine${exe}`);
    const moonlightWeb = join(dir, "moonlight-web", `web-server${exe}`);
    if (existsSync(sunshine) && existsSync(moonlightWeb)) return { sunshine, moonlightWeb };
  }
  return null;
}

/**
 * Writes what to stream into a view's offer, as Moonlight Web reads it (its `x-moonlight-*`
 * lines, before the first media section). The computer's own sound keeps playing there.
 */
export function withStreamOptions(sdp: string, hostId: number, appId: number, mode: StreamMode): string {
  const lines = [
    `a=x-moonlight-host-id:${hostId}`,
    `a=x-moonlight-app-id:${appId}`,
    `a=x-moonlight-mode:${mode.width}x${mode.height}x${mode.fps}`,
    `a=x-moonlight-bitrate:${mode.kbps}`,
    "a=x-moonlight-hdr:0",
    "a=x-moonlight-local-audio-play-mode:1",
  ];
  const at = sdp.search(/^m=/m);
  if (at < 0) throw new Error("the offer names nothing to receive");
  return `${sdp.slice(0, at)}${lines.join("\r\n")}\r\n${sdp.slice(at)}`;
}

/** The most 16 × 16 blocks a picture may have for the video kind every viewer plays (H.264, level 4.2) at 60 a second. */
const MAX_BLOCKS = 8704;

/**
 * The picture to ask for, for a screen of this many real pixels: the screen's own shape, as
 * big as the encoder takes at 60 a second, and never bigger than the screen. A size the
 * system's encoder does not take is refused without a word: no picture ever comes. Measured
 * with Sunshine on a Mac: 1920 × 1248 (too many blocks) and 1840 × 1194 (a height that is no
 * multiple of four) gave none; 1840 × 1196, 1838 × 1192 and 1920 × 1080 gave 60 a second.
 */
export function streamMode(screen: { width: number; height: number }): StreamMode {
  const blocks = (w: number, h: number) => Math.ceil(w / 16) * Math.ceil(h / 16);
  let width = Math.max(16, Math.floor(screen.width / 4) * 4);
  let height = Math.max(16, Math.floor(screen.height / 4) * 4);
  if (blocks(width, height) > MAX_BLOCKS) {
    const shape = screen.width / screen.height;
    // The widest whole number of blocks that fits, and the height that keeps the shape.
    width = Math.floor((screen.width * Math.sqrt((MAX_BLOCKS * 256) / (screen.width * screen.height))) / 16) * 16 + 16;
    do {
      width -= 16;
      height = Math.max(16, Math.round(width / shape / 4) * 4);
    } while (width > 16 && blocks(width, height) > MAX_BLOCKS);
  }
  return { width, height, fps: 60, kbps: 10_000 };
}

/** A TCP port nothing listens on right now. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, HOST, () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });
}

/** Whether a TCP port is free. */
function isFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = createServer();
    s.once("error", () => resolve(false));
    s.listen(port, HOST, () => s.close(() => resolve(true)));
  });
}

interface Running {
  procs: ReturnType<typeof Bun.spawn>[];
  /** Ends the programs if this process dies without doing so. */
  watcher: ReturnType<typeof Bun.spawn> | null;
  /** Moonlight Web on this computer, and the sign-in it gave. */
  web: string;
  cookie: string;
  hostId: number;
  appId: number;
  iceFile: string;
}

export class ScreenStream {
  private starting: Promise<Running> | null = null;
  private running: Running | null = null;
  /** The streams that run, by their view: where to end each. */
  private streams = new Map<string, string>();
  private idle: ReturnType<typeof setTimeout> | null = null;
  /** Counts the stops asked for: programs that were still starting then end themselves. */
  private stops = 0;
  /** The programs that were asked to end, until they have. */
  private ending: Promise<void> = Promise.resolve();

  constructor(
    private programs: StreamPrograms,
    /** The agent's own folder; the programs' settings and state go into `screen-stream` in it. */
    private home: string,
    private log: (line: string) => void = () => {},
    private opts: ScreenStreamOptions = {},
  ) {}

  /** Whether the two programs run (tests, and the agent's own words). */
  get active(): boolean {
    return this.running !== null;
  }

  /** Answers a view's offer with the stream of this desktop; starts the programs when they do not run. */
  async offer(id: string, sdp: string, ice: StreamIce[], mode: StreamMode): Promise<string> {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    try {
      const run = await this.ready();
      await this.end(id, false);
      // Moonlight Web asks for its relay names when a stream is asked for: these are for this view.
      writeFileSync(run.iceFile, JSON.stringify(ice), { mode: 0o600 });
      const res = await fetch(`${run.web}/api/host/stream/webrtc`, {
        method: "POST",
        headers: { "content-type": "application/sdp", cookie: run.cookie },
        body: withStreamOptions(sdp, run.hostId, run.appId, mode),
      });
      const answer = await res.text();
      if (res.status !== 201) throw new Error(`the stream was refused (${res.status}): ${answer.slice(0, 200)}`);
      const location = res.headers.get("location");
      if (location) this.streams.set(id, new URL(location, run.web).href);
      return answer;
    } finally {
      this.rest();
    }
  }

  /** A view left: its stream ends, and the programs a little after the last one. */
  async end(id: string, rest = true) {
    const location = this.streams.get(id);
    this.streams.delete(id);
    if (location && this.running) await fetch(location, { method: "DELETE", headers: { cookie: this.running.cookie } }).catch(() => {});
    if (rest) this.rest();
  }

  /**
   * Ends everything now (the agent stops, or lost its server). It is over when the programs are
   * gone, also for whoever asks a second time meanwhile: the agent leaves only after that, so
   * nothing of OpenBot runs on behind it. (Sunshine takes about two seconds to end.)
   */
  stopAll(): Promise<void> {
    this.stops++;
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    this.streams.clear();
    const run = this.running;
    this.running = null;
    this.starting = null;
    if (run) this.ending = stop(run.procs, run.watcher);
    return this.ending;
  }

  private rest() {
    if (this.streams.size > 0 || this.idle || (!this.running && !this.starting)) return;
    this.idle = setTimeout(() => {
      this.idle = null;
      if (this.streams.size === 0) void this.stopAll();
    }, this.opts.idleMs ?? IDLE_MS);
    this.idle.unref?.();
  }

  private ready(): Promise<Running> {
    this.starting ??= this.start().catch((err) => {
      this.starting = null;
      throw err;
    });
    return this.starting;
  }

  private async start(): Promise<Running> {
    const stops = this.stops;
    const dir = join(this.home, "screen-stream");
    // Nothing of an earlier run is trusted or kept: pairing and passwords are made anew.
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(join(dir, "sunshine"), { recursive: true, mode: 0o700 });
    mkdirSync(join(dir, "moonlight"), { recursive: true, mode: 0o700 });
    const procs: ReturnType<typeof Bun.spawn>[] = [];
    const startMs = this.opts.startMs ?? START_MS;
    const watcher = watch(join(dir, "pids"));
    try {
      const sunshine = await this.startSunshine(join(dir, "sunshine"), procs, startMs);
      const run = await this.startMoonlight(join(dir, "moonlight"), sunshine, procs, startMs, watcher);
      if (stops !== this.stops) throw new Error("it was stopped");
      this.running = run;
      // One that ends by itself takes the streams with it.
      for (const p of procs) void p.exited.then(() => this.gone(run));
      return run;
    } catch (err) {
      await stop(procs, watcher);
      throw new Error(`The programs that show this desktop could not start: ${text(err)}`);
    }
  }

  private gone(run: Running) {
    if (this.running !== run) return;
    const ids = [...this.streams.keys()];
    this.streams.clear();
    this.running = null;
    this.starting = null;
    void stop(run.procs, run.watcher);
    this.log("The programs that show this desktop stopped by themselves.");
    if (ids.length) this.opts.onEnded?.(ids, "The program that shows this desktop stopped.");
  }

  /** Starts Sunshine on a free family of ports and says its port and its password. */
  private async startSunshine(
    dir: string,
    procs: ReturnType<typeof Bun.spawn>[],
    startMs: number,
  ): Promise<{ port: number; password: string }> {
    // Sunshine takes one port and uses its neighbours (5 below to 21 above); all must be free.
    let port = 0;
    for (let tries = 0; tries < 20 && port === 0; tries++) {
      const base = 20_000 + Math.floor(Math.random() * 20_000);
      const used = await Promise.all([-5, 0, 1, 21].map((n) => isFree(base + n)));
      if (used.every(Boolean)) port = base;
    }
    if (port === 0) throw new Error("no free ports for Sunshine");
    const conf = join(dir, "sunshine.conf");
    const state = join(dir, "state.json");
    writeFileSync(
      conf,
      [
        `port = ${port}`,
        `bind_address = ${HOST}`,
        "address_family = ipv4",
        "upnp = off",
        "origin_web_ui_allowed = pc",
        `file_state = ${state}`,
        `credentials_file = ${state}`,
        `file_apps = ${join(dir, "apps.json")}`,
        `log_path = ${join(dir, "sunshine.log")}`,
        `pkey = ${join(dir, "key.pem")}`,
        `cert = ${join(dir, "cert.pem")}`,
        "min_log_level = info",
        "",
      ].join("\n"),
      { mode: 0o600 },
    );
    writeFileSync(join(dir, "apps.json"), JSON.stringify({ env: {}, apps: [{ name: "Desktop", "image-path": "desktop.png" }] }));
    const password = secret();
    const set = Bun.spawn([this.programs.sunshine, conf, "--creds", USER, password], {
      env: process.env,
      stdout: "ignore",
      stderr: "ignore",
    });
    if ((await set.exited) !== 0) throw new Error("Sunshine did not take its password");
    procs.push(
      Bun.spawn([this.programs.sunshine, conf], {
        env: process.env,
        stdout: Bun.file(join(dir, "out.log")),
        stderr: Bun.file(join(dir, "out.log")),
      }),
    );
    noted(dirname(dir), procs.at(-1));
    await answering(`http://${HOST}:${port}/serverinfo`, procs.at(-1), startMs, "Sunshine");
    return { port, password };
  }

  /** Starts Moonlight Web, signs in to it, and pairs it with Sunshine. */
  private async startMoonlight(
    dir: string,
    sunshine: { port: number; password: string },
    procs: ReturnType<typeof Bun.spawn>[],
    startMs: number,
    watcher: ReturnType<typeof Bun.spawn> | null,
  ): Promise<Running> {
    const config = join(dir, "config.json");
    const made = Bun.spawnSync([this.programs.moonlightWeb, "-c", config, "config", "generate"], {
      cwd: dirname(this.programs.moonlightWeb),
      stdout: "ignore",
      stderr: "pipe",
    });
    if (made.exitCode !== 0) throw new Error(`Moonlight Web did not write its settings: ${made.stderr.toString().trim().slice(0, 200)}`);
    const port = await freePort();
    const iceFile = join(dir, "ice.json");
    const script = join(dir, "ice.sh");
    writeFileSync(iceFile, "[]", { mode: 0o600 });
    writeFileSync(script, `#!/bin/sh\ncat '${iceFile.replaceAll("'", "'\\''")}'\n`, { mode: 0o700 });
    const c = (await Bun.file(config).json()) as Record<string, Record<string, unknown>>;
    c.data_storage = { ...c.data_storage, path: join(dir, "data.json") };
    // No address helper of anyone else's: the server's relay is the only one, named for each view.
    c.webrtc = { ...c.webrtc, ice_servers: [], ice_server_script: script, include_loopback_candidates: true };
    c.web_server = { ...c.web_server, bind_address: `${HOST}:${port}`, first_login_create_admin: true };
    c.moonlight = { ...c.moonlight, default_http_port: sunshine.port, pair_device_name: USER };
    writeFileSync(config, JSON.stringify(c));
    // The program made this file itself; it is this user's alone all the same.
    chmodSync(config, 0o600);
    procs.push(
      Bun.spawn([this.programs.moonlightWeb, "-c", config, "run"], {
        env: process.env,
        cwd: dirname(this.programs.moonlightWeb),
        stdout: Bun.file(join(dir, "out.log")),
        stderr: Bun.file(join(dir, "out.log")),
      }),
    );
    noted(dirname(dir), procs.at(-1));
    const web = `http://${HOST}:${port}`;
    await answering(`${web}/api/authenticate`, procs.at(-1), startMs, "Moonlight Web");

    // The first sign-in makes the one account; its password never leaves this process.
    const login = await fetch(`${web}/api/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: USER, password: secret() }),
    });
    const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    if (!login.ok || !cookie) throw new Error(`Moonlight Web refused the sign-in (${login.status})`);
    const json = { "content-type": "application/json", cookie };
    const added = await fetch(`${web}/api/host`, {
      method: "POST",
      headers: json,
      body: JSON.stringify({ address: HOST, http_port: sunshine.port }),
    });
    const hostId = Number(((await added.json().catch(() => null)) as { host?: { host_id?: number } } | null)?.host?.host_id);
    if (!added.ok || !Number.isFinite(hostId)) throw new Error(`Moonlight Web did not find Sunshine (${added.status})`);

    // Pairing: Moonlight Web shows a number, and Sunshine is told it through its own local page.
    const pairing = await fetch(`${web}/api/pair`, { method: "POST", headers: json, body: JSON.stringify({ host_id: hostId }) });
    const said = objects(pairing);
    const pin = ((await said.next()).value as { Pin?: string } | undefined)?.Pin;
    if (!pin) throw new Error("Moonlight Web gave no pairing number");
    const ui = `https://${HOST}:${sunshine.port + 1}/api/pin`;
    const auth = { authorization: `Basic ${btoa(`${USER}:${sunshine.password}`)}` };
    // Sunshine's local page has a certificate it made itself; it is this computer talking to itself.
    const tls = { tls: { rejectUnauthorized: false } } as RequestInit;
    let pairingId = "";
    for (let i = 0; i < 50 && !pairingId; i++) {
      const waiting = (await (await fetch(ui, { headers: auth, ...tls })).json().catch(() => null)) as {
        pairings?: { id: string; name: string }[];
      } | null;
      pairingId = waiting?.pairings?.find((p) => p.name === USER)?.id ?? "";
      if (!pairingId) await Bun.sleep(100);
    }
    const confirmed = await fetch(ui, {
      method: "POST",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ pin, name: USER, pairing_id: pairingId }),
      ...tls,
    });
    if (!confirmed.ok) throw new Error(`Sunshine refused the pairing (${confirmed.status})`);
    if (!((await said.next()).value as { Paired?: unknown } | undefined)?.Paired) throw new Error("the two programs did not pair");

    const apps = (await (await fetch(`${web}/api/apps?host_id=${hostId}`, { headers: { cookie } })).json().catch(() => null)) as {
      apps?: { app_id: number; title: string }[];
    } | null;
    const appId = apps?.apps?.find((a) => a.title === "Desktop")?.app_id;
    if (appId === undefined) throw new Error("Sunshine does not offer the desktop");
    return { procs, watcher, web, cookie, hostId, appId, iceFile };
  }
}

/** Waits until a program answers at `url` at all; fails when it ended or took too long. */
async function answering(url: string, proc: ReturnType<typeof Bun.spawn> | undefined, ms: number, name: string) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (proc && proc.exitCode !== null) throw new Error(`${name} ended at once (exit ${proc.exitCode})`);
    if (
      await fetch(url).then(
        () => true,
        () => false,
      )
    )
      return;
    await Bun.sleep(100);
  }
  throw new Error(`${name} did not answer within ${Math.round(ms / 1000)} s`);
}

/** The JSON objects of an answer that sends several, one after another as they come. */
async function* objects(res: Response): AsyncGenerator<unknown> {
  const reader = res.body?.getReader();
  if (!reader) return;
  const decoder = new TextDecoder();
  let buffered = "";
  for (;;) {
    const { value, done } = await reader.read();
    buffered += decoder.decode(value, { stream: !done });
    const lines = buffered.split("\n");
    buffered = lines.pop() ?? "";
    for (const line of lines) if (line.trim()) yield JSON.parse(line);
    // The last one may come without the end of its line: it is whole when it reads as JSON.
    if (buffered.trim()) {
      try {
        const whole = JSON.parse(buffered);
        buffered = "";
        yield whole;
      } catch {}
    }
    if (done) return;
  }
}

/** Asks programs to end, and ends those that have not after two seconds; their watcher goes with them. */
async function stop(procs: ReturnType<typeof Bun.spawn>[], watcher: ReturnType<typeof Bun.spawn> | null) {
  watcher?.kill("SIGKILL");
  for (const p of procs) if (p.exitCode === null) p.kill("SIGTERM");
  await Promise.race([Promise.all(procs.map((p) => p.exited)), Bun.sleep(2000)]);
  for (const p of procs) if (p.exitCode === null) p.kill("SIGKILL");
  await Promise.all(procs.map((p) => p.exited));
}

/**
 * A program that was started is written down for the watcher, which ends what is written
 * there when this process is gone without having done so itself (it was killed, or crashed):
 * a program that can capture the screen must never run on behind OpenBot.
 */
function noted(dir: string, proc: ReturnType<typeof Bun.spawn> | undefined) {
  if (proc) appendFileSync(join(dir, "pids"), `${proc.pid}\n`);
}

function watch(pids: string): ReturnType<typeof Bun.spawn> | null {
  if (process.platform === "win32") return null;
  const file = pids.replaceAll("'", "'\\''");
  const script = `while kill -0 ${process.pid} 2>/dev/null; do sleep 1; done; kill $(cat '${file}') 2>/dev/null; sleep 2; kill -9 $(cat '${file}') 2>/dev/null`;
  return Bun.spawn(["/bin/sh", "-c", script], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
}
