#!/usr/bin/env bun
// OpenBot computer agent: connects one computer to an OpenBot server so the
// user's bots can work on it.

import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { arch, homedir, hostname, platform, release, userInfo } from "node:os";
import { join } from "node:path";
import type { ComputerInfo } from "../shared/protocol.ts";
import { VERSION } from "../shared/version.ts";
import { AcpManager } from "./acp.ts";
import { agentsCommand } from "./agent-commands.ts";
import { Agents } from "./agents.ts";
import { BrowserManager } from "./browser.ts";
import { agentsFolder, describeCapabilities, desktopChanged, detectCapabilities, realEnv } from "./capabilities.ts";
import { agentHome, configPath, loadComputerConfig, saveComputerConfig } from "./config.ts";
import { Connection } from "./connection.ts";
import { CUA_VERSION, CuaDriver, cuaProcessEnv, cuaProgram } from "./cua.ts";
import { driverFor } from "./drivers/index.ts";
import { installPackages } from "./install-packages.ts";
import { addLoginPath } from "./login-path.ts";
import { type BrowserBuild, buildTarget, OwnBrowser } from "./own-browser.ts";
import { OwnScreen, SCREEN_PROGRAMS, wantsOwnScreen } from "./own-screen.ts";
import { ScreenVideo } from "./screen-video.ts";
import { missingLibraries, missingScreenPrograms, packageManager } from "./system-packages.ts";

const HELP = `OpenBot computer agent ${VERSION}

Usage:
  openbot-computer join <server-url> <pairing-code> [--name <name>] [--no-run]
      Connect this computer to your OpenBot account, then start the agent.
  openbot-computer run              Start the agent (keeps one connection to the server).
  openbot-computer status           Show the saved connection settings.
  openbot-computer doctor [--check-agents]
      Show what bots can do on this computer and how to enable more. --check-agents also starts
      each coding agent and asks whether it is signed in (no prompt is sent).
  openbot-computer agents [sign-in | install | add | remove]
      The coding agents of this computer.
  openbot-computer install-packages
      Add what a Linux computer lacks for bots from its system's packages: a screen of
      OpenBot's own where it has none, and what the browser needs. Asks for your password.
  openbot-computer install-service  Start the agent at login (launchd on macOS, systemd on Linux).
  openbot-computer uninstall-service
  openbot-computer leave            Forget the saved settings on this computer.

Options:
  --home <dir>   Settings folder (default ~/.openbot, or OPENBOT_COMPUTER_HOME).

The agent runs bot commands as the user who started it. Do not run it as root.`;

const SERVICE_LABEL = "dev.openbot.computer";

async function main(argv: string[]) {
  const homeIdx = argv.indexOf("--home");
  const home = agentHome(homeIdx >= 0 ? argv[homeIdx + 1] : undefined);
  const args = homeIdx >= 0 ? argv.filter((_, i) => i !== homeIdx && i !== homeIdx + 1) : argv;
  const [cmd, ...rest] = args;

  switch (cmd) {
    case "join":
      return join_(home, rest);
    case "run":
      return run(home);
    case "status":
      return status(home);
    case "doctor":
      return doctor(home, rest.includes("--check-agents"));
    case "agents":
      await addLoginPath();
      return process.exit(await agentsCommand(home, rest));
    case "install-packages":
      return process.exit(await installPackages(home));
    case "install-service":
      return installService(home);
    case "uninstall-service":
      return uninstallService();
    case "leave":
      rmSync(configPath(home), { force: true });
      return console.log("Forgot this computer's settings. Remove it in the web app too.");
    case "--version":
    case "-v":
      return console.log(VERSION);
    case undefined:
    case "help":
    case "--help":
    case "-h":
      return console.log(HELP);
    default:
      console.error(`Unknown command "${cmd}".\n\n${HELP}`);
      process.exit(2);
  }
}

