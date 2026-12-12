import { type DragEvent, Fragment, type MouseEvent, type TouchEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, errorText } from "../../client/api.ts";
import { type BotGroup, groupBots, railBots } from "../../client/bot-list.ts";
import type { Mood } from "../../client/moods.ts";
import { moodOf, unreadOf } from "../../client/moods.ts";
import { changeSection, createSection, deleteSection, keepBot, MAIN, tkey, toast, useStore } from "../../client/store.ts";
import type { ApprovalDTO, BotDTO, PreviewDTO, VaultRequestDTO } from "../../shared/api.ts";
import { canOpenWindows, openBotWindow } from "../alone.ts";
import { Icon } from "../icons.tsx";
import { BotMark, ContextMenu, copy, Menu, SubMenu, UserMark, Working } from "../ui.tsx";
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
  const upload = input.action === "file_upload" || (input.step as { do?: string } | undefined)?.do === "upload";
  if (a.group === "browser" && upload) return a.site ? `Wants to upload to ${a.site}` : "Wants to upload a file";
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

/** What travels with a bot that is dragged onto a section. */
const BOT_DRAG = "application/x-openbot-bot";

/** The menu a right-click opened: a bot's, a section's, or that of the empty part of the list. */
type OpenMenu = { kind: "bot" | "section"; id: string; x: number; y: number } | { kind: "list"; x: number; y: number };

/**
 * Your bots, like Grok Bot's sidebar: each with its picture and its last message, in the
 * groups of bot-list.ts (those that need you, pinned, your sections, the others, hidden).
 * No computers here: a bot's computer sits behind it. Collapsed, it is a rail of pictures.
 * A right-click opens a menu (the canvas's "Right-click on a bot" board).
 */
