import { type KeyboardEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ApprovalDTO, BotDTO, Decision, InboxDTO, MessageDTO, ThreadDTO, VaultRequestDTO } from "../../shared/api.ts";
import { api, errorText } from "../api.ts";
import { Markdown } from "../markdown.tsx";
import { loadOlder, loadThread, loadThreads, MAIN, type Streaming, tkey, toast, useStore } from "../store.ts";
import { BotMark, Field, Led } from "../ui.tsx";
import { BotSettings } from "./BotSettings.tsx";
import { LiveView, viewSources } from "./LiveView.tsx";

const CONTEXT_PREFIX = "<openbot-context>";
const MIDRUN_PREFIX = "[The user sent this while you were working]\n";

export const threadHref = (botId: string, threadId: string) =>
  threadId === MAIN ? `#/bots/${botId}` : `#/bots/${botId}/threads/${encodeURIComponent(threadId)}`;

export function Chat({ botId, threadId = MAIN }: { botId: string; threadId?: string }) {
  const k = tkey(botId, threadId);
  const bot = useStore((s) => s.bots.find((b) => b.id === botId));
  const computers = useStore((s) => s.computers);
  const messages = useStore((s) => s.messages[k]);
  const hasMore = useStore((s) => s.hasMore[k]);
  const allInbox = useStore((s) => s.inbox[botId]);
  const streaming = useStore((s) => s.streaming[k]);
  const allApprovals = useStore((s) => s.approvals);
  const threads = useStore((s) => s.threads[botId]);
  const [watching, setWatching] = useState(false);
  // On narrow screens the panel covers the chat, so it starts closed there.
  const [showSettings, setShowSettings] = useState(
    () => window.matchMedia("(min-width: 961px)").matches && localStorage.getItem("openbot.settings") !== "closed",
  );

  useEffect(() => {
    loadThread(botId, threadId).catch((err) => toast(errorText(err)));
    loadThreads(botId).catch(() => {});
  }, [botId, threadId]);

  const approvals = useMemo(
    () => allApprovals.filter((a) => a.botId === botId && a.threadId === threadId),
    [allApprovals, botId, threadId],
  );
  const inbox = useMemo(() => (allInbox ?? []).filter((i) => i.threadId === threadId), [allInbox, threadId]);
  if (!bot) return <div className="empty-main">This bot does not exist anymore.</div>;
  const computer = computers.find((c) => c.id === bot.computerId) ?? null;

  const toggleSettings = () => {
    localStorage.setItem("openbot.settings", showSettings ? "closed" : "open");
    setShowSettings(!showSettings);
  };

  return (
    <div className={showSettings ? "chat with-settings" : "chat"}>
      <section className="chat-main" aria-label={`Chat with ${bot.name}`}>
        <header className="chat-head">
          <BotMark name={bot.name} color={bot.color} size={28} />
          <div className="chat-title">
            <h1>{bot.name}</h1>
            <p className="binding">
              {computer ? (
                <>
                  <Led on={computer.online} />
                  Works on <strong>{computer.name}</strong>
                  {computer.online ? null : <span className="muted"> (offline)</span>}
                </>
              ) : (
                <>
                  <span className="led none" aria-hidden="true" />
                  <span className="muted">No computer: it can chat but not run commands.</span>{" "}
                  {showSettings ? null : (
                    <button type="button" className="link" onClick={toggleSettings}>
                      Choose one
                    </button>
                  )}
                </>
              )}
            </p>
          </div>
          <div className="chat-actions">
            {viewSources(computer).length ? (
              <button type="button" className="ghost" onClick={() => setWatching(true)} title={`See ${bot.name}'s browser or desktop live`}>
                Watch
              </button>
            ) : null}
            {bot.state !== "idle" ? (
              <button
                type="button"
                className="danger-outline"
                onClick={() => api.del(`/api/bots/${bot.id}/run`).catch((err) => toast(errorText(err)))}
              >
                Stop
              </button>
            ) : null}
            <button type="button" className={showSettings ? "ghost pressed" : "ghost"} aria-pressed={showSettings} onClick={toggleSettings}>
              Settings
            </button>
          </div>
        </header>

        {watching ? <LiveView bot={bot} sources={viewSources(computer)} onClose={() => setWatching(false)} /> : null}
        {threads && threads.length > 1 ? <ThreadTabs bot={bot} threads={threads} current={threadId} /> : null}
        <Transcript
          bot={bot}
          threadId={threadId}
          messages={messages}
          hasMore={!!hasMore}
          inbox={inbox}
          streaming={streaming}
          approvals={approvals}
        />
        <OfflineNote />
        {threadId === MAIN ? (
          <Composer bot={bot} />
        ) : (
          <ThreadNote threadId={threadId} title={threads?.find((t) => t.id === threadId)?.title} />
        )}
      </section>
      {showSettings ? <BotSettings bot={bot} onClose={toggleSettings} /> : null}
    </div>
  );
}

