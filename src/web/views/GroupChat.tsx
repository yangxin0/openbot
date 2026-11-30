import { type KeyboardEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { BotDTO, ChatDTO, ChatMessageDTO, ComputerDTO } from "../../shared/api.ts";
import { api, errorText } from "../api.ts";
import { Markdown } from "../markdown.tsx";
import { loadChatMessages, loadOlderChat, tkey, toast, useStore } from "../store.ts";
import { BotMark, Field, Led, Modal } from "../ui.tsx";
import { ApprovalBar, threadHref, toolTitle } from "./Chat.tsx";

export function GroupChat({ chatId }: { chatId: string }) {
  const chat = useStore((s) => s.chats.find((c) => c.id === chatId));
  const bots = useStore((s) => s.bots);
  const computers = useStore((s) => s.computers);
  const messages = useStore((s) => s.chatMessages[chatId]);
  const hasMore = useStore((s) => s.chatHasMore[chatId]);
  const allApprovals = useStore((s) => s.approvals);
  const [showSettings, setShowSettings] = useState(false);

  useEffect(() => {
    loadChatMessages(chatId).catch((err) => toast(errorText(err)));
  }, [chatId]);

  const threadId = `chat:${chatId}`;
  const members = useMemo(
    () => (chat?.memberIds ?? []).map((id) => bots.find((b) => b.id === id)).filter((b): b is BotDTO => !!b),
    [chat, bots],
  );
  const approvals = useMemo(() => allApprovals.filter((a) => a.threadId === threadId), [allApprovals, threadId]);
  if (!chat) return <div className="empty-main">This group chat does not exist anymore.</div>;

  const working = members.filter((b) => b.state !== "idle" && b.activeThread === threadId);
  const computerOf = (b: BotDTO) => computers.find((c) => c.id === b.computerId) ?? null;

  return (
    <div className={showSettings ? "chat with-settings" : "chat"}>
      <section className="chat-main" aria-label={`Group chat ${chat.title}`}>
        <header className="chat-head">
          <div className="chat-title">
            <h1>{chat.title}</h1>
            <ul className="member-chips" aria-label="Members">
              {members.map((b) => {
                const c = computerOf(b);
                return (
                  <li key={b.id}>
                    <a
                      href={`#/bots/${b.id}`}
                      className="member-chip"
                      title={c ? `${b.name} works on ${c.name}` : `${b.name} has no computer`}
                    >
                      <BotMark name={b.name} color={b.color} size={16} />
                      {b.name}
                      {b.id === chat.leadBotId ? <span className="lead-tag">lead</span> : null}
                      <span className="chip-computer">
                        {c ? <Led on={c.online} /> : <span className="led none" aria-hidden="true" />}
                        {c ? c.name : "no computer"}
                      </span>
                    </a>
                  </li>
                );
              })}
            </ul>
          </div>
          <div className="chat-actions">
            {working.length ? (
              <button
                type="button"
                className="danger-outline"
                onClick={() => api.del(`/api/chats/${chat.id}/run`).catch((err) => toast(errorText(err)))}
              >
                Stop
              </button>
            ) : null}
            <button
              type="button"
              className={showSettings ? "ghost pressed" : "ghost"}
              aria-pressed={showSettings}
              onClick={() => setShowSettings(!showSettings)}
            >
              Settings
            </button>
          </div>
        </header>

        <GroupTranscript chat={chat} members={members} messages={messages} hasMore={!!hasMore} working={working} computerOf={computerOf} />

        {approvals.length ? (
          <div className="group-approvals">
            {approvals.map((a) => {
              const bot = members.find((b) => b.id === a.botId);
              return (
                <div key={a.id} className="tool approval">
                  <div className="group-approval-head">
                    {bot ? <BotMark name={bot.name} color={bot.color} size={16} /> : null}
                    <strong>{bot?.name ?? "A bot"}</strong> wants to run
                    <span className={a.tool === "shell" ? "tool-title mono" : "tool-title"}>{a.title ?? toolTitle(a.tool, a.input)}</span>
                  </div>
                  <ApprovalBar approval={a} />
                </div>
              );
            })}
          </div>
        ) : null}

        <GroupComposer chat={chat} members={members} />
      </section>
      {showSettings ? <GroupSettings chat={chat} members={members} onClose={() => setShowSettings(false)} /> : null}
    </div>
  );
}

function GroupTranscript(props: {
  chat: ChatDTO;
  members: BotDTO[];
  messages: ChatMessageDTO[] | undefined;
  hasMore: boolean;
  working: BotDTO[];
  computerOf: (b: BotDTO) => ComputerDTO | null;
}) {
  const { chat, members, messages, working, computerOf } = props;
  const streaming = useStore((s) => s.streaming);
  const bots = useStore((s) => s.bots);
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const threadId = `chat:${chat.id}`;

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
      {props.hasMore ? (
        <button type="button" className="link older" onClick={() => loadOlderChat(chat.id).catch((err) => toast(errorText(err)))}>
          Show earlier messages
        </button>
      ) : null}
      {messages.length === 0 ? (
        <div className="transcript-empty">
          <p>
            Write to the group. Messages go to the bots you mention with @Name, or to the lead (
            {members.find((b) => b.id === chat.leadBotId)?.name ?? "the first bot"}).
          </p>
          <p className="muted">Bots hand work to each other by mentioning one another. Each works on its own computer.</p>
        </div>
      ) : null}

      {messages.map((m) => {
        if (m.author.kind === "notice") {
          return (
            <div key={m.id} className="notice">
              {m.text}
            </div>
          );
        }
        if (m.author.kind === "user") {
          return (
            <div key={m.id} className="turn user">
              <div className="bubble">
                <p className="plain">
                  <Mentions text={m.text} members={members} />
                </p>
              </div>
            </div>
          );
        }
        const bot = bots.find((b) => b.id === m.author.botId);
        const c = bot ? computerOf(bot) : null;
        return (
          <div key={m.id} className="turn assistant group-reply">
            <div className="reply-head">
              {bot ? <BotMark name={bot.name} color={bot.color} size={20} /> : null}
              <strong>{m.author.name}</strong>
              {c ? <span className="muted small-text">on {c.name}</span> : null}
              {bot ? (
                <a className="small-text show-work" href={threadHref(bot.id, threadId)}>
                  Show work
                </a>
              ) : null}
            </div>
            <Markdown text={m.text} />
          </div>
        );
      })}

      {working.map((b) => {
        const live = streaming[tkey(b.id, threadId)];
        const c = computerOf(b);
        return (
          <div key={b.id} className="turn assistant group-reply live">
            <div className="reply-head">
              <BotMark name={b.name} color={b.color} size={20} />
              <strong>{b.name}</strong>
              <span className="muted small-text">
                {b.state === "waiting_approval" ? "is waiting for your approval" : `is working${c ? ` on ${c.name}` : ""}`}
              </span>
              <a className="small-text show-work" href={threadHref(b.id, threadId)}>
                Show work
              </a>
            </div>
            {live?.text ? <Markdown text={live.text} /> : null}
            {b.state === "waiting_approval" ? null : (
              <p className="status-line">
                <span className="working" aria-hidden="true" />
                Working
              </p>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** Highlights @mentions of members in plain text. */
function Mentions({ text, members }: { text: string; members: BotDTO[] }) {
  if (members.length === 0) return <>{text}</>;
  const names = [...members].sort((a, b) => b.name.length - a.name.length).map((b) => b.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const parts = text.split(new RegExp(`(@(?:${names.join("|")}|all|everyone)\\b)`, "gi"));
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

function GroupComposer({ chat, members }: { chat: ChatDTO; members: BotDTO[] }) {
  const [text, setText] = useState("");
  const [caret, setCaret] = useState(0);
  const [pick, setPick] = useState(0);
  const [sending, setSending] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: focus when switching chats
  useEffect(() => {
    area.current?.focus();
  }, [chat.id]);

  // "@fr" just before the caret: offer members whose names start with "fr".
  const fragment = /(^|\s)@([^\s@]*)$/.exec(text.slice(0, caret))?.[2];
  const suggestions =
    fragment === undefined ? [] : members.filter((b) => b.name.toLowerCase().startsWith(fragment.toLowerCase())).slice(0, 6);

  function complete(bot: BotDTO) {
    const before = text.slice(0, caret).replace(/@([^\s@]*)$/, `@${bot.name} `);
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
        <ul className="mention-list" aria-label="Mention a bot">
          {suggestions.map((b, i) => (
            <li key={b.id}>
              <button
                type="button"
                className={i === pick ? "on" : undefined}
                aria-pressed={i === pick}
                onMouseDown={(e) => {
                  e.preventDefault();
                  complete(b);
                }}
              >
                <BotMark name={b.name} color={b.color} size={16} /> {b.name}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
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
      <button type="submit" className="primary" disabled={!text.trim() || sending}>
        Send
      </button>
    </form>
  );
}

function GroupSettings({ chat, members, onClose }: { chat: ChatDTO; members: BotDTO[]; onClose: () => void }) {
  const bots = useStore((s) => s.bots);
  const [title, setTitle] = useState(chat.title);
  const [adding, setAdding] = useState("");
  const others = bots.filter((b) => !chat.memberIds.includes(b.id));
  const act = (p: Promise<unknown>) => p.catch((err) => toast(errorText(err)));

  return (
    <aside className="settings" aria-label="Group chat settings">
      <div className="settings-close">
        <button type="button" onClick={onClose}>
          Close settings
        </button>
      </div>
      <section>
        <h2>Group chat</h2>
        <Field label="Name">
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => title.trim() && title !== chat.title && act(api.patch(`/api/chats/${chat.id}`, { title }))}
          />
        </Field>
        <Field label="Lead" hint="Gets the messages that mention no bot.">
          <select value={chat.leadBotId ?? ""} onChange={(e) => act(api.patch(`/api/chats/${chat.id}`, { leadBotId: e.target.value }))}>
            {members.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </Field>
      </section>
      <section>
        <h2>Members</h2>
        <ul className="memory-list">
          {members.map((b) => (
            <li key={b.id}>
              <span className="member-row">
                <BotMark name={b.name} color={b.color} size={16} /> {b.name}
              </span>
              <button
                type="button"
                className="icon"
                aria-label={`Remove ${b.name}`}
                disabled={members.length <= 2}
                onClick={() => act(api.del(`/api/chats/${chat.id}/members/${b.id}`))}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
        {others.length && members.length < 6 ? (
          <div className="inline-form">
            <select value={adding} onChange={(e) => setAdding(e.target.value)} aria-label="Bot to add">
              <option value="">Add a bot…</option>
              {others.map((b) => (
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
        <p className="field-hint">A group chat has 2 to 6 bots. A new member sees only what is said after it joins.</p>
      </section>
      <section>
        <h2>Delete</h2>
        <button
          type="button"
          className="danger-outline small"
          onClick={async () => {
            if (!confirm(`Delete the group chat “${chat.title}”? The bots keep their memories.`)) return;
            await act(api.del(`/api/chats/${chat.id}`));
            location.hash = "#/";
          }}
        >
          Delete group chat
        </button>
      </section>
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

  const toggle = (id: string) => setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : c.length < 6 ? [...c, id] : c));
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
          <legend className="field-label">Bots (2 to 6)</legend>
          {bots.length < 2 ? <p className="field-hint">Create at least two bots first.</p> : null}
          {bots.map((b) => {
            const c = computers.find((x) => x.id === b.computerId);
            return (
              <label key={b.id} className={chosen.includes(b.id) ? "pick on" : "pick"}>
                <input type="checkbox" checked={chosen.includes(b.id)} onChange={() => toggle(b.id)} />
                <BotMark name={b.name} color={b.color} size={18} />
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
