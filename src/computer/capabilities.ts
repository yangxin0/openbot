// Finds out what this computer can do: which ACP coding agents it can start,
// which browser it can drive, and whether it has a desktop to control. The
// result goes to the server in the hello, so bots get only tools that work.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AcpAgentInfo, BrowserCapability, ComputerCapabilities, ComputerToolName, DesktopCapability } from "../shared/protocol.ts";
import type { ComputerConfig } from "./config.ts";
import { X11 } from "./x11.ts";

/**
 * ACP coding agents OpenBot knows how to start. `npx`: a small adapter that may be downloaded
 * when a bot first uses it; the others are programs of their own and are installed first.
 */
export const ACP_AGENTS: {
  id: string;
  name: string;
  bin: string;
  args: string[];
  pkg: string;
  version: string;
  npx?: boolean;
}[] = [
  // Built on the Claude Agent SDK.
  {
    id: "claude",
    name: "Claude",
    bin: "claude-agent-acp",
    args: [],
    pkg: "@agentclientprotocol/claude-agent-acp",
    version: "0.113.0",
    npx: true,
  },
  { id: "codex", name: "Codex", bin: "codex-acp", args: [], pkg: "@agentclientprotocol/codex-acp", version: "2.12.1", npx: true },
  { id: "gemini", name: "Gemini", bin: "gemini", args: ["--acp"], pkg: "@google/gemini-cli", version: "0.72.0" },
  { id: "opencode", name: "OpenCode", bin: "opencode", args: ["acp"], pkg: "opencode-ai", version: "1.19.6" },
];

export interface DetectEnv {
  platform: NodeJS.Platform;
  env: Record<string, string | undefined>;
  home: string;
  which(cmd: string): string | null;
  exists(path: string): boolean;
  list(dir: string): string[];
  /** A file's text; "" when it cannot be read. */
  read(path: string): string;
  run(cmd: string[], timeoutMs?: number): Promise<{ code: number; stdout: string }>;
  /** The X screen of this computer that DISPLAY names, asked directly: its size, and whether it can be read and used. Null: none. */
  screen?(): Promise<{ width: number; height: number; read: boolean; input: boolean } | null>;
}

export function realEnv(): DetectEnv {
  return {
    platform: process.platform,
    env: process.env,
    home: homedir(),
    // By itself Bun looks in the PATH this process was started with, not the one it has now.
    which: (cmd) => Bun.which(cmd, { PATH: process.env.PATH ?? "" }),
    screen: async () => {
      try {
        const x = await X11.open(process.env.DISPLAY);
        const { width, height, depth, bitsPerPixel } = x.screen;
        x.close();
        return { width, height, read: depth === 24 && bitsPerPixel === 32, input: x.hasTest };
      } catch {
        return null;
      }
    },
    exists: (p) => existsSync(p),
    list: (dir) => {
      try {
        return readdirSync(dir);
      } catch {
        return [];
      }
    },
    read: (path) => {
      try {
        return readFileSync(path, "utf8");
      } catch {
        return "";
      }
    },
    run: async (cmd, timeoutMs = 5000) => {
      try {
        const proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "ignore", timeout: timeoutMs });
        const stdout = await new Response(proc.stdout).text();
        return { code: await proc.exited, stdout };
      } catch {
        return { code: -1, stdout: "" };
      }
    },
  };
}

/** Where `agents install` puts an agent: a folder of its own under OpenBot's. */
export const agentsFolder = (home: string) => join(home, "agents");

/** How to start an ACP agent: the command in computer.json, OpenBot's own copy, a program on PATH, or npx. */
export function acpCommand(
  id: string,
  config: Pick<ComputerConfig, "acp"> | null,
  env: DetectEnv,
  folder: string | null = null,
): string[] | null {
  const configured = config?.acp?.[id]?.command;
  if (configured?.length) return configured;
  const agent = ACP_AGENTS.find((a) => a.id === id);
  if (!agent) return null;
  if (folder) {
    const own = join(folder, id, "node_modules", ".bin", env.platform === "win32" ? `${agent.bin}.cmd` : agent.bin);
    if (env.exists(own)) return [own, ...agent.args];
  }
  const bin = env.which(agent.bin);
  if (bin) return [bin, ...agent.args];
  const npx = agent.npx ? env.which("npx") : null;
  if (npx) return [npx, "-y", `${agent.pkg}@${agent.version}`, ...agent.args];
  return null;
}

