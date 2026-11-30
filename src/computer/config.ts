import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface ComputerConfig {
  server: string; // https://bots.example.com
  computerId: string;
  name: string;
  token: string;
  /** Optional: how to start ACP coding agents, by id ("claude", "codex", or your own). */
  acp?: Record<string, { command?: string[]; name?: string; disabled?: boolean }>;
  /** Optional: the browser to drive. */
  browser?: { executable?: string; engine?: "chrome" | "msedge" | "chromium"; headless?: boolean };
  /** false: the bot's owner cannot watch this computer's browser or desktop (live view). */
  view?: boolean;
}

/** The agent's folder: --home, OPENBOT_COMPUTER_HOME, or ~/.openbot. */
export function agentHome(flag?: string): string {
  return flag ?? process.env.OPENBOT_COMPUTER_HOME ?? join(homedir(), ".openbot");
}

export function configPath(home: string): string {
  return join(home, "computer.json");
}

export function loadComputerConfig(home: string): ComputerConfig | null {
  const path = configPath(home);
  if (!existsSync(path)) return null;
  const raw = JSON.parse(readFileSync(path, "utf8"));
  if (!raw.server || !raw.token || !raw.computerId) throw new Error(`${path} is incomplete; run "openbot-computer join" again.`);
  return raw as ComputerConfig;
}

export function saveComputerConfig(home: string, config: ComputerConfig) {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const path = configPath(home);
  // The token lets the server run commands here: only this user may read it.
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
}
