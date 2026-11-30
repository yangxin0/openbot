#!/usr/bin/env bun
// OpenBot computer agent: connects one computer to an OpenBot server so the
// user's bots can work on it.

import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { arch, homedir, hostname, platform, release, userInfo } from "node:os";
import { join } from "node:path";
import type { ComputerInfo } from "../shared/protocol.ts";
import { VERSION } from "../shared/version.ts";
import { AcpManager } from "./acp.ts";
import { BrowserManager } from "./browser.ts";
import { describeCapabilities, detectCapabilities } from "./capabilities.ts";
import { agentHome, configPath, loadComputerConfig, saveComputerConfig } from "./config.ts";
import { Connection } from "./connection.ts";
import { Desktop } from "./desktop.ts";
import { driverFor } from "./drivers/index.ts";

const HELP = `OpenBot computer agent ${VERSION}

Usage:
  openbot-computer join <server-url> <pairing-code> [--name <name>] [--no-run]
      Connect this computer to your OpenBot account, then start the agent.
  openbot-computer run              Start the agent (keeps one connection to the server).
  openbot-computer status           Show the saved connection settings.
  openbot-computer doctor [--check-agents]
      Show what bots can do on this computer and how to enable more. --check-agents also starts
      each coding agent and opens a session (no prompt is sent).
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
  const capabilities = await detectCapabilities(config);
  const conn = new Connection(config, computerInfo(), capabilities, log, (reason) => {
    console.error(reason);
    process.exit(3);
  });
  conn.acp = new AcpManager(config, log);
  conn.browser = new BrowserManager(capabilities.browser, home, { headless: config.browser?.headless });
  conn.desktop = new Desktop(capabilities.desktop, driverFor(capabilities.desktop, home));
  conn.start();
  log(`OpenBot computer agent ${VERSION} starting (${config.server}).`);
  for (const line of describeCapabilities(capabilities, process.platform)) log(line);
  // Look again now and then: a browser may get installed, a permission granted.
  setInterval(
    () => {
      detectCapabilities(config)
        .then((c) => {
          // A granted permission or a new screen size takes effect for the next action.
          if (JSON.stringify(c.desktop) !== JSON.stringify(capabilities.desktop)) {
            conn.desktop = new Desktop(c.desktop, driverFor(c.desktop, home));
            capabilities.desktop = c.desktop;
          }
          conn.updateCapabilities(c);
        })
        .catch(() => {});
    },
    10 * 60 * 1000,
  ).unref();

  const shutdown = (signal: string) => {
    log(`${signal}: stopping`);
    conn.acp?.closeAll();
    void conn.browser?.closeAll();
    conn.stop();
    // Exit even if a socket lingers.
    setTimeout(() => process.exit(0), 300);
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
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
  const config = loadComputerConfig(home);
  const caps = await detectCapabilities(config);
  console.log(`OpenBot computer agent ${VERSION} on ${platform()} ${arch()}`);
  for (const line of describeCapabilities(caps, process.platform)) console.log(line);
  if (checkAgents && caps.acp.length) {
    console.log("\nChecking the coding agents (the first run may download them)...");
    const manager = new AcpManager(config);
    const workspace = join(home, "doctor-workspace");
    for (const a of caps.acp) {
      const r = await manager.check(a.id, workspace);
      console.log(`${a.name}: ${r.ok ? "OK, " : "FAILED: "}${r.text}`);
    }
    manager.closeAll();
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