/** Like Grok Bot: without a connection, the chat shows what this device saved. */
export function OfflineNote() {
  const offline = useStore((s) => s.offline);
  return offline ? (
    <p className="offline-note" role="status">
      You're offline. Showing saved messages.
    </p>
  ) : null;
}

// ---------- threads ----------

function ThreadTabs({ bot, threads, current }: { bot: BotDTO; threads: ThreadDTO[]; current: string }) {
  return (
    <nav className="thread-tabs" aria-label={`${bot.name}'s conversations`}>
      {threads.map((t) => (
        <a
          key={t.id}
          href={threadHref(bot.id, t.id)}
          className={t.id === current ? "active" : undefined}
          aria-current={t.id === current ? "page" : undefined}
        >
          {t.title}
          {bot.activeThread === t.id ? (
            <span className="working" title="Working here" />
          ) : t.queued ? (
            <span className="badge">{t.queued}</span>
          ) : null}
        </a>
      ))}
    </nav>
  );
}

/** Below a group or call thread: these are not typed into here. */
function ThreadNote({ threadId, title }: { threadId: string; title?: string }) {
  if (threadId.startsWith("chat:")) {
    return (
      <p className="thread-note">
        This is the bot's side of a group chat, with its tool calls. <a href={`#/chats/${threadId.slice(5)}`}>Write in the group chat</a>.
      </p>
    );
  }
  return <p className="thread-note">{title ?? "Requests from another bot"}. The bot answers them here, and you can read along.</p>;
}

// ---------- transcript ----------

function Transcript(props: {
  bot: BotDTO;
  threadId: string;
  messages: MessageDTO[] | undefined;
  hasMore: boolean;
  inbox: InboxDTO[];
  streaming: Streaming | undefined;
  approvals: ApprovalDTO[];
}) {
  const { bot, messages, inbox, streaming, approvals } = props;
  const toolOutput = useStore((s) => s.toolOutput);
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);

  const results = useMemo(() => {
    const map = new Map<string, any>();
    for (const m of messages ?? []) {
      if (m.role !== "user") continue;
      for (const b of m.content) if (b.type === "tool_result") map.set(b.tool_use_id, b);
    }
    return map;
  }, [messages]);

  const approvalFor = useMemo(() => new Map(approvals.map((a) => [a.toolUseId, a])), [approvals]);

  // Stay at the bottom while new output arrives, unless the reader scrolled up.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-run when content changes
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [messages, streaming, inbox, toolOutput, approvals]);

  if (!messages) return <div className="transcript loading">Loading…</div>;

  const running = bot.state !== "idle" && bot.activeThread === props.threadId;
  const empty = messages.length === 0 && inbox.length === 0 && !running;

  return (
    <div
      className="transcript"
      ref={scroller}
      onScroll={(e) => {
        const el = e.currentTarget;
        pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      }}
      aria-live="polite"
    >
      {props.hasMore ? (
        <button
          type="button"
          className="link older"
          onClick={() => loadOlder(bot.id, props.threadId).catch((err) => toast(errorText(err)))}
        >
          Show earlier messages
        </button>
      ) : null}
      {empty ? (
        <div className="transcript-empty">
          <p>Tell {bot.name} what to do. It keeps this one conversation and remembers what you ask it to.</p>
          <p className="muted">Try: “Check the disk space on this computer and tell me what takes the most room.”</p>
        </div>
      ) : null}

      {messages.map((m) => (
        <Message key={m.id} message={m} results={results} toolOutput={toolOutput} approvalFor={approvalFor} />
      ))}

      {running ? <Live streaming={streaming} waiting={bot.state === "waiting_approval"} /> : null}

      {inbox.map((item) => (
        <div key={item.id} className="turn user queued">
          <div className="bubble">
            <p className="queued-label">
              {running ? "Sent while working; the bot reads it after the current step" : "Queued"}
              <button
                type="button"
                className="link"
                onClick={() => api.del(`/api/bots/${bot.id}/inbox/${item.id}`).catch((err) => toast(errorText(err)))}
              >
                Remove
              </button>
            </p>
            <p className="plain">{item.text}</p>
          </div>
        </div>
      ))}
    </div>
  );
}

