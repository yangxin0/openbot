// Tasks bots gave to coding agents (code_agent): what each agent does, for the bot's owner to see
// and stop. The steps come from the computer while the call runs and are kept when it ends.

import type { AgentRunDTO } from "../shared/api.ts";
import type { AgentStep, AgentStepsMessage } from "../shared/protocol.ts";
import type { AgentRunRow, Store } from "./db.ts";
import type { Events } from "./events.ts";

const MAX_STEPS = 200;
const STATUSES = ["running", "done", "failed"] as const;

interface Live {
  row: AgentRunRow;
  userId: string;
  steps: AgentStep[];
  reply: string;
  stop: AbortController;
}

export class AgentRuns {
  private live = new Map<string, Live>();

  constructor(
    private store: Store,
    private events: Events,
  ) {
    store.endLostAgentRuns("The server stopped while it worked.");
  }

  /** A task begins; `signal` ends it when its owner stops the agent. */
  begin(userId: string, fields: Parameters<Store["createAgentRun"]>[0]): { id: string; signal: AbortSignal } {
    const row = this.store.createAgentRun(fields);
    const stop = new AbortController();
    this.live.set(row.id, { row, userId, steps: [], reply: "", stop });
    this.tell(row.id);
    return { id: row.id, signal: stop.signal };
  }

  /** What the computer says the agent did; `hide` takes out what must not leave the vault. */
  heard(id: string, msg: AgentStepsMessage, hide: (text: string) => string) {
    const l = this.live.get(id);
    if (!l || !Array.isArray(msg.steps)) return;
    l.steps = cleanSteps(msg.steps, hide);
    l.reply = typeof msg.reply === "string" ? hide(msg.reply).slice(-8000) : "";
    this.tell(id);
  }

  end(id: string, status: "done" | "failed" | "stopped", why = "") {
    const l = this.live.get(id);
    if (!l) return;
    // What was still running when it ended was not done.
    const steps = l.steps.map((s) => (s.status === "running" ? { ...s, status: "failed" as const } : s));
    // An older computer agent tells no steps: then the result is all there is to show.
    l.reply = status === "done" ? l.reply || why : why || l.reply;
    this.store.endAgentRun(id, status, JSON.stringify(steps), l.reply);
    this.live.delete(id);
    const row = this.store.agentRun(id);
    if (row) this.events.toUser(l.userId, { type: "agent.run", run: this.dto(row) });
  }

  /** Its owner stops the agent; false when it is not working. */
  stop(id: string): boolean {
    const l = this.live.get(id);
    if (!l) return false;
    l.stop.abort();
    return true;
  }

  /** The agents of a computer were turned off: none of them goes on. */
  stopComputer(computerId: string) {
    for (const l of [...this.live.values()]) if (l.row.computer_id === computerId) l.stop.abort();
  }

  stopped(id: string): boolean {
    return this.live.get(id)?.stop.signal.aborted ?? false;
  }

  /** The newest task of each bot with each agent of a computer. */
  of(computerId: string): AgentRunDTO[] {
    return this.store.latestAgentRuns(computerId).map((row) => this.dto(row));
  }

  private tell(id: string) {
    const l = this.live.get(id);
    if (l) this.events.toUser(l.userId, { type: "agent.run", run: this.dto(l.row) });
  }

  private dto(row: AgentRunRow): AgentRunDTO {
    const l = this.live.get(row.id);
    return {
      id: row.id,
      botId: row.bot_id,
      computerId: row.computer_id,
      agent: row.agent,
      agentName: row.agent_name,
      threadId: row.thread_id,
      toolUseId: row.tool_use_id,
      title: row.title,
      task: row.task,
      folder: row.folder,
      status: row.status,
      steps: l ? l.steps : (JSON.parse(row.steps_json) as AgentStep[]),
      reply: l ? l.reply : row.reply,
      startedAt: row.started_at,
      endedAt: row.ended_at,
    };
  }
}

/** A few words on a task: its name, or its first line. */
export function taskTitle(title: unknown, task: string): string {
  const named = typeof title === "string" ? title.trim() : "";
  const line = named || (task.trim().split("\n")[0] ?? "");
  return line.length > 60 ? `${line.slice(0, 59).trimEnd()}…` : line;
}

function cleanSteps(raw: unknown[], hide: (text: string) => string): AgentStep[] {
  const text = (v: unknown, max = 300) => (typeof v === "string" ? hide(v).slice(0, max) : "");
  const count = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.min(Math.round(v), 1_000_000) : 0);
  return (raw as Partial<AgentStep>[])
    .filter((s) => s && typeof s.id === "string")
    .slice(-MAX_STEPS)
    .map((s) => ({
      id: text(s.id, 100),
      title: text(s.title),
      kind: text(s.kind, 20),
      status: STATUSES.find((x) => x === s.status) ?? "running",
      ...(s.path ? { path: text(s.path) } : {}),
      ...(Array.isArray(s.files)
        ? { files: s.files.slice(0, 50).map((f) => ({ path: text(f?.path), added: count(f?.added), removed: count(f?.removed) })) }
        : {}),
    }));
}
