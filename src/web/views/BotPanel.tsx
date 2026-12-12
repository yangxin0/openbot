import { type ReactNode, useState } from "react";
import { unreadOf } from "../../client/moods.ts";
import { keepBot, toast, useMood, useStore } from "../../client/store.ts";
import { timeAgo } from "../../client/transcript.ts";
import type { BotDTO } from "../../shared/api.ts";
import { ALONE } from "../alone.ts";
import { Icon, type IconName } from "../icons.tsx";
import { usePhone } from "../phone.ts";
import { BotMark, copy, Menu, Working } from "../ui.tsx";
import { clearChat, deleteBot, MemoryList, RoutineList } from "./BotSettings.tsx";
import { BotStatus, threadHref } from "./Chat.tsx";
import { ComputerCard, type Watch } from "./ComputerCard.tsx";
import { SaveAsTemplate } from "./Templates.tsx";

/**
 * A bot's details, opened from its name like Grok Bot's: its picture and name,
 * then what it does (routines, its computer, its conversations) and what it
 * remembers. The gear opens its settings.
 */
export function BotPanel({ bot, onClose, onWatch }: { bot: BotDTO; onClose: () => void; onWatch: Watch }) {
  const phone = usePhone() && !ALONE;
  return phone ? (
    <BotPhonePage bot={bot} onClose={onClose} onWatch={onWatch} />
  ) : (
    <BotDetails bot={bot} onClose={onClose} onWatch={onWatch} />
  );
}

