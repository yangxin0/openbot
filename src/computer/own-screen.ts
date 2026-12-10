// A screen of OpenBot's own, for a Linux computer that has none (the canvas's "A bot's
// computer" board, "A Linux server without a monitor"). A server has no desktop: nothing a
// bot starts can open a window, and its owner has nothing to watch. So the agent starts a
// screen that exists only in memory (Xvfb) and a small window manager on it (Openbox), and
// from then on the computer has a desktop like any other: the agent's own driver uses it
// (x11.ts), a hidden Chrome shows it as video (screen-video.ts), and whatever a bot starts
// opens on it.
//
// The two programs are the system's own (they cannot ship inside OpenBot: an X server
// belongs to the system); OpenBot's installer puts them there (system-packages.ts). The
// agent starts them when it starts and ends them when it ends, also when it is killed.
// Nobody else on the computer gets on the screen: it asks for a password that only the
// agent's own user can read.
//
// Learned from OpenBot-NC (a screen in memory of 1280 x 800 with Openbox, started with the
// server, kept through a client that leaves) and from OpenMausBot (a password file of its
// own instead of the user's, leftovers of an earlier run ended, a start that is waited for
// by asking the screen itself). Tried on a real server before it was built (LESSONS.md).
//
// Where the system has the accessibility bus (at-spi2-core, which the installer adds), the screen
// also gets a session bus of its own with accessibility switched on: the apps on it then say what
// their controls are, and bots read them by name (cua.ts). Without it the screen is the same, and
// bots see its apps as pictures. (Tried on a real server: without accessibility switched on before
// an app starts, the app says nothing.)

import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { X11, xRequest } from "./x11.ts";

/** The size of the picture bots are shown (PICTURE in browser.ts): on this screen a bot points exactly. */
export const OWN_SCREEN = { width: 1280, height: 800 } as const;
/** What the two programs are called, to their owner. */
export const SCREEN_PROGRAMS = [
  { program: "Xvfb", name: "Xvfb" },
  { program: "openbox", name: "Openbox" },
] as const;
/** Where at-spi2-core is: the session bus starts the accessibility bus from this. */
export const ACCESSIBILITY_SERVICE = "/usr/share/dbus-1/services/org.a11y.Bus.service";
/** An empty screen is dark grey, never black: black would look like a view without a picture. */
const EMPTY = 0x2b2d31;
const START_MS = 10_000;
const WINDOWS_MS = 5_000;
/** A screen that keeps ending is not started for ever: this many times in a minute, then it is said. */
const STARTS_A_MINUTE = 3;

export type OwnScreenState =
  /** Not wanted here (the computer has a screen, or is no Linux computer), or not looked at yet. */
  | { state: "none" }
  /** The programs it needs are not on this computer, by name. */
  | { state: "missing"; lacks: string[] }
  | { state: "failed"; reason: string }
  | { state: "running"; display: string; authority: string };

export interface OwnScreenOptions {
  /** Asked whether the computer has a screen, and told where its own is (DISPLAY, XAUTHORITY): the agent's own environment unless given. */
  env?: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
  which?: (cmd: string) => string | null;
  /** Told when it started, ended or failed after the first look. */
  onChange?: (state: OwnScreenState) => void;
  log?: (line: string) => void;
  /** Other programs in place of the two, and of the session bus and its client (tests; null: none). */
  programs?: { screen: string; windows: string; bus?: string | null; send?: string | null };
  startMs?: number;
}

/**
 * Whether a computer gets a screen of OpenBot's own: a Linux computer with no screen at all.
 * One with a real screen uses that, and a Wayland session has none for bots (README).
 */
export function wantsOwnScreen(platform: NodeJS.Platform, env: Record<string, string | undefined>): boolean {
  return platform === "linux" && !env.DISPLAY && !env.WAYLAND_DISPLAY;
}

/**
 * The file a screen reads its password from, and its clients too: one entry for any screen
 * of this computer (the number is not known before the screen has started).
 */