function Message({
  message,
  results,
  toolOutput,
  approvalFor,
}: {
  message: MessageDTO;
  results: Map<string, any>;
  toolOutput: Record<string, string>;
  approvalFor: Map<string, ApprovalDTO>;
}) {
  if (message.role === "notice") {
    const text = message.content.map((b: any) => b.text).join("\n");
    return <div className={text.startsWith("Error:") ? "notice error" : "notice"}>{text}</div>;
  }

  if (message.role === "user") {
    const texts = message.content.filter((b: any) => b.type === "text" && !String(b.text).startsWith(CONTEXT_PREFIX));
    if (texts.length === 0) return null; // tool results show inside their tool cards
    return (
      <>
        {texts.map((b: any, i: number) => (
          <UserText key={`${message.id}-${i}`} text={b.text} />
        ))}
      </>
    );
  }

  return (
    <div className="turn assistant">
      {message.content.map((b: any, i: number) => {
        const key = `${message.id}-${i}`;
        switch (b.type) {
          case "text":
            return b.text?.trim() ? <Markdown key={key} text={b.text} /> : null;
          case "thinking":
            return b.thinking?.trim() ? (
              <details key={key} className="thinking">
                <summary>Reasoning</summary>
                <Markdown text={b.thinking} />
              </details>
            ) : null;
          case "openai_reasoning":
            return b.summary?.trim() ? (
              <details key={key} className="thinking">
                <summary>Reasoning</summary>
                <Markdown text={b.summary} />
              </details>
            ) : null;
          case "tool_use":
            return <ToolCard key={key} block={b} result={results.get(b.id)} live={toolOutput[b.id]} approval={approvalFor.get(b.id)} />;
          case "server_tool_use":
            return (
              <p key={key} className="server-tool">
                {b.name === "web_search"
                  ? `Searched the web for “${b.input?.query ?? ""}”`
                  : b.name === "web_fetch"
                    ? `Read ${b.input?.url ?? "a web page"}`
                    : b.name}
              </p>
            );
          case "compaction":
            return (
              <div key={key} className="divider">
                Earlier messages were summarized to keep the conversation within the model's memory.
              </div>
            );
          default:
            return null;
        }
      })}
      {message.meta?.note ? <p className="notice">{String(message.meta.note)}</p> : null}
    </div>
  );
}