async function join_(home: string, args: string[]) {
  const nameIdx = args.indexOf("--name");
  const name = nameIdx >= 0 ? args[nameIdx + 1] : hostname().replace(/\.local$/, "");
  const positional = args.filter((a, i) => !a.startsWith("--") && (nameIdx < 0 || (i !== nameIdx && i !== nameIdx + 1)));
  const [serverArg, code] = positional;
  if (!serverArg || !code) {
    console.error(HELP);
    process.exit(2);
  }
  const server = serverArg.replace(/\/+$/, "");
  const res = await fetch(`${server}/api/computers`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, name }),
  }).catch((err) => {
    console.error(`Cannot reach ${server}: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
  const body = (await res.json().catch(() => ({}))) as { computerId?: string; name?: string; token?: string; error?: string };
  if (!res.ok || !body.token || !body.computerId) {
    console.error(`The server refused to join: ${body.error ?? `HTTP ${res.status}`}`);
    process.exit(1);
  }
  saveComputerConfig(home, { server, computerId: body.computerId, name: body.name ?? name, token: body.token });
  console.log(`Joined as "${body.name}". Settings saved in ${configPath(home)}.`);
  if (args.includes("--no-run")) return;
  return run(home);
}

async function run(home: string) {
  const config = loadComputerConfig(home);
  if (!config) {
    console.error(`Not joined yet. Create a pairing code in the web app, then run:\n  openbot-computer join <server-url> <code>`);
    process.exit(1);
  }
  if (process.getuid?.() === 0) console.warn("Warning: running as root. Bots will have full control of this computer.");

  const log = (line: string) => console.log(`${new Date().toISOString()} ${line}`);
  await addLoginPath();
  const folder = agentsFolder(home);
  // A computer without a browser gets one from OpenBot, fetched as soon as it is seen to have none.
  // (Tests: another list of builds, a stand-in for the makers' site, on a computer that then counts as having no browser.)
  const listFile = process.env.OPENBOT_OWN_BROWSER_LOCK;
  const list = listFile ? (JSON.parse(readFileSync(listFile, "utf8")) as { version: string; targets: Record<string, BrowserBuild> }) : null;
  const seen = { installed: list === null };
  const own: OwnBrowser = new OwnBrowser(home, {
    ...(list ? { build: list.targets[buildTarget(process.platform, process.arch)] ?? null, version: list.version } : {}),
    log,
    onChange: (state) => {
      // Ready: it is found like any other browser.
      if (state.state === "ready") return void look().catch(() => {});
      // Failed: said, and left at that. It is tried again when the computer is asked to look
      // again (its owner's "Try again", or the look every ten minutes), never by itself at once:
      // a fetch that fails for good would otherwise be asked for without end.
      // (On its way it says how far it is only now and then.)
      conn.updateCapabilities(capabilities());
    },
  });
  /** The libraries OpenBot's own browser cannot find on this system: it cannot start while there are any. */
  let lacking: string[] = [];
  const ownNow = async () => {
    if (own.now.state !== "ready") return null;
    lacking = process.platform === "linux" ? await missingLibraries(realEnv(), own.now.executable) : [];
    return lacking.length ? null : { executable: own.now.executable, version: own.now.version };
  };
  // A Linux computer without a screen gets one of OpenBot's own, before anything looks for a desktop.
  let looking = false;
  let lookAgain: (() => Promise<void>) | null = null;
  const ownScreen = new OwnScreen(home, {
    log,
    // One that ended, or came back, by itself: the computer says how it stands now.
    onChange: () => {
      if (!looking) void lookAgain?.().catch(() => {});
    },
  });
  await ownScreen.ensure();
  /** Whether OpenBot knows how to add what is missing here (the app then shows the command that does). */
  const known = process.platform === "linux" && packageManager(realEnv()) !== null;
  let found = await detectCapabilities(config, realEnv(), folder, await ownNow(), seen);
  const acp = new AcpManager(config, log, realEnv(), undefined, folder);
  // Apps on the desktop for bots, through Cua Driver: offered while it runs (cua.ts).
  let cua: CuaDriver | null = null;
  const capabilities = () => ({
    ...found,
    ...(found.desktop
      ? {
          desktop: {
            ...found.desktop,
            ...(ownScreen.now.state === "running" ? { own: true } : {}),
            ...(cua?.running ? { tools: cua.tools, guide: cua.guide } : {}),
          },
        }
      : {}),
    acp: agents.list(),
    ...(found.browser
      ? {}
      : own.now.state === "ready" && lacking.length
        ? { ownBrowser: { state: "lacks" as const, known } }
        : own.now.state === "getting" || own.now.state === "failed"
          ? { ownBrowser: own.now }
          : {}),
    ...(ownScreen.now.state === "missing"
      ? { ownScreen: { state: "missing" as const, lacks: ownScreen.now.lacks, known } }
      : ownScreen.now.state === "failed"
        ? { ownScreen: ownScreen.now }
        : {}),
  });
  const agents: Agents = new Agents(config, acp, folder, () => conn.updateCapabilities(capabilities()));
  const conn = new Connection(config, computerInfo(), capabilities(), log, (reason) => {
    console.error(reason);
    process.exit(3);
  });
  conn.acp = acp;
  conn.browser = new BrowserManager(found.browser, home, { headless: config.browser?.headless });
  // This computer's mouse and keyboard for its owner, in control in a live view (bots use apps through Cua Driver).
  let driver = driverFor(found.desktop, home);
  /** Starts Cua Driver again: a new screen, or a permission granted (a Mac answers each program once). */
  const startCua = async () => {
    await cua?.stop();
    cua = null;
    conn.cua = null;
    const program = found.desktop ? await cuaProgram(home) : null;
    if (found.desktop && !program) log("Cua Driver is not in this agent: bots cannot use apps on this desktop.");
    if (program) {
      // Known before it starts: an agent that is stopped meanwhile stops it too.
      const next = new CuaDriver({ home, program, log });
      cua = next;
      try {
        await next.start();
        if (cua === next) conn.cua = next;
        log(`Cua Driver ${CUA_VERSION}: bots can use apps on this desktop.`);
      } catch (err) {
        await next.stop();
        if (cua === next) cua = null;
        log(`Cua Driver did not start: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    conn.updateCapabilities(capabilities());
  };
  // The desktop as video, made by a hidden Chrome of the agent's own (screen-video.ts): the way a bot's browser is shown.
  conn.screen = new ScreenVideo({
    home,
    executable: () => found.browser?.executable ?? null,
    screen: () => (found.desktop?.screen ? { width: found.desktop.width, height: found.desktop.height, scale: found.desktop.scale } : null),
    // Only a screen that is another than the one known is looked into further (its driver, what the computer offers).
    look: async () => {
      if (await desktopChanged(found.desktop)) await look();
    },
    driver: () => driver,
    onEnded: (ids, reason) => conn.streamsEnded(ids, reason),
    log,
  });
  /** The screen as it is now: which one, and what it allows. */
  const screenNow = () => `${process.env.DISPLAY ?? ""} ${JSON.stringify(found.desktop)}`;
  /** Looks again: a browser may get installed, a permission granted, an agent signed in, a screen's programs added. */
  const look = async () => {
    const before = found;
    const screenBefore = screenNow();
    looking = true;
    try {
      await ownScreen.ensure();
    } finally {
      looking = false;
    }
    found = await detectCapabilities(config, realEnv(), folder, await ownNow(), seen);
    // Still none: OpenBot's own is fetched, or tried again after it failed (it goes on where it stopped).
    if (!found.browser) void own.get();
    // A granted permission, a new screen size, another screen or a browser takes effect for the next action.
    if (screenNow() !== screenBefore) {
      void (driver as { close?: () => Promise<void> } | null)?.close?.().catch(() => {});
      driver = driverFor(found.desktop, home);
      void startCua().catch(() => {});
    }
    if (found.browser && !before.browser) {
      void conn.browser?.closeAll();
      conn.browser = new BrowserManager(found.browser, home, { headless: config.browser?.headless });
    }
    conn.updateCapabilities(capabilities());
  };
  conn.onCheck = async (agent) => {
    await look();
    await agents.check(agent);
  };
  lookAgain = look;
  conn.start();
  void startCua().catch(() => {});
  if (!found.browser) void own.get();
  log(`OpenBot computer agent ${VERSION} starting (${config.server}).`);
  for (const line of describeCapabilities(found, process.platform, ownScreen.now.state === "missing" ? ownScreen.now.lacks : undefined))
    log(line);
  setInterval(() => void look().catch(() => {}), 10 * 60 * 1000).unref();
  // `openbot-computer agents ...` changed computer.json (or touched it after a sign-in).
  let changed = configTime(home);
  setInterval(() => {
    const now = configTime(home);
    if (now === changed) return;
    changed = now;
    try {
      config.acp = loadComputerConfig(home)?.acp;
    } catch {
      return; // being written, or gone
    }
    void look()
      .then(() => agents.check())
      .catch(() => {});
  }, 2000).unref();
  // Tests turn this off: it starts the real agents of the computer they run on.
  if (process.env.OPENBOT_CHECK_AGENTS !== "off") void agents.check().catch(() => {});

  let leaving = false;
  const shutdown = async (signal: string) => {
    if (leaving) return;
    leaving = true;
    log(`${signal}: stopping`);
    conn.acp?.closeAll();
    void conn.browser?.closeAll();
    conn.stop();
    // Cua Driver's daemon would outlive the agent.
    await Promise.race([cua?.stop(), Bun.sleep(3000)]);
    // The hidden Chrome that shows this desktop is gone before the agent is: nothing that can see the screen runs on.
    await Promise.race([conn.screen?.stopAll(), Bun.sleep(2500)]);
    // A screen of OpenBot's own ends with the agent, and what is on it with the screen.
    await Promise.race([ownScreen.stop(), Bun.sleep(3000)]);
    // Exit even if a socket lingers.
    setTimeout(() => process.exit(0), 300);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

function configTime(home: string): number {
  return statSync(configPath(home), { throwIfNoEntry: false })?.mtimeMs ?? 0;
}

function computerInfo(): ComputerInfo {
  return {
    hostname: hostname(),
    platform: platform(),
    arch: arch(),
    release: release(),
    username: userInfo().username,
    homedir: homedir(),
    shell: process.env.SHELL ?? (platform() === "win32" ? "powershell" : "/bin/sh"),
    agentVersion: VERSION,
  };
}

async function doctor(home: string, checkAgents: boolean) {
  await addLoginPath();
  const config = loadComputerConfig(home);
  const env = realEnv();
  // The browser OpenBot brought counts only when it can start here.
  const own = new OwnBrowser(home);
  const lacking = own.now.state === "ready" && process.platform === "linux" ? await missingLibraries(env, own.now.executable) : [];
  const usable = own.now.state === "ready" && lacking.length === 0 ? { executable: own.now.executable, version: own.now.version } : null;
  const caps = await detectCapabilities(config, env, agentsFolder(home), usable);
  // A Linux computer without a screen: what a screen of OpenBot's own still lacks there.
  const ownScreen = wantsOwnScreen(process.platform, process.env)
    ? missingScreenPrograms(env.which).map((p) => SCREEN_PROGRAMS.find((s) => s.program === p)?.name ?? p)
    : undefined;
  console.log(`OpenBot computer agent ${VERSION} on ${platform()} ${arch()}`);
  for (const line of describeCapabilities(caps, process.platform, ownScreen)) console.log(line);
  if (caps.desktop) {
    // Started only to ask its version: it says nothing about permissions and touches no app.
    const program = await cuaProgram(home);
    const version = program
      ? Bun.spawnSync([program, "--version"], { env: cuaProcessEnv(home) })
          .stdout.toString()
          .trim()
      : "";
    console.log(
      program
        ? `Apps on the desktop: through Cua Driver (${version || `${CUA_VERSION}, does not start`})`
        : "Apps on the desktop: no (Cua Driver is not in this agent)",
    );
  }
  if (lacking.length) {
    console.log(`  OpenBot's own browser is there but cannot start: this system lacks ${lacking.length} of the libraries it needs.`);
    console.log("  To add them: openbot-computer install-packages");
  }
  if (checkAgents) {
    console.log("");
    await agentsCommand(home, ["list"]);
  }
  if (!config) console.log("\nNot joined yet: openbot-computer join <server-url> <code>");
}

async function status(home: string) {
  const config = loadComputerConfig(home);
  if (!config) return console.log("Not joined. Run: openbot-computer join <server-url> <code>");
  console.log(`Server:   ${config.server}\nComputer: ${config.name} (${config.computerId})\nSettings: ${configPath(home)}`);
  const health = await fetch(`${config.server}/healthz`, { signal: AbortSignal.timeout(5000) })
    .then((r) => (r.ok ? "reachable" : `HTTP ${r.status}`))
    .catch((err) => `unreachable (${err instanceof Error ? err.message : String(err)})`);
  console.log(`Server is ${health}.`);
}

// ---------- background service ----------

/** The command that starts this agent, for compiled binaries and for `bun main.ts`. */
function selfCommand(home: string): string[] {
  const compiled = Bun.main.startsWith("/$bunfs/") || /^[A-Z]:\\~BUN\\/.test(Bun.main);
  return compiled ? [process.execPath, "run", "--home", home] : [process.execPath, Bun.main, "run", "--home", home];
}

async function installService(home: string) {
  if (!loadComputerConfig(home)) {
    console.error("Join first: openbot-computer join <server-url> <code>");
    process.exit(1);
  }
  const cmd = selfCommand(home);
  const logFile = join(home, "computer.log");

  if (process.platform === "darwin") {
    const dir = join(homedir(), "Library", "LaunchAgents");
    const plist = join(dir, `${SERVICE_LABEL}.plist`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      plist,
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${SERVICE_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${cmd.map((a) => `    <string>${xml(a)}</string>`).join("\n")}
  </array>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>${xml(process.env.PATH ?? "/usr/bin:/bin")}</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${xml(logFile)}</string>
  <key>StandardErrorPath</key><string>${xml(logFile)}</string>
</dict>
</plist>
`,
    );
    const uid = process.getuid?.() ?? 501;
    await Bun.spawn(["launchctl", "bootout", `gui/${uid}`, plist], { stdout: "ignore", stderr: "ignore" }).exited;
    const code = await Bun.spawn(["launchctl", "bootstrap", `gui/${uid}`, plist], { stdout: "inherit", stderr: "inherit" }).exited;
    if (code !== 0) process.exit(code);
    console.log(`Installed ${plist}. The agent now starts at login. Log: ${logFile}`);
    return;
  }

  if (process.platform === "linux") {
    const dir = join(homedir(), ".config", "systemd", "user");
    const unit = join(dir, "openbot-computer.service");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      unit,
      `[Unit]
Description=OpenBot computer agent
After=network-online.target

[Service]
ExecStart=${cmd.map(systemdQuote).join(" ")}
Restart=always
RestartSec=5
Environment=PATH=${process.env.PATH ?? "/usr/bin:/bin"}

[Install]
WantedBy=default.target
`,
    );
    for (const args of [
      ["systemctl", "--user", "daemon-reload"],
      ["systemctl", "--user", "enable", "--now", "openbot-computer.service"],
    ]) {
      const code = await Bun.spawn(args, { stdout: "inherit", stderr: "inherit" }).exited;
      if (code !== 0) process.exit(code);
    }
    console.log(`Installed ${unit}.`);
    console.log(`To keep it running when you are logged out: sudo loginctl enable-linger ${userInfo().username}`);
    console.log("Log: journalctl --user -u openbot-computer -f");
    return;
  }

  console.error("install-service supports macOS and Linux. On Windows, add `openbot-computer run` to Task Scheduler at log on.");
  process.exit(1);
}

async function uninstallService() {
  if (process.platform === "darwin") {
    const plist = join(homedir(), "Library", "LaunchAgents", `${SERVICE_LABEL}.plist`);
    await Bun.spawn(["launchctl", "bootout", `gui/${process.getuid?.() ?? 501}`, plist], { stdout: "ignore", stderr: "ignore" }).exited;
    rmSync(plist, { force: true });
    return console.log("Removed the launch agent.");
  }
  if (process.platform === "linux") {
    await Bun.spawn(["systemctl", "--user", "disable", "--now", "openbot-computer.service"], { stdout: "inherit", stderr: "inherit" })
      .exited;
    const unit = join(homedir(), ".config", "systemd", "user", "openbot-computer.service");
    if (existsSync(unit)) rmSync(unit);
    return console.log("Removed the systemd user service.");
  }
  console.error("Nothing to remove on this platform.");
}

function xml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function systemdQuote(s: string): string {
  return /^[\w@%+=:,./-]+$/.test(s) ? s : `"${s.replace(/(["\\])/g, "\\$1")}"`;
}

await main(process.argv.slice(2));
