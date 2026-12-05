import { Fragment, type MouseEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ApprovalDTO, BotDTO, PreviewDTO, VaultRequestDTO } from "../../shared/api.ts";
import { api, errorText } from "../api.ts";
import { Icon } from "../icons.tsx";
import { moodOf, unreadOf } from "../moods.ts";
import type { Mood } from "../pictures.tsx";
import { keepBot, MAIN, tkey, toast, useStore } from "../store.ts";
import { BotMark, ContextMenu, copy, Menu, UserMark, Working } from "../ui.tsx";
import { clearChat, deleteBot } from "./BotSettings.tsx";
import { doingLabel } from "./Chat.tsx";

/** A time for a list: the clock today, the weekday this week, else the date. */
export function shortTime(at: number): string {
  const d = new Date(at);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (now.getTime() - at < 6 * 24 * 3600 * 1000) return d.toLocaleDateString([], { weekday: "short" });
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
}

/** What a bot that needs you wants, in a few words. */
export function wantText(a: ApprovalDTO | undefined, r: VaultRequestDTO | undefined): string {
  if (r) return `Asks for ${r.name}`;
  if (!a) return "Needs you";
  if (a.title) return a.title;
  const input = a.input as Record<string, unknown>;
  if (a.group === "shell" && typeof input.command === "string") return `Wants to run ${input.command}`;
  if (a.group === "write" && typeof input.path === "string") return `Wants to change ${input.path}`;
  if (a.group === "browser" && input.action === "file_upload") return a.site ? `Wants to upload to ${a.site}` : "Wants to upload a file";
  if (a.group === "browser") return a.site ? `Wants to act on ${a.site}` : "Wants to use the browser";
  if (a.group === "desktop") return "Wants to use the desktop";
  if (a.group === "vault") return "Wants to use a vault item";
  if (a.group === "others") return "Someone else asked it to act";
  return "Needs you";
}

/** The chip beside a bot that needs you: what there is for you to do. */
function chipText(a: ApprovalDTO | undefined, r: VaultRequestDTO | undefined): string {
  if (r) return "Answer";
  return a?.group === "handoff" ? "Your turn" : "Approve";
}

/**
 * Your bots, like Grok Bot's sidebar: each with its picture
 * and its last message. No computers here: a bot's computer sits behind it.
 * Collapsed, it is a rail of pictures.
 */
