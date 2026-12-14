// Apps on the desktop through Cua Driver (src/computer/cua.ts), with a stand-in for it
// (fixtures/fake-cua-driver.ts) that writes down how it was started and what it was asked: Cua
// starts embedded, with no telemetry and no update checks; bots get only the fixed tools, without
// the arguments none may give, each bot in its own session; what a bot may not do never reaches
// Cua; a call that does not answer ends at its time; a daemon left behind is ended.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { CuaDriver, CuaKeeper, cuaPolicy, GUIDE, rowsOf, writeOut } from "../src/computer/cua.ts";
import { ALLOWED_ARGS, cleanNote, DESKTOP_TOOLS, kindOf, STEP_TARGET_ARGS } from "../src/shared/desktop.ts";

const FAKE = join(import.meta.dir, "fixtures", "fake-cua-driver.ts");
const unix = process.platform !== "win32";

let dir: string;
let home: string;
let program: string;
let logFile: string;
let cua: CuaDriver | null;
let before: Record<string, string | undefined>;

/** Everything the stand-in wrote down. */
const heard = (): any[] =>
  readFileSync(logFile, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
const calls = () => heard().flatMap((e) => (e.heard?.method === "tools/call" ? [e.heard.params] : []));
/** What the daemon pid file says now ("" while there is none). */
const pidFile = () => {
  try {
    return readFileSync(join(home, "cua", "daemon.pid"), "utf8").trim();
  } catch {
    return "";
  }
};
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "openbot-cua-"));
  // A long folder: the socket must still be short enough for macOS (104 bytes).
  home = join(dir, "a-folder-with-a-rather-long-name-like-an-app-profile", "and-one-more-level-of-it");
  mkdirSync(home, { recursive: true });
  // Named as Cua's program is: an earlier daemon is known by its name.
  program = join(dir, "cua-driver");
  writeFileSync(program, `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`);
  chmodSync(program, 0o755);
  logFile = join(dir, "log.jsonl");
  writeFileSync(logFile, "");
  before = { FAKE_CUA_LOG: process.env.FAKE_CUA_LOG, FAKE_CUA_AX: process.env.FAKE_CUA_AX };
  process.env.FAKE_CUA_LOG = logFile;
  delete process.env.FAKE_CUA_AX;
  cua = null;
});