export function authorityFile(cookie: Uint8Array): Buffer {
  const field = (b: Uint8Array) => Buffer.concat([Buffer.from([b.length >> 8, b.length & 255]), b]);
  return Buffer.concat([
    Buffer.from([0xff, 0xff]), // any address
    field(new Uint8Array(0)),
    field(new Uint8Array(0)), // any number
    field(Buffer.from("MIT-MAGIC-COOKIE-1")),
    field(cookie),
  ]);
}

/**
 * The window manager's settings: one desktop, windows with a title that is dragged, a button
 * that fills the screen and one that closes, a click that brings a window to the front. It
 * takes two shortcuts only (Alt+F4, Alt+Tab): every other key is the program's. No button
 * that puts a window away: nothing on this screen would bring it back.
 */
const WINDOWS = `<?xml version="1.0" encoding="UTF-8"?>
<openbox_config xmlns="http://openbox.org/3.4/rc">
  <focus><focusNew>yes</focusNew><followMouse>no</followMouse></focus>
  <placement><policy>Smart</policy><center>yes</center></placement>
  <theme><name>Onyx</name><titleLayout>NLMC</titleLayout><keepBorder>yes</keepBorder><animateIconify>no</animateIconify></theme>
  <desktops><number>1</number><popupTime>0</popupTime></desktops>
  <keyboard>
    <keybind key="A-F4"><action name="Close"/></keybind>
    <keybind key="A-Tab"><action name="NextWindow"><finalactions><action name="Focus"/><action name="Raise"/><action name="Unshade"/></finalactions></action></keybind>
  </keyboard>
  <mouse>
    <dragThreshold>1</dragThreshold>
    <doubleClickTime>500</doubleClickTime>
    <context name="Titlebar">
      <mousebind button="Left" action="Drag"><action name="Move"/></mousebind>
      <mousebind button="Left" action="DoubleClick"><action name="ToggleMaximize"/></mousebind>
    </context>
    <context name="Titlebar Top Right Bottom Left TLCorner TRCorner BRCorner BLCorner">
      <mousebind button="Left" action="Press"><action name="Focus"/><action name="Raise"/></mousebind>
    </context>
    <context name="Top"><mousebind button="Left" action="Drag"><action name="Resize"><edge>top</edge></action></mousebind></context>
    <context name="Left"><mousebind button="Left" action="Drag"><action name="Resize"><edge>left</edge></action></mousebind></context>
    <context name="Right"><mousebind button="Left" action="Drag"><action name="Resize"><edge>right</edge></action></mousebind></context>
    <context name="Bottom"><mousebind button="Left" action="Drag"><action name="Resize"><edge>bottom</edge></action></mousebind></context>
    <context name="TLCorner TRCorner BRCorner BLCorner"><mousebind button="Left" action="Drag"><action name="Resize"/></mousebind></context>
    <context name="Client">
      <mousebind button="Left" action="Press"><action name="Focus"/><action name="Raise"/></mousebind>
      <mousebind button="Middle" action="Press"><action name="Focus"/><action name="Raise"/></mousebind>
      <mousebind button="Right" action="Press"><action name="Focus"/><action name="Raise"/></mousebind>
    </context>
    <context name="Maximize"><mousebind button="Left" action="Click"><action name="ToggleMaximize"/></mousebind></context>
    <context name="Close"><mousebind button="Left" action="Click"><action name="Close"/></mousebind></context>
  </mouse>
</openbox_config>
`;

type Proc = ReturnType<typeof Bun.spawn>;

interface Running {
  procs: Proc[];
  /** Ends the programs if the agent dies without doing so. */
  watcher: Proc;
  display: string;
  /** The screen's session bus, with accessibility on: null where the system has no accessibility bus. */
  bus: string | null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const words = (err: unknown) => (err instanceof Error ? err.message : String(err));

export class OwnScreen {
  private state: OwnScreenState = { state: "none" };
  private run: Running | null = null;
  private working: Promise<OwnScreenState> | null = null;
  private stopped = false;
  /** When it was started lately. */
  private starts: number[] = [];
  private env: Record<string, string | undefined>;