export function Sidebar({
  route,
  collapsed,
  onToggle,
  onNewBot,
}: {
  route: string;
  collapsed: boolean;
  onToggle: () => void;
  onNewBot: () => void;
}) {
  const bots = useStore((s) => s.bots);
  const user = useStore((s) => s.user);
  const approvals = useStore((s) => s.approvals);
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState<string | null>(null);
  // A right-click on a bot (the canvas's "Right-click on a bot" board): where its menu is open,
  // and the bot whose name is being typed over in the list.
  const [menu, setMenu] = useState<{ botId: string; x: number; y: number } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const openMenu = (b: BotDTO) => (e: MouseEvent) => {
    e.preventDefault();
    setMenu({ botId: b.id, x: e.clientX, y: e.clientY });
  };

  const vaultRequests = useStore((s) => s.vaultRequests);
  const moods = useMemo(() => {
    const f = { approvals, vaultRequests };
    return new Map(bots.map((b) => [b.id, moodOf(b, f)]));
  }, [bots, approvals, vaultRequests]);
  const mood = (b: BotDTO): Mood => moods.get(b.id) ?? "idle";

  const q = query?.trim().toLowerCase() ?? "";
  const matching = q ? bots.filter((b) => b.name.toLowerCase().includes(q)) : bots;
  const needBots = matching.filter((b) => mood(b) === "waiting");
  const shownBots = matching.filter((b) => mood(b) !== "waiting");
  // Pinned bots stand first, in the order they have in the list.
  const pinnedBots = shownBots.filter((b) => b.pinned);
  const otherBots = shownBots.filter((b) => !b.pinned);
  const activeBot = (id: string) => route === `bots/${id}` || route.startsWith(`bots/${id}/`);

  const botRow = (b: BotDTO) => <BotRow key={b.id} bot={b} mood={mood(b)} unread={unreadOf(b)} active={activeBot(b.id)} {...rowMenu(b)} />;

  /** What a bot's row needs for its menu and for typing over its name. */
  const rowMenu = (b: BotDTO) => ({
    marked: menu?.botId === b.id,
    renaming: renaming === b.id,
    onMenu: openMenu(b),
    onRenamed: () => setRenaming(null),
  });

  const addMenu = (
    <Menu onClose={() => setAdding(false)} align={collapsed ? "up" : "right"}>
      <button type="button" role="menuitem" onClick={onNewBot}>
        <Icon name="plus" size={18} /> Create a bot
      </button>
      <a role="menuitem" href="#/templates">
        <Icon name="layers" size={18} /> Browse templates
      </a>
    </Menu>
  );
  const menuBot = menu ? bots.find((b) => b.id === menu.botId) : undefined;
  const botMenu =
    menu && menuBot ? (
      <ContextMenu at={menu} label={`What you can do with ${menuBot.name}`} onClose={closeMenu}>
        <button type="button" role="menuitem" onClick={() => keepBot(menuBot.id, { pinned: !menuBot.pinned })}>
          <Icon name="pin" size={18} /> {menuBot.pinned ? "Unpin" : "Pin"}
        </button>
        <button type="button" role="menuitem" onClick={() => keepBot(menuBot.id, { unread: !isUnread(menuBot) })}>
          <Icon name="unread" size={18} /> {isUnread(menuBot) ? "Mark as read" : "Mark as unread"}
        </button>
        <div className="menu-sep" />
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            // The name is typed over in the list: a folded sidebar opens for it.
            if (collapsed) onToggle();
            setRenaming(menuBot.id);
          }}
        >
          <Icon name="pencil" size={18} /> Rename
        </button>
        <a role="menuitem" href={`#/bots/${menuBot.id}/settings`}>
          <Icon name="gear" size={18} /> Bot settings
        </a>
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            copy(menuBot.id);
            toast("ID copied.", "info");
          }}
        >
          <Icon name="copy" size={18} /> Copy ID
        </button>
        <div className="menu-sep" />
        <button type="button" role="menuitem" onClick={() => afterClosing(() => clearChat(menuBot))}>
          <Icon name="eraser" size={18} /> Clear chat…
        </button>
        <button type="button" role="menuitem" className="danger" onClick={() => afterClosing(() => deleteBot(menuBot))}>
          <Icon name="trash" size={18} /> Delete bot…
        </button>
      </ContextMenu>
    ) : null;

  if (collapsed) {
    // Like Grok Bot's folded sidebar: the bots on top (those that need you, then the others,
    // under a line), the sidebar, new bot, settings and you at the bottom.
    const railBot = (b: BotDTO) => (
      <a
        key={b.id}
        href={`#/bots/${b.id}`}
        className={`rail-item${activeBot(b.id) ? " active" : ""}${menu?.botId === b.id ? " menu-open" : ""}`}
        onContextMenu={openMenu(b)}
        title={b.name}
        aria-label={b.name}
        aria-current={activeBot(b.id) ? "page" : undefined}
      >
        <BotMark bot={b} size={40} mood={mood(b)} decorative />
        {mood(b) === "waiting" ? <span className="dot attention" /> : isUnread(b) ? <span className="dot unread" /> : null}
      </a>
    );
    // In the list's order: those that need you, then (under a line) the pinned ones and the rest.
    const others = bots.filter((b) => mood(b) !== "waiting");
    const groups = [
      bots.filter((b) => mood(b) === "waiting").map(railBot),
      [...others.filter((b) => b.pinned), ...others.filter((b) => !b.pinned)].map(railBot),
    ].filter((g) => g.length);
    return (
      <nav className="sidebar rail" aria-label="Bots">
        <div className="rail-list">
          {groups.map((g, n) => (
            <Fragment key={n}>
              {n ? <span className="rail-rule" /> : null}
              {g}
            </Fragment>
          ))}
        </div>
        <button type="button" className="icon-btn" aria-label="Show the sidebar" title="Show the sidebar" onClick={onToggle}>
          <Icon name="sidebar" size={18} />
        </button>
        <span className="menu-anchor">
          <button type="button" className="icon-btn" aria-label="New bot" title="New bot" onClick={() => setAdding(!adding)}>
            <Icon name="plus" size={18} />
          </button>
          {adding ? addMenu : null}
        </span>
        <a href="#/settings" className="icon-btn" aria-label="Settings" title="Settings">
          <Icon name="sliders" size={18} />
        </a>
        <a href="#/settings" className="rail-user" aria-label="Your account" title={user?.username}>
          <UserMark name={user?.username ?? ""} size={40} />
        </a>
        {botMenu}
      </nav>
    );
  }

  return (
    <nav className="sidebar" aria-label="Bots">
      <div className="sidebar-top">
        <span className="wordmark">OpenBot</span>
        <span className="top-buttons">
          <button
            type="button"
            className={query === null ? "icon-btn" : "icon-btn pressed"}
            aria-label="Search"
            title="Search"
            onClick={() => setQuery(query === null ? "" : null)}
          >
            <Icon name="search" size={18} />
          </button>
          <span className="menu-anchor">
            <button type="button" className="icon-btn" aria-label="New bot" title="New bot" onClick={() => setAdding(!adding)}>
              <Icon name="plus" size={18} />
            </button>
            {adding ? addMenu : null}
          </span>
          <button type="button" className="icon-btn collapse-btn" aria-label="Hide the sidebar" title="Hide the sidebar" onClick={onToggle}>
            <Icon name="sidebar" size={18} />
          </button>
        </span>
      </div>
      {query !== null ? (
        <input
          className="sidebar-search"
          // biome-ignore lint/a11y/noAutofocus: the field opens when you ask to search
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === "Escape" && setQuery(null)}
          placeholder="Search bots"
          aria-label="Search bots"
        />
      ) : null}

      <div className="nav-lists">
        {needBots.length ? (
          <section>
            <h2 className="nav-head">
              Needs you <span className="badge attention">{needBots.length}</span>
            </h2>
            <ul className="nav-list">
              {needBots.map((b) => (
                <BotRow
                  key={b.id}
                  bot={b}
                  mood="waiting"
                  unread={null}
                  active={activeBot(b.id)}
                  want={wantText(
                    approvals.find((a) => a.botId === b.id),
                    vaultRequests.find((r) => r.botId === b.id),
                  )}
                  chip={chipText(
                    approvals.find((a) => a.botId === b.id),
                    vaultRequests.find((r) => r.botId === b.id),
                  )}
                  {...rowMenu(b)}
                />
              ))}
            </ul>
          </section>
        ) : null}

        {pinnedBots.length ? (
          <section>
            <h2 className="nav-head">Pinned</h2>
            <ul className="nav-list">{pinnedBots.map(botRow)}</ul>
          </section>
        ) : null}

        {otherBots.length || !(needBots.length || pinnedBots.length) ? (
          <section>
            <h2 className="nav-head">Bots</h2>
            {otherBots.length ? (
              <ul className="nav-list">{otherBots.map(botRow)}</ul>
            ) : (
              <p className="nav-empty">{q ? "No bot by that name." : "Create a bot and tell it what to do."}</p>
            )}
          </section>
        ) : null}
      </div>

      <div className="sidebar-foot">
        <UserMark name={user?.username ?? ""} size={32} />
        <span className="me-name">{user?.username}</span>
        <a
          href="#/settings"
          className={route.startsWith("settings") ? "icon-btn pressed" : "icon-btn"}
          aria-label="Settings"
          title="Settings"
        >
          <Icon name="sliders" size={18} />
        </a>
      </div>
      {botMenu}
    </nav>
  );
}

