// The computer agent inside the desktop app: once you sign in to a server, the
// app pairs this machine with it and runs the agent (the same openbot-computer
// program) as its child process, unless you turned that off for the server.
// On macOS the agent's Screen Recording and Accessibility permissions then
// belong to the app. The agent's own output tells the status.

import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

export type AgentStatus = "off" | "pairing" | "starting" | "connected" | "reconnecting" | "error";

export interface AgentState {
  status: AgentStatus;
  /** Shown in the tray: the computer's name when connected, or what went wrong. */
  detail: string;
}

/** The agent exits with this code when the server no longer knows the computer (see src/computer/main.ts). */
const REMOVED_EXIT = 3;
const MAX_BACKOFF_MS = 60_000;

export interface AgentOptions {
  /** The agent program and any leading arguments (["…/openbot-computer"] or ["bun", "…/main.ts"]). */
  command: string[];
  /** The agent's settings folder (one per server profile). */
  home: string;
  onChange: (state: AgentState) => void;
  /** First restart delay after a crash (tests make it short). */
  firstRetryMs?: number;
  /** A log line from the agent (kept by the app for troubleshooting). */
  onLog?: (line: string) => void;
  /** The computer was removed in the web app (the agent stays off until turned on again). */
  onRemoved?: () => void;
}

export class ComputerAgent {
  private child: ChildProcess | null = null;
  private stopping = false;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private failures = 0;
  private current: AgentState = { status: "off", detail: "" };
  private enabling: Promise<void> | null = null;

  constructor(private opts: AgentOptions) {}

  get state(): AgentState {
    return this.current;
  }

  /** The computer's id on the server once paired (from the agent's settings; the token is not read out). */
  get computerId(): string | null {
    try {
      const id = (JSON.parse(readFileSync(join(this.opts.home, "computer.json"), "utf8")) as { computerId?: unknown }).computerId;
      return typeof id === "string" ? id : null;
    } catch {
      return null;
    }
  }

  /** Paired with a server before (the agent's settings exist). */
  get joined(): boolean {
    return existsSync(join(this.opts.home, "computer.json"));
  }

  /**
   * Pairs with a code from the server (unless already paired), then runs the
   * agent. Calls while one is pairing wait for it, so a sign-in and the app's
   * start never pair the computer twice.
   */
  enable(server: string, pairingCode: () => Promise<string>, name: string): Promise<void> {
    this.enabling ??= this.pairAndStart(server, pairingCode, name).finally(() => {
      this.enabling = null;
    });
    return this.enabling;
  }

  private async pairAndStart(server: string, pairingCode: () => Promise<string>, name: string) {
    this.stopping = false;
    if (!this.joined) {
      this.set("pairing", "Pairing with the server…");
      let code: string;
      try {
        code = await pairingCode();
      } catch (err) {
        this.set("error", err instanceof Error ? err.message : String(err));
        return;
      }
      const out = await this.once(["join", server, code, "--name", name, "--no-run"]);
      if (out.code !== 0) {
        this.set("error", out.text.trim().split("\n").pop() || "Pairing failed.");
        return;
      }
    }
    if (!this.stopping) this.start();
  }