  constructor(
    /** The agent's own folder; the screen's password and settings go into `screen` in it. */
    private home: string,
    private opts: OwnScreenOptions = {},
  ) {
    this.env = opts.env ?? process.env;
  }

  get now(): OwnScreenState {
    return this.state;
  }

  /**
   * Starts the screen where it is wanted and can be had, and says how it stands. Asked again,
   * it starts one whose programs have come meanwhile, or one that failed.
   */
  ensure(): Promise<OwnScreenState> {
    if (this.state.state === "running" || this.stopped) return Promise.resolve(this.state);
    this.working ??= this.look().finally(() => {
      this.working = null;
    });
    return this.working;
  }

  private async look(): Promise<OwnScreenState> {
    if (!wantsOwnScreen(this.opts.platform ?? process.platform, this.env)) return this.set({ state: "none" });
    const which = this.opts.which ?? ((cmd: string) => Bun.which(cmd, { PATH: this.env.PATH ?? "" }));
    const screen = this.opts.programs?.screen ?? which(SCREEN_PROGRAMS[0].program);
    const windows = this.opts.programs?.windows ?? which(SCREEN_PROGRAMS[1].program);
    const lacks = [screen ? "" : SCREEN_PROGRAMS[0].name, windows ? "" : SCREEN_PROGRAMS[1].name].filter(Boolean);
    if (!screen || !windows) return this.set({ state: "missing", lacks });
    // The accessibility bus is the system's (at-spi2-core): with it, a session bus for the screen.
    const given = this.opts.programs;
    const access =
      given && "bus" in given
        ? given.bus && given.send
          ? { bus: given.bus, send: given.send }
          : null
        : existsSync(ACCESSIBILITY_SERVICE) && which("dbus-daemon") && which("dbus-send")
          ? { bus: which("dbus-daemon") as string, send: which("dbus-send") as string }
          : null;
    // The times it ended by itself count, not the times somebody asked for it again.
    this.starts = this.starts.filter((t) => Date.now() - t < 60_000);
    try {
      const run = await this.start(screen, windows, access);
      if (this.stopped) {
        await end(run);
        return this.state;
      }
      this.run = run;
      this.env.DISPLAY = run.display;
      this.env.XAUTHORITY = this.authority();
      // What starts on the screen (an app a bot opens, Cua Driver) finds its session bus.
      if (run.bus) this.env.DBUS_SESSION_BUS_ADDRESS = run.bus;
      // One that ends by itself takes the other with it, and both are started again.
      for (const p of run.procs) void p.exited.then(() => this.gone(run));
      this.opts.log?.(`own screen: ${OWN_SCREEN.width}x${OWN_SCREEN.height} at ${run.display}`);
      return this.set({ state: "running", display: run.display, authority: this.authority() });
    } catch (err) {
      this.opts.log?.(`own screen: ${words(err)}`);
      return this.set({ state: "failed", reason: words(err).slice(0, 300) });
    }
  }

  /** Ends the screen and whatever is on it. The agent leaves only when it is gone. */
  async stop(): Promise<void> {
    this.stopped = true;
    await this.working?.catch(() => {});
    const run = this.run;
    this.run = null;
    // Said to nobody: whoever stops it is leaving.
    this.state = { state: "none" };
    if (!run) return;
    this.forget(run);
    await end(run);
  }

  private authority(): string {
    return join(this.home, "screen", "Xauthority");
  }

  private set(state: OwnScreenState): OwnScreenState {
    const changed = JSON.stringify(state) !== JSON.stringify(this.state);
    this.state = state;
    if (changed) this.opts.onChange?.(state);
    return state;
  }

