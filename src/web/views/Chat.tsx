import { type CSSProperties, Fragment, type KeyboardEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api, errorText } from "../../client/api.ts";
import type { Mood } from "../../client/moods.ts";
import { unreadOf } from "../../client/moods.ts";
import {
  answerCard,
  chatOnScreen,
  chatOpened,
  editSend,
  fileOf,
  loadEarlier,
  loadThread,
  loadThreads,
  MAIN,
  markRead,
  type Outgoing,
  pictureOf,
  removeSend,
  retrySend,
  type Streaming,
  sendMessage,
  setState,
  stopBot,
  tkey,
  toast,
  unmarkOpened,
  useMood,
  useStore,
  wasOnItsWay,
} from "../../client/store.ts";
import { bubbleColors, type Item, itemsOf, type Step, shows } from "../../client/transcript.ts";
import type { ApprovalDTO, BotDTO, ComputerDTO, Decision, InboxDTO, MessageDTO, ThreadDTO, VaultRequestDTO } from "../../shared/api.ts";
import type { BrowserNote, BrowserStep } from "../../shared/browser-steps.ts";
import { actionsOf, asked, browserWords, failedWords } from "../../shared/browser-words.ts";
import { saysComputerOff } from "../../shared/computer-off.ts";
import type { DesktopNote } from "../../shared/desktop.ts";
import { MAX_FILE_BYTES, textBytes } from "../../shared/message-files.ts";
import { agentUsable, type Part } from "../../shared/protocol.ts";
import { ALONE } from "../alone.ts";
import { canWatch, firstPart } from "../computer-parts.ts";
import { type DesktopIndex, desktopIndexOf, desktopWords, isDesktopName, type WordsMode } from "../desktop-words.ts";
import { Icon, Turning } from "../icons.tsx";
import { Markdown } from "../markdown.tsx";
import { PHONE_WIDTH, usePhone } from "../phone.ts";
import { accentStyle, BotMark, Field, localId, Menu, Working } from "../ui.tsx";
import { BotPanel } from "./BotPanel.tsx";
import { describeCron, patchBot } from "./BotSettings.tsx";
import { ChatPictureView } from "./ChatPicture.tsx";
import type { Watch } from "./ComputerCard.tsx";
import { FileCardText, FileView, type OpenFile } from "./FileView.tsx";
import { LiveView } from "./LiveView.tsx";
import { type Pictures, PictureView } from "./PictureView.tsx";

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
  const runs = useStore((s) => s.agentRuns[bot?.computerId ?? ""]);
  /** The live view is open; `take`: opened from a hand-over, with the mouse and keyboard yours. */
  const [watching, setWatching] = useState<{ part: Part; tab?: string; agent?: string; take?: ApprovalDTO } | null>(null);
  /** The pictures being looked at. Kept here, because a step's row goes away when the steps fold. */
  const [pictures, setPictures] = useState<Pictures | null>(null);
  /** The file being looked at. */
  const [file, setFile] = useState<OpenFile | null>(null);
  // Like Grok Bot, the bot's details open from its name; wide windows remember the choice.
  const [panel, setPanel] = useState(
    () => window.matchMedia("(min-width: 1100px)").matches && localStorage.getItem("openbot.panel") === "open",
  );

  useEffect(() => {
    loadThread(botId, threadId).catch((err) => toast(errorText(err)));
    loadThreads(botId).catch(() => {});
  }, [botId, threadId]);

  // Replies in your chat are read while it is open and the window is in view.
  const lastAt = messages?.[messages.length - 1]?.createdAt ?? 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: mark read again when a new message arrives
  useEffect(() => {
    if (threadId !== MAIN) return;
    chatOpened(botId);
    markRead(botId);
    const seen = () => markRead(botId);
    document.addEventListener("visibilitychange", seen);
    return () => {
      chatOpened(null);
      document.removeEventListener("visibilitychange", seen);
    };
  }, [botId, threadId, lastAt]);
  // Opening a chat takes away a mark you set by hand ("Mark as unread"). Marking the chat you
  // are in changes nothing here: its dot stays until you come back to it.
  const known = !!bot;
  useEffect(() => {
    if (threadId === MAIN && known) unmarkOpened(botId);
  }, [botId, threadId, known]);
  const mood = useMood(bot);
  // A phone shows the chat alone: back (with how many other chats wait unread), the bot, and ⋯ float over it.
  // A bot's own window (the desktop app's) has no way to the list, however narrow.
  const phone = usePhone() && !ALONE;
  const unreadElsewhere = useStore((s) => s.bots.filter((b) => b.id !== botId && (b.markedUnread || unreadOf(b) !== null)).length);

  const approvals = useMemo(
    () => allApprovals.filter((a) => a.botId === botId && a.threadId === threadId),
    [allApprovals, botId, threadId],
  );
  const inbox = useMemo(() => (allInbox ?? []).filter((i) => i.threadId === threadId), [allInbox, threadId]);
  // What you sent to this bot and is not a message of the chat yet (your chat with it only).
  const allOutgoing = useStore((s) => s.outbox);
  const outgoing = useMemo(() => (threadId === MAIN ? allOutgoing.filter((o) => o.botId === botId) : []), [allOutgoing, botId, threadId]);
  if (!bot) return <div className="empty-main">This bot does not exist anymore.</div>;
  const computer = computers.find((c) => c.id === bot.computerId) ?? null;
  const watchable = canWatch(computer);
  const watch: Watch = (part, at = {}) => setWatching({ part, ...at });
  const thread = threads?.find((t) => t.id === threadId);

  const showPanel = (open: boolean) => {
    localStorage.setItem("openbot.panel", open ? "open" : "closed");
    setPanel(open);
  };

  return (
    <div className={panel ? "chat with-panel" : "chat"} style={accentStyle(bot.color)}>
      <section className="chat-main" aria-label={`Chat with ${bot.name}`}>
        {phone ? (
          // Like Grok Bot's phone app (the canvas's Phone page): back, the bot (its page) and ⋯ (the model) float over the chat.
          <header className="chat-head phone-head">
            <a
              href="#/"
              className="float-btn back"
              aria-label={unreadElsewhere ? `Back to your bots, ${unreadElsewhere} unread` : "Back to your bots"}
            >
              <Icon name="back" />
              {unreadElsewhere ? <span className="back-count">{unreadElsewhere}</span> : null}
            </a>
            <button
              type="button"
              className="bot-pill"
              aria-label={`${bot.name}'s page`}
              aria-expanded={panel}
              onClick={() => showPanel(true)}
            >
              <BotMark bot={bot} size={44} mood={mood} decorative />
              <span className="name-pill">{bot.name}</span>
            </button>
            <ModelPill bot={bot} round />
          </header>
        ) : (
          <header className="chat-head">
            <button
              type="button"
              className="nameplate"
              aria-expanded={panel}
              title={panel ? "Hide details" : "Show details"}
              onClick={() => showPanel(!panel)}
            >
              <BotMark bot={bot} size={26} mood={mood} decorative />
              <h1>{bot.name}</h1>
              {threadId !== MAIN && thread ? <span className="nameplate-thread">{thread.title}</span> : null}
            </button>
            {computer ? (
              <span className="chip computer-chip" title={`${bot.name} works on this computer`}>
                <span className="chip-text">{computer.name}</span>
              </span>
            ) : (
              <button type="button" className="chip computer-chip none" onClick={() => showPanel(true)}>
                No computer
              </button>
            )}
            <span className="head-spacer" />
            <ModelPill bot={bot} />
            {watchable && (bot.state === "running" || watching) ? (
              <button
                type="button"
                className="pill"
                onClick={() => watch(firstPart(computer, bot, runs ?? []))}
                title={`See ${bot.name} work, live`}
              >
                <Icon name="eye" size={15} /> Watch
              </button>
            ) : null}
            <button
              type="button"
              className={panel ? "icon-btn pressed" : "icon-btn"}
              aria-label="Details"
              aria-pressed={panel}
              title="Details"
              onClick={() => showPanel(!panel)}
            >
              <Icon name="sidebar-right" size={18} />
            </button>
          </header>
        )}

        {watching ? (
          <LiveView bot={bot} computer={computer} start={watching} take={watching.take} onClose={() => setWatching(null)} />
        ) : null}
        {pictures ? <PictureView pictures={pictures} onClose={() => setPictures(null)} /> : null}
        {file ? <FileView open={file} onClose={() => setFile(null)} /> : null}
        {threads && threads.length > 1 ? <ThreadTabs bot={bot} threads={threads} current={threadId} /> : null}
        <Transcript
          bot={bot}
          mood={mood}
          threadId={threadId}
          messages={messages}
          hasMore={!!hasMore}
          streaming={streaming}
          approvals={approvals}
          inbox={inbox}
          outgoing={outgoing}
          computer={computer}
          onChooseComputer={() => showPanel(true)}
          onTakeOver={watchable ? (take) => setWatching({ part: "browser", take }) : undefined}
          onPictures={setPictures}
          onFile={setFile}
        />
        {phone && watchable && (bot.state === "running" || watching) ? (
          // On a phone Watch floats above the composer while the bot works.
          <button type="button" className="pill watch-float" onClick={() => watch(firstPart(computer, bot, runs ?? []))}>
            <Icon name="eye" size={15} /> Watch
          </button>
        ) : null}
        <SavedNote shown={!!messages?.length} />
        {threadId === MAIN ? <Composer bot={bot} onPictures={setPictures} /> : <ThreadNote title={thread?.title} />}
      </section>
      {panel ? <BotPanel bot={bot} onClose={() => showPanel(false)} onWatch={watch} /> : null}
    </div>
  );
}