function BotDetails({ bot, onClose, onWatch }: { bot: BotDTO; onClose: () => void; onWatch: Watch }) {
  const [tab, setTab] = useState<"activity" | "memory">("activity");
  const computer = useStore((s) => s.computers.find((c) => c.id === bot.computerId));
  const mood = useMood(bot);
  return (
    <aside className="side-panel" aria-label={`${bot.name} details`}>
      <div className="side-top">
        <a className="round-icon" href={`#/bots/${bot.id}/settings`} aria-label="Bot settings" title="Bot settings">
          <Icon name="gear" />
        </a>
        <button type="button" className="icon-btn pressed" aria-label="Close details" title="Close details" onClick={onClose}>
          <Icon name="sidebar-right" size={18} />
        </button>
      </div>
      <div className="side-hero">
        <BotMark bot={bot} size={84} mood={mood} decorative />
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

type PagePart = "computer" | "memory" | "conversations" | "routines";
const PART_TITLES: Record<PagePart, string> = {
  computer: "Computer",
  memory: "Memory",
  conversations: "Conversations",
  routines: "Routines",
};

/**
 * A bot's page on a phone, from its name in a chat (the canvas's Phone page, after Grok Bot's): close and ⋯ float at the
 * top, its picture, name and Edit; then rows for its computer, memory and conversations, and for its model,
 * permissions, routines and channels. A row opens that part here, or its place in the bot's settings.
 */
function BotPhonePage({ bot, onClose, onWatch }: { bot: BotDTO; onClose: () => void; onWatch: Watch }) {
  const [part, setPart] = useState<PagePart | null>(null);
  const [more, setMore] = useState(false);
  const [saving, setSaving] = useState(false);
  const mood = useMood(bot);
  const computer = useStore((s) => s.computers.find((c) => c.id === bot.computerId));
  const model = useStore((s) => s.config?.models.find((m) => m.id === bot.model));
  const memories = useStore((s) => s.memories[bot.id]);
  const routines = useStore((s) => s.routines[bot.id]);
  const channels = useStore((s) => s.channels[bot.id]);
  const threads = useStore((s) => s.threads[bot.id]);
  const settings = `#/bots/${bot.id}/settings`;
  const unread = bot.markedUnread || unreadOf(bot) !== null;

  if (part)
    return (
      <aside className="side-panel phone-page" aria-label={`${bot.name}: ${PART_TITLES[part]}`}>
        <div className="phone-page-top">
          <button type="button" className="float-btn" aria-label={`Back to ${bot.name}'s page`} onClick={() => setPart(null)}>
            <Icon name="back" />
          </button>
          <h2>{PART_TITLES[part]}</h2>
        </div>
        <div className="phone-page-body">
          {part === "computer" ? (
            <ComputerCard bot={bot} onWatch={onWatch} />
          ) : part === "memory" ? (
            <MemoryList bot={bot} />
          ) : part === "routines" ? (
            <RoutineList bot={bot} />
          ) : (
            <Conversations bot={bot} />
          )}
        </div>
      </aside>
    );

  return (
    <aside className="side-panel phone-page" aria-label={`${bot.name}'s page`}>
      <div className="phone-page-top">
        <button type="button" className="float-btn" aria-label="Close" onClick={onClose}>
          <Icon name="close" />
        </button>
        <span className="menu-anchor">
          <button
            type="button"
            className="float-btn"
            aria-label={`More for ${bot.name}`}
            aria-haspopup="menu"
            onClick={() => setMore(!more)}
          >
            <Icon name="more" />
          </button>
          {more ? (
            <Menu onClose={() => setMore(false)} align="right">
              <button type="button" role="menuitem" onClick={() => keepBot(bot.id, { pinned: !bot.pinned })}>
                <Icon name="pin" size={18} /> {bot.pinned ? "Unpin" : "Pin"}
              </button>
              <button type="button" role="menuitem" onClick={() => keepBot(bot.id, { unread: !unread })}>
                <Icon name="unread" size={18} /> {unread ? "Mark as read" : "Mark as unread"}
              </button>
              <button type="button" role="menuitem" onClick={() => keepBot(bot.id, { hidden: !bot.hidden })}>
                <Icon name={bot.hidden ? "eye" : "eye-off"} size={18} /> {bot.hidden ? "Show in the list" : "Hide from the list"}
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  copy(bot.id);
                  toast("ID copied.", "info");
                }}
              >
                <Icon name="copy" size={18} /> Copy ID
              </button>
              <button type="button" role="menuitem" onClick={() => setSaving(true)}>
                <Icon name="layers" size={18} /> Save as template
              </button>
              <div className="menu-sep" />
              <button type="button" role="menuitem" onClick={() => clearChat(bot)}>
                <Icon name="eraser" size={18} /> Clear chat…
              </button>
              <button type="button" role="menuitem" className="danger" onClick={() => deleteBot(bot)}>
                <Icon name="trash" size={18} /> Delete bot…
              </button>
            </Menu>
          ) : null}
        </span>
      </div>
      <div className="phone-page-body">
        <div className="page-hero">
          <BotMark bot={bot} size={96} mood={mood} decorative />
          <h2>{bot.name}</h2>
          <a className="pill" href={settings}>
            Edit
          </a>
        </div>
        <div className="row-card">
          <PageRow icon="monitor" label="Computer" value={computer?.name ?? "None"} onClick={() => setPart("computer")} />
          <PageRow icon="memory" label="Memory" value={memories ? count(memories.length, "fact") : ""} onClick={() => setPart("memory")} />
          {threads && threads.length > 1 ? (
            <PageRow icon="threads" label="Conversations" value={String(threads.length)} onClick={() => setPart("conversations")} />
          ) : null}
        </div>
        <h3 className="row-card-label">Configure bot</h3>
        <div className="row-card">
          <PageRow icon="sparkles" label="Model" value={model?.provider ?? bot.model.split("/").pop() ?? ""} href={settings} />
          <PageRow icon="shield" label="Permissions" href={settings} />
          <PageRow
            icon="clock"
            label="Routines"
            value={routines ? `${routines.filter((r) => r.enabled).length} on` : ""}
            onClick={() => setPart("routines")}
          />
          <PageRow icon="message" label="Channels" value={channels?.length ? String(channels.length) : ""} href={`${settings}/channels`} />
        </div>
      </div>
      {saving ? <SaveAsTemplate bot={bot} onClose={() => setSaving(false)} /> : null}
    </aside>
  );
}

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** A row of a bot's page: an icon, what it is, a short value and a chevron; it opens a part, or a place by its link. */
function PageRow({
  icon,
  label,
  value,
  onClick,
  href,
}: {
  icon: IconName;
  label: string;
  value?: ReactNode;
  onClick?: () => void;
  href?: string;
}) {
  const inner = (
    <>
      <Icon name={icon} />
      <span className="row-line-label">{label}</span>
      {value ? <span className="row-line-value">{value}</span> : null}
      <Icon name="chevron" size={16} />
    </>
  );
  return href ? (
    <a className="row-line" href={href}>
      {inner}
    </a>
  ) : (
    <button type="button" className="row-line" onClick={onClick}>
      {inner}
    </button>
  );
}

/** Its other conversations: requests from other bots and its channels. */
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
              <Icon name={t.kind === "main" ? "user" : "threads"} />
            </span>
            <span className="row-text">
              {t.title}
              <span className="row-hint">
                {t.messageCount} message{t.messageCount === 1 ? "" : "s"}
                {t.lastMessageAt ? `, ${timeAgo(t.lastMessageAt)}` : ""}
              </span>
            </span>
            {bot.activeThread === t.id ? <Working label="Working here" /> : <Icon name="chevron" size={18} />}
          </a>
        ))}
      </div>
    </>
  );
}
