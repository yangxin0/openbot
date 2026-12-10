// What a Linux computer lacks for bots, and the system's packages that add it (the canvas's
// "A bot's computer" board, "A Linux server without a monitor"). Two things cannot ship
// inside OpenBot, because they belong to the system and only its admin may add them: the
// two programs a screen of OpenBot's own is made of (own-screen.ts), and the libraries the
// browser OpenBot brought needs (own-browser.ts). OpenBot's installer adds both
// (`openbot-computer install-packages`); the agent says what is missing when it could not.
//
// Which libraries Chrome needs is not written here: Chrome for Testing comes with its
// makers' own list for a Debian system (deb.deps beside the program), so the list is always
// that of the very build that was fetched. Whether it can start is asked of the system's
// loader (ldd), not guessed from package names. Fonts are OpenBot's own addition: without
// them a page in Chinese, Japanese or Korean, and every emoji, is a row of empty boxes
// (seen on a real server; LESSONS.md).
//
// Known today: Debian and Ubuntu (apt). On another system what is missing is named, and its
// admin installs it. Learned from OpenBot-NC (only what is missing is named, nothing is
// removed, a newer name of a package is tried beside the old one) and from OpenMausBot (the
// loader is asked what a browser lacks).

import { dirname, join } from "node:path";
import { SCREEN_PROGRAMS } from "./own-screen.ts";

/** What this needs of a computer: looked for, asked and read. */
export interface SystemEnv {
  which(cmd: string): string | null;
  read(path: string): string;
  run(cmd: string[], timeoutMs?: number): Promise<{ code: number; stdout: string }>;
}

/** The packages of the two programs a screen needs, by the program's name on PATH. */
const SCREEN_PACKAGES: Record<string, string> = { Xvfb: "xvfb", openbox: "openbox" };
/**
 * For a screen of OpenBot's own, what lets bots read its apps by name: the accessibility bus, and the
 * session bus that carries it (own-screen.ts). Without them the screen works, and its apps are pictures.
 */
export const ACCESSIBILITY_PACKAGES = [["at-spi2-core"], ["dbus"]];
/** Fonts for what Chrome's makers do not list: Chinese, Japanese and Korean, and emoji. */
export const FONT_PACKAGES = ["fonts-noto-cjk", "fonts-noto-color-emoji"];

/** The programs a screen of OpenBot's own needs that are not on this computer: their names on PATH. */
export function missingScreenPrograms(which: (cmd: string) => string | null): string[] {
  return SCREEN_PROGRAMS.map((p) => p.program).filter((p) => !which(p));
}

/**
 * The libraries a program cannot find on this system, asked of the system's own loader. None
 * also when the loader cannot be asked: then nothing is known, and nothing is claimed.
 */
export async function missingLibraries(env: SystemEnv, program: string): Promise<string[]> {
  if (!env.which("ldd")) return [];
  const r = await env.run(["ldd", program], 10_000);
  const out = new Set<string>();
  for (const line of r.stdout.split("\n")) {
    const m = /^\s*(\S+)\s+=>\s+not found/.exec(line);
    if (m?.[1]) out.add(m[1]);
  }
  return [...out].sort();
}

/**
 * What Chrome's makers list for a Debian system: for each line the packages that would do,
 * by name ("libgtk-3-0 (>= 3.9.10) | libgtk-4-1" is two that would).
 */
export function parseDebDeps(text: string): string[][] {
  return text
    .split("\n")
    .map((line) =>
      line
        .split("|")
        .map((alt) => alt.replace(/\(.*?\)/g, "").trim())
        .filter((name) => /^[a-z0-9][a-z0-9+.-]+$/.test(name)),
    )
    .filter((alts) => alts.length > 0);
}

/** The makers' list of the browser OpenBot brought (beside its program); empty when it has none. */
export function browserWants(env: SystemEnv, executable: string): string[][] {
  return parseDebDeps(env.read(join(dirname(executable), "deb.deps")));
}

/** What a screen of OpenBot's own wants of a Debian system, for the programs that are missing. */
export function screenWants(missing: string[]): string[][] {
  return missing.map((p) => [SCREEN_PACKAGES[p] ?? p.toLowerCase()]);
}

export interface AptPlan {
  /** What to install: only packages that are not there. */
  packages: string[];
  /** Wanted, not there, and not in the system's lists either (lists that are old, or empty). */
  unknown: string[];
}

/**
 * Which packages to install so that each wanted thing is there. A thing that is there under
 * any of its names is left alone. Debian renamed many libraries in 2024 ("libasound2t64"),
 * so the newer name counts beside each name asked for. Of the names that would do, the first
 * the system's lists really have is taken.
 */
export async function aptPlan(env: SystemEnv, wanted: string[][]): Promise<AptPlan> {
  const entries = wanted.map((alts) => [...new Set(alts.flatMap((name) => (name.endsWith("t64") ? [name] : [name, `${name}t64`])))]);
  const names = [...new Set(entries.flat())];
  if (names.length === 0) return { packages: [], unknown: [] };
  // What is installed: dpkg says "ii " before the name of a package that is there whole.
  const have = new Set<string>();
  // (The format's own "${...}" is dpkg's, not this language's.)
  const q = await env.run(["dpkg-query", "-W", "-f", "$" + "{db:Status-Abbrev}$" + "{Package}\n", ...names], 20_000);
  for (const line of q.stdout.split("\n")) if (line.startsWith("ii ")) have.add(line.slice(3).trim());
  const open = entries.filter((alts) => !alts.some((n) => have.has(n)));
  if (open.length === 0) return { packages: [], unknown: [] };
  // What the lists have: a name with a candidate. A name that only stands for others has none.
  const real = new Set<string>();
  const p = await env.run(["apt-cache", "policy", ...new Set(open.flat())], 20_000);
  let at = "";
  for (const line of p.stdout.split("\n")) {
    const head = /^(\S+):\s*$/.exec(line);
    if (head?.[1]) at = head[1].split(":")[0] as string;
    const cand = /^\s+Candidate:\s+(\S+)/.exec(line);
    if (cand && at && cand[1] !== "(none)") real.add(at);
  }
  const packages: string[] = [];
  const unknown: string[] = [];
  for (const alts of open) {
    const pick = alts.find((n) => real.has(n));
    if (pick) packages.push(pick);
    else unknown.push(alts[0] as string);
  }
  return { packages: [...new Set(packages)], unknown: [...new Set(unknown)] };
}

/** The system's own tool for packages, when OpenBot knows it. */
export function packageManager(env: SystemEnv): "apt" | null {
  return env.which("apt-get") && env.which("dpkg-query") && env.which("apt-cache") ? "apt" : null;
}

/** Installs packages: only these, with nothing they merely recommend, and never by removing another. */
export const aptInstall = (packages: string[]) => ["apt-get", "install", "-y", "--no-install-recommends", "--no-remove", ...packages];