export const EFFORTS: [string, string][] = [
  ["low", "Low"],
  ["medium", "Medium"],
  ["high", "High"],
  ["xhigh", "Extra high"],
  ["max", "Max"],
];

/** A model's own name (Anthropic's without "Claude"), and a few words on what it is good for. */
export function modelWords(m: { id: string; name: string }): { name: string; note: string | null } {
  const name = m.name.replace(/^Claude /, "");
  const id = m.id.toLowerCase();
  const note = id.includes("opus")
    ? "Most capable"
    : id.includes("sonnet")
      ? "Fast and capable"
      : id.includes("haiku")
        ? "Fastest"
        : id.includes("fable")
          ? "Quick and light"
          : /deepseek-(v4-pro|reasoner)|text-only/.test(id)
            ? "No images"
            : null;
  return { name, note };
}

/**
 * The model picker in the header (the canvas's "The model in a chat's top row" board): the top row names who makes
 * the bot's model, the menu names the models, each with a few words, then the effort. With more than one provider,
 * each provider's models stand under its name.
 */
function ModelPill({ bot, round = false }: { bot: BotDTO /** A phone's round ⋯ button instead of the pill. */; round?: boolean }) {
  const config = useStore((s) => s.config);
  const [open, setOpen] = useState<"models" | "effort" | null>(null);
  const models = config?.models ?? [];
  const current = models.find((m) => m.id === bot.model);
  // A model the server no longer offers: its own name, so that its owner sees what the bot was on.
  const label = current ? current.provider : (bot.model.split("/").pop() ?? bot.model);
  const providers = [...new Set(models.map((m) => m.provider))];
  const effort = EFFORTS.find(([v]) => v === bot.effort)?.[1] ?? bot.effort;
  return (
    <span className="menu-anchor">
      {round ? (
        <button
          type="button"
          className="float-btn"
          aria-label={`The model: ${label}`}
          aria-haspopup="menu"
          aria-expanded={!!open}
          onClick={() => setOpen(open ? null : "models")}
        >
          <Icon name="more" />
        </button>
      ) : (
        <button type="button" className="pill" aria-haspopup="menu" aria-expanded={!!open} onClick={() => setOpen(open ? null : "models")}>
          <span className="pill-label">{label}</span>
          <Icon name="down" size={15} />
        </button>
      )}
      {open === "models" ? (
        <Menu onClose={() => setOpen(null)} align="right">
          <div className="model-menu">
            {models.map((m, i) => {
              const w = modelWords(m);
              const heading = providers.length > 1 && models[i - 1]?.provider !== m.provider;
              return (
                <Fragment key={m.id}>
                  {heading ? (
                    <div className="model-heading" role="presentation">
                      {m.provider}
                    </div>
                  ) : null}
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={m.id === bot.model}
                    className={m.id === bot.model ? "model-item on" : "model-item"}
                    onClick={() => {
                      patchBot(bot, { model: m.id });
                      setOpen(null);
                    }}
                  >
                    <span className="menu-label">
                      {w.name}
                      {w.note ? <small>{w.note}</small> : null}
                    </span>
                    {m.id === bot.model ? <Icon name="check" size={15} /> : null}
                  </button>
                </Fragment>
              );
            })}
            {bot.model.includes("claude") ? (
              <>
                <div className="menu-sep" />
                <button type="button" className="model-item" onClick={() => setOpen("effort")}>
                  <span className="menu-label">Effort</span>
                  <span className="menu-value">{effort}</span>
                  <Icon name="chevron" size={15} />
                </button>
              </>
            ) : null}
          </div>
        </Menu>
      ) : null}
      {open === "effort" ? (
        <Menu onClose={() => setOpen(null)} align="right">
          <div className="model-menu">
            <button type="button" className="model-item" onClick={() => setOpen("models")}>
              <Icon name="back" size={15} />
              <span className="menu-label">Effort</span>
            </button>
            <div className="menu-sep" />
            {EFFORTS.map(([value, name]) => (
              <button
                key={value}
                type="button"
                role="menuitemradio"
                aria-checked={bot.effort === value}
                className={bot.effort === value ? "model-item on" : "model-item"}
                onClick={() => {
                  patchBot(bot, { effort: value });
                  setOpen(null);
                }}
              >
                <span className="menu-label">{name}</span>
                {bot.effort === value ? <Icon name="check" size={15} /> : null}
              </button>
            ))}
          </div>
        </Menu>
      ) : null}
    </span>
  );
}

/** Under the bot's name in its details: what it does now, and where. */
export function BotStatus({ bot, computer }: { bot: BotDTO; computer: ComputerDTO | null }) {
  if (bot.state === "waiting_approval") return <span className="nameplate-status waiting">Waiting for you</span>;
  if (bot.state !== "idle") return <span className="nameplate-status working">Working{computer ? ` on ${computer.name}` : ""}</span>;
  if (!computer) return <span className="nameplate-status">No computer</span>;
  return (
    <span className={computer.online ? "nameplate-status online" : "nameplate-status"}>
      {computer.online ? `On ${computer.name}` : `${computer.name} is offline`}
    </span>
  );
}

/** How long the app may be without the server before a chat says anything. Most breaks are over by then. */
const QUIET_FOR = 5000;

/** A second without the earlier messages that were asked for: only then does the line say so. */
const EARLIER_AFTER = 1000;

/**
 * The top of a chat that has earlier messages: one grey line while they are on their way,
 * and its place kept meanwhile, so nothing moves when the words come or go.
 */
function EarlierLine({ getting }: { getting: boolean }) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!getting) return setLate(false);
    const timer = setTimeout(() => setLate(true), EARLIER_AFTER);
    return () => clearTimeout(timer);
  }, [getting]);
  return (
    <p className="earlier" aria-hidden={late ? undefined : true}>
      {late ? "Getting earlier messages…" : null}
    </p>
  );
}

/**
 * The one line a chat says when the app has been without the server for a while: about the
 * messages in front of you, which are saved ones and maybe not the newest (the canvas's "A
 * chat has no online or offline" board). Nothing for the first 5 seconds; it leaves by itself.
 */
export function SavedNote({ shown }: { shown: boolean }) {
  const live = useStore((s) => s.live);
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (live) return setLate(false);
    const t = setTimeout(() => setLate(true), QUIET_FOR);
    return () => clearTimeout(t);
  }, [live]);
  return late && !live && shown ? (
    <p className="saved-note" role="status">
      Showing saved messages. Newer ones will show by themselves.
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
          {bot.activeThread === t.id ? <Working label="Working here" /> : t.queued ? <span className="badge">{t.queued}</span> : null}
        </a>
      ))}
    </nav>
  );
}

/** Below a call or channel thread: these are not typed into here. */
function ThreadNote({ title }: { title?: string }) {
  return <p className="thread-note">{title ?? "Requests from another bot"}. The bot answers them here, and you can read along.</p>;
}

// ---------- transcript ----------

/** "Today 9:55 PM", "Yesterday 9:55 PM", "Mon 9:55 PM", "Nov 30, 9:55 PM". */
export function timeLabel(ms: number): string {
  const d = new Date(ms);
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(new Date()) - day(d)) / 86_400_000);
  if (days === 0) return `Today ${time}`;
  if (days === 1) return `Yesterday ${time}`;
  if (days < 7) return `${d.toLocaleDateString([], { weekday: "short" })} ${time}`;
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return `${d.toLocaleDateString([], { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) })}, ${time}`;
}

/** The day in a saved file's name: "2026-12-03". */
function fileDay(ms: number): string {
  const d = new Date(ms);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((x) => String(x).padStart(2, "0")).join("-");
}

