// The coding agents of this computer and how each really stands. "Ready" is never assumed from a
// program being there: the agent is started, asked whether it is signed in, and stopped. No
// prompt is sent, so a check costs nothing. An agent that would have to be downloaded first is
// only checked when asked for by name.

import type { AcpAgentInfo, AgentStatus } from "../shared/protocol.ts";
import type { AcpManager } from "./acp.ts";
import { type DetectEnv, detectAcp, realEnv } from "./capabilities.ts";
import type { ComputerConfig } from "./config.ts";

const CHECK_MS = 60_000;
/** The first start of an agent npx has to download. */
const DOWNLOAD_MS = 10 * 60_000;
/** One that was ready is not asked again this soon. */
const FRESH_MS = 60_000;

interface Known {
  command: string;
  status: AgentStatus;
  detail?: string;
  at: number;
}

export class Agents {
  private known = new Map<string, Known>();
  private checking = new Map<string, Promise<void>>();
  /** One check after another: each starts a program. */
  private turn: Promise<void> = Promise.resolve();

  constructor(
    private config: Pick<ComputerConfig, "acp"> | null,
    private acp: Pick<AcpManager, "probe" | "onOutcome">,
    private folder: string | null,
    private changed: () => void,
    private env: DetectEnv = realEnv(),
  ) {
    // A task that worked, or that asked for a sign-in, says as much as a check.
    acp.onOutcome = (id, status, detail) => {
      const a = this.found().find((x) => x.id === id);
      if (a) this.set(a, status, detail);
    };
  }

  private found(): AcpAgentInfo[] {
    return detectAcp(this.config, this.env, this.folder);
  }

  list(): AcpAgentInfo[] {
    return this.found().map((a) => {
      const k = this.known.get(a.id);
      const now = k && k.command === a.command && a.status !== "missing" ? k : null;
      const status = this.checking.has(a.id) ? "checking" : (now?.status ?? a.status);
      return { ...a, status, ...(status === "failed" && now?.detail ? { detail: now.detail } : {}) };
    });
  }

  /** Checks the agents that are there; `only` (also one that has to be downloaded) when named. */
  async check(only?: string): Promise<void> {
    const todo = this.found().filter((a) => {
      if (a.status === "missing") return false;
      if (only) return a.id === only;
      const k = this.known.get(a.id);
      if (a.status === "new" && !k) return false;
      return !(k?.command === a.command && k.status === "ready" && Date.now() - k.at < FRESH_MS);
    });
    const runs = todo.map((a) => {
      const running = this.checking.get(a.id);
      if (running) return running;
      const run = this.turn.then(async () => {
        const r = await this.acp.probe(a.id, a.status === "new" ? DOWNLOAD_MS : CHECK_MS);
        this.checking.delete(a.id);
        this.set(a, r.status, r.detail);
      });
      this.turn = run.catch(() => {});
      this.checking.set(a.id, run);
      return run;
    });
    if (runs.length) this.changed();
    await Promise.all(runs);
  }

  private set(a: AcpAgentInfo, status: AgentStatus, detail?: string) {
    this.known.set(a.id, { command: a.command, status, detail, at: Date.now() });
    this.changed();
  }
}
