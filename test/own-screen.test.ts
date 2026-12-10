// A screen of OpenBot's own for a Linux computer that has none (own-screen.ts). What needs
// no real programs runs everywhere. The rest starts the real Xvfb and Openbox, in memory,
// where the tests are told there are such (OPENBOT_TEST_X11=1; CI installs both) and reads
// the screen back with the agent's own X client and driver. Never a person's own screen.

import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { X11Driver } from "../src/computer/drivers/x11.ts";
import {
  ACCESSIBILITY_SERVICE,
  authorityFile,
  OWN_SCREEN,
  OwnScreen,
  type OwnScreenState,
  wantsOwnScreen,
} from "../src/computer/own-screen.ts";
import { cookieFor, displayNumber, X11, xRequest } from "../src/computer/x11.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const homes: string[] = [];
const home = () => {
  const dir = mkdtempSync(join(tmpdir(), "openbot-own-screen-"));
  homes.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of homes) rmSync(dir, { recursive: true, force: true });
});
const until = async <T>(what: () => T | Promise<T>, ms = 10_000): Promise<NonNullable<T>> => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await what();
    if (v) return v as NonNullable<T>;
    if (Date.now() > end) throw new Error("It did not come.");
    await sleep(50);
  }
};

describe("a screen of OpenBot's own", () => {
  test("only a Linux computer with no screen at all gets one", () => {
    expect(wantsOwnScreen("linux", {})).toBe(true);
    expect(wantsOwnScreen("linux", { DISPLAY: ":0" })).toBe(false);
    // A Wayland session has no desktop for bots; it is not given another screen behind it.
    expect(wantsOwnScreen("linux", { WAYLAND_DISPLAY: "wayland-0" })).toBe(false);
    expect(wantsOwnScreen("darwin", {})).toBe(false);
    expect(wantsOwnScreen("win32", {})).toBe(false);
  });

  test("a computer that has a screen is left alone: nothing is looked for, nothing started", async () => {
    let looked = 0;
    const which = () => {
      looked++;
      return null;
    };
    expect(await new OwnScreen(home(), { platform: "linux", env: { DISPLAY: ":0" }, which }).ensure()).toEqual({ state: "none" });
    expect(await new OwnScreen(home(), { platform: "darwin", env: {}, which }).ensure()).toEqual({ state: "none" });
    expect(looked).toBe(0);
  });

  test("without its programs it says which are missing, and starts once they are there", async () => {
    const env: Record<string, string | undefined> = {};
    const said: OwnScreenState[] = [];
    let has = [] as string[];
    const screen = new OwnScreen(home(), {
      platform: "linux",
      env,
      which: (cmd) => (has.includes(cmd) ? "/bin/false" : null),
      onChange: (s) => said.push(s),
      startMs: 2000,
    });
    expect(await screen.ensure()).toEqual({ state: "missing", lacks: ["Xvfb", "Openbox"] });
    has = ["Xvfb"];
    expect(await screen.ensure()).toEqual({ state: "missing", lacks: ["Openbox"] });
    // Asked again with nothing changed: nothing is said again.
    await screen.ensure();
    expect(said).toEqual([
      { state: "missing", lacks: ["Xvfb", "Openbox"] },
      { state: "missing", lacks: ["Openbox"] },
    ]);
    // Both there (here a program that ends at once): it is started, not only looked for.
    has = ["Xvfb", "openbox"];
    expect((await screen.ensure()).state).toBe("failed");
    expect(env.DISPLAY).toBeUndefined();
  });

  test("a screen that does not start says why, in the program's own words", async () => {
    const dir = home();
    const broken = join(dir, "xvfb");
    writeFileSync(
      broken,
      '#!/bin/sh\necho "_XSERVTransMakeAllCOTSServerListeners: server already running" >&2\necho "(EE) Cannot establish any listening sockets" >&2\nexit 1\n',
    );
    chmodSync(broken, 0o755);
    const env: Record<string, string | undefined> = {};
    const screen = new OwnScreen(dir, { platform: "linux", env, programs: { screen: broken, windows: "/bin/true" } });
    expect(await screen.ensure()).toEqual({ state: "failed", reason: "Xvfb ended at once: (EE) Cannot establish any listening sockets" });
    // One that says nothing and never says its number is not waited for without end.
    const silent = join(dir, "silent");
    writeFileSync(silent, "#!/bin/sh\nexec sleep 30\n");
    chmodSync(silent, 0o755);
    const started = Date.now();
    const slow = new OwnScreen(dir, { platform: "linux", env: {}, programs: { screen: silent, windows: "/bin/true" }, startMs: 300 });
    expect(await slow.ensure()).toEqual({ state: "failed", reason: "Xvfb did not start." });
    expect(Date.now() - started).toBeLessThan(5000);
    // And it is not left running.
    expect(String(Bun.spawnSync(["pgrep", "-f", silent]).stdout).trim()).toBe("");
  });

  test("its password file is one any client of this computer's screens reads", () => {
    const cookie = Buffer.from("0123456789abcdef");
    expect(cookieFor(authorityFile(cookie), 0)).toEqual(cookie);
    expect(cookieFor(authorityFile(cookie), 37)).toEqual(cookie);
  });
});

