import { type KeyboardEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ApprovalDTO, BotDTO, InboxDTO, MessageDTO } from "../../shared/api.ts";
import { api, errorText } from "../api.ts";
import { Markdown } from "../markdown.tsx";
import { loadMessages, loadOlder, type Streaming, toast, useStore } from "../store.ts";
import { BotMark, Led } from "../ui.tsx";
import { BotSettings } from "./BotSettings.tsx";

const CONTEXT_PREFIX = "<openbot-context>";
const MIDRUN_PREFIX = "[The user sent this while you were working]\n";

export function Chat({ botId }: { botId: string }) {
  const bot = useStore((s) => s.bots.find((b) => b.id === botId));
  const computers = useStore((s) => s.computers);
  const messages = useStore((s) => s.messages[botId]);
  const hasMore = useStore((s) => s.hasMore[botId]);
  const inbox = useStore((s) => s.inbox[botId]);
  const streaming = useStore((s) => s.streaming[botId]);
  const allApprovals = useStore((s) => s.approvals);
  // On narrow screens the panel covers the chat, so it starts closed there.
  const [showSettings, setShowSettings] = useState(
    () => window.matchMedia("(min-width: 961px)").matches && localStorage.getItem("openbot.settings") !== "closed",
  );

  useEffect(() => {
    loadMessages(botId).catch((err) => toast(errorText(err)));
  }, [botId]);

  const approvals = useMemo(() => allApprovals.filter((a) => a.botId === botId), [allApprovals, botId]);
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
                  <span className="muted">Not bound to a computer. It can chat but not run commands.</span>
                </>
              )}
            </p>
          </div>
          <div className="chat-actions">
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

        <Transcript bot={bot} messages={messages} hasMore={!!hasMore} inbox={inbox ?? []} streaming={streaming} approvals={approvals} />
        <Composer bot={bot} />
      </section>
      {showSettings ? <BotSettings bot={bot} onClose={toggleSettings} /> : null}
    </div>
  );
}

// ---------- transcript ----------

function Transcript(props: {
  bot: BotDTO;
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

  const running = bot.state !== "idle";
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
        <button type="button" className="link older" onClick={() => loadOlder(bot.id).catch((err) => toast(errorText(err)))}>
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
    <div className={auto ? "turn user automated" : "turn user"}>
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

function toolTitle(name: string, input: any): string {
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
    default:
      return name;
  }
}

function ToolCard({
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
  const status = approval ? "approval" : result ? (result.is_error ? "failed" : "done") : "running";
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
          <span className={isCommand ? "tool-title mono" : "tool-title"}>{toolTitle(block.name, block.input)}</span>
          <span className="tool-status">
            {status === "running" ? "Running" : status === "approval" ? "Needs approval" : status === "failed" ? "Failed" : "Done"}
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
    </div>
  );
}

function ApprovalBar({ approval }: { approval: ApprovalDTO }) {
  const [busy, setBusy] = useState(false);
  const decide = async (decision: "allow" | "always" | "deny") => {
    setBusy(true);
    try {
      await api.patch(`/api/approvals/${approval.id}`, { decision });
    } catch (err) {
      toast(errorText(err));
      setBusy(false);
    }
  };
  const group = approval.tool === "shell" || approval.tool === "screenshot" ? "commands and screenshots" : "file changes";
  return (
    <div className="approval-bar">
      <span className="approval-text">Allow this?</span>
      <button type="button" className="primary small" disabled={busy} onClick={() => decide("allow")}>
        Allow once
      </button>
      <button type="button" className="small" disabled={busy} onClick={() => decide("always")}>
        Always allow {group}
      </button>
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