/** It has replies you have not read, or you marked it as unread. */
const isUnread = (b: BotDTO) => b.markedUnread || unreadOf(b) !== null;

/** What asks a question in a window of its own waits until the menu it came from is gone. */
const afterClosing = (act: () => unknown) => setTimeout(act, 30);

/** A bot in the sidebar: its picture in its mood, its name, and its last words or what it wants. */
function BotRow({
  bot: b,
  mood,
  unread,
  active,
  want,
  chip,
  marked,
  renaming,
  onMenu,
  onRenamed,
}: {
  bot: BotDTO;
  mood: Mood;
  unread: string | null;
  active: boolean;
  want?: string;
  chip?: string;
  /** Its menu is open. */
  marked: boolean;
  /** Its name is being typed over. */
  renaming: boolean;
  onMenu: (e: MouseEvent) => void;
  onRenamed: () => void;
}) {
  const second = want ? (
    <span className="nav-preview">{want}</span>
  ) : mood === "working" ? (
    <WorkingLine bot={b} />
  ) : mood === "failed" && b.failure ? (
    <span className="nav-preview">Stopped: {b.failure}</span>
  ) : (
    <PreviewLine preview={b.preview} fallback={b.state === "idle" ? "No messages yet" : "Working…"} />
  );
  const row = `nav-row${active ? " active" : ""}${marked ? " menu-open" : ""}`;
  // While its name is typed over, the row is no link: a click in the field must not open the chat.
  if (renaming)
    return (
      <li>
        <div className={row}>
          <BotMark bot={b} size={44} mood={mood} decorative />
          <span className="nav-text">
            <span className="nav-line">
              <RenameField bot={b} onDone={onRenamed} />
            </span>
            {second}
          </span>
        </div>
      </li>
    );
  return (
    <li>
      <a className={row} href={`#/bots/${b.id}`} aria-current={active ? "page" : undefined} onContextMenu={onMenu}>
        <BotMark bot={b} size={44} mood={mood} decorative />
        <span className="nav-text">
          <span className="nav-line">
            <span className="nav-name">{b.name}</span>
            <BotSide bot={b} mood={mood} unread={unread} chip={chip} />
          </span>
          {second}
        </span>
      </a>
    </li>
  );
}