function UserText({ text }: { text: string }) {
  let label: string | null = null;
  let body = text;
  let payload: string | null = null;
  if (body.startsWith(MIDRUN_PREFIX)) {
    label = "Sent while the bot was working";
    body = body.slice(MIDRUN_PREFIX.length);
  }
  const group = /^\[Group chat "([^"]*)"\]\n/.exec(body) ?? /^\[(Request from [^\]]+)\]\n/.exec(body);
  if (group) {
    label = group[0].startsWith("[Group") ? `Group chat “${group[1]}”` : group[1];
    body = body.slice(group[0].length);
  }
  const auto = /^\[(Routine|Webhook) "([^"]*)" \([^)]*\)\]\n/.exec(body);
  if (auto) {
    label = `${auto[1]} “${auto[2]}”`;
    body = body.slice(auto[0].length);
    const p = /\n\nThe webhook request body follows[^\n]*\n<webhook-payload>\n([\s\S]*)\n<\/webhook-payload>$/.exec(body);
    if (p) {
      payload = p[1];
      body = body.slice(0, p.index);
    }
  }
  return (
    <div className={auto || group ? "turn user automated" : "turn user"}>
      <div className="bubble">
        {label ? <p className="bubble-label">{label}</p> : null}
        <p className="plain">{body}</p>
        {payload !== null ? (
          <details>
            <summary>Request body</summary>
            <pre>{payload}</pre>
          </details>
        ) : null}
      </div>
    </div>
  );
}

function Live({ streaming, waiting }: { streaming: Streaming | undefined; waiting: boolean }) {
  const text = streaming?.text ?? "";
  const thinking = streaming?.thinking ?? "";
  return (
    <div className="turn assistant live">
      {thinking ? (
        <details className="thinking" open={!text}>
          <summary>Reasoning</summary>
          <Markdown text={thinking} />
        </details>
      ) : null}
      {text ? <Markdown text={text} /> : null}
      <p className="status-line">
        <span className="working" aria-hidden="true" />
        {waiting ? "Waiting for your approval" : "Working"}
      </p>
    </div>
  );
}

// ---------- tool cards ----------

function browserTitle(action: string, input: any): string {
  const target = input?.target?.type === "ref" ? input.target.ref : input?.target ? `(${input.target.x}, ${input.target.y})` : "";
  const detail =
    input?.url ?? input?.text ?? input?.query ?? (input?.value !== undefined ? `${target} = ${JSON.stringify(input.value)}` : target) ?? "";
  return `Browser: ${action.replace(/_/g, " ")}${detail ? ` ${detail}` : ""}`;
}

function desktopTitle(action: string, input: any): string {
  const at = (c: unknown) => (Array.isArray(c) ? `(${c.join(", ")})` : "");
  const detail =
    action === "left_click_drag"
      ? `${at(input?.start_coordinate)} to ${at(input?.coordinate)}`
      : action === "type" || action === "key" || action === "hold_key"
        ? JSON.stringify(String(input?.text ?? ""))
        : action === "scroll"
          ? `${input?.scroll_direction ?? "down"} ${at(input?.coordinate)}`.trim()
          : at(input?.coordinate);
  return `Desktop: ${action.replace(/_/g, " ")}${detail ? ` ${detail}` : ""}`;
}

export function toolTitle(name: string, input: any, toolset?: string): string {
  if (toolset === "browser") return browserTitle(name, input);
  if (toolset === "computer") return desktopTitle(name, input);
  if (name === "browser") return browserTitle(String(input?.action ?? ""), input);
  if (name === "computer") return desktopTitle(String(input?.action ?? ""), input);
  switch (name) {
    case "shell":
      return `$ ${input?.command ?? ""}`;
    case "read_file":
      return `Read ${input?.path ?? ""}`;
    case "write_file":
      return `Write ${input?.path ?? ""}`;
    case "edit_file":
      return `Edit ${input?.path ?? ""}`;
    case "list_files":
      return `List ${input?.path ?? "working folder"}`;
    case "screenshot":
      return "Take a screenshot";
    case "memory_save":
      return `Remember: ${input?.text ?? ""}`;
    case "memory_forget":
      return `Forget memory ${input?.id ?? ""}`;
    case "routine_create":
      return `Create routine “${input?.name ?? ""}” (${input?.cron ?? ""}${input?.timezone ? `, ${input.timezone}` : ""})`;
    case "routine_list":
      return "List routines";
    case "routine_delete":
      return `Delete routine ${input?.id ?? ""}`;
    case "list_bots":
      return "List the other bots";
    case "code_agent":
      return `${input?.agent ?? "Coding agent"}: ${input?.prompt ?? ""}`;
    case "ask_bot":
      return `Ask ${input?.bot ?? "a bot"}: ${input?.message ?? ""}`;
    case "vault_list":
      return "List vault items";
    case "vault_request":
      return `Ask for “${input?.name ?? ""}” in the vault`;
    default:
      return name;
  }
}

