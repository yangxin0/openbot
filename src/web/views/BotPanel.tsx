import { useState } from "react";
import type { BotDTO } from "../../shared/api.ts";
import { Icon } from "../icons.tsx";
import { useStore } from "../store.ts";
import { BotMark, timeAgo } from "../ui.tsx";
import { ComputerSelect, MemoryList, RoutineList } from "./BotSettings.tsx";
import { BotStatus, threadHref } from "./Chat.tsx";

/**
 * A bot's details, opened from its name like Grok Bot's: its picture and name,
 * then what it does (routines, its computer, its conversations) and what it
 * remembers. The gear opens its settings.
 */
export function BotPanel({ bot, onClose, onWatch }: { bot: BotDTO; onClose: () => void; onWatch?: () => void }) {
  const [tab, setTab] = useState<"activity" | "memory">("activity");
  const computer = useStore((s) => s.computers.find((c) => c.id === bot.computerId));
  return (
    <aside className="side-panel" aria-label={`${bot.name} details`}>
      <div className="side-top">
        <a className="round-icon" href={`#/bots/${bot.id}/settings`} aria-label="Bot settings" title="Bot settings">
          <Icon name="gear" />
        </a>
        <button type="button" className="round-icon" aria-label="Close details" title="Close" onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>
      <div className="side-hero">
        <BotMark name={bot.name} color={bot.color} shape={bot.shape} size={84} state={bot.state} />
        <h2>{bot.name}</h2>
        <BotStatus bot={bot} computer={computer ?? null} />
      </div>
      <div className="tabs" role="tablist" aria-label={`${bot.name} details`}>
        <button type="button" role="tab" aria-selected={tab === "activity"} onClick={() => setTab("activity")}>
          Activity
        </button>
        <button type="button" role="tab" aria-selected={tab === "memory"} onClick={() => setTab("memory")}>
          Memory
        </button>
      </div>

      {tab === "activity" ? (
        <>
          <h3 className="card-head">Routines</h3>
          <RoutineList bot={bot} />
          <h3 className="card-head">Computer</h3>
          <ComputerCard bot={bot} onWatch={onWatch} />
          <Conversations bot={bot} />
        </>
      ) : (
        <>
          <h3 className="card-head">What it remembers</h3>
          <MemoryList bot={bot} />
        </>
      )}
    </aside>
  );
}

/** The computer behind the bot: where it works, whether it is there, and a way to watch or move it. */
function ComputerCard({ bot, onWatch }: { bot: BotDTO; onWatch?: () => void }) {
  const computer = useStore((s) => s.computers.find((c) => c.id === bot.computerId));
  return (
    <div className="card">
      <div className="card-row">
        <span className={computer?.online ? "row-icon on" : "row-icon"}>
          <Icon name="monitor" />
        </span>
        <span className="row-text">
          {computer ? computer.name : "No computer"}
          <span className="row-hint">
            {computer
              ? computer.online
                ? "Online"
                : `Offline, last seen ${timeAgo(computer.lastSeen)}`
              : "It can chat but not run commands."}
          </span>
        </span>
        {onWatch ? (
          <button type="button" className="pill small" onClick={onWatch}>
            <Icon name="eye" size={16} /> Watch
          </button>
        ) : null}
      </div>
      <div className="card-row">
        <span className="row-text">Works on</span>
        <ComputerSelect bot={bot} />
      </div>
    </div>
  );
}

/** Its other conversations: requests from other bots and group chats it is in. */
function Conversations({ bot }: { bot: BotDTO }) {
  const threads = useStore((s) => s.threads[bot.id]);
  if (!threads || threads.length < 2) return null;
  return (
    <>
      <h3 className="card-head">Conversations</h3>
      <div className="card">
        {threads.map((t) => (
          <a key={t.id} className="card-row action" href={threadHref(bot.id, t.id)}>
            <span className="row-icon">
              <Icon name={t.kind === "chat" ? "chats" : t.kind === "main" ? "user" : "threads"} />
            </span>
            <span className="row-text">
              {t.title}
              <span className="row-hint">
                {t.messageCount} message{t.messageCount === 1 ? "" : "s"}
                {t.lastMessageAt ? `, ${timeAgo(t.lastMessageAt)}` : ""}
              </span>
            </span>
            {bot.activeThread === t.id ? <span className="working" title="Working here" /> : <Icon name="chevron" size={18} />}
          </a>
        ))}
      </div>
    </>
  );
}
