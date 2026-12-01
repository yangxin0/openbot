import { type KeyboardEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { BotDTO, ChatBotDTO, ChatDTO, ChatMessageDTO, ComputerDTO, InvitationDTO, RemoteInvitationDTO } from "../../shared/api.ts";
import { api, errorText } from "../api.ts";
import { Icon } from "../icons.tsx";
import { Markdown } from "../markdown.tsx";
import { loadChatMessages, loadOlderChat, refreshChats, tkey, toast, useStore } from "../store.ts";
import { accentStyle, BotMark, Field, Led, Modal } from "../ui.tsx";
import { ApprovalBar, OfflineNote, TurnHead, threadHref, timeLabel, toolTitle } from "./Chat.tsx";
import { GroupMark } from "./Sidebar.tsx";

const MAX_BOTS = 8;

/** A bot in the chat; `own` is set for your own bots, whose details you can see. */
interface Member extends ChatBotDTO {
  own: BotDTO | null;
}

export function GroupChat({ chatId }: { chatId: string }) {
  const chat = useStore((s) => s.chats.find((c) => c.id === chatId));
  const bots = useStore((s) => s.bots);
  const computers = useStore((s) => s.computers);
  const messages = useStore((s) => s.chatMessages[chatId]);
  const hasMore = useStore((s) => s.chatHasMore[chatId]);
  const allApprovals = useStore((s) => s.approvals);
  const me = useStore((s) => s.user);
  const [showSettings, setShowSettings] = useState(false);

  useEffect(() => {
    loadChatMessages(chatId).catch((err) => toast(errorText(err)));
  }, [chatId]);

  const threadId = `chat:${chatId}`;
  const members = useMemo<Member[]>(
    () => (chat?.bots ?? []).map((b) => ({ ...b, own: b.mine ? (bots.find((x) => x.id === b.id) ?? null) : null })),
    [chat, bots],
  );
  const approvals = useMemo(() => allApprovals.filter((a) => a.threadId === threadId), [allApprovals, threadId]);
  if (!chat || !me) return <div className="empty-main">This group chat does not exist anymore.</div>;

  const working = members.filter((m) => (m.own ? m.own.state !== "idle" && m.own.activeThread === threadId : m.state !== "idle"));
  const computerOf = (m: Member): ComputerDTO | null => (m.own ? (computers.find((c) => c.id === m.own?.computerId) ?? null) : null);
  const shared = chat.people.length > 1;
  const canStop = working.some((m) => m.mine) || (chat.myRole === "owner" && working.length > 0);

  return (
    <div className={showSettings ? "chat with-panel" : "chat"}>
      <section className="chat-main" aria-label={`Group chat ${chat.title}`}>
        <header className="chat-head">
          <button
            type="button"
            className="nameplate"
            aria-expanded={showSettings}
            title={showSettings ? "Hide details" : "Show details"}
            onClick={() => setShowSettings(!showSettings)}
          >
            <GroupMark chat={chat} size={38} />
            <span className="nameplate-text">
              <h1>
                {chat.title}
                {chat.home ? (
                  <span className="server-tag" title={`This chat lives on ${chat.home}; this server keeps a copy`}>
                    on {chat.home}
                  </span>
                ) : null}
              </h1>
              <span className={working.length ? "nameplate-status working" : "nameplate-status"}>
                {working.length
                  ? `${working.map((w) => w.name).join(", ")} ${working.length === 1 ? "is" : "are"} working`
                  : `${members.length} bots${shared ? `, ${chat.people.length} people` : ""}`}
              </span>
            </span>
          </button>
          <div className="chat-actions">
            {canStop ? (
              <button
                type="button"
                className="danger-outline"
                onClick={() => api.del(`/api/chats/${chat.id}/run`).catch((err) => toast(errorText(err)))}
              >
                <Icon name="stop" size={16} /> Stop
              </button>
            ) : null}
            <button
              type="button"
              className={showSettings ? "round-icon pressed" : "round-icon"}
              aria-label="Details"
              aria-pressed={showSettings}
              title="Details"
              onClick={() => setShowSettings(!showSettings)}
            >
              <Icon name="sidebar-right" />
            </button>
          </div>
        </header>
        <div className="member-strip">
          <ul className="member-chips" aria-label="Members">
            {members.map((m) => {
              const c = computerOf(m);
              const inner = (
                <>
                  <BotMark name={m.name} color={m.color} shape={m.shape} size={18} />
                  {m.name}
                  {m.id === chat.leadBotId ? <span className="lead-tag">lead</span> : null}
                  <span className="chip-computer">
                    {m.mine ? (
                      <>
                        {c ? <Led on={c.online} /> : <span className="led none" aria-hidden="true" />}
                        {c ? c.name : "no computer"}
                      </>
                    ) : (
                      `${m.ownerName}'s`
                    )}
                  </span>
                </>
              );
              return (
                <li key={m.id}>
                  {m.mine ? (
                    <a
                      href={`#/bots/${m.id}`}
                      className="member-chip"
                      title={c ? `${m.name} works on ${c.name}` : `${m.name} has no computer`}
                    >
                      {inner}
                    </a>
                  ) : (
                    <span className="member-chip" title={`${m.name} belongs to ${m.ownerName} and works on their computer`}>
                      {inner}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
          {shared ? (
            <p className="chat-people">
              With{" "}
              {chat.people
                .filter((p) => p.userId !== me.id)
                .map((p) => p.username)
                .join(", ")}
            </p>
          ) : null}
        </div>

        <GroupTranscript
          chat={chat}
          meId={me.id}
          members={members}
          messages={messages}
          hasMore={!!hasMore}
          working={working}
          computerOf={computerOf}
        />

        {approvals.length ? (
          <div className="group-approvals">
            {approvals.map((a) => {
              const bot = members.find((b) => b.id === a.botId);
              return (
                <div key={a.id} className="tool approval">
                  <div className="group-approval-head">
                    {bot ? <BotMark name={bot.name} color={bot.color} shape={bot.shape} size={18} /> : null}
                    <strong>{bot?.name ?? "A bot"}</strong> {a.group === "others" ? null : "wants to run"}
                    <span className={a.tool === "shell" && a.group !== "others" ? "tool-title mono" : "tool-title"}>
                      {a.title ?? toolTitle(a.tool, a.input)}
                    </span>
                  </div>
                  <ApprovalBar approval={a} />
                </div>
              );
            })}
          </div>
        ) : null}

        <OfflineNote />
        <GroupComposer chat={chat} members={members} meId={me.id} />
      </section>
      {showSettings ? <GroupSettings chat={chat} members={members} meId={me.id} onClose={() => setShowSettings(false)} /> : null}
    </div>
  );
}

function GroupTranscript(props: {
  chat: ChatDTO;
  meId: string;
  members: Member[];
  messages: ChatMessageDTO[] | undefined;
  hasMore: boolean;
  working: Member[];
  computerOf: (m: Member) => ComputerDTO | null;
}) {
  const { chat, meId, members, messages, working, computerOf } = props;
  const streaming = useStore((s) => s.streaming);
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const threadId = `chat:${chat.id}`;
  const names = useMemo(() => [...members.map((m) => m.name), ...chat.people.map((p) => p.username)], [members, chat.people]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: re-run when content changes
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [messages, streaming, working.length]);

  if (!messages) return <div className="transcript loading">Loading…</div>;

  return (
    <div
      className="transcript"
      ref={scroller}
      aria-live="polite"
      onScroll={(e) => {
        const el = e.currentTarget;
        pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      }}
    >
      <div className="transcript-inner">
        {props.hasMore ? (
          <button type="button" className="link older" onClick={() => loadOlderChat(chat.id).catch((err) => toast(errorText(err)))}>
            Show earlier messages
          </button>
        ) : null}
        {messages.length === 0 ? (
          <div className="transcript-empty">
            <GroupMark chat={chat} size={72} />
            <p className="empty-title">Write to the group</p>
            <p className="muted">
              Messages go to the bots you mention with @Name, or to the lead (
              {members.find((b) => b.id === chat.leadBotId)?.name ?? "the first bot"}
              ). Bots hand work to each other by mentioning one another; each works on its owner's computer.
            </p>
          </div>
        ) : null}

        {messages.map((m, i) => {
          const time =
            i === 0 || m.createdAt - messages[i - 1].createdAt > 30 * 60_000 ? <p className="time-sep">{timeLabel(m.createdAt)}</p> : null;
          if (m.author.kind === "notice") {
            return (
              <div key={m.id} className="message-group">
                {time}
                <div className="notice">{m.text}</div>
              </div>
            );
          }
          if (m.author.kind === "user") {
            const mine = m.author.userId === meId;
            return (
              <div key={m.id} className="message-group">
                {time}
                <div className={mine ? "turn user" : "turn user other"}>
                  {mine ? null : <span className="person-name">{m.author.name}</span>}
                  <div className={mine ? "bubble me" : "bubble other"}>
                    <p className="plain">
                      <Mentions text={m.text} names={names} />
                    </p>
                  </div>
                </div>
              </div>
            );
          }
          const bot = members.find((b) => b.id === m.author.botId);
          const c = bot ? computerOf(bot) : null;
          return (
            <div key={m.id} className="message-group">
              {time}
              <div className="turn assistant head group-reply" style={accentStyle(bot?.color ?? "#7b8597")}>
                <TurnHead
                  bot={{ name: m.author.name, color: bot?.color ?? "#7b8597", shape: bot?.shape ?? "screen" }}
                  extra={
                    <>
                      {c ? (
                        <span className="turn-meta">on {c.name}</span>
                      ) : bot && !bot.mine ? (
                        <span className="turn-meta">{bot.ownerName}'s bot</span>
                      ) : null}
                      {bot?.mine ? (
                        <a className="show-work" href={threadHref(bot.id, threadId)}>
                          Show work
                        </a>
                      ) : null}
                    </>
                  }
                />
                <div className="say">
                  <Markdown text={m.text} />
                </div>
              </div>
            </div>
          );
        })}

        {working.map((b) => {
          const live = b.mine ? streaming[tkey(b.id, threadId)] : undefined;
          const c = computerOf(b);
          const state = b.own?.state ?? b.state;
          const status =
            state === "waiting_approval"
              ? b.mine
                ? "is waiting for your approval"
                : `is waiting for ${b.waitingFor ?? b.ownerName}'s approval`
              : `is working${c ? ` on ${c.name}` : ""}`;
          return (
            <div key={b.id} className="turn assistant head group-reply live" style={accentStyle(b.color)}>
              <TurnHead
                bot={b}
                state={state}
                extra={
                  b.mine ? (
                    <a className="show-work" href={threadHref(b.id, threadId)}>
                      Show work
                    </a>
                  ) : null
                }
              />
              {live?.text ? (
                <div className="say">
                  <Markdown text={live.text} />
                </div>
              ) : null}
              <p className={state === "waiting_approval" ? "status-line waiting" : "status-line"}>
                <span className="status-text">
                  {b.name} {status}
                </span>
              </p>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Highlights @mentions of bots and people in plain text. */
function Mentions({ text, names }: { text: string; names: string[] }) {
  if (names.length === 0) return <>{text}</>;
  const escaped = [...names].sort((a, b) => b.length - a.length).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const parts = text.split(new RegExp(`(@(?:${escaped.join("|")}|all|everyone)\\b)`, "gi"));
  return (
    <>
      {parts.map((p, i) =>
        i % 2 === 1 ? (
          <span key={i} className="mention">
            {p}
          </span>
        ) : (
          p
        ),
      )}
    </>
  );
}

interface Suggestion {
  key: string;
  name: string;
  color: string | null;
  shape?: string;
}

function GroupComposer({ chat, members, meId }: { chat: ChatDTO; members: Member[]; meId: string }) {
  const [text, setText] = useState("");
  const [caret, setCaret] = useState(0);
  const [pick, setPick] = useState(0);
  const [sending, setSending] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: focus when switching chats
  useEffect(() => {
    area.current?.focus();
  }, [chat.id]);

  // "@fr" just before the caret: offer bots and people whose names start with "fr".
  const fragment = /(^|\s)@([^\s@]*)$/.exec(text.slice(0, caret))?.[2];
  const everyone: Suggestion[] = [
    ...members.map((b) => ({ key: b.id, name: b.name, color: b.color, shape: b.shape })),
    ...chat.people.filter((p) => p.userId !== meId).map((p) => ({ key: p.userId, name: p.username, color: null, shape: undefined })),
  ];
  const suggestions =
    fragment === undefined ? [] : everyone.filter((s) => s.name.toLowerCase().startsWith(fragment.toLowerCase())).slice(0, 6);

  function complete(s: Suggestion) {
    const before = text.slice(0, caret).replace(/@([^\s@]*)$/, `@${s.name} `);
    const next = before + text.slice(caret);
    setText(next);
    setPick(0);
    requestAnimationFrame(() => {
      area.current?.setSelectionRange(before.length, before.length);
      setCaret(before.length);
    });
  }

  async function send() {
    const value = text.trim();
    if (!value || sending) return;
    setSending(true);
    try {
      await api.post(`/api/chats/${chat.id}/messages`, { text: value });
      setText("");
      setCaret(0);
    } catch (err) {
      toast(errorText(err));
    } finally {
      setSending(false);
      area.current?.focus();
    }
  }

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (suggestions.length) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setPick((p) => (p + (e.key === "ArrowDown" ? 1 : suggestions.length - 1)) % suggestions.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        complete(suggestions[Math.min(pick, suggestions.length - 1)]);
        return;
      }
      if (e.key === "Escape") {
        setCaret(-1);
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send();
    }
  };

  return (
    <form
      className="composer"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      {suggestions.length ? (
        <ul className="mention-list" aria-label="Mention a bot or a person">
          {suggestions.map((s, i) => (
            <li key={s.key}>
              <button
                type="button"
                className={i === pick ? "on" : undefined}
                aria-pressed={i === pick}
                onMouseDown={(e) => {
                  e.preventDefault();
                  complete(s);
                }}
              >
                {s.color ? <BotMark name={s.name} color={s.color} shape={s.shape} size={18} /> : <span className="person-mark">@</span>}{" "}
                {s.name}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="composer-box">
        <textarea
          ref={area}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setCaret(e.target.selectionStart);
            setPick(0);
          }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onKeyDown={onKey}
          rows={Math.min(8, Math.max(1, text.split("\n").length))}
          placeholder="Message the group. Type @ to address a bot."
          aria-label={`Message ${chat.title}`}
        />
        <button type="submit" className="send" aria-label="Send" title="Send" disabled={!text.trim() || sending}>
          <Icon name="send" size={20} />
        </button>
      </div>
    </form>
  );
}

function GroupSettings({ chat, members, meId, onClose }: { chat: ChatDTO; members: Member[]; meId: string; onClose: () => void }) {
  const bots = useStore((s) => s.bots);
  const [title, setTitle] = useState(chat.title);
  const [adding, setAdding] = useState("");
  const [invitee, setInvitee] = useState("");
  /** The link for someone on another server, shown once after inviting them. */
  const [joinLink, setJoinLink] = useState<RemoteInvitationDTO | null>(null);
  const owner = chat.myRole === "owner";
  const mineToAdd = bots.filter((b) => !chat.memberIds.includes(b.id));
  const shared = chat.people.length > 1;
  const act = (p: Promise<unknown>) => p.catch((err) => toast(errorText(err)));

  const invite = async () => {
    try {
      const res = await api.post<InvitationDTO | RemoteInvitationDTO>(`/api/chats/${chat.id}/people`, { username: invitee.trim() });
      setInvitee("");
      if ("joinUrl" in res) setJoinLink(res);
      else toast(`Invited ${invitee.trim()}. They answer in their own OpenBot.`, "info");
    } catch (err) {
      toast(errorText(err));
    }
  };
  const leave = async () => {
    if (!confirm(`Leave “${chat.title}”? Your bots leave with you.`)) return;
    await act(api.del(`/api/chats/${chat.id}/people/${meId}`));
    await refreshChats();
    location.hash = "#/";
  };

  return (
    <aside className="settings" aria-label="Group chat settings">
      <div className="settings-close">
        <button type="button" onClick={onClose}>
          Close settings
        </button>
      </div>
      <section>
        <h2>Group chat</h2>
        <Field label="Name" hint={owner ? undefined : "Only the owner changes the name and the lead."}>
          <input
            value={title}
            disabled={!owner}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => owner && title.trim() && title !== chat.title && act(api.patch(`/api/chats/${chat.id}`, { title }))}
          />
        </Field>
        <Field label="Lead" hint="Gets the messages that mention no bot.">
          <select
            value={chat.leadBotId ?? ""}
            disabled={!owner}
            onChange={(e) => act(api.patch(`/api/chats/${chat.id}`, { leadBotId: e.target.value }))}
          >
            {members
              .filter((b) => !b.server)
              .map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                  {b.mine ? "" : ` (${b.ownerName})`}
                </option>
              ))}
          </select>
        </Field>
      </section>

      <section>
        <h2>People</h2>
        <ul className="memory-list">
          {chat.people.map((p) => (
            <li key={p.userId}>
              <span className="member-row">
                {p.username}
                {p.userId === meId ? " (you)" : ""}
                {p.role === "owner" ? <span className="lead-tag">owner</span> : null}
                {p.server ? <span className="server-tag">other server</span> : null}
              </span>
              {owner && p.role !== "owner" ? (
                <button
                  type="button"
                  className="icon"
                  aria-label={`Remove ${p.username}`}
                  onClick={() =>
                    confirm(`Remove ${p.username} and their bots from this chat?`) &&
                    act(api.del(`/api/chats/${chat.id}/people/${encodeURIComponent(p.userId)}`))
                  }
                >
                  ×
                </button>
              ) : null}
            </li>
          ))}
          {chat.invitations.map((i) => (
            <li key={i.id}>
              <span className="member-row muted">{i.username} (invited)</span>
              <button
                type="button"
                className="icon"
                aria-label={`Take back the invitation for ${i.username}`}
                onClick={() => act(api.del(`/api/invitations/${i.id}`))}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
        {owner ? (
          <form
            className="inline-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (invitee.trim()) void invite();
            }}
          >
            <input
              value={invitee}
              onChange={(e) => setInvitee(e.target.value)}
              placeholder="Username, or name@server"
              aria-label="Username to invite, or the address of someone on another OpenBot server"
            />
            <button type="submit" className="small" disabled={!invitee.trim()}>
              Invite
            </button>
          </form>
        ) : (
          <button type="button" className="danger-outline small" onClick={leave}>
            Leave chat
          </button>
        )}
        {joinLink ? (
          <div className="join-link" role="status">
            <p>
              Send this link to <strong>{joinLink.address}</strong>. They open it on their own OpenBot server to join. It works once and is
              shown only now.
            </p>
            <div className="inline-form">
              <input readOnly value={joinLink.joinUrl} aria-label="Invitation link" onFocus={(e) => e.target.select()} />
              <button
                type="button"
                className="small"
                onClick={() =>
                  navigator.clipboard
                    .writeText(joinLink.joinUrl)
                    .then(() => toast("Link copied.", "info"))
                    .catch(() => toast("Copy the link from the box."))
                }
              >
                Copy
              </button>
            </div>
          </div>
        ) : null}
        <p className="field-hint">
          People see the replies, never your bots' tool work. Your bots act only for you: when someone else asks one, you approve each step.
        </p>
      </section>

      <section>
        <h2>Bots</h2>
        <ul className="memory-list">
          {members.map((b) => (
            <li key={b.id} className="chat-bot-row">
              <span className="member-row">
                <BotMark name={b.name} color={b.color} shape={b.shape} size={18} /> {b.name}
                {b.mine ? null : <span className="muted small-text"> {b.ownerName}'s</span>}
              </span>
              {b.mine && shared ? (
                <label
                  className="direct-switch"
                  title="Let the other people in this chat (and their bots) make this bot act without asking you"
                >
                  <input
                    type="checkbox"
                    checked={b.othersMayDirect}
                    onChange={(e) => act(api.patch(`/api/chats/${chat.id}/members/${b.id}`, { othersMayDirect: e.target.checked }))}
                  />
                  Others may direct
                </label>
              ) : null}
              {b.mine || owner ? (
                <button
                  type="button"
                  className="icon"
                  aria-label={`Remove ${b.name}`}
                  disabled={members.length <= 2}
                  onClick={() => act(api.del(`/api/chats/${chat.id}/members/${encodeURIComponent(b.id)}`))}
                >
                  ×
                </button>
              ) : null}
            </li>
          ))}
        </ul>
        {mineToAdd.length && members.length < MAX_BOTS ? (
          <div className="inline-form">
            <select value={adding} onChange={(e) => setAdding(e.target.value)} aria-label="Bot to add">
              <option value="">Add one of your bots…</option>
              {mineToAdd.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="small"
              disabled={!adding}
              onClick={() => act(api.post(`/api/chats/${chat.id}/members`, { botId: adding }).then(() => setAdding("")))}
            >
              Add
            </button>
          </div>
        ) : null}
        <p className="field-hint">A group chat has 2 to 8 bots. A new member sees only what is said after it joins.</p>
      </section>

      {owner ? (
        <section>
          <h2>Delete</h2>
          <button
            type="button"
            className="danger-outline small"
            onClick={async () => {
              if (!confirm(`Delete the group chat “${chat.title}” for everyone in it? The bots keep their memories.`)) return;
              await act(api.del(`/api/chats/${chat.id}`));
              location.hash = "#/";
            }}
          >
            Delete group chat
          </button>
        </section>
      ) : null}
    </aside>
  );
}

export function NewGroup({ onClose }: { onClose: () => void }) {
  const bots = useStore((s) => s.bots);
  const computers = useStore((s) => s.computers);
  const [title, setTitle] = useState("");
  const [chosen, setChosen] = useState<string[]>([]);
  const [lead, setLead] = useState("");
  const [error, setError] = useState("");

  const toggle = (id: string) => setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : c.length < MAX_BOTS ? [...c, id] : c));
  const leadId = chosen.includes(lead) ? lead : chosen[0];

  const create = async () => {
    try {
      const chat = await api.post<ChatDTO>("/api/chats", { title, botIds: chosen, leadBotId: leadId });
      location.hash = `#/chats/${chat.id}`;
      onClose();
    } catch (err) {
      setError(errorText(err));
    }
  };

  return (
    <Modal title="New group chat" onClose={onClose}>
      <div className="stack">
        <Field label="Name">
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Release team" />
        </Field>
        <fieldset className="pick-bots">
          <legend className="field-label">Bots (2 to 8)</legend>
          {bots.length < 2 ? <p className="field-hint">Create at least two bots first.</p> : null}
          {bots.map((b) => {
            const c = computers.find((x) => x.id === b.computerId);
            return (
              <label key={b.id} className={chosen.includes(b.id) ? "pick on" : "pick"}>
                <input type="checkbox" checked={chosen.includes(b.id)} onChange={() => toggle(b.id)} />
                <BotMark name={b.name} color={b.color} shape={b.shape} size={20} />
                <span className="pick-name">{b.name}</span>
                <span className="muted small-text">{c ? `on ${c.name}` : "no computer"}</span>
              </label>
            );
          })}
        </fieldset>
        {chosen.length >= 2 ? (
          <Field label="Lead" hint="Answers the messages that mention no bot.">
            <select value={leadId} onChange={(e) => setLead(e.target.value)}>
              {chosen.map((id) => (
                <option key={id} value={id}>
                  {bots.find((b) => b.id === id)?.name}
                </option>
              ))}
            </select>
          </Field>
        ) : null}
        {error ? <p className="error-text">{error}</p> : null}
        <div className="row-buttons end">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="primary" disabled={chosen.length < 2} onClick={create}>
            Create group chat
          </button>
        </div>
      </div>
    </Modal>
  );
}