export function ToolCard({
  block,
  result,
  live,
  approval,
}: {
  block: any;
  result: any;
  live: string | undefined;
  approval: ApprovalDTO | undefined;
}) {
  const vaultRequest = useStore((s) => s.vaultRequests.find((r) => r.toolUseId === block.id));
  const status = approval || vaultRequest ? "approval" : result ? (result.is_error ? "failed" : "done") : "running";
  const content: any[] = result
    ? typeof result.content === "string"
      ? [{ type: "text", text: result.content }]
      : (result.content ?? [])
    : [];
  const output = result
    ? content
        .filter((c) => c.type === "text")
        .map((c) => c.text)
        .join("\n")
    : (live ?? "");
  const images = content.filter((c) => c.type === "image");
  const isCommand = block.name === "shell";
  const preview = block.name === "write_file" ? String(block.input?.content ?? "") : null;

  return (
    <div className={`tool ${status}`}>
      <details open={status !== "done"}>
        <summary>
          <span className={isCommand ? "tool-title mono" : "tool-title"}>{toolTitle(block.name, block.input, block.toolset_name)}</span>
          <span className="tool-status">
            {status === "running"
              ? "Running"
              : status === "approval"
                ? vaultRequest
                  ? "Needs your input"
                  : "Needs approval"
                : status === "failed"
                  ? "Failed"
                  : "Done"}
          </span>
        </summary>
        {block.name === "edit_file" && status === "approval" ? (
          <pre className="diff">
            <span className="del">{String(block.input?.old_text ?? "")}</span>
            {"\n"}
            <span className="add">{String(block.input?.new_text ?? "")}</span>
          </pre>
        ) : null}
        {preview !== null && status === "approval" ? <pre className="output">{preview.slice(0, 4000)}</pre> : null}
        {output ? <pre className="output">{output}</pre> : null}
        {images.map((img, i) => (
          <img key={i} className="tool-image" alt="Tool output" src={`data:${img.source?.media_type};base64,${img.source?.data}`} />
        ))}
      </details>
      {approval ? <ApprovalBar approval={approval} /> : null}
      {vaultRequest ? <VaultRequestCard request={vaultRequest} /> : null}
    </div>
  );
}