/** Whether npx has this agent already (else starting it would download it first). */
function npxHas(agent: (typeof ACP_AGENTS)[number], env: DetectEnv): boolean {
  const cache = join(env.env.npm_config_cache ?? join(env.home, ".npm"), "_npx");
  return env.list(cache).some((dir) => {
    const file = join(cache, dir, "node_modules", agent.pkg, "package.json");
    return env.exists(file) && env.read(file).includes(`"version": "${agent.version}"`);
  });
}

/** The agents OpenBot knows and those added in computer.json, as far as looking (not starting) can tell. */
export function detectAcp(config: Pick<ComputerConfig, "acp"> | null, env: DetectEnv, folder: string | null = null): AcpAgentInfo[] {
  const ids = new Set<string>([...ACP_AGENTS.map((a) => a.id), ...Object.keys(config?.acp ?? {})]);
  const out: AcpAgentInfo[] = [];
  for (const id of ids) {
    if (config?.acp?.[id]?.disabled) continue;
    const cmd = acpCommand(id, config, env, folder);
    const known = ACP_AGENTS.find((a) => a.id === id);
    const download = known?.npx && cmd?.[1] === "-y" && !npxHas(known, env);
    out.push({
      id,
      name: config?.acp?.[id]?.name ?? known?.name ?? id,
      command: cmd?.join(" ") ?? "",
      status: cmd ? (download ? "new" : "unchecked") : "missing",
      ...(known ? {} : { added: true }),
    });
  }
  return out;
}

export function detectBrowser(config: Pick<ComputerConfig, "browser"> | null, env: DetectEnv): BrowserCapability | null {
  const configured = config?.browser?.executable;
  if (configured && env.exists(configured)) return { engine: config?.browser?.engine ?? "chromium", executable: configured };
  const candidates: [BrowserCapability["engine"], string][] = [];
  if (env.platform === "darwin") {
    for (const root of ["/Applications", join(env.home, "Applications")]) {
      candidates.push(
        ["chrome", `${root}/Google Chrome.app/Contents/MacOS/Google Chrome`],
        ["msedge", `${root}/Microsoft Edge.app/Contents/MacOS/Microsoft Edge`],
        ["chromium", `${root}/Chromium.app/Contents/MacOS/Chromium`],
      );
    }
  } else if (env.platform === "win32") {
    for (const root of [env.env.ProgramFiles, env.env["ProgramFiles(x86)"], env.env.LOCALAPPDATA].filter(Boolean) as string[]) {
      candidates.push(
        ["chrome", `${root}\\Google\\Chrome\\Application\\chrome.exe`],
        ["msedge", `${root}\\Microsoft\\Edge\\Application\\msedge.exe`],
      );
    }
  } else {
    for (const [engine, cmd] of [
      ["chrome", "google-chrome"],
      ["chrome", "google-chrome-stable"],
      ["msedge", "microsoft-edge"],
      ["chromium", "chromium"],
      ["chromium", "chromium-browser"],
    ] as const) {
      const path = env.which(cmd);
      if (path) candidates.push([engine, path]);
    }
  }
  for (const [engine, path] of candidates) if (env.exists(path)) return { engine, executable: path };
  // A Chromium that Playwright downloaded earlier also works.
  const cache = env.platform === "darwin" ? join(env.home, "Library/Caches/ms-playwright") : join(env.home, ".cache/ms-playwright");
  for (const dir of env
    .list(cache)
    .filter((d) => /^chromium-\d+$/.test(d))
    .sort()
    .reverse()) {
    const path =
      env.platform === "darwin"
        ? ["chrome-mac-arm64", "chrome-mac"]
            .map((d) => join(cache, dir, d, "Chromium.app/Contents/MacOS/Chromium"))
            .find((p) => env.exists(p))
        : [join(cache, dir, "chrome-linux64/chrome"), join(cache, dir, "chrome-linux/chrome")].find((p) => env.exists(p));
    if (path) return { engine: "chromium", executable: path };
  }
  return null;
}