const seconds = (ms: number) => {
  const s = Math.max(1, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.round(s / 60)} min` : `${Math.round(s / 3600)} h`;
};

function Transcript(props: {
  bot: BotDTO;
  mood: Mood;
  threadId: string;
  messages: MessageDTO[] | undefined;
  hasMore: boolean;
  streaming: Streaming | undefined;
  approvals: ApprovalDTO[];
  /** Your messages that wait for the bot on the server. */
  inbox: InboxDTO[];
  /** Your messages that are not in the chat as messages yet. */
  outgoing: Outgoing[];
  computer: ComputerDTO | null;
  onChooseComputer: () => void;
  /** Opens the bot's screen in your control (undefined: it cannot be seen now). */
  onTakeOver?: (approval: ApprovalDTO) => void;
  onPictures: (p: Pictures) => void;
  onFile: (f: OpenFile) => void;
}) {
  const { bot, messages, streaming, approvals } = props;
  const toolOutput = useStore((s) => s.toolOutput);
  const toolProgress = useStore((s) => s.toolProgress);
  const stopping = useStore((s) => bot.id in s.stopping);
  const vaultRequests = useStore((s) => s.vaultRequests);
  // Another of your computers that is on: where the bot could go on when its own is off.
  const elsewhere = useStore((s) => s.computers.find((c) => c.online && c.id !== props.computer?.id) ?? null);
  const getting = useStore((s) => tkey(bot.id, props.threadId) in s.earlier);
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  // The oldest message that was on screen, and how the list measured then: when earlier ones
  // come in above it, what is being read stays where it is.
  const oldest = useRef(0);
  const first = messages?.[0]?.id ?? 0;
  const before =
    scroller.current && oldest.current && first && first < oldest.current
      ? { height: scroller.current.scrollHeight, top: scroller.current.scrollTop }
      : null;

  const results = useMemo(() => {
    const map = new Map<string, any>();
    // A tool's result is a message of its own (pi's), answering the call it names.
    for (const m of messages ?? []) if (m.role === "toolResult" && m.toolCallId) map.set(m.toolCallId, m);
    return map;
  }, [messages]);
  const items = useMemo(() => itemsOf(messages ?? [], results), [messages, results]);
  // What desktop results said, for the names of apps and controls in the steps' words.
  const desktop = useMemo(() => desktopIndexOf(results.values()), [results]);
  const approvalFor = useMemo(() => new Map(approvals.map((a) => [a.toolUseId, a])), [approvals]);

  // Stay at the bottom while new output arrives, unless the reader scrolled up.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-run when content changes
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
    else if (el && before) el.scrollTop = before.top + (el.scrollHeight - before.height);
    oldest.current = first;
  }, [
    messages,
    streaming,
    toolOutput,
    toolProgress,
    approvals,
    props.inbox,
    props.outgoing,
    bot.state,
    props.computer?.online,
    elsewhere?.id,
  ]);

  // Earlier messages come by themselves (the canvas's "Earlier messages as you scroll" board):
  // asked for while less than a screen of messages is left above, also when nobody scrolls,
  // so a chat that does not fill the window fills itself.
  const wantEarlier = () => {
    const el = scroller.current;
    if (el && props.hasMore && el.scrollTop < el.clientHeight) loadEarlier(bot.id, props.threadId);
  };
  useEffect(() => chatOnScreen(bot.id, props.threadId), [bot.id, props.threadId]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked again when the list or what is left changes
  useEffect(wantEarlier, [messages, props.hasMore, getting]);

  // A chat this device never opened: the bot and one line, the same words connected or not.
  if (!messages)
    return (
      <div className="transcript loading">
        <BotMark bot={bot} size={56} decorative />
        <p className="getting">Getting {bot.name}'s messages…</p>
      </div>
    );

  // The live row shows while it works; while it waits for you, its steps fold and the card stands alone.
  const running = bot.state === "running" && bot.activeThread === props.threadId;
  // While it runs, the steps since your last message show under the live row.
  let liveSteps: Step[] = [];
  let shown = items;
  if (running && items.at(-1)?.kind === "steps") {
    liveSteps = (items.at(-1) as Extract<Item, { kind: "steps" }>).steps;
    shown = items.slice(0, -1);
  }
  const runStart =
    [...messages].reverse().find((m) => m.role === "user" && shows(m))?.createdAt ?? messages.at(-1)?.createdAt ?? Date.now();
  const empty = messages.length === 0 && !running && !props.inbox.length && !props.outgoing.length;
  const pending = (s: Step) => approvalFor.get(s.block.id) ?? vaultRequests.find((r) => r.toolUseId === s.block.id);
  const ctx: StepContext = {
    bot,
    threadId: props.threadId,
    results,
    desktop,
    toolOutput,
    progress: toolProgress,
    approvalFor,
    vaultRequests,
    computer: props.computer,
    takeOver: props.onTakeOver,
    showPictures: props.onPictures,
  };

  return (
    <div
      className="transcript"
      ref={scroller}
      onScroll={(e) => {
        const el = e.currentTarget;
        pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        wantEarlier();
      }}
      aria-live="polite"
    >
      <div className={empty ? "transcript-inner centered" : "transcript-inner"}>
        {props.hasMore ? <EarlierLine getting={getting} /> : null}
        {empty ? <EmptyChat bot={bot} computer={props.computer} /> : null}

        {shown.map((it) => {
          switch (it.kind) {
            case "time":
              return (
                <p key={it.key} className="time-sep">
                  {timeLabel(it.at)}
                </p>
              );
            case "user":
              if (it.files)
                return (
                  <div key={it.key} className={wasOnItsWay(it.sent) ? "user-files settled" : "user-files"}>
                    {it.files.map((f) => (
                      <button
                        key={f.url}
                        type="button"
                        className="file-card"
                        onClick={() =>
                          props.onFile({
                            file: fileOf(bot.id, props.threadId, f),
                            name: f.name,
                            caption: `You sent this, ${timeLabel(it.at)}`,
                          })
                        }
                      >
                        <FileCardText name={f.name} bytes={f.bytes} />
                      </button>
                    ))}
                  </div>
                );
              return it.pictures ? (
                <div key={it.key} className={wasOnItsWay(it.sent) ? "user-pictures settled" : "user-pictures"}>
                  {it.pictures.map((link, n, links) => (
                    <ChatPictureView
                      key={link.url}
                      kind="sent"
                      picture={pictureOf(bot.id, props.threadId, link)}
                      alt={`You sent this (${n + 1})`}
                      onOpen={() =>
                        props.onPictures({
                          pictures: links.map((l) => pictureOf(bot.id, props.threadId, l)),
                          first: n,
                          caption: `You sent this, ${timeLabel(it.at)}`,
                          file: `picture-${fileDay(it.at)}`,
                        })
                      }
                    />
                  ))}
                </div>
              ) : (
                <UserText key={it.key} text={it.text} color={bot.color} settled={wasOnItsWay(it.sent)} />
              );
            case "bot":
              return (
                <div key={it.key} className={`bubble bot${it.joinUp ? " join-up" : ""}${it.joinDown ? " join-down" : ""}`}>
                  <Markdown text={it.text} />
                </div>
              );
            case "steps": {
              const waiting = it.steps.filter((s) => pending(s));
              return (
                <div key={it.key} className="steps-group">
                  <StepsFold steps={it.steps} duration={it.end - it.start} ctx={ctx} />
                  {waiting.map((s) => (
                    <PendingCard key={s.key} step={s} ctx={ctx} />
                  ))}
                </div>
              );
            }
            case "marker":
              return <Marker key={it.key} item={it} />;
            case "notice":
              return (
                <p key={it.key} className={it.error ? "notice error" : "notice"}>
                  {it.error ? it.text.replace(/^Error: /, "Stopped: ") : it.text}
                </p>
              );
            case "divider":
              return (
                <div key={it.key} className="divider">
                  {it.text}
                </div>
              );
            case "routine":
              return <RoutineCard key={it.key} bot={bot} name={it.name} cron={it.cron} nextRunAt={it.nextRunAt} />;
            default:
              return null;
          }
        })}

        {running ? (
          <LiveRow
            bot={bot}
            mood={props.mood}
            steps={liveSteps}
            streaming={streaming}
            since={runStart}
            ctx={ctx}
            pending={pending}
            stopping={stopping}
          />
        ) : null}

        <Yours bot={bot} inbox={props.inbox} outgoing={props.outgoing} onPictures={props.onPictures} />

        {props.computer && !props.computer.online && elsewhere && props.threadId === MAIN && !running && neededComputer(messages) ? (
          <MoveOffer bot={bot} computer={props.computer} other={elsewhere} />
        ) : null}
        {!props.computer && props.threadId === MAIN && !empty ? (
          <p className="no-computer">
            {bot.name} has no computer yet, so it can chat but not act.{" "}
            <button type="button" className="link" onClick={props.onChooseComputer}>
              Choose one
            </button>
          </p>
        ) : null}
      </div>
    </div>
  );
}

/** A new bot's chat: its picture, what it can do, and a faded example of it at work. */
function EmptyChat({ bot, computer }: { bot: BotDTO; computer: ComputerDTO | null }) {
  const can = computer
    ? [
        "the terminal",
        computer.capabilities.browser ? "a browser" : null,
        computer.capabilities.desktop?.input ? "the desktop" : null,
        computer.capabilities.acp.some(agentUsable) ? "coding agents" : null,
      ].filter(Boolean)
    : [];
  return (
    <div className="transcript-empty">
      <BotMark bot={bot} size={80} decorative />
      <h2 className="empty-title">
        <span>{bot.name} is ready.</span>
        <span className="muted">Ask for something, then watch it work.</span>
      </h2>
      <p className="empty-text">
        {computer
          ? `${bot.name} works on ${computer.name}, where it can use ${can.join(", ").replace(/, ([^,]*)$/, " and $1")}. It asks before it changes anything.`
          : `${bot.name} can chat now. Give it a computer in its details to let it act.`}
      </p>
      <div className="ghost-demo" aria-hidden="true">
        <div className="bubble me" style={bubbleColors(bot.color)}>
          Every weekday at 8:00, check flights to Tokyo in May and tell me if one drops below $900.
        </div>
        <div className="live-row">
          <BotMark bot={bot} size={30} mood="working" decorative />
          <span className="live-label shine">Comparing prices on three airline sites</span>
          <span className="live-time">6s</span>
        </div>
      </div>
    </div>
  );
}

interface StepContext {
  bot: BotDTO;
  threadId: string;
  results: Map<string, any>;
  desktop: DesktopIndex;
  toolOutput: Record<string, string>;
  /** What running browser scripts have done so far. */
  progress: Record<string, BrowserNote>;
  approvalFor: Map<string, ApprovalDTO>;
  vaultRequests: VaultRequestDTO[];
  computer: ComputerDTO | null;
  takeOver?: (approval: ApprovalDTO) => void;
  showPictures: (p: Pictures) => void;
}

/** Finished steps fold into one line: "4 steps in 26s". */
function StepsFold({ steps, duration, ctx, open: start }: { steps: Step[]; duration: number; ctx: StepContext; open?: boolean }) {
  const [open, setOpen] = useState(!!start);
  const failed = steps.filter((s) => ctx.results.get(s.block.id)?.is_error).length;
  return (
    <div className="steps-fold">
      <button type="button" className="steps-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name={open ? "down" : "chevron"} size={15} />
        <span>
          {steps.length} {steps.length === 1 ? "step" : "steps"}
          {duration > 0 ? ` in ${seconds(duration)}` : ""}
          {failed ? (
            <span className="steps-failed">, {failed === steps.length && failed === 1 ? "it failed" : `${failed} failed`}</span>
          ) : null}
        </span>
      </button>
      {open ? <StepList steps={steps} ctx={ctx} /> : null}
    </div>
  );
}

function StepList({ steps, ctx }: { steps: Step[]; ctx: StepContext }) {
  return (
    <ol className="step-list">
      {steps.map((s) => (
        <StepRow key={s.key} step={s} ctx={ctx} />
      ))}
    </ol>
  );
}

const STEP_ICON: Record<string, string> = {
  shell: "terminal",
  read_file: "file",
  list_files: "file",
  write_file: "pencil",
  edit_file: "pencil",
  screenshot: "monitor",
  memory_save: "memory",
  memory_forget: "memory",
  routine_create: "clock",
  routine_list: "clock",
  routine_delete: "clock",
  browser: "globe",
  vault_list: "vault",
  vault_request: "vault",
  hand_over: "pointer",
  browser_dialog: "message",
  restart_browser: "refresh",
};

/** One step: its icon, what it did, and its output on a click. */
function StepRow({ step, ctx }: { step: Step; ctx: StepContext }) {
  const b = step.block;
  if (step.kind === "thinking") {
    const text = b.thinking ?? b.summary ?? "";
    return (
      <li className="step thinking">
        <details>
          <summary>
            <Icon name="sparkles" size={15} />
            <span className="step-title">{text.split("\n")[0].slice(0, 120) || "Thinking"}</span>
          </summary>
          <div className="step-body">
            <Markdown text={text} />
          </div>
        </details>
      </li>
    );
  }
  if (isScript(b.name, b.arguments)) return <ScriptStep step={step} ctx={ctx} />;
  const result = ctx.results.get(b.id);
  const waiting = ctx.approvalFor.has(b.id) || ctx.vaultRequests.some((r) => r.toolUseId === b.id);
  const status = waiting ? "waiting" : result ? (result.isError ? "failed" : "done") : "running";
  const content: any[] = result?.content ?? [];
  const output = result
    ? content
        // The browser's tabs are for the model only.
        .filter((c) => c.type === "text" && !c.tabs)
        .map((c) => c.text)
        .join("\n")
    : (ctx.toolOutput[b.id] ?? "");
  const pictures = content
    .filter((c) => c.type === "image" && c.source?.type === "url")
    .map((c) => pictureOf(ctx.bot.id, ctx.threadId, c.source));
  // What ran (pi may tidy what the model wrote), once it ran; until then what the model asked.
  const input = result?.input ?? b.arguments;
  const icon = isUpload(b, input)
    ? "upload"
    : b.name === "browser"
      ? "globe"
      : isDesktopName(b.name)
        ? "monitor"
        : (STEP_ICON[b.name] ?? "tool");
  const title = toolTitle(b.name, input, { index: ctx.desktop, note: result?.desktop, mode: result ? "done" : "now" });
  return (
    <li className={`step ${status}`}>
      <details>
        <summary>
          {status === "running" ? <span className="spinner" aria-hidden="true" /> : <Icon name={icon} size={15} />}
          <span className={b.name === "shell" ? "step-title mono" : "step-title"}>{title}</span>
          {status === "failed" ? (
            <span className="step-status">Failed</span>
          ) : status === "waiting" ? (
            <span className="step-status">Waiting</span>
          ) : null}
        </summary>
        {output || pictures.length ? (
          <div className="step-body">
            {output ? <pre className="output">{output}</pre> : null}
            {pictures.map((picture, i) => (
              <ChatPictureView
                key={picture.url}
                kind="step"
                picture={picture}
                alt="Step output"
                onOpen={() =>
                  ctx.showPictures({
                    pictures,
                    first: i,
                    caption: `${ctx.bot.name}: ${title}`,
                    file: `screenshot-${fileDay(step.at)}`,
                  })
                }
              />
            ))}
          </div>
        ) : null}
      </details>
    </li>
  );
}

/** A call of the browser tool with a script (old calls named one action). */
const isScript = (name: string, input: any) => name === "browser" && typeof input?.script === "string";

/**
 * A browser script (the canvas's "A bot using its browser" board): what it is for and where, its actions by
 * name under it (the one running now, one that could not happen and why), and when it opens the script and
 * the page as the bot read it after. A script of one action is that action.
 */
function ScriptStep({ step, ctx }: { step: Step; ctx: StepContext }) {
  const b = step.block;
  const result = ctx.results.get(b.id);
  const input = (result?.input ?? b.arguments ?? {}) as Record<string, any>;
  const note: BrowserNote | undefined = result ? result.browser : ctx.progress[b.id];
  const waiting = ctx.approvalFor.has(b.id) || ctx.vaultRequests.some((r) => r.toolUseId === b.id);
  const status = waiting ? "waiting" : result ? (result.isError ? "failed" : "done") : "running";
  const steps = note?.steps ?? [];
  const actions = note ? actionsOf(note) : [];
  const site = note?.site ? ` on ${note.site}` : "";
  const only = result && actions.length === 1 && !note?.asks ? actions[0] : null;
  const title = only
    ? only.error
      ? failedWords(only, true)
      : browserWords(only, "done", true)
    : result
      ? `${input.done ?? "Used the browser"}${site}${actions.length ? ` · ${actions.length} ${actions.length === 1 ? "action" : "actions"}` : ""}`
      : `${input.doing ?? "Using the browser"}${site}`;
  const content: any[] = result?.content ?? [];
  const after: string | undefined = content.find((c) => c.type === "text" && c.page)?.text?.replace(/^The page now:\n/, "");
  // Before any action, what stopped it (a mistake in the script) is all there is to show.
  const said = actions.length
    ? ""
    : content
        .filter((c) => c.type === "text" && !c.tabs && !c.page)
        .map((c) => c.text)
        .join("\n");
  const pictures = content
    .filter((c) => c.type === "image" && c.source?.type === "url")
    .map((c) => pictureOf(ctx.bot.id, ctx.threadId, c.source));
  const row = (s: BrowserStep, i: number) => {
    const now = !result && note?.running && i === steps.length - 1;
    return (
      <li key={i} className={`step ${s.error ? "failed" : now ? "running" : "done"}`}>
        <span className="step-head">
          {now ? <span className="spinner" aria-hidden="true" /> : <Icon name={STEP_DO_ICON[s.do] ?? "globe"} size={15} />}
          <span className="step-title">{s.error ? failedWords(s) : browserWords(s, now ? "now" : "done")}</span>
          {s.error ? <span className="step-status">Failed</span> : null}
        </span>
      </li>
    );
  };
  const list =
    !only && (steps.length || note?.asks) ? (
      <ol className="step-list script-steps">
        {steps.map(row)}
        {note?.asks ? (
          <li className="step done">
            <span className="step-head">
              <Icon name="message" size={15} />
              <span className="step-title">The page asks: “{asked(note.asks)}”</span>
            </span>
          </li>
        ) : null}
      </ol>
    ) : null;
  return (
    <li className={`step ${status}`}>
      {/* While it runs, its actions show; once done, they show when it opens. */}
      <details open={status === "running" || status === "waiting" ? true : undefined}>
        <summary>
          {status === "running" ? <span className="spinner" aria-hidden="true" /> : <Icon name="globe" size={15} />}
          <span className="step-title">{title}</span>
          {status === "failed" ? (
            <span className="step-status">Failed</span>
          ) : status === "waiting" ? (
            <span className="step-status">Waiting</span>
          ) : null}
        </summary>
        <div className="step-body script-body">
          {list}
          {result ? (
            <>
              <details className="script-part" open>
                <summary>
                  <Icon name="chevron" size={13} /> The script
                </summary>
                <pre className="output">{String(input.script ?? "")}</pre>
              </details>
              {after ? (
                <>
                  <span className="script-label">The page after</span>
                  <pre className="output">{after}</pre>
                </>
              ) : null}
            </>
          ) : null}
          {said ? <pre className="output">{said}</pre> : null}
          {pictures.map((picture, i) => (
            <ChatPictureView
              key={picture.url}
              kind="step"
              picture={picture}
              alt="Step output"
              onOpen={() =>
                ctx.showPictures({ pictures, first: i, caption: `${ctx.bot.name}: ${title}`, file: `screenshot-${fileDay(step.at)}` })
              }
            />
          ))}
        </div>
      </details>
    </li>
  );
}

const STEP_DO_ICON: Partial<Record<BrowserStep["do"], string>> = {
  navigate: "globe",
  snapshot: "eye",
  find: "search",
  text: "eye",
  screenshot: "image",
  click: "pointer",
  hover: "pointer",
  type: "pencil",
  select: "check",
  press: "pencil",
  upload: "upload",
  download: "download",
  dialog: "message",
  wait: "clock",
  waitFor: "clock",
};

/** While the bot works: its picture, what it does now, the time so far, and the steps. */
function LiveRow({
  bot,
  mood,
  steps,
  streaming,
  since,
  ctx,
  pending,
  stopping,
}: {
  bot: BotDTO;
  mood: Mood;
  steps: Step[];
  streaming: Streaming | undefined;
  since: number;
  ctx: StepContext;
  pending: (s: Step) => ApprovalDTO | VaultRequestDTO | undefined;
  /** You pressed Stop, and the bot has not stopped yet. */
  stopping: boolean;
}) {
  const [open, setOpen] = useState(true);
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const text = streaming?.text ?? "";
  const thinking = streaming?.thinking ?? "";
  const waitingSteps = steps.filter((s) => pending(s));
  const current = [...steps].reverse().find((s) => s.kind === "tool" && !ctx.results.has(s.block.id));
  const label = stopping
    ? "Stopping…"
    : waitingSteps.length
      ? "Waiting for you"
      : current
        ? toolTitle(current.block.name, current.block.arguments, { index: ctx.desktop, mode: "now" })
        : text
          ? "Writing"
          : thinking
            ? "Thinking"
            : "Working";
  const elapsed = Date.now() - since;
  return (
    <div className="live">
      <div className="live-row">
        <BotMark bot={bot} size={34} mood={waitingSteps.length ? "waiting" : mood === "waiting" ? "waiting" : "working"} decorative />
        <span className={waitingSteps.length || stopping ? "live-label" : "live-label shine"}>{label}</span>
        {elapsed >= 5000 ? <span className="live-time">{seconds(elapsed)}</span> : null}
        {steps.length ? (
          <button
            type="button"
            className="round-icon small"
            aria-label={open ? "Hide steps" : "Show steps"}
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            <Icon name={open ? "down" : "chevron"} size={15} />
          </button>
        ) : null}
      </div>
      {open && steps.length ? <StepList steps={steps} ctx={ctx} /> : null}
      {waitingSteps.map((s) => (
        <PendingCard key={s.key} step={s} ctx={ctx} />
      ))}
      {text ? (
        <div className="bubble bot">
          <Markdown text={text} />
        </div>
      ) : null}
    </div>
  );
}

/** A message on its way says "Sending…" once it has been on its way this long. */
const SENDING_AFTER = 3000;

/**
 * Your messages the bot has not read, at the end of the chat (the canvas's "A message on its
 * way" board): those that wait for it on the server, then those on their way there. One on
 * its way is a little lighter; only a "no" from the server asks anything of you.
 */
function Yours({
  bot,
  inbox,
  outgoing,
  onPictures,
}: {
  bot: BotDTO;
  inbox: InboxDTO[];
  outgoing: Outgoing[];
  onPictures: (p: Pictures) => void;
}) {
  const [, tick] = useState(0);
  const onTheWay = (o: Outgoing) => !o.sent && o.refused === undefined;
  const soon = outgoing.filter((o) => onTheWay(o) && Date.now() - o.at < SENDING_AFTER);
  // The word comes when the youngest of them has been on its way for three seconds.
  useEffect(() => {
    if (!soon.length) return;
    const t = setTimeout(() => tick((n) => n + 1), Math.max(50, SENDING_AFTER - (Date.now() - Math.min(...soon.map((o) => o.at)))));
    return () => clearTimeout(t);
  });
  const own = new Map(outgoing.map((o) => [o.id, o]));
  const waitingThere = new Set(inbox.map((i) => i.meta?.clientId));
  const notThere = outgoing.filter((o) => !waitingThere.has(o.id));
  const refusedAt = notThere.findIndex((o) => o.refused !== undefined);
  const unqueue = (item: InboxDTO) => api.del(`/api/bots/${bot.id}/inbox/${item.id}`).catch((err) => toast(errorText(err)));
  // One list, each message under its own id: it keeps its place on screen from "on its way"
  // to "waits for the bot", without coming in again.
  const rows = [
    ...inbox.map((item) => ({ item, mine: own.get(String(item.meta?.clientId)), held: false })),
    ...notThere.map((mine, i) => ({ item: undefined, mine, held: !mine.sent && refusedAt >= 0 && i > refusedAt })),
  ];
  return (
    <>
      {rows.map(({ item, mine, held }) => (
        <Fragment key={mine ? `mine-${mine.id}` : `waiting-${item?.id}`}>
          {mine ? (
            <YourMessage bot={bot} message={mine} lighter={!item && !mine.sent} onPictures={onPictures} />
          ) : item ? (
            <UserText text={item.text || waitingWith(item)} color={bot.color} />
          ) : null}
          {item ? (
            <p className="under-line">
              <Icon name="clock" size={15} />
              {bot.name} reads it next
              <button type="button" onClick={() => unqueue(item)}>
                Remove
              </button>
            </p>
          ) : mine?.refused !== undefined ? (
            <p className="under-line bad" role="alert">
              <Icon name="alert" size={15} />
              Not sent: {mine.refused}
              <button type="button" onClick={() => retrySend(mine.id)}>
                Try again
              </button>
              <button type="button" onClick={() => editSend(mine.id)}>
                Edit
              </button>
              <button type="button" onClick={() => removeSend(mine.id)}>
                Remove
              </button>
            </p>
          ) : held ? (
            <p className="under-line">Waits for the message above</p>
          ) : mine && !mine.sent && Date.now() - mine.at >= SENDING_AFTER ? (
            <p className="under-line">Sending…</p>
          ) : null}
        </Fragment>
      ))}
    </>
  );
}

/** A message of yours as it will look in the chat: your words, then its pictures, then its files. */
function YourMessage({
  bot,
  message,
  lighter,
  onPictures,
}: {
  bot: BotDTO;
  message: Outgoing;
  lighter: boolean;
  onPictures: (p: Pictures) => void;
}) {
  const pictures = (message.images ?? []).map((p) => ({ url: `data:${p.mediaType};base64,${p.data}`, mediaType: p.mediaType, bytes: 0 }));
  const dim = lighter ? " on-its-way" : "";
  return (
    <>
      {message.text ? (
        <div className={`bubble me${dim}`} style={bubbleColors(bot.color)}>
          <p className="plain">{message.text}</p>
        </div>
      ) : null}
      {pictures.length ? (
        <div className={`user-pictures${dim}`}>
          {pictures.map((picture, n) => (
            <ChatPictureView
              key={`${message.id}-${n}`}
              kind="sent"
              picture={picture}
              alt={`You sent this (${n + 1})`}
              onOpen={() => onPictures({ pictures, first: n, caption: "You sent this", file: `picture-${fileDay(message.at)}` })}
            />
          ))}
        </div>
      ) : null}
      {message.files?.length ? (
        <div className={`user-files${dim}`}>
          {message.files.map((f, n) => (
            <div key={`${message.id}-f${n}`} className="file-card">
              <FileCardText name={f.name} bytes={textBytes(f.text)} />
            </div>
          ))}
        </div>
      ) : null}
    </>
  );
}

/** No desktop results to name things from. */
const NO_DESKTOP = desktopIndexOf([]);

/** A centred line for what happened between messages: calls to other bots, routine runs. */
/** What a working bot does now, from its loaded chat: its running step, else writing, thinking or working. */
export function doingLabel(messages: MessageDTO[] | undefined, streaming: Streaming | undefined): string {
  const last = messages?.at(-1);
  if (last?.role === "assistant") {
    const tool = [...last.content].reverse().find((c) => c?.type === "toolCall");
    if (tool) {
      const index = desktopIndexOf((messages ?? []).filter((m) => m.role === "toolResult"));
      return toolTitle(tool.name, tool.arguments, { index, mode: "now" });
    }
  }
  if (streaming?.text) return "Writing";
  if (streaming?.thinking) return "Thinking";
  return "Working";
}

function Marker({ item }: { item: Extract<Item, { kind: "marker" }> }) {
  const other = useStore((s) => s.bots.find((b) => b.name === item.bot));
  return (
    <div className="marker">
      <Icon name={item.icon} size={15} />
      {item.before ? <span>{item.before}</span> : null}
      {item.bot ? (
        <span className="marker-tag">
          {other ? <BotMark bot={other} size={16} decorative /> : null}
          {item.bot}
        </span>
      ) : null}
      {item.after ? <span className="marker-after">{item.after}</span> : null}
      <span className="marker-time">{new Date(item.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span>
    </div>
  );
}

/** A routine the bot just made: when it runs, and Pause. */
function RoutineCard({ bot, name, cron, nextRunAt }: { bot: BotDTO; name: string; cron: string; nextRunAt: number | null }) {
  const routines = useStore((s) => s.routines[bot.id]);
  const routine = routines?.find((r) => r.name === name);
  return (
    <section className="card-in-chat routine-card" aria-label={`Routine ${name}`}>
      <Icon name="clock" size={18} />
      <span className="card-text">
        <strong>{name}</strong>
        <span className="muted">{describeCron(cron)}</span>
        {nextRunAt ? <span className="muted">Next: {timeLabel(nextRunAt)}</span> : null}
      </span>
      {routine ? (
        <span className="row-buttons">
          <button
            type="button"
            className="small"
            onClick={() => api.patch(`/api/routines/${routine.id}`, { enabled: !routine.enabled }).catch((err) => toast(errorText(err)))}
          >
            {routine.enabled ? "Pause" : "Resume"}
          </button>
        </span>
      ) : null}
    </section>
  );
}

/**
 * Whether the bot needed its computer since your last message and could not use it: it was
 * told so (shared/computer-off.ts), and said so in its answer.
 */
function neededComputer(messages: MessageDTO[]): boolean {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    // Your own message: what came before it is over.
    if (m.role === "user") return false;
    if (m.role !== "toolResult") continue;
    const text = (m.content ?? []).map((c: any) => c?.text ?? "").join("");
    if (m.isError && saysComputerOff(text)) return true;
  }
  return false;
}

/**
 * The bot needed its computer and said so: under its answer, one offer, only if another of
 * your computers is on (the canvas's "A chat has no online or offline" board). Nothing waits
 * in a chat before that.
 */
function MoveOffer({ bot, computer, other }: { bot: BotDTO; computer: ComputerDTO; other: ComputerDTO }) {
  const [hidden, setHidden] = useState(false);
  if (hidden) return null;
  return (
    <section className="card-in-chat move-offer" aria-label="Another computer">
      <span className="card-text">
        <strong>Go on with {other.name}?</strong>
        <span className="muted">
          {bot.name} can work there instead of {computer.name}.
        </span>
      </span>
      <span className="row-buttons">
        <button type="button" className="small ghost" onClick={() => setHidden(true)}>
          Not now
        </button>
        <button type="button" className="small primary" onClick={() => patchBot(bot, { computerId: other.id })}>
          Move to {other.name}
        </button>
      </span>
    </section>
  );
}

function UserText({ text, color, settled }: { text: string; color: string; settled?: boolean }) {
  let label: string | null = null;
  let body = text;
  if (body.startsWith(MIDRUN_PREFIX)) {
    label = "Sent while it was working";
    body = body.slice(MIDRUN_PREFIX.length);
  }
  const request = /^\[(Request from [^\]]+)\]\n/.exec(body);
  if (request) {
    label = request[1];
    body = body.slice(request[0].length);
  }
  return (
    <div
      className={["bubble me", request ? "from-elsewhere" : "", settled ? "settled" : ""].filter(Boolean).join(" ")}
      style={request ? undefined : bubbleColors(color)}
    >
      {label ? <p className="bubble-label">{label}</p> : null}
      <p className="plain">{body}</p>
    </div>
  );
}

/** Your colour in a bot's chat (its colour, deepened for white text) as CSS variables. */
function ownColors(color: string): CSSProperties {
  const c = bubbleColors(color);
  return { "--own-bg": c.background, "--own-fg": c.color } as CSSProperties;
}

// ---------- titles ----------

function browserTitle(action: string, input: any): string {
  if (action === "file_upload")
    return `Uploaded ${uploadNames(input)
      .map((p) => p.split("/").pop())
      .join(", ")}`;
  const target = input?.target?.type === "ref" ? input.target.ref : input?.target ? `(${input.target.x}, ${input.target.y})` : "";
  const detail =
    input?.url ?? input?.text ?? input?.query ?? (input?.value !== undefined ? `${target} = ${JSON.stringify(input.value)}` : target) ?? "";
  return `Browser: ${action.replace(/_/g, " ")}${detail ? ` ${detail}` : ""}`;
}

/** Where the names of a desktop step come from, and which of its forms is wanted. */
interface DesktopWordsFrom {
  index?: DesktopIndex;
  note?: DesktopNote;
  mode?: WordsMode;
}

export function toolTitle(name: string, input: any, desktop: DesktopWordsFrom = {}): string {
  if (isScript(name, input)) {
    // A card about one of its actions asks with that action; otherwise the script is what it is for.
    if (input.step) return browserWords(input.step as BrowserStep, desktop.mode ?? "done");
    return String((desktop.mode === "now" ? input.doing : input.done) ?? "Used the browser");
  }
  if (name === "browser") return browserTitle(String(input?.action ?? ""), input);
  if (isDesktopName(name)) return desktopWords(name, input, desktop.note, desktop.index ?? NO_DESKTOP, desktop.mode ?? "done");
  switch (name) {
    case "shell":
      return `${input?.command ?? ""}`;
    case "read_file":
      return `Read ${input?.path ?? ""}`;
    case "write_file":
      return `Wrote ${input?.path ?? ""}`;
    case "edit_file":
      return `Edited ${input?.path ?? ""}`;
    case "list_files":
      return `Listed ${input?.path ?? "the working folder"}`;
    case "screenshot":
      return "Took a screenshot";
    case "memory_save":
      return `Remembered: ${input?.text ?? ""}`;
    case "memory_forget":
      return `Forgot memory ${input?.id ?? ""}`;
    case "routine_create":
      return `Made the routine “${input?.name ?? ""}”`;
    case "routine_list":
      return "Listed routines";
    case "routine_delete":
      return `Deleted routine ${input?.id ?? ""}`;
    case "list_bots":
      return "Listed the other bots";
    case "code_agent":
      return `${input?.agent ?? "Coding agent"}: ${input?.prompt ?? ""}`;
    case "ask_bot":
      return `Asked ${input?.bot ?? "a bot"}: ${input?.message ?? ""}`;
    case "vault_list":
      return "Listed vault items";
    case "vault_request":
      return `Asked for “${input?.name ?? ""}”`;
    case "restart_browser":
      return "Restarted its browser";
    case "browser_dialog":
      return `Answered the page: ${input?.accept ? (input?.text ? `“${input.text}”` : "OK") : "Cancel"}`;
    case "hand_over":
      return `Handed over: ${input?.what ?? ""}`;
    default:
      return name;
  }
}

// ---------- cards that wait for you ----------

/** An approval or a secret the bot needs, as a card in the chat. */
function PendingCard({ step, ctx }: { step: Step; ctx: StepContext }) {
  const approval = ctx.approvalFor.get(step.block.id);
  const request = ctx.vaultRequests.find((r) => r.toolUseId === step.block.id);
  if (request) return <VaultRequestCard request={request} />;
  if (approval?.group === "handoff") return <HandoverCard approval={approval} bot={ctx.bot} onTakeOver={ctx.takeOver} />;
  if (approval) return <ApprovalCard approval={approval} block={step.block} computer={ctx.computer} bot={ctx.bot} desktop={ctx.desktop} />;
  return null;
}

/** A browser call that gives a site files. */
const isUpload = (block: any, input: any) =>
  block?.name === "file_upload" || input?.action === "file_upload" || input?.step?.do === "upload";
const uploadNames = (input: any): string[] => (Array.isArray(input?.paths) ? input.paths.map(String) : []);

/** What an approval asks, in words: a title, a line under it and the code it would run. */
function approvalWords(a: ApprovalDTO, block: any, bot: BotDTO, computer: ComputerDTO | null, desktop: DesktopIndex) {
  // A card about one action of a browser script holds that action (and the script); else it is about the call.
  const input = (a.input?.step ? a.input : (block?.arguments ?? a.input)) as Record<string, any>;
  const purpose = typeof input.purpose === "string" && input.purpose.trim() ? input.purpose.trim() : null;
  const on = computer?.name ?? "its computer";
  if (a.title)
    return {
      title: a.title,
      sub: `${bot.name} asks through ${toolTitle(a.tool, input, { index: desktop, mode: "ask" })}`,
      code: null as string | null,
      where: null as string | null,
    };
  switch (a.group) {
    case "shell":
      return a.tool === "screenshot"
        ? { title: "Take a screenshot", sub: `Of ${computer?.name ?? "its computer"}`, code: null, where: null }
        : {
            title: "Run a command",
            sub: purpose,
            code: String(input.command ?? toolTitle(a.tool, input)),
            where: `${on}  ${input.cwd ?? bot.workspace}`,
          };
    case "write":
      return {
        title: a.tool === "edit_file" ? "Change a file" : "Write a file",
        sub: purpose,
        code: String(input.path ?? ""),
        where: on,
      };
    case "browser":
      if (isUpload(block, input)) {
        const files: string[] = input.step ? (input.step.files ?? []) : uploadNames(input);
        return {
          title: `Upload ${files.length === 1 ? "a file" : "files"}${a.site ? ` to ${a.site}` : ""}`,
          sub: "From the bot's uploads folder, the only place it may upload from",
          code: files.join("\n"),
          where: null,
        };
      }
      return {
        title: a.site ? `Use the browser on ${a.site}` : "Use the browser",
        sub: "Clicking or typing on a page",
        code: toolTitle(a.tool, input, { mode: "ask" }),
        where: null,
      };
    case "desktop":
      return {
        title: "Use the desktop",
        sub: `Apps on ${computer?.name ?? "its computer"}, for this task`,
        code: a.tool === "desktop" ? String(input.purpose ?? "") || null : toolTitle(a.tool, input, { index: desktop, mode: "ask" }),
        where: null,
      };
    case "vault":
      return { title: "Use a vault item", sub: "The value is filled in after you allow it", code: toolTitle(a.tool, input), where: null };
    default:
      return {
        title: "Act for someone else",
        sub: "Someone other than you asked it to do this",
        code: toolTitle(a.tool, input, { index: desktop, mode: "ask" }),
        where: null,
      };
  }
}

export function ApprovalCard({
  approval,
  block,
  bot,
  computer,
  desktop = NO_DESKTOP,
}: {
  approval: ApprovalDTO;
  block?: any;
  bot: BotDTO;
  computer: ComputerDTO | null;
  /** What desktop results said, for the names in a desktop card. */
  desktop?: DesktopIndex;
}) {
  const w = approvalWords(approval, block, bot, computer, desktop);
  const input = (block?.arguments ?? approval.input) as Record<string, any>;
  return (
    <section className="card-in-chat approval-card" aria-label={`Approval for ${bot.name}`}>
      <div className="approval-top">
        <span className="card-text">
          <strong>{w.title}</strong>
          {w.sub ? <span className="muted">{w.sub}</span> : null}
        </span>
        <span className="wait-chip">Waiting for you</span>
      </div>
      {w.code ? (
        <div className="approval-code">
          {w.where ? <code className="muted">{w.where}</code> : null}
          <code>{w.code}</code>
        </div>
      ) : null}
      {approval.tool === "edit_file" ? (
        <pre className="diff">
          <span className="del">{String(input.old_text ?? "")}</span>
          {"\n"}
          <span className="add">{String(input.new_text ?? "")}</span>
        </pre>
      ) : null}
      {approval.tool === "write_file" ? <pre className="output">{String(input.content ?? "").slice(0, 4000)}</pre> : null}
      {isScript(approval.tool, approval.input) ? <ScriptOfCard input={approval.input} /> : null}
      <ApprovalBar approval={approval} />
    </section>
  );
}

/** The script an action of a card belongs to: what it is for, and its lines when opened. */
function ScriptOfCard({ input }: { input: Record<string, any> }) {
  const script = String(input.script ?? "");
  const lines = script.split("\n").length;
  return (
    <details className="script-part">
      <summary>
        <Icon name="chevron" size={13} /> Its script, {lines} {lines === 1 ? "line" : "lines"}: {String(input.done ?? "")}
      </summary>
      <pre className="output">{script}</pre>
    </details>
  );
}

/** A step only a person may do (a CAPTCHA, a sign-in): you do it on the bot's own screen. */
function HandoverCard({ approval, bot, onTakeOver }: { approval: ApprovalDTO; bot: BotDTO; onTakeOver?: (approval: ApprovalDTO) => void }) {
  const [busy, setBusy] = useState(false);
  const screen =
    approval.input.screen === "desktop" ? "on its computer's desktop" : `in its browser${approval.site ? ` on ${approval.site}` : ""}`;
  const cannot = async () => {
    setBusy(true);
    try {
      await api.patch(`/api/approvals/${approval.id}`, { decision: "deny" });
    } catch (err) {
      toast(errorText(err));
      setBusy(false);
    }
  };
  return (
    <section className="card-in-chat approval-card" aria-label={`${bot.name} hands over to you`}>
      <div className="approval-top">
        <span className="card-text">
          <strong>{approval.title}</strong>
          <span className="muted">
            {bot.name} needs a person for this, {screen}
          </span>
        </span>
        <span className="wait-chip">Your turn</span>
      </div>
      <div className="approval-bar">
        <button type="button" disabled={busy} onClick={cannot}>
          Can't do it
        </button>
        <button
          type="button"
          className="primary"
          disabled={busy || !onTakeOver}
          title={onTakeOver ? undefined : "Its computer is offline or its screen cannot be seen now"}
          onClick={() => onTakeOver?.(approval)}
        >
          <Icon name="pointer" size={18} /> Take over
        </button>
      </div>
    </section>
  );
}

/** A bot asks for a missing secret: typed here, saved straight to the vault, never shown in the chat. */
export function VaultRequestCard({ request: r }: { request: VaultRequestDTO }) {
  const bot = useStore((s) => s.bots.find((b) => b.id === r.botId));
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
      className="card-in-chat vault-request"
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault();
        if (value) void answer("fulfilled");
      }}
    >
      <div className="approval-top">
        <span className="card-text">
          <strong>
            {bot?.name ?? "The bot"} asks for {r.name}
          </strong>
          <span className="muted">
            {r.reason}
            {r.url ? ` (${r.url})` : ""}
          </span>
        </span>
        <span className="wait-chip">Waiting for you</span>
      </div>
      {r.kind === "login" ? (
        <Field label="Username">
          <input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" />
        </Field>
      ) : null}
      <Field label={label} hint={`Saved straight to your vault. ${bot?.name ?? "The bot"} only ever sees its name.`}>
        {r.kind === "note" ? (
          <textarea rows={3} value={value} onChange={(e) => setValue(e.target.value)} spellCheck={false} />
        ) : (
          <input type="password" value={value} onChange={(e) => setValue(e.target.value)} autoComplete="new-password" />
        )}
      </Field>
      <div className="row-buttons end">
        <button type="button" className="ghost" disabled={busy} onClick={() => answer("declined")}>
          Decline
        </button>
        <button type="submit" className="primary" disabled={busy || !value}>
          Save to vault
        </button>
      </div>
    </form>
  );
}

const GROUP_LABEL: Record<ApprovalDTO["group"], string> = {
  shell: "commands and screenshots",
  write: "file changes",
  browser: "browser actions",
  desktop: "apps on the desktop",
  vault: "vault use",
  others: "directions from others in this chat",
  handoff: "steps handed to you",
};

/** Deny, Always allow, and Allow (with a menu: for this task, or always on this site). */
export function ApprovalBar({ approval }: { approval: ApprovalDTO }) {
  const [more, setMore] = useState(false);
  // Your answer is taken the moment you press: your button turns, the others dim, and it is
  // sent until the server has it (the canvas's "Stop and Allow on their way" board).
  const answer = useStore((s) => s.answering[approval.id]);
  const busy = answer !== undefined;
  const decide = (decision: Decision) => {
    setMore(false);
    answerCard(approval.id, decision);
  };
  const pressed = (mine: boolean) => (busy ? (mine ? " taken" : " dim") : "");
  const allowing = busy && answer !== "deny" && answer !== "always";
  // Desktop control takes many small steps; it is allowed for the whole task.
  const desktop = approval.group === "desktop";
  return (
    <div className="approval-bar">
      <button type="button" className={`ghost${pressed(answer === "deny")}`} disabled={busy} onClick={() => decide("deny")}>
        {answer === "deny" ? <Turning /> : null}
        Deny
      </button>
      {approval.group === "vault" ? null : (
        <button
          type="button"
          className={pressed(answer === "always").trim() || undefined}
          disabled={busy}
          onClick={() => decide("always")}
          title={`Always allow ${GROUP_LABEL[approval.group]} for this bot`}
        >
          {answer === "always" ? <Turning /> : null}
          Always allow
        </button>
      )}
      <span className="split menu-anchor">
        <button type="button" className={`primary${pressed(allowing)}`} disabled={busy} onClick={() => decide(desktop ? "run" : "allow")}>
          {allowing ? <Turning /> : null}
          {desktop ? "Allow for this task" : "Allow"}
        </button>
        {desktop && !(approval.group === "browser" && approval.site) ? null : (
          <button
            type="button"
            className={`primary split-more${pressed(allowing)}`}
            aria-label="More ways to allow"
            aria-expanded={more}
            disabled={busy}
            onClick={() => setMore(!more)}
          >
            <Icon name="down" size={15} />
          </button>
        )}
        {more ? (
          <Menu onClose={() => setMore(false)} align="up">
            <button type="button" role="menuitem" onClick={() => decide("run")}>
              Allow for this task
            </button>
            {approval.group === "browser" && approval.site ? (
              <button type="button" role="menuitem" onClick={() => decide("site")}>
                Always on {approval.site}
              </button>
            ) : null}
          </Menu>
        ) : null}
      </span>
    </div>
  );
}

// ---------- composer ----------

/** What a waiting message without words came with: "a picture", "2 files", "a picture and a file". */
function waitingWith(item: InboxDTO): string {
  const some = (n: number, one: string, many: string) => (n === 1 ? one : `${n} ${many}`);
  return [item.pictures ? some(item.pictures, "a picture", "pictures") : "", item.files ? some(item.files, "a file", "files") : ""]
    .filter(Boolean)
    .join(" and ");
}

/** A pill that grows with the text; Stop while the bot works. */
/** Something added to a message: a picture (made at most 1568 px on the long side) or a text file. */
interface Attachment {
  id: string;
  name: string;
  image?: { mediaType: "image/jpeg" | "image/png"; data: string; url: string };
  text?: string;
  /** A text file's size, as its card says it. */
  bytes?: number;
}

const MAX_IMAGE_SIDE = 1568;
const TEXT_FILE =
  /\.(txt|md|csv|tsv|json|jsonl|log|ya?ml|toml|xml|html?|css|js|mjs|ts|tsx|jsx|py|rb|go|rs|java|kt|swift|c|h|cpp|sh|sql|ini|env\.example)$/i;

async function attachmentOf(file: File): Promise<Attachment> {
  const id = localId();
  if (file.type.startsWith("image/")) {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const g = canvas.getContext("2d");
    if (!g) throw new Error("This browser cannot read pictures.");
    // PNGs keep their transparency unless they get too big; everything else becomes JPEG.
    let mediaType: "image/png" | "image/jpeg" = file.type === "image/png" ? "image/png" : "image/jpeg";
    if (mediaType === "image/jpeg") {
      g.fillStyle = "#fff";
      g.fillRect(0, 0, canvas.width, canvas.height);
    }
    g.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    let url = canvas.toDataURL(mediaType, 0.86);
    if (url.length > 1_300_000) {
      mediaType = "image/jpeg";
      g.globalCompositeOperation = "destination-over";
      g.fillStyle = "#fff";
      g.fillRect(0, 0, canvas.width, canvas.height);
      url = canvas.toDataURL(mediaType, 0.8);
    }
    return { id, name: file.name || "Picture", image: { mediaType, data: url.slice(url.indexOf(",") + 1), url } };
  }
  if (file.type.startsWith("text/") || file.type === "application/json" || TEXT_FILE.test(file.name)) {
    if (file.size > MAX_FILE_BYTES) throw new Error(`${file.name} is too big to add (200 KB at most).`);
    return { id, name: file.name, text: await file.text(), bytes: file.size };
  }
  throw new Error(`${file.name}: only pictures and text files can be added.`);
}

/** Speech to text where the browser offers it (Chrome, Edge, Safari); the desktop app uses the system's dictation. */
type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start(): void;
  stop(): void;
  onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
};
const SpeechRecognition =
  (window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition }).SpeechRecognition ??
  (window as unknown as { webkitSpeechRecognition?: new () => Recognition }).webkitSpeechRecognition;
const IN_DESKTOP_APP = navigator.userAgent.includes("Electron");
const CAN_LISTEN = !!SpeechRecognition && !IN_DESKTOP_APP;
const NO_DICTATION = IN_DESKTOP_APP
  ? "Use your computer's dictation here: on a Mac, press the microphone key or Fn twice."
  : "This browser cannot take dictation. Chrome, Edge and Safari can.";

function Composer({ bot, onPictures }: { bot: BotDTO; onPictures: (p: Pictures) => void }) {
  const [text, setText] = useState("");
  const [files, setFiles] = useState<Attachment[]>([]);
  // You pressed Stop: the button turns until the bot has stopped (or was done first).
  const stopping = useStore((s) => bot.id in s.stopping);
  // A message you took back to change ("Edit" under one the server refused) goes into the box.
  const editing = useStore((s) => (s.editing?.botId === bot.id ? s.editing : null));
  useEffect(() => {
    if (!editing) return;
    setText(editing.text);
    setFiles([
      ...(editing.images ?? []).map(
        (p): Attachment => ({ id: localId(), name: "Picture", image: { ...p, url: `data:${p.mediaType};base64,${p.data}` } }),
      ),
      ...(editing.files ?? []).map((f): Attachment => ({ id: localId(), name: f.name, text: f.text, bytes: textBytes(f.text) })),
    ]);
    setState({ editing: null });
    area.current?.focus();
  }, [editing]);
  const [listening, setListening] = useState<"dictate" | "talk" | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const recognition = useRef<Recognition | null>(null);
  const [dropping, setDropping] = useState(false);
  const running = bot.state !== "idle";
  const hasContent = text.trim().length > 0 || files.length > 0;

  // biome-ignore lint/correctness/useExhaustiveDependencies: focus when switching bots
  useEffect(() => {
    // Not on a phone: its keyboard would cover half the chat as soon as it opened.
    if (!window.matchMedia(PHONE_WIDTH).matches) area.current?.focus();
    return () => recognition.current?.stop();
  }, [bot.id]);

  // Files dragged anywhere over the chat land here; dropped elsewhere they are ignored (the
  // page never opens a dropped file).
  // biome-ignore lint/correctness/useExhaustiveDependencies: add() reads the latest state
  useEffect(() => {
    const zone = form.current?.closest("main") ?? document.body;
    let depth = 0;
    const carriesFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files");
    const enter = (e: DragEvent) => {
      if (!carriesFiles(e)) return;
      depth++;
      setDropping(true);
    };
    const leave = (e: DragEvent) => {
      if (carriesFiles(e) && --depth <= 0) {
        depth = 0;
        setDropping(false);
      }
    };
    const over = (e: DragEvent) => {
      if (!carriesFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = zone.contains(e.target as Node) ? "copy" : "none";
    };
    const drop = (e: DragEvent) => {
      if (!carriesFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDropping(false);
      if (zone.contains(e.target as Node) && e.dataTransfer?.files.length) void add(e.dataTransfer.files);
    };
    zone.addEventListener("dragenter", enter);
    zone.addEventListener("dragleave", leave);
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => {
      zone.removeEventListener("dragenter", enter);
      zone.removeEventListener("dragleave", leave);
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
    };
  }, [bot.id]);

  /** Your message is in the chat at once and the box is empty; it goes out by itself (store.ts). */
  function send(override?: string) {
    const value = (override ?? text).trim();
    if (!value && !files.length) return;
    // Text files go beside the words, never inside them: a message says only that they are there.
    const docs = files.flatMap((f) => (f.text !== undefined ? [{ name: f.name, text: f.text }] : []));
    const images = files.flatMap((f) => (f.image ? [{ mediaType: f.image.mediaType, data: f.image.data }] : []));
    sendMessage(bot.id, { text: value, images, files: docs });
    setText("");
    setFiles([]);
    area.current?.focus();
  }

  /** Adds pictures and text files (picked, dropped or pasted). */
  async function add(list: FileList | File[]) {
    let pictures = files.filter((f) => f.image).length;
    for (const file of Array.from(list)) {
      if (file.type.startsWith("image/") && pictures >= 4) {
        toast("Four pictures at most in one message.");
        continue;
      }
      try {
        const a = await attachmentOf(file);
        if (a.image) pictures++;
        setFiles((f) => [...f, a]);
      } catch (err) {
        toast(errorText(err));
      }
    }
    area.current?.focus();
  }

  /** Dictate into the box; talking sends what you said when you stop. */
  function listen(mode: "dictate" | "talk") {
    if (listening) {
      recognition.current?.stop();
      return;
    }
    if (!CAN_LISTEN || !SpeechRecognition) {
      toast(NO_DICTATION, "info");
      return;
    }
    const rec = new SpeechRecognition();
    rec.lang = navigator.language || "en-US";
    rec.continuous = mode === "dictate";
    rec.interimResults = true;
    const before = text.trim();
    let said = "";
    rec.onresult = (e) => {
      let finals = "";
      let interim = "";
      for (let i = 0; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) finals += r[0].transcript;
        else interim += r[0].transcript;
      }
      said = (finals + interim).trim();
      setText([before, said].filter(Boolean).join(" "));
    };
    rec.onerror = (e) => {
      if (e.error === "not-allowed" || e.error === "service-not-allowed") toast("Allow the microphone to dictate.", "info");
      else if (e.error === "network") toast(NO_DICTATION, "info");
    };
    rec.onend = () => {
      setListening(null);
      recognition.current = null;
      if (mode === "talk" && said) void send([before, said].filter(Boolean).join(" "));
    };
    recognition.current = rec;
    setListening(mode);
    rec.start();
  }

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send();
    }
  };
  const lines = Math.min(8, Math.max(1, text.split("\n").length));

  return (
    <form
      ref={form}
      className="composer"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <div
        className={["composer-box", lines > 1 || files.length ? "tall" : "", dropping ? "dropping" : ""].filter(Boolean).join(" ")}
        style={ownColors(bot.color)}
      >
        {files.length ? (
          <ul className="attachments" aria-label="Added to this message">
            {files.map((f) => (
              <li key={f.id} className={f.image ? "attachment picture" : "attachment file file-card"}>
                {f.image ? (
                  <button
                    type="button"
                    className="picture-button"
                    onClick={() => {
                      const shown = files.filter((x) => x.image);
                      onPictures({
                        pictures: shown.flatMap((x) => (x.image ? [{ url: x.image.url, mediaType: x.image.mediaType, bytes: 0 }] : [])),
                        first: shown.indexOf(f),
                        caption: "Not sent yet",
                        file: `picture-${fileDay(Date.now())}`,
                      });
                    }}
                  >
                    <img src={f.image.url} alt={f.name} />
                  </button>
                ) : (
                  <FileCardText name={f.name} bytes={f.bytes ?? 0} />
                )}
                <button
                  type="button"
                  className="attachment-remove"
                  aria-label={`Remove ${f.name}`}
                  onClick={() => setFiles((all) => all.filter((x) => x.id !== f.id))}
                >
                  <Icon name="close" size={12} />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <button
          type="button"
          className="icon-btn round"
          aria-label="Add files"
          title="Add pictures or text files"
          onClick={() => picker.current?.click()}
        >
          <Icon name="plus" size={18} />
        </button>
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          accept="image/*,text/*,.md,.csv,.json,.log,.yaml,.yml,.toml"
          onChange={(e) => {
            if (e.target.files) void add(e.target.files);
            e.target.value = "";
          }}
        />
        <textarea
          ref={area}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKey}
          onPaste={(e) => {
            // A pasted picture or file is added like a picked one.
            const pasted = Array.from(e.clipboardData.files);
            if (pasted.length) {
              e.preventDefault();
              void add(pasted);
            }
          }}
          rows={lines}
          placeholder={dropping ? "Drop pictures or text files to add them" : listening ? "Listening…" : `Message ${bot.name}`}
          aria-label={`Message ${bot.name}`}
        />
        <span className="composer-actions">
          <button
            type="button"
            className={listening === "dictate" ? "icon-btn round listening" : "icon-btn round"}
            aria-label={listening === "dictate" ? "Stop dictating" : "Dictate"}
            aria-pressed={listening === "dictate"}
            title={listening === "dictate" ? "Stop dictating" : "Dictate"}
            onClick={() => listen("dictate")}
          >
            <Icon name="mic" size={18} />
          </button>
          {running && !hasContent ? (
            <button
              type="button"
              className={stopping ? "send stopping" : "send"}
              aria-label={`Stop ${bot.name}`}
              title={stopping ? "Stopping…" : `Stop ${bot.name}`}
              disabled={stopping}
              onClick={() => stopBot(bot.id)}
            >
              {stopping ? <Turning /> : <Icon name="stop" size={14} />}
            </button>
          ) : hasContent || !CAN_LISTEN ? (
            // Send takes the bot's colour, the colour your message will have.
            <button type="submit" className="send own" aria-label="Send" title="Send" disabled={!hasContent}>
              <Icon name="arrow-up" size={18} />
            </button>
          ) : (
            <button
              type="button"
              className={listening === "talk" ? "send listening" : "send"}
              aria-label={listening === "talk" ? "Stop and send" : `Talk to ${bot.name}`}
              title={listening === "talk" ? "Stop and send" : `Talk to ${bot.name}`}
              onClick={() => listen("talk")}
            >
              <Icon name="wave" size={18} />
            </button>
          )}
        </span>
      </div>
    </form>
  );
}
