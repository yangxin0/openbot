// `openbot-computer install-packages`: adds what a Linux computer lacks for bots from its
// system's own packages (the canvas's "A bot's computer" board, "A Linux server without a
// monitor"): the two programs a screen of OpenBot's own is made of, and the libraries and
// fonts the browser OpenBot brought needs. OpenBot's installer runs it; the app shows it
// wherever something is missing. It names every package before it asks for the password,
// only ones that are missing, and removes nothing.

import { readFileSync, utimesSync } from "node:fs";
import { detectBrowser, realEnv } from "./capabilities.ts";
import { configPath, loadComputerConfig } from "./config.ts";
import { OwnBrowser } from "./own-browser.ts";
import { SCREEN_PROGRAMS, wantsOwnScreen } from "./own-screen.ts";
import {
  ACCESSIBILITY_PACKAGES,
  aptInstall,
  aptPlan,
  browserWants,
  FONT_PACKAGES,
  missingLibraries,
  missingScreenPrograms,
  packageManager,
  type SystemEnv,
  screenWants,
} from "./system-packages.ts";

export interface InstallOptions {
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
  system?: SystemEnv;
  /** Whether this is the system's admin already (then nothing is asked). */
  root?: boolean;
  say?: (line: string) => void;
  /** Runs a command as the system's admin, in front of the person; its exit code. */
  admin?: (cmd: string[]) => Promise<number>;
  /** OpenBot's own browser on this computer, when it has no other: fetched first if it is not there. Null: it has a browser. */
  ownBrowser?: () => Promise<string | null>;
  /** Whether this system keeps a sandbox of their own from programs outside its packages (`sandboxRefused`). */
  sandboxRefused?: () => boolean;
}

/** Said where the browser OpenBot brought cannot start for a normal user (the canvas's "A bot's computer" board). */
const ROOT_ONLY = "On this system the browser needs the root account. Install OpenBot as root.";

/**
 * Ubuntu 23.10 and later let only programs from their own packages have what a browser needs
 * to shut web pages in, and say so here. The browser OpenBot brought is unpacked into a
 * folder: for a normal user it then does not start at all ("No usable sandbox": tried on
 * Ubuntu 24.04, 8 Dec 2026). As root it runs, without its sandbox as for any root user.
 */
function sandboxRefused(): boolean {
  try {
    return readFileSync("/proc/sys/kernel/apparmor_restrict_unprivileged_userns", "utf8").trim() === "1";
  } catch {
    return false;
  }
}

const list = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : (names[0] ?? ""));

/** Lines of at most 76 characters, each indented by two. */
function wrap(names: string[]): string[] {
  const lines: string[] = [];
  let line = " ";
  for (const n of names) {
    if (line.length + 1 + n.length > 76 && line.trim()) {
      lines.push(line);
      line = " ";
    }
    line += ` ${n}`;
  }
  if (line.trim()) lines.push(line);
  return lines;
}