export function Sidebar({
  route,
  phone = false,
  collapsed,
  onToggle,
  onNewBot,
}: {
  route: string;
  /** A phone's first screen (the canvas's Phone page): you and + at the top, Search at the bottom. */
  phone?: boolean;
  collapsed: boolean;
  onToggle: () => void;
  onNewBot: () => void;
}) {
  const bots = useStore((s) => s.bots);
  const sections = useStore((s) => s.sections);
  const user = useStore((s) => s.user);
  const approvals = useStore((s) => s.approvals);
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState<string | null>(null);
  // Where a menu is open, the bot and the section whose name is being typed over in the list,
  // whether "Hidden bots" is unfolded, and the section a dragged bot is over ("": no section).
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [naming, setNaming] = useState<string | null>(null);
  const [hiddenOpen, setHiddenOpen] = useState(false);
  const [dropOn, setDropOn] = useState<string | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const openMenu = (kind: "bot" | "section", id: string) => (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({ kind, id, x: e.clientX, y: e.clientY });
  };
  // A phone has no right-click: holding a finger on a bot or a section half a second, without moving, opens its menu.
  const holding = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number } | null>(null);
  const held = useRef(false);
  const holdTo = (kind: "bot" | "section", id: string) => {
    const cancel = () => {
      if (holding.current) clearTimeout(holding.current.timer);
      holding.current = null;
    };
    return {
      onTouchStart: (e: TouchEvent) => {
        const touch = e.touches[0];
        cancel();
        held.current = false;
        if (!touch || e.touches.length > 1) return;
        const { clientX: x, clientY: y } = touch;
        const timer = setTimeout(() => {
          holding.current = null;
          held.current = true;
          setMenu({ kind, id, x, y });
        }, HOLD_MS);
        holding.current = { timer, x, y };
      },
      onTouchMove: (e: TouchEvent) => {
        const touch = e.touches[0];
        const at = holding.current;
        if (at && touch && Math.hypot(touch.clientX - at.x, touch.clientY - at.y) > 10) cancel();
      },
      // Lifting the finger after the menu opened is no tap: the menu stays, no chat opens.
      onTouchEnd: (e: TouchEvent) => {
        cancel();
        if (held.current) e.preventDefault();
      },
      onTouchCancel: cancel,
      // The tap that ends a hold opens nothing.
      onClickCapture: (e: MouseEvent) => {
        if (!held.current) return;
        held.current = false;
        e.preventDefault();
        e.stopPropagation();
      },
    };
  };

  const vaultRequests = useStore((s) => s.vaultRequests);
  const moods = useMemo(() => {
    const f = { approvals, vaultRequests };
    return new Map(bots.map((b) => [b.id, moodOf(b, f)]));
  }, [bots, approvals, vaultRequests]);
  const mood = (b: BotDTO): Mood => moods.get(b.id) ?? "idle";
  const waiting = (b: BotDTO) => mood(b) === "waiting";

  const q = query?.trim().toLowerCase() ?? "";
  const matching = q ? bots.filter((b) => b.name.toLowerCase().includes(q)) : bots;
  const groups = groupBots(matching, sections, waiting, q !== "");
  const activeBot = (id: string) => route === `bots/${id}` || route.startsWith(`bots/${id}/`);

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

  /** A new section at the end of the list, its name ready to type over; with `botId`, that bot is in it. */
  const newSection = async (botId?: string) => {
    const made = await createSection("New section");
    if (!made) return;
    if (botId) void keepBot(botId, { sectionId: made.id });
    // The name is typed in the list: a folded sidebar opens for it.
    if (collapsed) onToggle();
    setNaming(made.id);
  };
  /** The section a bot is in, of those this device knows. */
  const sectionOf = (b: BotDTO) => (sections.some((s) => s.id === b.sectionId) ? b.sectionId : null);
  const tick = (on: boolean) => (on ? <Icon name="check" size={18} /> : <span className="menu-gap" />);

  const menuBot = menu?.kind === "bot" ? bots.find((b) => b.id === menu.id) : undefined;
  const menuSection = menu?.kind === "section" ? sections.find((s) => s.id === menu.id) : undefined;
  const sectionAt = menuSection ? sections.indexOf(menuSection) : -1;
  const floating =
    menu && menuBot ? (
      <ContextMenu at={menu} label={`What you can do with ${menuBot.name}`} onClose={closeMenu}>
        <button type="button" role="menuitem" onClick={() => keepBot(menuBot.id, { pinned: !menuBot.pinned })}>
          <Icon name="pin" size={18} /> {menuBot.pinned ? "Unpin" : "Pin"}
        </button>
        <SubMenu
          name={`Where to move ${menuBot.name}`}
          trigger={
            <>
              <Icon name="folder" size={18} /> <span className="menu-label">Move to</span>
              <Icon name="chevron" size={15} />
            </>
          }
        >
          {sections.map((s) => (
            <button
              key={s.id}
              type="button"
              role="menuitemradio"
              aria-checked={sectionOf(menuBot) === s.id}
              onClick={() => keepBot(menuBot.id, { sectionId: s.id })}
            >
              {tick(sectionOf(menuBot) === s.id)} {s.name}
            </button>
          ))}
          <button
            type="button"
            role="menuitemradio"
            aria-checked={sectionOf(menuBot) === null}
            onClick={() => keepBot(menuBot.id, { sectionId: null })}
          >
            {tick(sectionOf(menuBot) === null)} Other bots
          </button>
          <div className="menu-sep" />
          <button type="button" role="menuitem" onClick={() => newSection(menuBot.id)}>
            <Icon name="folder-plus" size={18} /> New section…
          </button>
        </SubMenu>
        <button type="button" role="menuitem" onClick={() => keepBot(menuBot.id, { unread: !isUnread(menuBot) })}>
          <Icon name="unread" size={18} /> {isUnread(menuBot) ? "Mark as read" : "Mark as unread"}
        </button>
        {/* Its chat in a window of its own: the desktop app can, a browser cannot. */}
        {canOpenWindows ? (
          <button type="button" role="menuitem" onClick={() => openBotWindow(menuBot.id)}>
            <Icon name="window" size={18} /> New window
          </button>
        ) : null}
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
        <button type="button" role="menuitem" onClick={() => keepBot(menuBot.id, { hidden: !menuBot.hidden })}>
          <Icon name={menuBot.hidden ? "eye" : "eye-off"} size={18} /> {menuBot.hidden ? "Show in sidebar" : "Hide from sidebar"}
        </button>
        <button type="button" role="menuitem" onClick={() => afterClosing(() => clearChat(menuBot))}>
          <Icon name="eraser" size={18} /> Clear chat…
        </button>
        <button type="button" role="menuitem" className="danger" onClick={() => afterClosing(() => deleteBot(menuBot))}>
          <Icon name="trash" size={18} /> Delete bot…
        </button>
      </ContextMenu>
    ) : menu && menuSection ? (
      <ContextMenu at={menu} label={`What you can do with the section ${menuSection.name}`} onClose={closeMenu}>
        <button type="button" role="menuitem" onClick={() => setNaming(menuSection.id)}>
          <Icon name="pencil" size={18} /> Rename
        </button>
        <button
          type="button"
          role="menuitem"
          disabled={sectionAt === 0}
          onClick={() => changeSection(menuSection.id, { position: sectionAt - 1 })}
        >
          <Icon name="arrow-up" size={18} /> Move up
        </button>
        <button
          type="button"
          role="menuitem"
          disabled={sectionAt === sections.length - 1}
          onClick={() => changeSection(menuSection.id, { position: sectionAt + 1 })}
        >
          <Icon name="arrow-down" size={18} /> Move down
        </button>
        <div className="menu-sep" />
        <button type="button" role="menuitem" className="danger" onClick={() => afterClosing(() => deleteSection(menuSection))}>
          <Icon name="trash" size={18} /> Delete section…
        </button>
      </ContextMenu>
    ) : menu?.kind === "list" ? (
      <ContextMenu at={menu} label="Your list of bots" onClose={closeMenu}>
        <button type="button" role="menuitem" onClick={() => newSection()}>
          <Icon name="folder-plus" size={18} /> Create section
        </button>
      </ContextMenu>
    ) : null;

  if (collapsed) {
    // Like Grok Bot's folded sidebar: the bots on top, in the list's order (those that need
    // you, then the others under a line; hidden ones are not there), the sidebar, new bot,
    // settings and you at the bottom.
    const railBot = (b: BotDTO) => (
      <a
        key={b.id}
        href={`#/bots/${b.id}`}
        className={`rail-item${activeBot(b.id) ? " active" : ""}${menu?.kind === "bot" && menu.id === b.id ? " menu-open" : ""}`}
        onContextMenu={openMenu("bot", b.id)}
        title={b.name}
        aria-label={b.name}
        aria-current={activeBot(b.id) ? "page" : undefined}
      >
        <BotMark bot={b} size={40} mood={mood(b)} decorative />
        {mood(b) === "waiting" ? <span className="dot attention" /> : isUnread(b) ? <span className="dot unread" /> : null}
      </a>
    );
    const rail = railBots(groupBots(bots, sections, waiting))
      .map((g) => g.map(railBot))
      .filter((g) => g.length);
    return (
      <nav className="sidebar rail" aria-label="Bots">
        <div className="rail-list">
          {rail.map((g, n) => (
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
        {floating}
      </nav>
    );
  }

  /** What a bot's row needs for its menu, for typing over its name and for being dragged. */
  const rowMenu = (b: BotDTO) => ({
    marked: menu?.kind === "bot" && menu.id === b.id,
    renaming: renaming === b.id,
    onMenu: openMenu("bot", b.id),
    onRenamed: () => setRenaming(null),
    hold: holdTo("bot", b.id),
    size: phone ? 52 : 44,
  });
  const botRow = (b: BotDTO) => <BotRow key={b.id} bot={b} mood={mood(b)} unread={unreadOf(b)} active={activeBot(b.id)} {...rowMenu(b)} />;
  /** A group a dragged bot can be let go over: a section, or (null) the bots in no section. */
  const drop = (sectionId: string | null) => ({
    className: dropOn === (sectionId ?? "") ? "drop" : undefined,
    onDragOver: (e: DragEvent) => {
      if (!e.dataTransfer.types.includes(BOT_DRAG)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      setDropOn(sectionId ?? "");
    },
    onDragLeave: (e: DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropOn(null);
    },
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      setDropOn(null);
      const botId = e.dataTransfer.getData(BOT_DRAG);
      if (botId) void keepBot(botId, { sectionId });
    },
  });
  const group = (g: BotGroup) => {
    const label = <span className="nav-label">{g.label}</span>;
    if (g.kind === "needs")
      return (
        <section key="needs">
          <h2 className="nav-head">
            {label} <span className="badge attention">{g.bots.length}</span>
          </h2>
          <ul className="nav-list">
            {g.bots.map((b) => (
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
      );
    if (g.kind === "section" && g.section) {
      const s = g.section;
      return (
        <section key={s.id} {...drop(s.id)}>
          <h2 className="nav-head" onContextMenu={openMenu("section", s.id)} {...holdTo("section", s.id)}>
            {naming === s.id ? (
              <NameField
                className="nav-rename section"
                label="Name of the section"
                value={s.name}
                max={40}
                onKeep={(name) => changeSection(s.id, { name }).then(() => true)}
                onDone={() => setNaming(null)}
              />
            ) : (
              label
            )}
          </h2>
          {g.bots.length ? <ul className="nav-list">{g.bots.map(botRow)}</ul> : <p className="nav-empty">Drag bots here</p>}
        </section>
      );
    }
    if (g.kind === "hidden") {
      // Folded to one line; open when asked, while you look for a name, and while you are in a hidden bot's chat.
      const open = hiddenOpen || q !== "" || g.bots.some((b) => activeBot(b.id));
      return (
        <section key="hidden">
          <h2 className="nav-head">
            <button type="button" className="nav-fold" aria-expanded={open} onClick={() => setHiddenOpen(!open)}>
              {label} <span className="nav-count">{g.bots.length}</span>
              <span className="nav-fold-mark">
                <Icon name={open ? "down" : "chevron"} size={15} />
              </span>
            </button>
          </h2>
          {open ? <ul className="nav-list">{g.bots.map(botRow)}</ul> : null}
        </section>
      );
    }
    return (
      <section key={g.kind} {...(g.kind === "others" && sections.length ? drop(null) : {})}>
        <h2 className="nav-head">{label}</h2>
        {g.bots.length ? (
          <ul className="nav-list">{g.bots.map(botRow)}</ul>
        ) : (
          <p className="nav-empty">{q ? "No bot by that name." : "Create a bot and tell it what to do."}</p>
        )}
      </section>
    );
  };

  const lists = (
    // A right-click on the empty part of the list (no bot, no heading) offers a new section.
    // biome-ignore lint/a11y/noStaticElementInteractions: the same is in every bot's menu (Move to, New section)
    <div
      className="nav-lists"
      onContextMenu={(e) => {
        e.preventDefault();
        if (!(e.target as Element).closest(".nav-row, .nav-head")) setMenu({ kind: "list", x: e.clientX, y: e.clientY });
      }}
      onDragEnd={() => setDropOn(null)}
    >
      {groups.map(group)}
    </div>
  );

  // A phone's first screen, like Grok Bot's: you and + float at the top, Search at the bottom, the bots in between.
  if (phone)
    return (
      <nav className="sidebar phone-list" aria-label="Bots">
        {lists}
        <div className="phone-top">
          <a href="#/settings" className="float-btn you" aria-label="You: settings">
            <UserMark name={user?.username ?? ""} size={36} />
          </a>
          <span className="menu-anchor">
            <button type="button" className="float-btn" aria-label="New bot" onClick={() => setAdding(!adding)}>
              <Icon name="plus" size={20} />
            </button>
            {adding ? addMenu : null}
          </span>
        </div>
        <label className="phone-search">
          <Icon name="search" size={18} />
          <input value={query ?? ""} onChange={(e) => setQuery(e.target.value)} placeholder="Search" aria-label="Search bots" />
        </label>
        {floating}
      </nav>
    );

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

      {lists}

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
      {floating}
    </nav>
  );
}

/** How long a finger rests on a bot or a section before its menu opens. */
const HOLD_MS = 500;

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
  hold,
  size,
}: {
  bot: BotDTO;
  mood: Mood;
  unread: string | null;
  active: boolean;
  want?: string;
  chip?: string;
  /** What a finger held on it does: its menu opens (a phone). */
  hold: Record<string, (e: never) => void>;
  /** Its picture's size. */
  size: number;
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
          <BotMark bot={b} size={size} mood={mood} decorative />
          <span className="nav-text">
            <span className="nav-line">
              <NameField
                className="nav-rename"
                label={`Name of ${b.name}`}
                value={b.name}
                max={64}
                onKeep={(name) =>
                  api.patch(`/api/bots/${b.id}`, { name }).then(
                    () => true,
                    (err) => {
                      toast(errorText(err));
                      return false;
                    },
                  )
                }
                onDone={onRenamed}
              />
            </span>
            {second}
          </span>
        </div>
      </li>
    );
  return (
    <li>
      <a
        className={row}
        href={`#/bots/${b.id}`}
        aria-current={active ? "page" : undefined}
        onContextMenu={onMenu}
        {...hold}
        // A bot can be dragged onto a section of the list.
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData(BOT_DRAG, b.id);
          e.dataTransfer.effectAllowed = "move";
        }}
      >
        <BotMark bot={b} size={size} mood={mood} decorative />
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
 * A name as a field in the list (a bot's, a section's), the name selected: Enter keeps what
 * was typed, Escape or a click elsewhere leaves the name as it was.
 */
function NameField({
  value,
  label,
  className,
  max,
  onKeep,
  onDone,
}: {
  /** The name as the list has it. */
  value: string;
  label: string;
  className: string;
  max: number;
  /** Sends the new name; false when that failed (and was said). */
  onKeep: (name: string) => Promise<boolean>;
  onDone: () => void;
}) {
  // The name that was sent: the field stays until the list has it, so the old name never shows again.
  const [sent, setSent] = useState<string | null>(null);
  const busy = useRef(false);
  useEffect(() => {
    if (sent === null) return;
    if (value === sent) return onDone();
    const late = setTimeout(onDone, 2000);
    return () => clearTimeout(late);
  }, [sent, value, onDone]);
  const keep = async (typed: string) => {
    const name = typed.trim();
    if (!name || name === value) return onDone();
    busy.current = true;
    if (await onKeep(name)) setSent(name);
    else busy.current = false;
  };
  return (
    <input
      className={className}
      aria-label={label}
      defaultValue={value}
      maxLength={max}
      readOnly={sent !== null}
      // biome-ignore lint/a11y/noAutofocus: the field opens because you asked to name it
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