/** The browser's major version, from the app's own description on macOS (it is never started for this). */
async function browserVersion(b: BrowserCapability, env: DetectEnv): Promise<string | undefined> {
  if (env.platform !== "darwin" || !b.executable.includes(".app/Contents/MacOS/")) return undefined;
  const plist = `${b.executable.slice(0, b.executable.indexOf("/MacOS/"))}/Info.plist`;
  const r = await env.run(["plutil", "-extract", "CFBundleShortVersionString", "raw", plist]);
  return r.code === 0 ? /^\d+/.exec(r.stdout.trim())?.[0] : undefined;
}

const MAC_PROBE = [
  'ObjC.import("AppKit");',
  'ObjC.bindFunction("CGPreflightScreenCaptureAccess", ["bool", []]);',
  'ObjC.bindFunction("AXIsProcessTrusted", ["bool", []]);',
  "const s = $.NSScreen.mainScreen;",
  "if (!s || s.isNil()) { 'null' } else {",
  "const f = s.frame;",
  "JSON.stringify({ w: f.size.width, h: f.size.height, scale: s.backingScaleFactor,",
  "  screen: $.CGPreflightScreenCaptureAccess(), input: $.AXIsProcessTrusted() }) }",
].join("\n");

export async function detectDesktop(env: DetectEnv): Promise<DesktopCapability | null> {
  if (env.platform === "darwin") {
    const r = await env.run(["osascript", "-l", "JavaScript", "-e", MAC_PROBE]);
    if (r.code !== 0) return null;
    try {
      const p = JSON.parse(r.stdout.trim());
      if (!p) return null;
      return { driver: "macos", width: p.w, height: p.h, scale: p.scale || 1, screen: Boolean(p.screen), input: Boolean(p.input) };
    } catch {
      return null;
    }
  }
  if (env.platform === "linux") {
    // An X screen of this computer, asked directly (x11.ts): nothing has to be installed for it.
    // Not a Wayland session: there no program may read the screen or send input this way.
    if (!env.env.DISPLAY || env.env.WAYLAND_DISPLAY) return null;
    const s = (await env.screen?.()) ?? null;
    if (!s) return null;
    return { driver: "x11", width: s.width, height: s.height, scale: 1, screen: s.read, input: s.input };
  }
  if (env.platform === "win32") {
    // In the screen's real pixels, as the input helper counts (drivers/windows.ts): Windows is
    // told so first, or it answers with a smaller, made-up screen wherever text is shown larger.
    const script = [
      "Add-Type -Name Dpi -Namespace OpenBot -MemberDefinition '[DllImport(\"user32.dll\")] public static extern bool SetProcessDPIAware();'",
      "[OpenBot.Dpi]::SetProcessDPIAware() | Out-Null",
      "Add-Type -AssemblyName System.Windows.Forms",
      "$b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds",
      '"$($b.Width) $($b.Height)"',
    ].join("; ");
    const r = await env.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script], 10_000);
    const [w, h] = r.stdout.trim().split(/\s+/).map(Number);
    if (r.code !== 0 || !w || !h) return null;
    return { driver: "windows", width: w, height: h, scale: 1, screen: true, input: true };
  }
  return null;
}

/**
 * A look at the desktop alone: whether it is another than the one that is known (another size,
 * another screen, gone, or there now). Quick enough to ask whenever its size matters (measured:
 * 80 ms on a Mac; one question to the X server on Linux; a second or two on Windows).
 */
export async function desktopChanged(known: DesktopCapability | null, env: DetectEnv = realEnv()): Promise<boolean> {
  return JSON.stringify(await detectDesktop(env)) !== JSON.stringify(known);
}