/**
 * A bot's name as a field in the list, the name selected: Enter keeps what was typed, Escape
 * or a click elsewhere leaves the name as it was.
 */
function RenameField({ bot, onDone }: { bot: BotDTO; onDone: () => void }) {
  // The name that was sent: the field stays until the list has it, so the old name never shows again.
  const [sent, setSent] = useState<string | null>(null);
  const busy = useRef(false);
  useEffect(() => {
    if (sent === null) return;
    if (bot.name === sent) return onDone();
    const late = setTimeout(onDone, 2000);
    return () => clearTimeout(late);
  }, [sent, bot.name, onDone]);
  const keep = async (typed: string) => {
    const name = typed.trim();
    if (!name || name === bot.name) return onDone();
    busy.current = true;
    try {
      await api.patch(`/api/bots/${bot.id}`, { name });
      setSent(name);
    } catch (err) {
      busy.current = false;
      toast(errorText(err));
    }
  };
  return (
    <input
      className="nav-rename"
      aria-label={`Name of ${bot.name}`}
      defaultValue={bot.name}
      maxLength={64}
      readOnly={sent !== null}
      // biome-ignore lint/a11y/noAutofocus: the field opens because you chose Rename
      autoFocus
      onFocus={(e) => e.currentTarget.select()}
      onKeyDown={(e) => {
        // Enter that finishes a word of an input method is not Enter for the name.
        if (e.nativeEvent.isComposing || busy.current) return;
        if (e.key === "Enter") void keep(e.currentTarget.value);
        else if (e.key === "Escape") {
          e.stopPropagation();
          onDone();
        }
      }}
      onBlur={() => {
        if (!busy.current) onDone();
      }}
    />
  );
}

/** Right of a bot's name: what it needs from you, working dots, unread replies, or the time of its last message. */
function BotSide({ bot: b, mood, unread, chip }: { bot: BotDTO; mood: Mood; unread: string | null; chip?: string }) {
  return (
    <span className="nav-side">
      {mood === "waiting" ? (
        <span className="wait-chip">{chip ?? "Approve"}</span>
      ) : mood === "working" ? (
        <Working label="Working" />
      ) : unread ? (
        <span className="badge unread" role="img" aria-label={`${unread} unread`}>
          {unread}
        </span>
      ) : b.markedUnread ? (
        <span className="badge unread mark" role="img" aria-label="Marked as unread" />
      ) : b.preview ? (
        <span className="nav-time">{shortTime(b.preview.at)}</span>
      ) : null}
    </span>
  );
}

/** A working bot's line in the sidebar: what it does now. */
function WorkingLine({ bot: b }: { bot: BotDTO }) {
  const k = tkey(b.id, b.activeThread ?? MAIN);
  const label = useStore((s) => doingLabel(s.messages[k], s.streaming[k]));
  return <span className="nav-preview">{label}</span>;
}

function PreviewLine({ preview, fallback }: { preview: PreviewDTO | null; fallback: string }) {
  if (!preview) return <span className="nav-preview">{fallback}</span>;
  const who = preview.author === "you" ? "You: " : preview.author ? `${preview.author}: ` : "";
  return (
    <span className="nav-preview">
      {who}
      {preview.text}
    </span>
  );
}