  /** The screen is no longer this computer's: nothing is sent to one that is gone. */
  private forget(run: Running) {
    if (run.bus && this.env.DBUS_SESSION_BUS_ADDRESS === run.bus) delete this.env.DBUS_SESSION_BUS_ADDRESS;
    if (this.env.DISPLAY !== run.display) return;
    delete this.env.DISPLAY;
    delete this.env.XAUTHORITY;
  }

  private gone(run: Running) {
    if (this.run !== run || this.stopped) return;
    this.run = null;
    this.forget(run);
    void end(run);
    this.opts.log?.("own screen: it ended by itself");
    this.starts.push(Date.now());
    if (this.starts.filter((t) => Date.now() - t < 60_000).length >= STARTS_A_MINUTE) {
      this.set({ state: "failed", reason: "It ended three times in a minute." });
      return;
    }
    this.set({ state: "none" });
    void this.ensure();
  }

  private async start(screen: string, windows: string, access: { bus: string; send: string } | null): Promise<Running> {
    const dir = join(this.home, "screen");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
    const authority = this.authority();
    // A new password with every start; the file may exist, so its mode is set too.
    writeFileSync(authority, authorityFile(randomBytes(16)), { mode: 0o600 });
    chmodSync(authority, 0o600);
    const rules = join(dir, "openbox.xml");
    writeFileSync(rules, WINDOWS, { mode: 0o600 });
    const base: Record<string, string | undefined> = { ...this.env };
    delete base.DISPLAY;
    delete base.XAUTHORITY;
    const procs: Proc[] = [];
    const startMs = this.opts.startMs ?? START_MS;
    try {
      // The screen picks a free number itself and says it once it can be connected to.
      const x = Bun.spawn(
        [screen, "-displayfd", "1", "-screen", "0", `${OWN_SCREEN.width}x${OWN_SCREEN.height}x24`, "-nolisten", "tcp", "-auth", authority],
        { stdin: "ignore", stdout: "pipe", stderr: "pipe", env: base },
      );
      procs.push(x);
      const said = tail(x.stderr);
      const number = await firstLine(x, startMs);
      if (!/^\d{1,5}$/.test(number)) {
        // Ended, or still there without a word: two things to its owner.
        await Promise.race([x.exited, sleep(200)]);
        if (x.exitCode === null) throw new Error(`${SCREEN_PROGRAMS[0].name} did not start.`);
        throw new Error(`${SCREEN_PROGRAMS[0].name} ended at once: ${said() || "it said nothing"}`);
      }
      const display = `:${number}`;
      const env = { ...base, DISPLAY: display, XAUTHORITY: authority };
      const conn = await X11.open(display, env);
      try {
        // The empty screen's colour.
        const colour = Buffer.alloc(12);
        colour.writeUInt32LE(conn.screen.root, 0);
        colour.writeUInt32LE(0x2, 4);
        colour.writeUInt32LE(EMPTY, 8);
        conn.send(xRequest(2, 0, colour));
        const clear = Buffer.alloc(12);
        clear.writeUInt32LE(conn.screen.root, 0);
        conn.send(xRequest(61, 0, clear));
        await conn.sync();
        const w = Bun.spawn([windows, "--config-file", rules, "--sm-disable"], { stdin: "ignore", stdout: "ignore", stderr: "pipe", env });
        procs.push(w);
        const wSaid = tail(w.stderr);
        // There once the screen names its window manager.
        const check = await conn.atom("_NET_SUPPORTING_WM_CHECK");
        const until = Date.now() + WINDOWS_MS;
        for (;;) {
          const ask = Buffer.alloc(20);
          ask.writeUInt32LE(conn.screen.root, 0);
          ask.writeUInt32LE(check, 4);
          ask.writeUInt32LE(1, 16);
          const answer = await conn.ask(xRequest(20, 0, ask));
          if (answer.readUInt32LE(16) > 0) break;
          if (w.exitCode !== null) throw new Error(`${SCREEN_PROGRAMS[1].name} ended at once: ${wSaid() || "it said nothing"}`);
          if (Date.now() > until) throw new Error(`${SCREEN_PROGRAMS[1].name} did not start.`);
          await sleep(25);
        }
      } finally {
        conn.close();
      }
      const bus = access ? await startBusFor(access, dir, env, procs, startMs, this.opts.log) : null;
      return { procs, watcher: watch(procs), display, bus };
    } catch (err) {
      await end({ procs, watcher: null });
      throw err;
    }
  }
}

/**
 * A session bus for the screen, its socket in the screen's own folder (only this user may enter it), and
 * accessibility switched on, so that what starts later says what its controls are. Its address, or null
 * when it did not start (the screen is the same without it; bots then see its apps as pictures).
 */
async function startBusFor(
  access: { bus: string; send: string },
  dir: string,
  env: Record<string, string | undefined>,
  procs: Proc[],
  ms: number,
  log?: (line: string) => void,
): Promise<string | null> {
  // A socket's path has room for 107 bytes: a long folder gets a private one of the system's.
  const socket = join(dir, "bus").length < 100 ? join(dir, "bus") : join(mkdtempSync(join(tmpdir(), "openbot-bus-")), "bus");
  const b = Bun.spawn([access.bus, "--session", "--nofork", `--address=unix:path=${socket}`, "--print-address=1"], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env,
  });
  procs.push(b);
  const address = await firstLine(b, ms);
  if (!address.startsWith("unix:")) {
    log?.("own screen: its session bus did not start; bots see its apps as pictures");
    return null;
  }
  const on = Bun.spawn(
    [
      access.send,
      "--session",
      "--print-reply",
      "--dest=org.a11y.Bus",
      "/org/a11y/bus",
      "org.freedesktop.DBus.Properties.Set",
      "string:org.a11y.Status",
      "string:IsEnabled",
      "variant:boolean:true",
    ],
    { stdin: "ignore", stdout: "ignore", stderr: "pipe", env: { ...env, DBUS_SESSION_BUS_ADDRESS: address } },
  );
  await Promise.race([on.exited, sleep(ms)]);
  if (on.exitCode !== 0) {
    on.kill("SIGKILL");
    log?.("own screen: accessibility could not be switched on; bots see its apps as pictures");
  }
  return address;
}

