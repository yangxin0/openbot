// `openbot-computer agents ...`: see, install, add and sign in to this computer's coding agents.
// Only someone on the computer (or the desktop app on it) can run these: a program is never added
// from far away. The running agent notices the changes by itself (computer.json was touched).

import { existsSync, mkdirSync, rmSync, utimesSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { AcpManager } from "./acp.ts";
import { Agents } from "./agents.ts";
import { ACP_AGENTS, agentsFolder, realEnv } from "./capabilities.ts";
import { type ComputerConfig, configPath, loadComputerConfig, saveComputerConfig } from "./config.ts";

export const AGENTS_HELP = `Usage:
  openbot-computer agents                          List this computer's coding agents and check them.
  openbot-computer agents sign-in <agent>          Sign in to one (claude, codex, ...).
  openbot-computer agents install <agent>          Install one: ${ACP_AGENTS.map((a) => a.id).join(", ")}.
  openbot-computer agents add <name> <command>     Add any other agent that speaks ACP.
  openbot-computer agents remove <agent>           Remove one you added or installed.`;

const SAY: Record<string, string> = {
  missing: "not installed",
  new: "downloaded on first use",
  unchecked: "not checked",
  checking: "checking",
  ready: "ready",
  "sign-in": "not signed in",
  failed: "does not start",
};

/** Runs one of the commands; the exit code. */
export async function agentsCommand(home: string, args: string[]): Promise<number> {
  const [what, ...rest] = args;
  try {
    switch (what) {
      case undefined:
      case "list":
        return await list(home);
      case "sign-in":
        return await signIn(home, rest[0]);
      case "install":
        return await install(home, rest[0]);
      case "add":
        return add(home, rest[0], rest[1]);
      case "remove":
        return remove(home, rest[0]);
      default:
        console.log(AGENTS_HELP);
        return 2;
    }
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 1;
  }
}

async function list(home: string): Promise<number> {
  const config = loadComputerConfig(home);
  const folder = agentsFolder(home);
  const acp = new AcpManager(config, undefined, realEnv(), undefined, folder);
  const agents = new Agents(config, acp, folder, () => {});
  console.log("Checking the coding agents...");
  await agents.check();
  for (const a of agents.list()) {
    console.log(`${a.name} (${a.id}): ${SAY[a.status]}${a.command ? `, ${a.command}` : ""}`);
    if (a.detail) console.log(a.detail.replace(/^/gm, "  "));
  }
  acp.closeAll();
  return 0;
}

async function signIn(home: string, id: string | undefined): Promise<number> {
  if (!id) return usage();
  const config = loadComputerConfig(home);
  const folder = agentsFolder(home);
  const acp = new AcpManager(config, undefined, realEnv(), undefined, folder);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  console.log(`Starting ${nameOf(config, id)}...`);
  const s = await acp.signInMethods(id);
  try {
    if (s.methods.length === 0) {
      console.log(`This agent has no sign-in of its own. Start it once yourself: ${s.command.join(" ")}`);
      return 1;
    }
    const method = await choose(s.methods);
    if (method.args) {
      // The agent's own program signs in, here in this terminal.
      s.close();
      const code = await Bun.spawn([...s.command, ...method.args], { stdio: ["inherit", "inherit", "inherit"] }).exited;
      if (code !== 0) return code;
    } else {
      console.log("Continue in your web browser. This waits until you are done.");
      await s.authenticate(method.id);
    }
    const r = await acp.probe(id);
    console.log(r.status === "ready" ? `${nameOf(config, id)} is signed in. You can close this window.` : `Not signed in yet: ${r.text}`);
    touch(home);
    return r.status === "ready" ? 0 : 1;
  } finally {
    s.close();
    acp.closeAll();
  }
}

async function choose<T extends { name: string }>(methods: T[]): Promise<T> {
  if (methods.length === 1 || !process.stdin.isTTY) return methods[0];
  console.log("How do you want to sign in?");
  for (const [i, m] of methods.entries()) console.log(`  ${i + 1}. ${m.name}`);
  const ask = createInterface({ input: process.stdin, output: process.stdout });
  const n = Number(await ask.question("Number (1): ")) || 1;
  ask.close();
  return methods[n - 1] ?? methods[0];
}

async function install(home: string, id: string | undefined): Promise<number> {
  const agent = ACP_AGENTS.find((a) => a.id === id);
  if (!agent) return usage();
  const npm = realEnv().which("npm");
  if (!npm) throw new Error("Install Node.js first (nodejs.org); it brings npm, which installs the agents.");
  const folder = join(agentsFolder(home), agent.id);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  console.log(`Installing ${agent.name} into ${folder}...`);
  const code = await Bun.spawn([npm, "install", "--no-fund", "--no-audit", "--prefix", folder, `${agent.pkg}@${agent.version}`], {
    stdio: ["ignore", "inherit", "inherit"],
  }).exited;
  if (code !== 0) return code;
  touch(home);
  console.log(`${agent.name} is installed.`);
  return 0;
}

/** Adds an agent to computer.json; its id, from the name. */
export function addAgent(config: ComputerConfig, name: string, command: string): string {
  const title = name.trim().slice(0, 60);
  const id = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  if (!id) throw new Error("Give the agent a name.");
  if (ACP_AGENTS.some((a) => a.id === id)) throw new Error(`${title} is known already: openbot-computer agents install ${id}`);
  const words = splitCommand(command);
  if (words.length === 0) throw new Error("Give the command that starts it, for example: goose acp");
  if (!(isAbsolute(words[0]) ? existsSync(words[0]) : realEnv().which(words[0])))
    throw new Error(`There is no program "${words[0]}" on this computer.`);
  config.acp = { ...config.acp, [id]: { name: title, command: words } };
  return id;
}

/** "goose acp --dir 'My files'" as the words a shell would make of it. */
export function splitCommand(text: string): string[] {
  return [...text.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
}

function add(home: string, name: string | undefined, command: string | undefined): number {
  if (!name || !command) return usage();
  const config = joined(home);
  const id = addAgent(config, name, command);
  saveComputerConfig(home, config);
  console.log(`Added ${name.trim()} (${id}).`);
  return 0;
}

function remove(home: string, id: string | undefined): number {
  const config = joined(home);
  const own = id && /^[a-z0-9-]{1,32}$/.test(id) ? join(agentsFolder(home), id) : null;
  if (!id || !(config.acp?.[id] || (own && existsSync(own)))) throw new Error(`No agent "${id ?? ""}" was added or installed here.`);
  if (own) rmSync(own, { recursive: true, force: true });
  if (config.acp) delete config.acp[id];
  saveComputerConfig(home, config);
  console.log(`Removed ${id}.`);
  return 0;
}

function joined(home: string): ComputerConfig {
  const config = loadComputerConfig(home);
  if (!config) throw new Error("This computer has not joined yet: openbot-computer join <server-url> <code>");
  return config;
}

function nameOf(config: ComputerConfig | null, id: string): string {
  return config?.acp?.[id]?.name ?? ACP_AGENTS.find((a) => a.id === id)?.name ?? id;
}

function touch(home: string) {
  if (existsSync(configPath(home))) utimesSync(configPath(home), new Date(), new Date());
}

function usage(): number {
  console.log(AGENTS_HELP);
  return 2;
}