/** A bot asks for a missing secret: typed here, saved straight to the vault, never shown in the chat. */
export function VaultRequestCard({ request: r }: { request: VaultRequestDTO }) {
  const [value, setValue] = useState("");
  const [username, setUsername] = useState(r.username ?? "");
  const [busy, setBusy] = useState(false);
  const answer = async (status: "fulfilled" | "declined") => {
    setBusy(true);
    try {
      await api.patch(
        `/api/vault-requests/${r.id}`,
        status === "fulfilled" ? { status, value, ...(r.kind === "login" ? { username } : {}) } : { status },
      );
    } catch (err) {
      toast(errorText(err));
      setBusy(false);
    }
  };
  const label = r.kind === "login" ? "Password" : r.kind === "note" ? "Note" : "Value";
  return (
    <form
      className="vault-request"
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault();
        if (value) void answer("fulfilled");
      }}
    >
      <p className="vault-request-reason">
        Save <strong className="mono">{r.name}</strong> ({r.kind}
        {r.url ? ` for ${r.url}` : ""}) to your vault: {r.reason}
      </p>
      {r.kind === "login" ? (
        <Field label="Username">
          <input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" />
        </Field>
      ) : null}
      <Field label={label} hint="It goes straight to the vault, shared with this bot. The bot never sees it.">
        {r.kind === "note" ? (
          <textarea rows={3} value={value} onChange={(e) => setValue(e.target.value)} spellCheck={false} />
        ) : (
          <input type="password" value={value} onChange={(e) => setValue(e.target.value)} autoComplete="new-password" />
        )}
      </Field>
      <div className="row-buttons">
        <button type="submit" className="primary small" disabled={busy || !value}>
          Save to the vault
        </button>
        <button type="button" className="danger-outline small" disabled={busy} onClick={() => answer("declined")}>
          Decline
        </button>
      </div>
    </form>
  );
}

const GROUP_LABEL: Record<ApprovalDTO["group"], string> = {
  shell: "commands and screenshots",
  write: "file changes",
  browser: "browser actions",
  desktop: "desktop control",
  vault: "vault use",
  others: "directions from others in this chat",
};

export function ApprovalBar({ approval }: { approval: ApprovalDTO }) {
  const [busy, setBusy] = useState(false);
  const decide = async (decision: Decision) => {
    setBusy(true);
    try {
      await api.patch(`/api/approvals/${approval.id}`, { decision });
    } catch (err) {
      toast(errorText(err));
      setBusy(false);
    }
  };
  return (
    <div className="approval-bar">
      <span className="approval-text">
        {approval.title ? `Allow: ${approval.title}?` : approval.site ? `Allow on ${approval.site}?` : "Allow this?"}
      </span>
      {approval.group === "desktop" ? (
        // Desktop control takes many small steps; asking for each one would be useless.
        <button
          type="button"
          className="primary small"
          disabled={busy}
          onClick={() => decide("run")}
          title="Until the bot finishes this task"
        >
          Allow for this task
        </button>
      ) : null}
      <button
        type="button"
        className={approval.group === "desktop" ? "small" : "primary small"}
        disabled={busy}
        onClick={() => decide("allow")}
      >
        Allow once
      </button>
      {approval.group === "browser" && approval.site ? (
        <button type="button" className="small" disabled={busy} onClick={() => decide("site")}>
          Always on {approval.site}
        </button>
      ) : null}
      {approval.group === "desktop" ? null : (
        <button type="button" className="small" disabled={busy} onClick={() => decide("run")} title="Until the bot finishes this task">
          For this task
        </button>
      )}
      {approval.group === "vault" ? null : (
        <button type="button" className="small" disabled={busy} onClick={() => decide("always")}>
          Always allow {GROUP_LABEL[approval.group]}
        </button>
      )}
      <button type="button" className="danger-outline small" disabled={busy} onClick={() => decide("deny")}>
        Deny
      </button>
    </div>
  );
}

// ---------- composer ----------

function Composer({ bot }: { bot: BotDTO }) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: focus when switching bots
  useEffect(() => {
    area.current?.focus();
  }, [bot.id]);

  async function send() {
    const value = text.trim();
    if (!value || sending) return;
    setSending(true);
    try {
      await api.post(`/api/bots/${bot.id}/inbox`, { text: value, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone });
      setText("");
    } catch (err) {
      toast(errorText(err));
    } finally {
      setSending(false);
      area.current?.focus();
    }
  }

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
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
      <textarea
        ref={area}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKey}
        rows={Math.min(8, Math.max(1, text.split("\n").length))}
        placeholder={`Message ${bot.name}`}
        aria-label={`Message ${bot.name}`}
      />
      <button type="submit" className="primary" disabled={!text.trim() || sending}>
        Send
      </button>
    </form>
  );
}