/** The first line a program says, or "" when it ended or took too long. */
async function firstLine(proc: Proc, ms: number): Promise<string> {
  const reader = (proc.stdout as ReadableStream<Uint8Array>).getReader();
  let text = "";
  const read = (async () => {
    while (!text.includes("\n")) {
      const { value, done } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
    }
  })();
  await Promise.race([read, sleep(ms)]);
  reader.releaseLock();
  return text.split("\n")[0]?.trim() ?? "";
}

/** Keeps the last words a program wrote, and gives its last line when asked. */
function tail(stream: unknown): () => string {
  let text = "";
  void (async () => {
    try {
      for await (const chunk of stream as AsyncIterable<Uint8Array>) text = (text + new TextDecoder().decode(chunk)).slice(-2000);
    } catch {
      // It ended.
    }
  })();
  return () =>
    text
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .at(-1) ?? "";
}

/**
 * What I start ends with me, whatever ends me: a small watcher ends the programs when the
 * agent is gone without having done so itself (it was killed, or crashed).
 */
function watch(procs: Proc[]): Proc {
  const pids = procs.map((p) => p.pid).join(" ");
  const script = `while kill -0 ${process.pid} 2>/dev/null; do sleep 1; done; kill ${pids} 2>/dev/null; sleep 2; kill -9 ${pids} 2>/dev/null`;
  return Bun.spawn(["/bin/sh", "-c", script], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
}

async function end(run: { procs: Proc[]; watcher: Proc | null }) {
  run.watcher?.kill("SIGKILL");
  for (const p of run.procs) if (p.exitCode === null) p.kill("SIGTERM");
  await Promise.race([Promise.all(run.procs.map((p) => p.exited)), sleep(2000)]);
  for (const p of run.procs) if (p.exitCode === null) p.kill("SIGKILL");
  await Promise.all(run.procs.map((p) => p.exited));
}
