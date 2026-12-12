import { useEffect, useState } from "react";
import { api, errorText } from "../../client/api.ts";
import { askOf, runEnd, stepText } from "../../client/computer-parts.ts";
import { loadAgentRuns, useStore } from "../../client/store.ts";
import { timeAgo } from "../../client/transcript.ts";
import type { AgentRunDTO, BotDTO, ComputerDTO } from "../../shared/api.ts";
import { agentUsable } from "../../shared/protocol.ts";
import { Icon } from "../icons.tsx";
import { BotMark } from "../ui.tsx";
import { ApprovalBar } from "./Chat.tsx";

const NO_RUNS: never[] = [];
const STANDS: Record<string, string> = {
  ready: "Ready",
  "sign-in": "Not signed in",
  failed: "Does not start",
  checking: "Checking",
  unchecked: "Not checked",
  new: "Not used yet",
};

/** One line of the list: an agent, with a bot's newest task when there is one. */
interface Item {
  key: string;
  agentId: string;
  name: string;
  run: AgentRunDTO | null;
  status: string;
}

/**
 * The coding agents of a bot's computer, watched like a screen: what each was asked, what it does
 * and changed, what it asks you, and how it ended.
 */
export function AgentsView({ bot, computer, first }: { bot: BotDTO; computer: ComputerDTO; first?: string }) {
  const runs = useStore((s) => s.agentRuns[computer.id]) ?? NO_RUNS;
  const approvals = useStore((s) => s.approvals);
  const bots = useStore((s) => s.bots);
  useEffect(() => {
    loadAgentRuns(computer.id).catch(() => {});
  }, [computer.id]);

  const agents = computer.capabilities.acp.filter(agentUsable);
  const rank = (r: AgentRunDTO) => (askOf(r, approvals) ? 0 : r.status === "working" ? 1 : r.botId === bot.id ? 2 : 3);
  const items: Item[] = [
    ...[...runs]
      .sort((a, b) => rank(a) - rank(b) || b.startedAt - a.startedAt)
      .map((run) => ({ key: `${run.botId} ${run.agent}`, agentId: run.agent, name: run.agentName, run, status: "" })),
    ...agents
      .filter((a) => !runs.some((r) => r.agent === a.id))
      .map((a) => ({ key: a.id, agentId: a.id, name: a.name, run: null, status: a.status })),
  ];
  // What was asked for, else the one that needs you or works.
  const [picked, setPicked] = useState<string | null>(null);
  const wanted = items.find((i) => i.agentId === first && (!i.run || i.run.botId === bot.id)) ?? items.find((i) => i.agentId === first);
  const item = items.find((i) => i.key === picked) ?? wanted ?? items[0];
  /** On a phone the list comes first; one opens over it. */
  const [open, setOpen] = useState(first !== undefined);

  const off = computer.off.includes("agents");
  if (!item || off) {
    return (
      <div className="live-screen">
        <div className="live-empty">
          {off ? `Agents are turned off on ${computer.name}.` : `${computer.name} has no coding agents. Add one in Settings, Computers.`}
        </div>
      </div>
    );
  }
  const note = (i: Item) => {
    if (!i.run) return STANDS[i.status] ?? "";
    if (askOf(i.run, approvals)) return `${i.run.title}, asks you`;
    return i.run.status === "working" ? i.run.title : `Last used ${timeAgo(i.run.startedAt)}`;
  };
  const dot = (i: Item) => {
    if (i.run && askOf(i.run, approvals)) return "need";
    if (i.run?.status === "working") return "busy";
    return i.status === "sign-in" || i.status === "failed" ? "need" : i.run || i.status === "ready" ? "" : "off";
  };
  const asker = (r: AgentRunDTO) => bots.find((b) => b.id === r.botId);
  return (
    <>
      <div className={open ? "agents-view open" : "agents-view"}>
        <ul className="agents-list" aria-label={`Agents on ${computer.name}`}>
          {items.map((i) => {
            const other = i.run && i.run.botId !== bot.id ? asker(i.run) : null;
            return (
              <li key={i.key}>
                <button
                  type="button"
                  aria-current={i.key === item.key}
                  onClick={() => {
                    setPicked(i.key);
                    setOpen(true);
                  }}
                >
                  <span className={`part-dot ${dot(i)}`} aria-hidden="true" />
                  <span className="agents-name">
                    {i.name}
                    <small>{other ? `${other.name}: ${note(i)}` : note(i)}</small>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        <div className="agents-main">
          <button type="button" className="agents-back" onClick={() => setOpen(false)}>
            <Icon name="back" size={16} /> All agents
          </button>
          {item.run ? (
            <Task run={item.run} asker={asker(item.run) ?? null} />
          ) : (
            <p className="agents-empty">
              {item.name} has not worked here yet. Ask {bot.name} to give it a coding task.
            </p>
          )}
        </div>
      </div>
      <TaskBar run={item.run} />
    </>
  );
}

function Task({ run, asker }: { run: AgentRunDTO; asker: BotDTO | null }) {
  const ask = useStore((s) => askOf(run, s.approvals));
  const verb = ask?.group === "shell" ? "wants to run" : ask?.group === "write" ? "wants to change" : "asks:";
  const detail = typeof ask?.input.detail === "string" ? ask.input.detail : "";
  return (
    <>
      <span className="agents-from">
        {asker ? <BotMark bot={asker} size={16} still decorative /> : null}
        <span>
          {asker?.name ?? "A bot"} asked {run.agentName}, in <code>{run.folder}</code>
        </span>
      </span>
      <div className="agents-task">{run.task}</div>
      {run.steps.length ? (
        <ul className="agents-steps">
          {run.steps.map((s) => {
            const t = stepText(s);
            return (
              <li key={s.id} className={s.status}>
                <span className="agents-mark" role="img" aria-label={s.status}>
                  {s.status === "running" ? <i /> : <Icon name={s.status === "done" ? "check" : "close"} size={16} />}
                </span>
                <span>
                  {t.verb} {t.code ? <code>{t.code}</code> : null}
                  {t.tail}
                  {(s.files ?? []).map((f) => (
                    <span key={f.path} className="agents-lines">
                      {t.code === f.path ? null : <code>{f.path}</code>}
                      {f.added ? <b className="added">+{f.added}</b> : null}
                      {f.removed ? <b className="removed">-{f.removed}</b> : null}
                    </span>
                  ))}
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
      {ask ? (
        <div className="agents-ask">
          <span>
            {run.agentName} {verb} <code>{(ask.title ?? "").replace(/^`|`$/g, "")}</code>
          </span>
          {detail ? <pre>{detail}</pre> : null}
          <ApprovalBar approval={ask} />
        </div>
      ) : null}
      {run.status === "working" ? null : (
        <div className={run.status === "failed" ? "agents-end failed" : "agents-end"}>
          {run.reply ? <p>{run.reply}</p> : null}
          <span className="agents-from">{runEnd(run)}</span>
        </div>
      )}
    </>
  );
}

/** Under the task: stopping the agent, and what it waits for. */
function TaskBar({ run }: { run: AgentRunDTO | null }) {
  const ask = useStore((s) => (run ? askOf(run, s.approvals) : undefined));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const stop = async () => {
    if (!run) return;
    setBusy(true);
    setProblem("");
    try {
      await api.del(`/api/agent-runs/${run.id}/work`);
    } catch (err) {
      setProblem(errorText(err));
    }
    setBusy(false);
  };
  return (
    <div className="live-bottom agents-bar">
      {run?.status === "working" ? (
        <button type="button" className="agents-stop" disabled={busy} onClick={stop}>
          Stop {run.agentName}
        </button>
      ) : null}
      {problem ? (
        <p className="live-hint" role="alert">
          {problem}
        </p>
      ) : run?.status === "working" ? (
        <p className="live-hint">{ask ? `${run.agentName} waits for your answer.` : `${run.agentName} is working.`}</p>
      ) : null}
    </div>
  );
}