  /** Runs the agent; it reconnects by itself, and a crash restarts it with a growing delay. */
  start() {
    if (this.child || !this.joined) return;
    this.stopping = false;
    this.set("starting", "Starting…");
    const child = spawn(this.opts.command[0], [...this.opts.command.slice(1), "run", "--home", this.opts.home], {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    this.child = child;
    const onLine = (line: string) => {
      this.opts.onLog?.(line);
      const connected = /Connected to .* as "(.*)"\./.exec(line);
      if (connected) {
        this.failures = 0;
        this.set("connected", connected[1]);
      } else if (/Disconnected|No reply from the server/.test(line)) this.set("reconnecting", "Reconnecting…");
    };
    for (const stream of [child.stdout, child.stderr]) {
      let buf = "";
      stream?.on("data", (d: Buffer) => {
        buf += d.toString();
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const l of lines) if (l.trim()) onLine(l);
      });
    }
    child.on("error", (err) => this.set("error", `The agent could not start: ${err.message}`));
    child.on("exit", (code) => {
      if (this.child === child) this.child = null;
      if (this.stopping) return this.set("off", "");
      if (code === REMOVED_EXIT) {
        // Removed in the web app: forget the pairing and stay off; turning it on again pairs anew.
        this.forget();
        this.set("off", "This computer was removed in OpenBot.");
        this.opts.onRemoved?.();
        return;
      }
      const delay = Math.min(MAX_BACKOFF_MS, (this.opts.firstRetryMs ?? 1000) * 2 ** this.failures++);
      this.set("reconnecting", `The agent stopped; starting again in ${Math.round(delay / 1000)} s.`);
      this.retry = setTimeout(() => {
        this.retry = null;
        if (!this.stopping) this.start();
      }, delay);
    });
  }

  /** Stops the agent (SIGTERM, then SIGKILL after 3 seconds). */
  async stop() {
    this.stopping = true;
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    const child = this.child;
    if (!child) return this.set("off", "");
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        resolve();
      }, 3000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
      child.kill("SIGTERM");
    });
    this.child = null;
    this.set("off", "");
  }

  /** Runs one of the agent program's commands here (`agents install gemini`), and waits for it. */
  command(args: string[]): Promise<{ code: number; text: string }> {
    return this.once(args);
  }

  /** The same command as words a terminal can run. */
  commandLine(args: string[]): string[] {
    return [...this.opts.command, ...args, "--home", this.opts.home];
  }

  /** Where the agent keeps its settings. */
  get home(): string {
    return this.opts.home;
  }

  /** Forgets the pairing (the computer stays listed in the web app until removed there). */
  forget() {
    rmSync(join(this.opts.home, "computer.json"), { force: true });
  }

  private once(args: string[]): Promise<{ code: number; text: string }> {
    return new Promise((resolve) => {
      const child = spawn(this.opts.command[0], [...this.opts.command.slice(1), ...args, "--home", this.opts.home], {
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
      let text = "";
      child.stdout?.on("data", (d: Buffer) => {
        text += d.toString();
      });
      child.stderr?.on("data", (d: Buffer) => {
        text += d.toString();
      });
      child.on("error", (err) => resolve({ code: -1, text: `The agent could not start: ${err.message}` }));
      child.on("exit", (code) => resolve({ code: code ?? -1, text }));
    });
  }

  private set(status: AgentStatus, detail: string) {
    if (status === this.current.status && detail === this.current.detail) return;
    this.current = { status, detail };
    this.opts.onChange(this.current);
  }
}

/** Where the agent program is: an override, the copy inside the packaged app, or the source in development. */
export function agentCommand(env: NodeJS.ProcessEnv, resourcesPath: string, appPath: string, packaged: boolean): string[] {
  if (env.OPENBOT_COMPUTER_COMMAND) {
    const parsed = JSON.parse(env.OPENBOT_COMPUTER_COMMAND) as unknown;
    if (Array.isArray(parsed) && parsed.length && parsed.every((x) => typeof x === "string")) return parsed;
  }
  const exe = process.platform === "win32" ? "openbot-computer.exe" : "openbot-computer";
  if (packaged) return [join(resourcesPath, exe)];
  return ["bun", join(appPath, "..", "..", "src", "computer", "main.ts")];
}

/** What the page may ask about this computer's coding agents, checked. */
export type AgentRequest =
  | { action: "sign-in"; id: string }
  | { action: "install"; id: string }
  | { action: "add"; name: string; command: string };

export function agentRequest(raw: unknown): AgentRequest | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  // One line each: a name with a line break could hide what the question is about.
  const line = (v: unknown, max: number) => {
    const t = typeof v === "string" ? v.trim() : "";
    // biome-ignore lint/suspicious/noControlCharactersInRegex: that is what is refused
    return t && t.length <= max && !/[\u0000-\u001f\u007f\u2028\u2029]/.test(t) ? t : null;
  };
  if (r.action === "sign-in" || r.action === "install") {
    return typeof r.id === "string" && /^[a-z0-9][a-z0-9-]{0,31}$/.test(r.id) ? { action: r.action, id: r.id } : null;
  }
  if (r.action !== "add") return null;
  const name = line(r.name, 60);
  const command = line(r.command, 500);
  // Words that start with a dash would be options of the agent's program.
  return name && command && !name.startsWith("-") && !command.startsWith("-") ? { action: "add", name, command } : null;
}

/** A shell script that runs a command in a terminal window; each word as it is, whatever is in it. */
export function terminalScript(words: string[]): string {
  return `#!/bin/sh\nclear\nexec ${words.map((w) => `'${w.replace(/'/g, "'\\''")}'`).join(" ")}\n`;
}

/** Terminals of Linux desktops, and how each runs a command. */
export const LINUX_TERMINALS: [string, string[]][] = [
  ["x-terminal-emulator", ["-e"]],
  ["gnome-terminal", ["--"]],
  ["konsole", ["-e"]],
  ["xterm", ["-e"]],
];