/** Does it; the exit code: 0 when nothing is missing afterwards. */
export async function installPackages(home: string, opts: InstallOptions = {}): Promise<number> {
  const say = opts.say ?? ((line: string) => console.log(line));
  const platform = opts.platform ?? process.platform;
  if (platform !== "linux") {
    say("Nothing to install: only a Linux computer can lack what this adds.");
    return 0;
  }
  const real = realEnv();
  const system = opts.system ?? real;
  const env = opts.env ?? process.env;
  const root = opts.root ?? process.getuid?.() === 0;

  // A screen of OpenBot's own, on a computer that has none, and what lets bots read its apps.
  const ownScreen = wantsOwnScreen(platform, env);
  const programs = ownScreen ? missingScreenPrograms(system.which) : [];
  // The browser OpenBot brought, on a computer that has no other.
  const browser = await (opts.ownBrowser ?? (() => ownBrowser(home, say)))();
  const libraries = browser ? await missingLibraries(system, browser) : [];
  // The browser OpenBot brought, for a normal user, on a system that keeps it from one: it will not start.
  const rootOnly = !!browser && !root && (opts.sandboxRefused ?? sandboxRefused)();
  const wanted = [
    ...screenWants(programs),
    ...(ownScreen ? ACCESSIBILITY_PACKAGES : []),
    ...(browser ? [...browserWants(system, browser), ...FONT_PACKAGES.map((f) => [f])] : []),
  ];

  const programNames = programs.map((p) => SCREEN_PROGRAMS.find((s) => s.program === p)?.name ?? p);

  if (packageManager(system) !== "apt") {
    if (programs.length === 0 && libraries.length === 0) {
      say("Nothing to install: this computer has what OpenBot needs.");
      return 0;
    }
    say("OpenBot does not know this system's packages. Install these yourself:");
    if (programs.length) say(`  for a screen: ${list(programNames)}`);
    if (libraries.length) say(`  for Chrome: ${libraries.join(" ")}`);
    say("They are found by themselves once they are there.");
    return 1;
  }

  let plan = await aptPlan(system, wanted);
  if (plan.packages.length === 0 && plan.unknown.length === 0) {
    say(rootOnly ? "Nothing to install." : "Nothing to install: this computer has what OpenBot needs.");
    if (rootOnly) say(ROOT_ONLY);
    return 0;
  }
  const admin =
    opts.admin ??
    (async (cmd: string[]) => {
      // Nothing of the system's is restarted or asked about behind its admin's back.
      const quiet = ["env", "DEBIAN_FRONTEND=noninteractive", "NEEDRESTART_SUSPEND=1", ...cmd];
      const proc = Bun.spawn(root ? quiet : ["sudo", ...quiet], { stdin: "inherit", stdout: "pipe", stderr: "pipe" });
      const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
      const code = await proc.exited;
      // The package tool's own words only when it failed.
      if (code !== 0)
        for (const l of `${out}\n${err}`
          .split("\n")
          .filter((l) => l.trim())
          .slice(-12))
          say(`  ${l}`);
      return code;
    });
  // What is said to be missing is what will be installed for it.
  const forAccess = new Set(ACCESSIBILITY_PACKAGES.flat());
  const forScreen = new Set([...screenWants(programs).flat(), ...forAccess]);
  const forChrome = [...plan.packages, ...plan.unknown].some((name) => !forScreen.has(name) && !forScreen.has(name.replace(/t64$/, "")));
  // A screen that is there, without what says what its apps are: only that is added.
  const readable = programs.length === 0 && [...plan.packages, ...plan.unknown].some((name) => forAccess.has(name));
  const lacks = [
    programs.length ? "has no screen" : "",
    readable ? "lacks what lets bots read its apps" : "",
    forChrome ? "lacks what Chrome needs" : "",
  ]
    .filter(Boolean)
    .join(", and ");
  say(`This computer ${lacks}.`);
  if (!root && !system.which("sudo")) {
    say("Adding it needs the system's admin. As root, run:");
    say(`  ${aptInstall([...plan.packages, ...plan.unknown]).join(" ")}`);
    return 1;
  }
  if (plan.unknown.length) {
    // The system's lists do not have them: lists that are old or empty are fetched anew.
    say(`Asking the system for its newest list of packages${root ? "" : " (asks for your password)"}...`);
    await admin(["apt-get", "update"]);
    plan = await aptPlan(system, wanted);
  }
  if (plan.packages.length) {
    say(`Installing from the system's packages${root ? "" : " (asks for your password)"}:`);
    for (const line of wrap(plan.packages)) say(line);
    const code = await admin(aptInstall(plan.packages));
    if (code !== 0) {
      say("Not installed. Bots on this computer work without it; to add it later, run:");
      say("  openbot-computer install-packages");
      return 1;
    }
  }
  const left = await aptPlan(system, wanted);
  // A running agent looks again when its settings were touched: the screen starts by itself.
  try {
    const now = new Date();
    utimesSync(configPath(home), now, now);
  } catch {
    // Not joined yet.
  }
  // Nothing is claimed that is not there.
  if (left.packages.length) say(`Still missing: ${left.packages.join(" ")}`);
  if (left.unknown.length) say(`This system's packages do not have: ${left.unknown.join(" ")}`);
  if (left.packages.length || left.unknown.length) return 1;
  // Said of what was added: a browser that was whole before is not this command's doing. And nothing is claimed
  // of a browser that cannot start here.
  const has = [
    programs.length ? "a screen" : readable ? "a screen whose apps they read" : "",
    forChrome && !rootOnly ? "a browser" : "",
  ].filter(Boolean);
  say(`Installed.${has.length ? ` Bots here have ${list(has)}.` : ""}`);
  if (rootOnly) say(ROOT_ONLY);
  return 0;
}

/** OpenBot's own browser, where this computer has no other: fetched now if it is not there yet. */
async function ownBrowser(home: string, say: (line: string) => void): Promise<string | null> {
  if (detectBrowser(loadComputerConfig(home), realEnv())) return null;
  const own = new OwnBrowser(home);
  if (!own.offered) return null;
  if (own.now.state !== "ready") {
    say("This computer has no browser. Getting one for bots...");
    await own.get();
    if (own.now.state === "failed") say(`  It could not be fetched: ${own.now.reason} The agent tries again by itself.`);
  }
  return own.executable;
}
