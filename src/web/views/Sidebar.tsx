import { useMemo, useState } from "react";
import type { ApprovalDTO, BotDTO, ChatDTO, InvitationDTO, PreviewDTO, VaultRequestDTO } from "../../shared/api.ts";
import { api, errorText } from "../api.ts";
import { Icon } from "../icons.tsx";
import { moodOf } from "../moods.ts";
import type { Mood } from "../pictures.tsx";
import { toast, useStore } from "../store.ts";
import { BotMark, Menu, UserMark, Working } from "../ui.tsx";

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
  if (a.group === "browser") return a.site ? `Wants to act on ${a.site}` : "Wants to use the browser";
  if (a.group === "desktop") return "Wants to use the desktop";
  if (a.group === "vault") return "Wants to use a vault item";
  if (a.group === "others") return "Someone else asked it to act";
  return "Needs you";
}

/**
 * Your bots and group chats, like Grok Bot's sidebar: each with its picture
 * and its last message. No computers here: a bot's computer sits behind it.
 * Collapsed, it is a rail of pictures.
 */
export function Sidebar({
  route,
  collapsed,
  onToggle,
  onNewBot,
  onNewGroup,
}: {
  route: string;
  collapsed: boolean;
  onToggle: () => void;
  onNewBot: () => void;
  onNewGroup: () => void;
}) {
  const bots = useStore((s) => s.bots);
  const chats = useStore((s) => s.chats);
  const user = useStore((s) => s.user);
  const approvals = useStore((s) => s.approvals);
  const invitations = useStore((s) => s.invitations);
  const live = useStore((s) => s.live);
  const offline = useStore((s) => s.offline);
  const [adding, setAdding] = useState(false);
  const [apps, setApps] = useState(false);
  const [query, setQuery] = useState<string | null>(null);

  const computers = useStore((s) => s.computers);
  const vaultRequests = useStore((s) => s.vaultRequests);
  const readAt = useStore((s) => s.readAt);
  const moods = useMemo(() => {
    const f = { computers, approvals, vaultRequests, readAt };
    return new Map(bots.map((b) => [b.id, moodOf(b, f)]));
  }, [bots, computers, approvals, vaultRequests, readAt]);
  const mood = (b: BotDTO): Mood => moods.get(b.id) ?? "idle";

  const q = query?.trim().toLowerCase() ?? "";
  const matching = q ? bots.filter((b) => b.name.toLowerCase().includes(q)) : bots;
  const needBots = matching.filter((b) => mood(b) === "waiting");
  const shownBots = matching.filter((b) => mood(b) !== "waiting");
  const shownChats = q ? chats.filter((c) => c.title.toLowerCase().includes(q)) : chats;
  const activeBot = (id: string) => route === `bots/${id}` || route.startsWith(`bots/${id}/`);

  const addMenu = (
    <Menu onClose={() => setAdding(false)} align={collapsed ? "up" : "right"}>
      <button type="button" role="menuitem" onClick={onNewBot}>
        <Icon name="plus" size={18} /> Create a bot
      </button>
      <button type="button" role="menuitem" onClick={onNewGroup}>
        <Icon name="chats" size={18} /> New group chat
      </button>
      <a role="menuitem" href="#/templates">
        <Icon name="layers" size={18} /> Browse templates
      </a>
    </Menu>
  );
  const appsMenu = (
    <Menu onClose={() => setApps(false)} align="up">
      <a role="menuitem" href="#/templates">
        <Icon name="layers" size={18} /> Templates
      </a>
      <a role="menuitem" href="#/vault">
        <Icon name="vault" size={18} /> Vault
      </a>
      <a role="menuitem" href="#/settings">
        <Icon name="gear" size={18} /> Settings
      </a>
      {user?.isAdmin ? (
        <a role="menuitem" href="#/server">
          <Icon name="server" size={18} /> Server console
        </a>
      ) : null}
    </Menu>
  );

  if (collapsed) {
    return (
      <nav className="sidebar rail" aria-label="Bots and chats">
        <div className="rail-list">
          {bots.map((b) => (
            <a
              key={b.id}
              href={`#/bots/${b.id}`}
              className={activeBot(b.id) ? "rail-item active" : "rail-item"}
              title={b.name}
              aria-current={activeBot(b.id) ? "page" : undefined}
            >
              <BotMark bot={b} size={38} mood={mood(b)} decorative />
              {mood(b) === "waiting" ? <span className="dot attention" /> : mood(b) === "done" ? <span className="dot unread" /> : null}
            </a>
          ))}
          {chats.length ? <hr /> : null}
          {chats.map((c) => (
            <a key={c.id} href={`#/chats/${c.id}`} className={route === `chats/${c.id}` ? "rail-item active" : "rail-item"} title={c.title}>
              <GroupMark chat={c} size={40} />
            </a>
          ))}
        </div>
        <div className="rail-foot">
          <button type="button" className="round-icon plain" aria-label="Show the sidebar" title="Show the sidebar" onClick={onToggle}>
            <Icon name="sidebar" />
          </button>
          <span className="menu-anchor">
            <button type="button" className="round-icon plain" aria-label="New bot" title="New bot" onClick={() => setAdding(!adding)}>
              <Icon name="plus" />
            </button>
            {adding ? addMenu : null}
          </span>
          <span className="menu-anchor">
            <button type="button" className="round-icon plain" aria-label="More" title="More" onClick={() => setApps(!apps)}>
              <Icon name="apps" />
            </button>
            {apps ? appsMenu : null}
          </span>
          <a href="#/settings" className="rail-user" aria-label="Settings" title={user?.username}>
            <UserMark name={user?.username ?? ""} size={36} />
          </a>
        </div>
      </nav>
    );
  }

  return (
    <nav className="sidebar" aria-label="Bots and chats">
      <div className="sidebar-top">
        <span className="brand">
          <svg width="22" height="22" viewBox="0 0 100 100" aria-hidden="true">
            <rect x="6" y="10" width="88" height="62" rx="15" fill="var(--cobalt-fill)" />
            <rect x="43" y="70" width="14" height="12" fill="var(--cobalt-fill)" />
            <rect x="27" y="80" width="46" height="9" rx="4.5" fill="var(--cobalt-fill)" />
            <circle cx="38" cy="41" r="7" fill="#fff" />
            <circle cx="62" cy="41" r="7" fill="#fff" />
          </svg>
          <span className="wordmark">OpenBot</span>
        </span>
        {live ? null : <span className="offline-tag">{offline ? "Offline" : "Connecting"}</span>}
        <span className="top-buttons">
          <button type="button" className="round-icon plain" aria-label="Hide the sidebar" title="Hide the sidebar" onClick={onToggle}>
            <Icon name="sidebar" />
          </button>
          <button
            type="button"
            className={query === null ? "round-icon" : "round-icon pressed"}
            aria-label="Search"
            title="Search"
            onClick={() => setQuery(query === null ? "" : null)}
          >
            <Icon name="search" />
          </button>
          <span className="menu-anchor">
            <button type="button" className="round-icon" aria-label="New bot" title="New bot" onClick={() => setAdding(!adding)}>
              <Icon name="plus" />
            </button>
            {adding ? addMenu : null}
          </span>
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
          placeholder="Search bots and chats"
          aria-label="Search bots and chats"
        />
      ) : null}

      <div className="nav-lists">
        {needBots.length || invitations.length ? (
          <section>
            <h2 className="nav-head">
              Needs you <span className="badge attention">{needBots.length + invitations.length}</span>
            </h2>
            <ul className="nav-list">
              {needBots.map((b) => (
                <BotRow
                  key={b.id}
                  bot={b}
                  mood="waiting"
                  active={activeBot(b.id)}
                  want={wantText(
                    approvals.find((a) => a.botId === b.id),
                    vaultRequests.find((r) => r.botId === b.id),
                  )}
                />
              ))}
            </ul>
            {invitations.length ? (
              <ul className="invitations" aria-label="Invitations">
                {invitations.map((i) => (
                  <Invitation key={i.id} invitation={i} />
                ))}
              </ul>
            ) : null}
          </section>
        ) : null}

        <section>
          <h2 className="nav-head">Bots</h2>
          {shownBots.length ? (
            <ul className="nav-list">
              {shownBots.map((b) => (
                <BotRow key={b.id} bot={b} mood={mood(b)} active={activeBot(b.id)} />
              ))}
            </ul>
          ) : needBots.length ? null : (
            <p className="nav-empty">{q ? "No bot by that name." : "Create a bot and tell it what to do."}</p>
          )}
        </section>

        {shownChats.length || !q ? (
          <section>
            <h2 className="nav-head">Group chats</h2>
            {shownChats.length ? (
              <ul className="nav-list">
                {shownChats.map((c) => {
                  const active = route === `chats/${c.id}`;
                  const busy = bots.some((b) => b.activeThread === `chat:${c.id}`) || c.bots.some((b) => !b.mine && b.state !== "idle");
                  const cards = approvals.filter((a) => a.threadId === `chat:${c.id}`).length;
                  return (
                    <li key={c.id}>
                      <a
                        className={active ? "nav-row active" : "nav-row"}
                        href={`#/chats/${c.id}`}
                        aria-current={active ? "page" : undefined}
                      >
                        <GroupMark chat={c} size={44} />
                        <span className="nav-text">
                          <span className="nav-name">{c.title}</span>
                          <PreviewLine preview={c.preview} fallback={c.bots.map((b) => b.name).join(", ")} />
                        </span>
                        <span className="nav-side">
                          {cards ? (
                            <span className="wait-chip">Approve</span>
                          ) : busy ? (
                            <Working label="Working" />
                          ) : c.preview ? (
                            <span className="nav-time">{shortTime(c.preview.at)}</span>
                          ) : null}
                        </span>
                      </a>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="nav-empty">
                <button type="button" className="link" onClick={onNewGroup}>
                  Put several bots in one conversation
                </button>
              </p>
            )}
          </section>
        ) : null}
      </div>

      <div className="sidebar-foot">
        <a href="#/settings" className={route.startsWith("settings") ? "me-row active" : "me-row"} aria-label="Settings" title="Settings">
          <UserMark name={user?.username ?? ""} size={36} />
          <span className="me-name">{user?.username}</span>
        </a>
        <span className="menu-anchor">
          <button type="button" className="round-icon" aria-label="More" title="More" onClick={() => setApps(!apps)}>
            <Icon name="apps" />
          </button>
          {apps ? appsMenu : null}
        </span>
      </div>
    </nav>
  );
}

/** A bot in the sidebar: its picture in its mood, its name, and its last words or what it wants. */
function BotRow({ bot: b, mood, active, want }: { bot: BotDTO; mood: Mood; active: boolean; want?: string }) {
  return (
    <li>
      <a className={active ? "nav-row active" : "nav-row"} href={`#/bots/${b.id}`} aria-current={active ? "page" : undefined}>
        <BotMark bot={b} size={44} mood={mood} decorative />
        <span className="nav-text">
          <span className="nav-name">{b.name}</span>
          {want ? (
            <span className="nav-preview">{want}</span>
          ) : mood === "failed" && b.failure ? (
            <span className="nav-preview">Stopped: {b.failure}</span>
          ) : (
            <PreviewLine preview={b.preview} fallback={b.state === "idle" ? "No messages yet" : "Working…"} />
          )}
        </span>
        <span className="nav-side">
          {mood === "waiting" ? (
            <span className="wait-chip">{want?.startsWith("Asks for") ? "Answer" : "Approve"}</span>
          ) : mood === "working" ? (
            <Working label="Working" />
          ) : mood === "done" ? (
            <span className="badge unread unread-dot" role="img" aria-label="New reply" />
          ) : b.preview ? (
            <span className="nav-time">{shortTime(b.preview.at)}</span>
          ) : null}
        </span>
      </a>
    </li>
  );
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

/** A group chat's picture: up to three of its bots, overlapping. */
export function GroupMark({ chat, size }: { chat: ChatDTO; size: number }) {
  const shown = chat.bots.slice(0, 3);
  const each = Math.round(size * (shown.length > 1 ? 0.62 : 1));
  return (
    <span className={`groupmark n${shown.length}`} style={{ width: size, height: size }} aria-hidden="true">
      {shown.map((b) => (
        <BotMark key={b.id} bot={b} size={each} />
      ))}
    </span>
  );
}

function Invitation({ invitation: i }: { invitation: InvitationDTO }) {
  return (
    <li>
      <span>
        <strong>{i.invitedBy}</strong> invites you to “{i.chatTitle}”{i.server ? <span className="server-tag">{i.server}</span> : null}
      </span>
      <span className="row-buttons">
        <button
          type="button"
          className="primary small"
          onClick={() =>
            api
              .patch<InvitationDTO>(`/api/invitations/${i.id}`, { status: "accepted" })
              .then((res) => {
                // A chat on another server gets its id here when you join.
                location.hash = `#/chats/${res.chatId || i.chatId}`;
              })
              .catch((err) => toast(errorText(err)))
          }
        >
          Join
        </button>
        <button
          type="button"
          className="small"
          onClick={() => api.patch(`/api/invitations/${i.id}`, { status: "declined" }).catch((err) => toast(errorText(err)))}
        >
          Decline
        </button>
      </span>
    </li>
  );
}