// The real programs, in memory: where the tests are told to, and both are there.
const real = process.platform === "linux" && process.env.OPENBOT_TEST_X11 === "1" && !!Bun.which("Xvfb") && !!Bun.which("openbox");
// Where the system has the accessibility bus, the screen also has a session bus: three programs, not two.
const accessible = existsSync(ACCESSIBILITY_SERVICE) && !!Bun.which("dbus-daemon") && !!Bun.which("dbus-send");
const PROGRAMS = accessible ? 3 : 2;

describe.skipIf(!real)("a screen of OpenBot's own, for real", () => {
  const dir = home();
  /** A computer with no screen: what the agent's environment is on a server. */
  const env: Record<string, string | undefined> = { PATH: process.env.PATH, HOME: process.env.HOME };
  const said: OwnScreenState[] = [];
  const screen = new OwnScreen(dir, { env, onChange: (s) => said.push(s) });
  const authority = join(dir, "screen", "Xauthority");
  /** The programs of this screen, by the password file only they were given. */
  const pids = () =>
    String(Bun.spawnSync(["pgrep", "-f", dir]).stdout)
      .split("\n")
      .filter(Boolean)
      .map(Number);
  afterAll(async () => {
    await screen.stop();
  }, 15_000);

  test("a computer without a screen gets one: its size, its colour, and a password nobody else has", async () => {
    const state = await screen.ensure();
    expect(state).toEqual({ state: "running", display: env.DISPLAY as string, authority });
    expect(displayNumber(env.DISPLAY)).not.toBeNull();
    expect(env.XAUTHORITY).toBe(authority);
    const x = await X11.open(env.DISPLAY, env);
    expect({ width: x.screen.width, height: x.screen.height, depth: x.screen.depth }).toEqual({ ...OWN_SCREEN, depth: 24 });
    // Mouse and keyboard can be sent to it.
    expect(x.hasTest).toBe(true);
    // An empty screen is dark grey, not black (blue, green, red, then nothing).
    expect([...(await x.image(640, 400, 1, 1)).subarray(0, 3)]).toEqual([0x31, 0x2d, 0x2b]);
    x.close();
    // Without the password: refused. And only this user reads the file.
    expect(X11.open(env.DISPLAY, { XAUTHORITY: "/dev/null", HOME: "/nonexistent" })).rejects.toThrow(/refused/);
    expect(statSync(authority).mode & 0o777).toBe(0o600);
    expect(statSync(join(dir, "screen")).mode & 0o777).toBe(0o700);
    // It listens only on this computer.
    expect(String(Bun.spawnSync(["ps", "-o", "args=", "-p", String(pids()[0])]).stdout)).toContain("-nolisten tcp");
  }, 30_000);

  test.skipIf(!accessible)("its apps can say what their controls are: a session bus of its own, with accessibility on", async () => {
    expect(env.DBUS_SESSION_BUS_ADDRESS).toStartWith(`unix:path=${join(dir, "screen", "bus")},`);
    const asked = Bun.spawnSync(
      [
        "dbus-send",
        "--session",
        "--print-reply",
        "--dest=org.a11y.Bus",
        "/org/a11y/bus",
        "org.freedesktop.DBus.Properties.Get",
        "string:org.a11y.Status",
        "string:IsEnabled",
      ],
      { env: { PATH: process.env.PATH, DBUS_SESSION_BUS_ADDRESS: env.DBUS_SESSION_BUS_ADDRESS } },
    );
    expect(String(asked.stdout)).toContain("boolean true");
  });

  test("asked again while it runs, nothing more is started", async () => {
    const before = pids();
    expect(before).toHaveLength(PROGRAMS);
    expect(await screen.ensure()).toEqual({ state: "running", display: env.DISPLAY as string, authority });
    expect(pids()).toEqual(before);
    expect(said).toHaveLength(1);
  });

  test("a window gets a title it is moved by, fills the screen on a double click, and closes", async () => {
    const x = await X11.open(env.DISPLAY, env);
    const id = x.newId();
    const body = Buffer.alloc(36);
    body.writeUInt32LE(id, 0);
    body.writeUInt32LE(x.screen.root, 4);
    body.writeUInt16LE(500, 12);
    body.writeUInt16LE(300, 14);
    body.writeUInt16LE(1, 18);
    body.writeUInt32LE(0x0002 | 0x0800, 24);
    body.writeUInt32LE(0x3366cc, 28);
    body.writeUInt32LE(0x01, 32);
    x.send(xRequest(1, 0, body));
    const map = Buffer.alloc(4);
    map.writeUInt32LE(id, 0);
    x.send(xRequest(8, 0, map));
    await x.sync();
    const win = Buffer.alloc(4);
    win.writeUInt32LE(id, 0);
    /** Where the window is on the screen, how big, and whether it sits in a frame of the window manager's. */
    const where = async () => {
      const tree = await x.ask(xRequest(15, 0, win));
      const t = Buffer.alloc(12);
      t.writeUInt32LE(id, 0);
      t.writeUInt32LE(x.screen.root, 4);
      const at = await x.ask(xRequest(40, 0, t));
      const geo = await x.ask(xRequest(14, 0, win));
      return {
        framed: tree.readUInt32LE(12) !== x.screen.root,
        x: at.readInt16LE(12),
        y: at.readInt16LE(14),
        w: geo.readUInt16LE(16),
        h: geo.readUInt16LE(18),
      };
    };
    // In its frame and put in its place: the window manager does the two one after the other,
    // so it is there once it has stopped moving.
    const settled = async () => {
      const first = await where();
      await sleep(120);
      const now = await where();
      return now.framed && JSON.stringify(now) === JSON.stringify(first) ? now : null;
    };
    const a = await until(settled).catch(async (err) => {
      // What it was instead, for whoever reads the failure.
      throw new Error(`${err.message} The window: ${JSON.stringify(await where())}; the screen's programs: ${pids().join(" ")}`);
    });
    // Put where there is room, not into a corner; its title is above it.
    expect(a.w).toBe(500);
    expect(a.x).toBeGreaterThan(100);
    expect(a.y).toBeGreaterThan(100);
    const d = new X11Driver(env.DISPLAY, env);
    try {
      // Its title dragged as a person in control of the live view does: press, move, let go.
      await d.button({ x: a.x + 150, y: a.y - 10 }, "left", true);
      // A moment between steps, as a hand drags (the old drag of the driver waited 8 ms too).
      for (let i = 1; i <= 12; i++) {
        await d.move({ x: a.x + 150 + (200 * i) / 12, y: a.y - 10 + (100 * i) / 12 });
        await sleep(8);
      }
      await d.button({ x: a.x + 350, y: a.y + 90 }, "left", false);
      const b = await until(async () => {
        const now = await where();
        return now.x !== a.x ? now : null;
      });
      expect({ x: b.x - a.x, y: b.y - a.y }).toEqual({ x: 200, y: 100 });
      await d.click({ x: b.x + 150, y: b.y - 10 }, "left", 2, []);
      // As wide as the screen and where it belongs are two steps of the window manager's, too:
      // read at the first, its place was still the old one (two runs in seven on a busy machine).
      const c = await until(async () => {
        const now = await settled();
        return now?.w === OWN_SCREEN.width ? now : null;
      });
      expect(c.x).toBe(0);
      expect(c.y + c.h).toBe(OWN_SCREEN.height);
      // The button at the right end of the title closes it (a window that cannot be asked is ended with its connection).
      await d.click({ x: c.x + c.w - 10, y: c.y - 10 }, "left", 1, []);
      await until(() => !x.open);
    } finally {
      await d.close();
      x.close();
    }
  }, 30_000);

  test("one that ends by itself is started again; three times in a minute, and it says so until asked again", async () => {
    const [first] = pids();
    process.kill(first as number, "SIGKILL");
    await until(() => said.length >= 3 && said.at(-1)?.state === "running");
    expect(said.slice(1, 3).map((s) => s.state)).toEqual(["none", "running"]);
    expect(pids()).toHaveLength(PROGRAMS);
    expect(pids()).not.toContain(first);
    // The new one is a screen like the first.
    const x = await X11.open(env.DISPLAY, env);
    expect(x.screen.width).toBe(OWN_SCREEN.width);
    x.close();
    // Its window manager ending takes the screen with it, and both come back.
    process.kill(pids()[1] as number, "SIGKILL");
    await until(() => said.length >= 5 && said.at(-1)?.state === "running");
    expect(pids()).toHaveLength(PROGRAMS);
    // A third time within the minute: it is not started for ever.
    process.kill(pids()[0] as number, "SIGKILL");
    await until(() => said.at(-1)?.state === "failed");
    expect(said.at(-1)).toEqual({ state: "failed", reason: "It ended three times in a minute." });
    expect(env.DISPLAY).toBeUndefined();
    await sleep(500);
    expect(pids()).toEqual([]);
    // Asked again (its owner's "Try again"), it starts.
    expect((await screen.ensure()).state).toBe("running");
    expect(pids()).toHaveLength(PROGRAMS);
  }, 60_000);

  test("it ends with the agent: both programs gone, the computer without a screen again", async () => {
    const number = displayNumber(env.DISPLAY);
    expect(existsSync(`/tmp/.X11-unix/X${number}`)).toBe(true);
    await screen.stop();
    expect(pids()).toEqual([]);
    expect(env.DISPLAY).toBeUndefined();
    expect(env.XAUTHORITY).toBeUndefined();
    expect(env.DBUS_SESSION_BUS_ADDRESS).toBeUndefined();
    expect(existsSync(`/tmp/.X11-unix/X${number}`)).toBe(false);
    // Stopped is stopped: it is not started again behind the agent that is leaving.
    expect((await screen.ensure()).state).not.toBe("running");
    expect(pids()).toEqual([]);
  }, 30_000);

  test("a window manager that does not start is said, and its screen is not left running", async () => {
    const other = home();
    const one = new OwnScreen(other, {
      env: { PATH: process.env.PATH, HOME: process.env.HOME },
      programs: { screen: Bun.which("Xvfb") as string, windows: "/bin/false" },
    });
    try {
      expect(await one.ensure()).toEqual({ state: "failed", reason: "Openbox ended at once: it said nothing" });
      expect(String(Bun.spawnSync(["pgrep", "-f", other]).stdout).trim()).toBe("");
    } finally {
      await one.stop();
    }
  }, 30_000);

  test("stopped while it is starting, nothing stays", async () => {
    const other = home();
    const env: Record<string, string | undefined> = { PATH: process.env.PATH, HOME: process.env.HOME };
    const one = new OwnScreen(other, { env });
    try {
      const starting = one.ensure();
      await one.stop();
      expect((await starting).state).not.toBe("running");
      expect(env.DISPLAY).toBeUndefined();
      expect(String(Bun.spawnSync(["pgrep", "-f", other]).stdout).trim()).toBe("");
    } finally {
      await one.stop();
    }
  }, 30_000);

  test("an agent that is killed outright leaves no screen behind", async () => {
    const other = home();
    const host = Bun.spawn([process.execPath, join(import.meta.dir, "fixtures", "own-screen-host.ts"), other], {
      stdout: "pipe",
      stderr: "inherit",
      env: process.env,
    });
    // (Whatever this test finds, the stand-in does not outlive it: left running, it would
    // keep whoever started the tests waiting for its output for ever.)
    try {
      const reader = host.stdout.getReader();
      let text = "";
      while (!text.includes("\n")) {
        const { value, done } = await reader.read();
        if (done) break;
        text += new TextDecoder().decode(value);
      }
      expect(JSON.parse(text).state).toBe("running");
      const theirs = () =>
        String(Bun.spawnSync(["pgrep", "-f", join(other, "screen")]).stdout)
          .split("\n")
          .filter(Boolean);
      expect(theirs()).toHaveLength(PROGRAMS);
      host.kill("SIGKILL");
      await host.exited;
      await until(() => theirs().length === 0, 8000);
    } finally {
      host.kill("SIGKILL");
    }
  }, 30_000);
});