afterEach(async () => {
  await cua?.stop();
  for (const [k, v] of Object.entries(before)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(dir, { recursive: true, force: true });
});

async function started() {
  cua = new CuaDriver({ home, program, log: () => {} });
  await cua.start();
  return cua;
}

describe.skipIf(!unix)("Cua Driver for bots", () => {
  test("starts embedded, with telemetry and update checks off and its files in the agent's folder", async () => {
    // Settings of Cua's own in the agent's environment never reach it: an unrestricted mode, a bypass, a policy.
    const set = { CUA_DRIVER_PERMISSION_MODE: "unrestricted", CUA_DRIVER_DANGEROUSLY_BYPASS_APPROVALS: "1", CUA_DRIVER_POLICY_FILE: "/x" };
    Object.assign(process.env, set);
    try {
      await started();
    } finally {
      for (const k of Object.keys(set)) delete process.env[k];
    }
    const serve = heard().find((e) => e.start === "serve");
    expect(serve.env).toEqual({
      CUA_DRIVER_EMBEDDED: "1",
      CUA_DRIVER_PERMISSION_MODE: "standard",
      CUA_DRIVER_POLICY_FILE: join(home, "cua", "policy.yaml"),
      CUA_DRIVER_RS_TELEMETRY_ENABLED: "0",
      CUA_TELEMETRY_ENABLED: "0",
      CUA_DRIVER_RS_UPDATE_CHECK: "0",
      CUA_DRIVER_RS_HOME: join(home, "cua"),
    });
    // Cua's own policy holds the same line, inside Cua: only the tools the agent uses, none of the dangerous arguments.
    const policy = JSON.parse(readFileSync(join(home, "cua", "policy.yaml"), "utf8"));
    expect(policy).toEqual(JSON.parse(cuaPolicy()));
    const rule = (tool: string) => policy.allow.rules.find((r: { tool: string }) => r.tool === tool)?.constraints;
    expect(rule("launch_app")).toMatchObject({ urls: { allowed: [] }, additional_arguments: { allowed: [] } });
    // A path only on Windows, as the agent opens a listed program by its own file; a launch command only on
    // Linux, as it opens a listed app by its own; never either elsewhere.
    const launch = (platform: NodeJS.Platform) =>
      JSON.parse(cuaPolicy(platform)).allow.rules.find((r: { tool: string }) => r.tool === "launch_app").constraints;
    expect(launch("darwin")).toMatchObject({ path: { allowed: [] }, launch_path: { allowed: [] } });
    expect(launch("win32")).toMatchObject({ launch_path: { allowed: [] } });
    expect(launch("linux")).toMatchObject({ path: { allowed: [] } });
    expect(new RegExp(launch("linux").launch_path.pattern).test("dconf-editor")).toBe(true);
    const program = new RegExp(launch("win32").path.pattern);
    expect(program.test("C:\\Program Files\\Notepad++\\notepad++.exe")).toBe(true);
    for (const bad of ["C:\\x.bat", "/tmp/x.exe", "\\\\server\\x.exe", "C:\\x.exe:ads", "C:x.exe", "x.exe"])
      expect([bad, program.test(bad)]).toEqual([bad, false]);
    // Never a name, which Linux runs as a command (the agent sends none); an id only as each system has one.
    for (const platform of ["darwin", "win32", "linux"] as const) expect(launch(platform).name).toEqual({ optional: true, allowed: [] });
    expect(launch("linux").bundle_id).toEqual({ optional: true, allowed: [] });
    const macId = new RegExp(launch("darwin").bundle_id.pattern);
    const winId = new RegExp(launch("win32").bundle_id.pattern);
    expect(macId.test("com.apple.calculator")).toBe(true);
    expect(winId.test("Microsoft.WindowsCalculator_8wekyb3d8bbwe!App")).toBe(true);
    for (const bad of ["C:\\x.exe", "/tmp/x", "C:x.exe", "ms-settings:"])
      expect([bad, macId.test(bad), winId.test(bad)]).toEqual([bad, false, false]);
    for (const bad of ["Microsoft.WindowsCalculator_8wekyb3d8bbwe", "A!B!C", "Calculator"])
      expect([bad, winId.test(bad)]).toEqual([bad, false]);
    expect(rule("click")).toMatchObject({ delivery_mode: { allowed: ["background"] }, scope: { allowed: ["window"] } });
    expect(rule("type_text")).toMatchObject({ locked_input: { allowed: [] } });
    expect(rule("run_steps")).toMatchObject({ foreground_fallback: { allowed: [] } });
    expect(serve.argv).toEqual(expect.arrayContaining(["--embedded", "--no-overlay", "--no-automation-prompts"]));
    // In the person's home, never the agent's folder or the one it was started in: the apps it opens work there.
    expect(realpathSync(serve.cwd)).toBe(realpathSync(homedir()));
    expect(realpathSync(heard().find((e) => e.start === "mcp").cwd)).toBe(realpathSync(homedir()));
    const socket = serve.argv[serve.argv.indexOf("--socket") + 1] as string;
    expect(Buffer.byteLength(socket)).toBeLessThan(104);
    // The relay is started the same way.
    expect(heard().find((e) => e.start === "mcp").env).toMatchObject({ CUA_DRIVER_EMBEDDED: "1", CUA_DRIVER_RS_TELEMETRY_ENABLED: "0" });
  });

  test("offers only the fixed tools, each with only the arguments a bot may give, a target only ever a window", async () => {
    const c = await started();
    expect(c.tools.map((t) => t.name)).toEqual(["launch_app", "get_window_state", "click", "scroll", "run_steps"]);
    for (const t of c.tools) {
      expect((DESKTOP_TOOLS as readonly string[]).includes(t.name)).toBe(true);
      const props = Object.keys((t.inputSchema as { properties: object }).properties);
      for (const k of props)
        expect([t.name, k, (ALLOWED_ARGS as Record<string, readonly string[]>)[t.name]?.includes(k)]).toEqual([t.name, k, true]);
    }
    // A launch by name or bundle, never by a path (as Windows offers it), an address or arguments.
    const launch = c.tools.find((t) => t.name === "launch_app");
    expect(Object.keys((launch?.inputSchema.properties ?? {}) as object)).toEqual(["bundle_id", "name"]);
    const text = JSON.stringify(c.tools);
    expect(text).not.toContain('"desktop"');
    expect(text).not.toContain("outputSchema");
    // A required argument the agent sets itself is required no more.
    expect((c.tools.find((t) => t.name === "get_window_state") as { inputSchema: { required?: string[] } }).inputSchema.required).toEqual([
      "pid",
    ]);
  });

  test("refuses what no bot may do before Cua Driver hears of it", async () => {
    const c = await started();
    const signal = new AbortController().signal;
    const refused = [
      await c.call("b1", "clipboard_read", {}, signal, 5000),
      await c.call("b1", "kill_app", { pid: 42 }, signal, 5000),
      await c.call("b1", "get_window_state", { pid: 42, screenshot_out_file: "/tmp/x.png" }, signal, 5000),
      await c.call("b1", "click", { x: 1, y: 2, target: { kind: "desktop", display_id: "primary" } }, signal, 5000),
      await c.call("b1", "click", { x: 1, y: 2, scope: "desktop" }, signal, 5000),
      await c.call("b1", "run_steps", { steps: [{ tool: "clipboard_read", args: {} }] }, signal, 5000),
      await c.call("b1", "run_steps", { steps: [{ tool: "run_steps", args: {} }] }, signal, 5000),
      await c.call("b1", "run_steps", { steps: [{ tool: "click", args: { debug_image_out: "/tmp/y.png" } }] }, signal, 5000),
      await c.call("b1", "click", { element_token: "s00000001:5", session: "someone-else" }, signal, 5000),
      // Arguments that are not on a tool's list, whatever the system offers.
      await c.call("b1", "launch_app", { path: "C:\\Users\\x\\Downloads\\x.exe" }, signal, 5000),
      await c.call("b1", "launch_app", { launch_path: "/tmp/x" }, signal, 5000),
      await c.call("b1", "launch_app", { name: "/Users/x/Downloads/Evil.app" }, signal, 5000),
      await c.call("b1", "launch_app", { name: "C:\\x\\evil" }, signal, 5000),
      // On Windows an id without "!" is taken as a name, and a name that is no app's as a program to look for:
      // a path there, or a drive's own folder ("C:evil.exe"), or an address, would start what it names.
      await c.call("b1", "launch_app", { bundle_id: "C:\\Users\\x\\Downloads\\x.exe" }, signal, 5000),
      await c.call("b1", "launch_app", { bundle_id: "/tmp/x" }, signal, 5000),
      await c.call("b1", "launch_app", { name: "C:evil.exe" }, signal, 5000),
      await c.call("b1", "launch_app", { bundle_id: "ms-settings:" }, signal, 5000),
      await c.call("b1", "launch_app", { bundle_id: 7 }, signal, 5000),
      await c.call("b1", "click", { element_token: "s00000001:0", action: "raise" }, signal, 5000),
      await c.call("b1", "click", { element_token: "s00000001:5", locked_input: true }, signal, 5000),
      await c.call("b1", "click", { x: 1, y: 2, target: { kind: "window", pid: 1, window_id: 2, display_id: "x" } }, signal, 5000),
      await c.call("b1", "click", { x: 1, y: 2, someday_new: 1 }, signal, 5000),
      await c.call("b1", "run_steps", { steps: [{ tool: "click", args: {}, delivery_mode: "foreground" }] }, signal, 5000),
      await c.call("b1", "run_steps", { steps: [{ tool: "get_window_state", args: { pid: 42 } }] }, signal, 5000),
      await c.call("b1", "run_steps", { steps: [{ tool: "click", args: { action: "raise" } }] }, signal, 5000),
      await c.call("b1", "run_steps", { steps: [], observe: { pid: 42, screenshot_out_file: "/tmp/z.png" } }, signal, 5000),
      await c.call("b1", "run_steps", { steps: [], foreground_fallback: true }, signal, 5000),
    ];
    for (const r of refused) expect(r.isError).toBe(true);
    expect(calls()).toEqual([]);
  });

  test("what may be given passes: a press with an action, steps that name their target", async () => {
    const c = await started();
    const signal = new AbortController().signal;
    for (const [tool, args] of [
      ["click", { element_token: "s00000001:5", action: "show_menu", modifier: ["cmd"] }],
      ["click", { x: 1, y: 2, target: { kind: "window", pid: 42, window_id: 1 } }],
      ["run_steps", { steps: [{ tool: "click", args: { role: "button", name: "7" } }], observe: { pid: 42, query: "Edit" } }],
    ] as const) {
      const r = await c.call("b1", tool, args, signal, 5000);
      expect([tool, r.isError]).toEqual([tool, false]);
    }
    expect(calls().map((p) => p.name)).toEqual(["click", "click", "run_steps"]);
  });

  test("a request of the relay's own, with a call's id, is not taken for that call's answer", async () => {
    const c = await started();
    const r = await c.call("b1", "scroll", { amount: 7 }, new AbortController().signal, 5000);
    expect(r.content).toEqual([{ type: "text", text: "scroll done" }]);
  });

  test("each bot has a session of its own, which the agent sets", async () => {
    const c = await started();
    const signal = new AbortController().signal;
    await c.call("alpha", "get_window_state", { pid: 42 }, signal, 5000);
    await c.call("beta", "click", { element_token: "s00000001:5" }, signal, 5000);
    expect(calls().map((p) => [p.name, p.arguments.session])).toEqual([
      ["get_window_state", "bot-alpha"],
      ["click", "bot-beta"],
    ]);
  });

  test("a window read and a press come back with the app and the controls named", async () => {
    const c = await started();
    const signal = new AbortController().signal;
    const read = await c.call("b1", "get_window_state", { pid: 42 }, signal, 5000);
    expect(read.isError).toBe(false);
    expect(read.content.map((x) => x.type)).toEqual(["image", "text"]);
    expect(read.meta?.desktop).toMatchObject({ app: "Calculator", pid: 42, snapshot: "s00000001" });
    expect(read.meta?.desktop?.rows).toMatchObject({
      "0": ["window", "Calculator"],
      "5": ["button", "7"],
      "8": ["button", "Multiply"],
      "21": ["toolbar", ""],
    });
    const press = await c.call("b1", "click", { element_token: "s00000001:5" }, signal, 5000);
    expect(press.meta?.desktop).toMatchObject({ app: "Calculator", pid: 42, targets: [["button", "7"]] });
    const steps = await c.call(
      "b1",
      "run_steps",
      {
        steps: [
          { tool: "click", args: { element_token: "s00000001:5" } },
          { tool: "click", args: { element_token: "s00000001:8" } },
        ],
      },
      signal,
      5000,
    );
    expect(steps.meta?.desktop?.targets).toEqual([
      ["button", "7"],
      ["button", "Multiply"],
    ]);
    // Another bot read nothing: its press names no control.
    const other = await c.call("b2", "click", { element_token: "s00000001:5" }, signal, 5000);
    expect(other.meta?.desktop?.targets).toBeUndefined();
  });

  test("a bot's first desktop call says whether apps may be used, and how", async () => {
    const c = await started();
    const signal = new AbortController().signal;
    const open = await c.call("b1", "open", {}, signal, 5000);
    expect(open.isError).toBe(false);
    const text = (open.content[0] as { text: string }).text;
    expect(text).toContain(GUIDE);
    expect(text).toContain("get_window_state, click, scroll, run_steps");
    process.env.FAKE_CUA_AX = "0";
    await c.start(); // Started again, as after a permission changed.
    const denied = await c.call("b1", "open", {}, signal, 5000);
    expect(denied.isError).toBe(true);
    expect((denied.content[0] as { text: string }).text).toMatch(/accessibility/i);
  });

  test("a call that does not answer ends at its time, and Cua Driver is told to stop it", async () => {
    const c = await started();
    const t0 = Date.now();
    const r = await c.call("b1", "scroll", { amount: 999 }, new AbortController().signal, 300);
    expect(r.isError).toBe(true);
    expect((r.content[0] as { text: string }).text).toContain("did not finish within");
    expect(Date.now() - t0).toBeLessThan(3000);
    await Bun.sleep(100);
    expect(heard().some((e) => e.heard?.method === "notifications/cancelled")).toBe(true);
    // Stop pressed while a call runs ends it too.
    const abort = new AbortController();
    const pending = c.call("b1", "scroll", { amount: 999 }, abort.signal, 30_000);
    abort.abort();
    expect((await pending).isError).toBe(true);
  });

  test("stopping ends the daemon; one left by an agent that was killed is ended at the next start", async () => {
    const c = await started();
    const pid = Number(readFileSync(join(home, "cua", "daemon.pid"), "utf8"));
    expect(alive(pid)).toBe(true);
    await c.stop();
    expect(alive(pid)).toBe(false);
    // A daemon an earlier run left behind (its agent was killed outright, by an older OpenBot).
    mkdirSync(join(home, "cua"), { recursive: true });
    const left = Bun.spawn([program, "serve", "--socket", join(dir, "old.sock"), "--pid-file", join(home, "cua", "daemon.pid")], {
      env: { ...process.env },
      stdout: "ignore",
      stderr: "ignore",
    });
    try {
      for (let i = 0; i < 50 && pidFile() !== String(left.pid); i++) await Bun.sleep(50);
      expect(alive(left.pid)).toBe(true);
      await started();
      await Promise.race([left.exited, Bun.sleep(3000)]);
      expect(left.exitCode !== null || left.signalCode !== null).toBe(true);
    } finally {
      left.kill(9);
    }
  });

  test("the daemon ends with the agent that started it, however the agent ends", async () => {
    // An agent of its own, killed outright once Cua Driver runs.
    const script = join(dir, "agent.ts");
    writeFileSync(
      script,
      `import { CuaDriver } from ${JSON.stringify(join(import.meta.dir, "..", "src", "computer", "cua.ts"))};
const c = new CuaDriver({ home: ${JSON.stringify(home)}, program: ${JSON.stringify(program)}, log: () => {} });
await c.start();
console.log("started");
setInterval(() => {}, 1 << 30);
`,
    );
    const agent = Bun.spawn([process.execPath, script], { env: { ...process.env }, stdout: "pipe", stderr: "inherit" });
    let daemon = 0;
    // The wait for "started" ends with the agent's output: at the latest when it is killed here.
    const limit = setTimeout(() => agent.kill(9), 10_000);
    try {
      const reader = (agent.stdout as ReadableStream<Uint8Array>).getReader();
      for (let out = ""; !out.includes("started"); ) {
        const { done, value } = await reader.read();
        if (done) throw new Error(`The agent ended before Cua Driver started: ${out}`);
        out += new TextDecoder().decode(value);
      }
      daemon = Number(readFileSync(join(home, "cua", "daemon.pid"), "utf8"));
      expect(alive(daemon)).toBe(true);
      agent.kill(9);
      for (let i = 0; i < 60 && alive(daemon); i++) await Bun.sleep(50);
      expect(alive(daemon)).toBe(false);
    } finally {
      clearTimeout(limit);
      agent.kill(9);
      if (daemon && alive(daemon)) process.kill(daemon, 9);
    }
  });

  test("a stop while it ends one left from before starts nothing", async () => {
    // Ending the old one takes a moment; the stop comes then.
    mkdirSync(join(home, "cua"), { recursive: true });
    const left = Bun.spawn([program, "serve", "--socket", join(dir, "old.sock"), "--pid-file", join(home, "cua", "daemon.pid")], {
      env: { ...process.env },
      stdout: "ignore",
      stderr: "ignore",
    });
    try {
      for (let i = 0; i < 50 && pidFile() !== String(left.pid); i++) await Bun.sleep(50);
      const c = new CuaDriver({ home, program, log: () => {} });
      const starting = c.start().catch((err: Error) => err.message);
      await Bun.sleep(5);
      await c.stop();
      expect(await starting).toBe("Cua Driver was stopped as it started.");
      await Bun.sleep(300);
      expect(heard().filter((e) => e.start === "serve" && e.pid !== left.pid && alive(e.pid))).toEqual([]);
    } finally {
      left.kill(9);
    }
  });

  test("a process that is not this agent's own daemon is never ended, whatever the pid file says", async () => {
    mkdirSync(join(home, "cua"), { recursive: true });
    // A Cua Driver of someone else's (another pid file), whose pid an old file of ours names.
    const other = Bun.spawn([program, "serve", "--socket", join(dir, "other.sock"), "--pid-file", join(dir, "other.pid")], {
      env: { ...process.env },
      stdout: "ignore",
      stderr: "ignore",
    });
    try {
      for (let i = 0; i < 50 && !alive(other.pid); i++) await Bun.sleep(20);
      await Bun.sleep(200);
      writeFileSync(join(home, "cua", "daemon.pid"), String(other.pid));
      await started();
      expect(alive(other.pid)).toBe(true);
    } finally {
      other.kill(9);
    }
  });

  test("a daemon that listens late: the relay, which ends while it does not, is started again until it does", async () => {
    process.env.FAKE_CUA_SERVE_DELAY = "600";
    try {
      const t0 = Date.now();
      const c = await started();
      expect(c.running).toBe(true);
      // Each relay that found no daemon ended its output at once (its exit came 1.5 s later): several were
      // tried in the 600 ms, which a relay known only by its exit would not allow.
      expect(Date.now() - t0).toBeLessThan(4000);
      expect(heard().filter((e) => e.ended).length).toBeGreaterThanOrEqual(2);
      expect(heard().filter((e) => e.start === "mcp").length).toBe(heard().filter((e) => e.ended).length + 1);
      expect((await c.call("b1", "scroll", { amount: 1 }, new AbortController().signal, 5000)).isError).toBe(false);
    } finally {
      delete process.env.FAKE_CUA_SERVE_DELAY;
    }
  });

  test("a relay that dies during a call: the call ends at once, and the next starts Cua Driver again", async () => {
    const c = await started();
    const signal = new AbortController().signal;
    const t0 = Date.now();
    const r = await c.call("b1", "scroll", { amount: 666 }, signal, 20_000);
    expect(r.isError).toBe(true);
    // It may have been done before the relay ended.
    expect(r.content).toEqual([{ type: "text", text: expect.stringContaining("It may have happened") }]);
    // Known when its output ended, not when its exit is seen (a moment later on Windows, here 1.5 s).
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(c.running).toBe(false);
    expect((await c.call("b1", "scroll", { amount: 1 }, signal, 5000)).isError).toBe(false);
    expect(heard().filter((e) => e.start === "serve").length).toBe(2);
  });

  /** Cua Driver with the apps of one system (the stand-in lists all three systems' shapes). */
  async function startedAs(platform: NodeJS.Platform) {
    await cua?.stop();
    cua = new CuaDriver({ home, program, log: () => {}, platform });
    await cua.start();
    return cua;
  }
  /** Launches, each as a bot would; what Cua was sent for each (null: refused, Cua sent nothing). */
  async function launches(c: CuaDriver, all: Record<string, string>[]) {
    const out: [Record<string, string>, unknown][] = [];
    for (const args of all) {
      const before = calls().filter((p) => p.name === "launch_app").length;
      const r = await c.call("b1", "launch_app", args, new AbortController().signal, 5000);
      const sent = calls().filter((p) => p.name === "launch_app");
      expect([args, r.isError]).toEqual([args, sent.length === before]);
      out.push([args, sent.length > before ? (({ session: _s, ...rest }) => rest)(sent.at(-1)?.arguments) : null]);
    }
    return out;
  }

  test("a launch opens only an app installed here, never a program found on PATH, an address or an unknown id", async () => {
    // On every system: nothing that is not an installed app's name or id reaches Cua.
    for (const platform of ["darwin", "win32", "linux"] as const) {
      const c = await startedAs(platform);
      const nothing: Record<string, string>[] = [
        { name: "winver" },
        { name: "x.bat" },
        { name: "www.example.com" },
        { name: "  " },
        { bundle_id: "com.example.none" },
      ];
      expect([platform, await launches(c, nothing)]).toEqual([platform, nothing.map((a) => [a, null])]);
    }
    // Without the list, nothing is launched.
    await cua?.stop();
    process.env.FAKE_CUA_APPS = "0";
    try {
      const c = await started();
      expect((await c.call("b2", "launch_app", { name: "Calculator" }, new AbortController().signal, 5000)).isError).toBe(true);
      expect(calls().filter((p) => p.name === "launch_app")).toEqual([]);
    } finally {
      delete process.env.FAKE_CUA_APPS;
    }
  });

  test("Windows: a package by its app id, a program by its own file without a shortcut's arguments, nothing else", async () => {
    const c = await startedAs("win32");
    expect(
      await launches(c, [
        { name: "计算器" },
        { bundle_id: "microsoft.windowscalculator_8wekyb3d8bbwe!app" },
        { bundle_id: "Microsoft.WindowsCalculator_8wekyb3d8bbwe" }, // without `!` Windows takes it for a name
        { name: "notepad++ " },
        { name: "Microsoft Edge" },
        { name: "Developer Command Prompt" },
        { name: "Odd Folder" }, // ".exe " inside a folder's name
        { name: "Network Tool" }, // a share: never
        { name: "Two Bangs" }, // two `!`: Windows takes it for a name
        { name: "Chrome App" }, // an app id without `!`
        { name: "Calculator" }, // a Mac's: not here
        { name: "Google Chrome" }, // a Linux one: not here
      ]),
    ).toEqual([
      [{ name: "计算器" }, { bundle_id: "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App" }],
      [{ bundle_id: "microsoft.windowscalculator_8wekyb3d8bbwe!app" }, { bundle_id: "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App" }],
      [{ bundle_id: "Microsoft.WindowsCalculator_8wekyb3d8bbwe" }, null],
      [{ name: "notepad++ " }, { path: "C:\\Program Files\\Notepad++\\notepad++.exe" }],
      [{ name: "Microsoft Edge" }, { path: "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" }],
      [{ name: "Developer Command Prompt" }, { path: "C:\\Windows\\System32\\cmd.exe" }],
      [{ name: "Odd Folder" }, { path: "C:\\Tools\\a.exe files\\app.exe" }],
      [{ name: "Network Tool" }, null],
      [{ name: "Two Bangs" }, null],
      [{ name: "Chrome App" }, null],
      [{ name: "Calculator" }, null],
      [{ name: "Google Chrome" }, null],
    ]);
    // The bot is told what was left out of a shortcut.
    const edge = await c.call("b1", "launch_app", { name: "Microsoft Edge" }, new AbortController().signal, 5000);
    expect(edge.content.at(-1)).toEqual({
      type: "text",
      text: "Its shortcut's arguments were left out (--source-shortcut-location=start-menu): if the app does not appear, that is why.",
    });
    const plain = await c.call("b1", "launch_app", { name: "Notepad++" }, new AbortController().signal, 5000);
    expect(plain.content).toEqual([{ type: "text", text: "launch_app done" }]);
  });

  test("a Mac: an app by its bundle id; two apps of one name are told apart by their ids", async () => {
    const c = await startedAs("darwin");
    expect(
      await launches(c, [
        { name: "calculator" },
        { bundle_id: "COM.apple.Calculator" },
        { name: "ChatGPT" },
        { bundle_id: "com.openai.codex.cli" },
        { name: "Notepad++" },
      ]),
    ).toEqual([
      [{ name: "calculator" }, { bundle_id: "com.apple.calculator" }],
      [{ bundle_id: "COM.apple.Calculator" }, { bundle_id: "com.apple.calculator" }],
      [{ name: "ChatGPT" }, null],
      [{ bundle_id: "com.openai.codex.cli" }, { bundle_id: "com.openai.codex.cli" }],
      [{ name: "Notepad++" }, null],
    ]);
    const twins = await c.call("b1", "launch_app", { name: "ChatGPT" }, new AbortController().signal, 5000);
    expect(twins.content).toEqual([
      { type: "text", text: '2 apps here are named "ChatGPT": give the id of the one you mean (com.openai.codex, com.openai.codex.cli).' },
    ]);
    // An unknown name is answered with the names there are (in the system's own words), never the ids alone.
    const unknown = await c.call("b1", "launch_app", { name: "Rechner" }, new AbortController().signal, 5000);
    expect(unknown.content).toEqual([{ type: "text", text: expect.stringContaining("The apps here: Calculator, ChatGPT") }]);
    // Neither a name nor an id: asked for one, with the names there are.
    for (const input of [{}, { name: "  " }]) {
      const none = await c.call("b1", "launch_app", input, new AbortController().signal, 5000);
      expect(none.content).toEqual([
        { type: "text", text: expect.stringMatching(/^Say which app to open, by its name or its id\. The apps here: Calculator, ChatGPT/) },
      ]);
    }
  });

  test("Linux: an app by its own launch command, never its name, which Cua would run as a command first", async () => {
    const c = await startedAs("linux");
    expect(await launches(c, [{ name: "google chrome" }, { bundle_id: "byobu" }, { name: "dconf Editor" }, { name: "dconf" }])).toEqual([
      [{ name: "google chrome" }, { launch_path: "/usr/bin/google-chrome-stable" }],
      [{ bundle_id: "byobu" }, { launch_path: "env TERM=xterm-256color byobu" }],
      [{ name: "dconf Editor" }, { launch_path: "dconf-editor" }],
      [{ name: "dconf" }, null],
    ]);
  });

  test("a stopped Cua Driver is never started again, nor ends the one the agent started after it", async () => {
    const c = await started();
    const signal = new AbortController().signal;
    const stopping = c.stop();
    const r = await c.call("b1", "scroll", { amount: 1 }, signal, 5000);
    await stopping;
    expect(r.isError).toBe(true);
    expect(heard().filter((e) => e.start === "serve" && alive(e.pid))).toEqual([]);
    // The agent starts a new one in the same folder (the same pid file): a late call to the old one
    // starts nothing and leaves the new daemon be.
    const next = await started();
    const daemon = Number(pidFile());
    expect((await c.call("b1", "scroll", { amount: 1 }, signal, 5000)).isError).toBe(true);
    expect(alive(daemon)).toBe(true);
    expect(next.running).toBe(true);
    expect(heard().filter((e) => e.start === "serve").length).toBe(2);
  });

  test("the agent's restarts go one at a time; the one before is out of reach at once", async () => {
    const lines: string[] = [];
    let changes = 0;
    const keeper = new CuaKeeper({
      make: async () => new CuaDriver({ home, program, log: () => {} }),
      log: (l) => lines.push(l),
      changed: () => changes++,
    });
    try {
      await keeper.restart();
      const first = keeper.ready as CuaDriver;
      expect(first.running).toBe(true);
      // Three screen changes close together.
      const restarts = [keeper.restart(), keeper.restart(), keeper.restart()];
      expect(keeper.ready).toBe(null);
      // A call to the one before starts nothing.
      expect((await first.call("b1", "scroll", { amount: 1 }, new AbortController().signal, 5000)).isError).toBe(true);
      await Promise.all(restarts);
      expect(keeper.ready?.running).toBe(true);
      // Of three restarts asked for together, only the last starts one.
      const serves = heard().filter((e) => e.start === "serve");
      expect(serves.length).toBe(2);
      expect(serves.filter((e) => alive(e.pid)).map((e) => e.pid)).toEqual([Number(pidFile())]);
      expect(changes).toBeGreaterThanOrEqual(8);
    } finally {
      await keeper.stop();
    }
    expect(heard().filter((e) => e.start === "serve" && alive(e.pid))).toEqual([]);
  });

  test("the agent leaving while it starts Cua Driver again leaves nothing running", async () => {
    const keeper = new CuaKeeper({ make: async () => new CuaDriver({ home, program, log: () => {} }), log: () => {}, changed: () => {} });
    await keeper.restart();
    // A daemon that listens late: the agent leaves while the new one starts.
    process.env.FAKE_CUA_SERVE_DELAY = "1000";
    const restarting = keeper.restart();
    try {
      for (let i = 0; i < 100 && heard().filter((e) => e.start === "serve").length < 2; i++) await Bun.sleep(20);
      expect(heard().filter((e) => e.start === "serve").length).toBe(2);
      await keeper.stop();
      await restarting;
    } finally {
      delete process.env.FAKE_CUA_SERVE_DELAY;
    }
    expect(keeper.ready).toBe(null);
    await Bun.sleep(300);
    expect(heard().filter((e) => e.start === "serve" && alive(e.pid))).toEqual([]);
    expect(heard().filter((e) => e.start === "serve").length).toBe(2);
    // And when it leaves before a start asked for has begun, none is even made.
    let made = 0;
    const early = new CuaKeeper({
      make: async () => {
        made++;
        return new CuaDriver({ home, program, log: () => {} });
      },
      log: () => {},
      changed: () => {},
    });
    const asked = early.restart();
    await early.stop();
    await asked;
    expect(made).toBe(0);
    expect(heard().filter((e) => e.start === "serve").length).toBe(2);
  });

  test("a restart asked for while one starts keeps that one from being used", async () => {
    const made: CuaDriver[] = [];
    const readies: (CuaDriver | null)[] = [];
    const keeper = new CuaKeeper({
      make: async () => {
        const d = new CuaDriver({ home, program, log: () => {} });
        made.push(d);
        return d;
      },
      log: () => {},
      changed: () => readies.push(keeper.ready),
    });
    try {
      process.env.FAKE_CUA_SERVE_DELAY = "500";
      const first = keeper.restart();
      for (let i = 0; i < 100 && heard().filter((e) => e.start === "serve").length < 1; i++) await Bun.sleep(10);
      const second = keeper.restart();
      delete process.env.FAKE_CUA_SERVE_DELAY;
      await Promise.all([first, second]);
      expect(made.length).toBe(2);
      // The first was never offered: a restart was asked for while it started.
      expect(readies.filter(Boolean)).toEqual([made[1]]);
      expect(keeper.ready).toBe(made[1]);
    } finally {
      delete process.env.FAKE_CUA_SERVE_DELAY;
      await keeper.stop();
    }
  });

  test("a failure while starting it again is told, and what the computer offers is sent again", async () => {
    const lines: string[] = [];
    let changes = 0;
    const keeper = new CuaKeeper({
      make: async () => {
        throw new Error("the disk is full");
      },
      log: (l) => lines.push(l),
      changed: () => changes++,
    });
    await keeper.restart();
    expect(lines).toEqual(["Cua Driver could not be started again: the disk is full"]);
    expect(changes).toBe(2);
    expect(keeper.ready).toBe(null);
  });

  test("a call that waits on a start ends at its own time", async () => {
    process.env.FAKE_CUA_SERVE_DELAY = "3000";
    try {
      cua = new CuaDriver({ home, program, log: () => {} });
      const t0 = Date.now();
      const r = await cua.call("b1", "scroll", { amount: 1 }, new AbortController().signal, 500);
      expect(r.isError).toBe(true);
      expect(Date.now() - t0).toBeLessThan(1500);
    } finally {
      delete process.env.FAKE_CUA_SERVE_DELAY;
    }
  });

  test("a bot opening the desktop reads OpenBot's guide for its tools, never Cua's, which names others", async () => {
    const c = await started();
    const opened = await c.call("b1", "open", {}, new AbortController().signal, 5000);
    const text = opened.content.map((p) => (p.type === "text" ? p.text : "")).join("");
    expect(text).toContain(GUIDE);
    expect(text).not.toContain("verify_state");
    // Every tool and argument the guide names is one bots have.
    const theirs = new Set<string>([...DESKTOP_TOOLS, ...Object.values(ALLOWED_ARGS).flat(), ...STEP_TARGET_ARGS, "snapshot_id"]);
    for (const n of [...GUIDE.matchAll(/`([a-z_]+)`/g)].map((m) => m[1] as string)) expect([n, theirs.has(n)]).toEqual([n, true]);
  });

  test("a daemon that dies as it starts is known at once", async () => {
    process.env.FAKE_CUA_SERVE_DIES = "1";
    try {
      const t0 = Date.now();
      const failed = await new CuaDriver({ home, program, log: () => {} }).start().catch((err: Error) => err.message);
      expect(failed).toBe("Cua Driver stopped as it started (SIGKILL).");
      expect(Date.now() - t0).toBeLessThan(3000);
    } finally {
      delete process.env.FAKE_CUA_SERVE_DIES;
    }
  });

  test("a stop while it starts leaves nothing running", async () => {
    for (const wait of [0, 40, 150]) {
      const c = new CuaDriver({ home, program, log: () => {} });
      const starting = c.start().catch(() => {});
      await Bun.sleep(wait);
      await c.stop();
      await starting;
      await c.stop();
      await Bun.sleep(300);
      const left = heard().filter((e) => e.start === "serve" && alive(e.pid));
      expect({ wait, left: left.map((e) => e.pid) }).toEqual({ wait, left: [] });
    }
  });
});

describe("Cua Driver's programs, written out of the agent", () => {
  test("a copy that differs from the agent's own is written again, even of the same size", async () => {
    const d = mkdtempSync(join(tmpdir(), "openbot-cua-out-"));
    try {
      const inside = join(d, "inside");
      writeFileSync(inside, "the real program");
      const out = join(d, "bin");
      await writeOut(out, { "cua-driver": inside });
      expect(readFileSync(join(out, "cua-driver"), "utf8")).toBe("the real program");
      // Someone put another program of the same size in its place.
      writeFileSync(join(out, "cua-driver"), "another programX");
      await writeOut(out, { "cua-driver": inside });
      expect(readFileSync(join(out, "cua-driver"), "utf8")).toBe("the real program");
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });
});

describe("how the chat names controls", () => {
  test("a note keeps only labelled rows, without characters that hide or steer text", () => {
    const note = cleanNote({
      app: "Calc\u202eulator",
      rows: { "1": ["button", "Sa\u200bve"], "2": ["row", ""], "3": ["text", "a\u0007b"] },
    });
    expect(note).toEqual({ app: "Calculator", rows: { "1": ["button", "Save"], "3": ["text", "ab"] } });
  });

  test("rows by number, with their kind and label", () => {
    expect(kindOf("AXPopUpButton")).toBe("pop up button");
    expect(kindOf("Button")).toBe("button");
    expect(
      rowsOf('- [3] AXTextField "Save As" = "notes"\n  - AXImage (home)\n  - [9] AXButton (Cancel)\n  - [10] AXRow [actions=[press]]'),
    ).toEqual({
      "3": ["text field", "Save As"],
      "9": ["button", "Cancel"],
      "10": ["row", ""],
    });
  });
});
