// The programs you can start in a terminal, for an agent that was not started from one. The
// desktop app and login services get a short PATH (/usr/bin:/bin:…) that has none of Homebrew,
// nvm or ~/.local/bin, so npx, claude and codex were not found: no coding agents at all.

import { existsSync } from "node:fs";
import { delimiter } from "node:path";

const MARK = "__OPENBOT_PATH__";
const WAIT_MS = 5000;

/** The PATH of a login shell, or null (Windows gives programs the whole PATH anyway). */
export async function loginPath(env: Record<string, string | undefined> = process.env, waitMs = WAIT_MS): Promise<string | null> {
  if (process.platform === "win32") return null;
  const shell = env.SHELL && existsSync(env.SHELL) ? env.SHELL : "/bin/sh";
  try {
    // Interactive too: nvm and Homebrew are often set up in .zshrc, which a login shell skips.
    const proc = Bun.spawn([shell, "-ilc", `printf '%s' "${MARK}\${PATH}${MARK}"`], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      env,
      timeout: waitMs,
      killSignal: "SIGKILL",
    });
    const out = await Promise.race([new Response(proc.stdout).text(), Bun.sleep(waitMs + 500).then(() => "")]);
    const path = out.split(MARK)[1];
    return path?.includes("/") ? path : null;
  } catch {
    return null;
  }
}

/** Gives this process the PATH a terminal has (and keeps what it had). */
export async function addLoginPath(env: Record<string, string | undefined> = process.env) {
  const path = await loginPath(env);
  if (!path) return;
  env.PATH = [...new Set([...path.split(delimiter), ...(env.PATH ?? "").split(delimiter)])].filter(Boolean).join(delimiter);
}