/** `own`: the browser OpenBot brought to this computer, when it is there; used only where no other is found. */
export async function detectCapabilities(
  config: ComputerConfig | null,
  env: DetectEnv = realEnv(),
  folder: string | null = null,
  own: { executable: string; version: string } | null = null,
  /** `installed: false`: as on a computer with no browser of its own (tests). */
  opts: { installed?: boolean } = {},
): Promise<ComputerCapabilities> {
  const desktop = await detectDesktop(env);
  const canScreenshot = env.platform === "darwin" ? desktop !== null : env.platform === "win32" ? true : desktop?.screen === true;
  const tools: ComputerToolName[] = ["shell", "read_file", "write_file", "edit_file", "list_files", "send_files"];
  if (canScreenshot) tools.push("screenshot");
  const installed = opts.installed === false ? null : detectBrowser(config, env);
  // A Chrome or Edge that is installed is used first: it keeps itself up to date.
  const browser: BrowserCapability | null =
    installed ??
    (own && env.exists(own.executable)
      ? { engine: "chrome", executable: own.executable, version: own.version.split(".")[0], own: true }
      : null);
  const version = browser?.version ?? (browser ? await browserVersion(browser, env) : undefined);
  return {
    tools,
    acp: detectAcp(config, env, folder),
    browser: browser && version ? { ...browser, version } : browser,
    desktop,
    view: config?.view !== false,
    // The desktop as video is made by a hidden browser (screen-video.ts): it needs a screen that can be seen, and a browser.
    stream: config?.view !== false && desktop?.screen === true && browser !== null,
    tabs: true,
    // Not on Windows yet: a program that listens there makes the system ask its user to allow
    // it, and nothing an agent starts may get in a person's way. (Not tried on a Windows computer.)
    way: env.platform !== "win32",
  };
}

/**
 * Plain-language report for `openbot-computer doctor`. `ownScreen`: on a Linux computer without a
 * screen, the programs a screen of OpenBot's own still lacks, by name (none: the agent starts one).
 */
export function describeCapabilities(caps: ComputerCapabilities, platform: NodeJS.Platform, ownScreen?: string[]): string[] {
  const lines: string[] = [];
  const own = !caps.desktop && ownScreen?.length === 0;
  lines.push(
    `Commands and files: yes; screenshots: ${caps.tools.includes("screenshot") ? "yes" : own ? "while the agent runs" : "no (no screen that can be read)"}`,
  );
  const agents = caps.acp.filter((a) => a.status !== "missing");
  if (agents.length) {
    for (const a of agents) lines.push(`Coding agent ${a.name}: ${a.command}${a.status === "new" ? " (downloaded on first use)" : ""}`);
    lines.push("  The agents use this computer's logins: openbot-computer agents sign-in <agent>");
  } else {
    lines.push("Coding agents: none. Install Node.js (for npx), or see openbot-computer agents.");
  }
  lines.push(
    caps.browser
      ? `Browser: ${caps.browser.own ? "OpenBot's own (Chrome for Testing)" : caps.browser.engine} at ${caps.browser.executable}`
      : "Browser: none found on this computer. OpenBot brings its own while the agent runs (or install Chrome, Edge or Chromium).",
  );
  if (caps.desktop) {
    const d = caps.desktop;
    lines.push(
      `Desktop: ${d.width}x${d.height} at scale ${d.scale}; screen capture ${d.screen ? "allowed" : "NOT allowed"}; mouse and keyboard ${d.input ? "allowed" : "NOT allowed"}`,
    );
    if (platform === "darwin" && (!d.screen || !d.input)) {
      lines.push("  On macOS, allow this program in System Settings > Privacy & Security > Screen Recording and > Accessibility.");
    }
    if (platform === "linux" && !d.screen) lines.push("  This screen cannot be read (only screens with 24 bits of colour are).");
    lines.push(
      caps.stream
        ? "  Watching this desktop: as video, made by a hidden browser of the agent's own."
        : "  Watching this desktop: not possible now (its video is made by a browser, and it needs a screen that can be seen).",
    );
  } else if (own) {
    lines.push("Desktop: a screen of OpenBot's own, in memory, while the agent runs (this computer has no other).");
  } else if (ownScreen) {
    lines.push(`Desktop: none. OpenBot can give this computer a screen of its own; it lacks ${ownScreen.join(" and ")}.`);
    lines.push("  To add them: openbot-computer install-packages");
  } else {
    lines.push(
      platform === "linux" ? "Desktop: none (no X screen on this computer; a Wayland session has none for bots)." : "Desktop: none.",
    );
  }
  return lines;
}
