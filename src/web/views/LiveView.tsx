import { type FormEvent, type KeyboardEvent, type MouseEvent, useEffect, useRef, useState, type WheelEvent } from "react";
import type { ApprovalDTO, BotDTO, ComputerDTO } from "../../shared/api.ts";
import type { BrowserTab, FocusField, PageDialog, Part, RelaySide, ViewState } from "../../shared/protocol.ts";
import { api, errorText } from "../api.ts";
import { readableUrl, siteMark, tabNeed, tabTitle, typedUrl } from "../computer-parts.ts";
import { Icon } from "../icons.tsx";
import { sentKey } from "../live-keys.ts";
import { type ScreenInput, type ScreenVideo, watchScreen } from "../screen-video.ts";
import { loadAgentRuns, loadTabs, useStore } from "../store.ts";
import { BotMark, copy, localId } from "../ui.tsx";
import { wayTo } from "../ways.ts";
import { AgentsView } from "./AgentsView.tsx";

type Source = "browser" | "desktop";
/** connecting: the first try; lost: the view ended or broke and is tried again; ended: for good. */
type Phase = "connecting" | "open" | "lost" | "ended";

/** Where the pointer is goes out at most this often. */
const MOVE_MS = 40;
/** One wheel message at most this often, and no more scrolling in one than the server takes. */
const WHEEL_MS = 60;
const MAX_WHEEL = 5000;
/** The other side takes this much text at a time; a paste longer than a few of these is cut. */
const TEXT_CHUNK = 2000;
const MAX_PASTE = 20_000;

const NO_INPUT = "This computer does not let OpenBot use its mouse and keyboard.";

/** A picture that does not come this long is waited for with words. */
const SLOW_MS = 700;
/** Told that the video shows the tab asked for, the view is live with the next picture, or after this long. */
const PICTURED_MS = 150;
const PART_NAMES: [Part, string][] = [
  ["desktop", "Desktop"],
  ["browser", "Browser"],
  ["agents", "Agents"],
];

/**
 * Watch the bot's browser or desktop live, and take over the mouse and
 * keyboard (for a login, an MFA prompt). The bot's actions there wait while
 * you are in control.
 *
 * The middle always shows a live picture or the reason there is none (the
 * canvas's "Watching a bot work" board): a picture that is not live stays,
 * dimmed, under the reason, and the view comes back by itself after a lost
 * connection, a restarted browser or a computer that reconnects.
 *
 * The picture is video, for a browser and for a desktop alike (the canvas's "Live view as
 * video" board): it comes from the computer itself or through the server's relay, and your
 * mouse and keyboard go back the same way.
 */
export function LiveView({
  bot,
  computer,
  start,
  take,
  onClose,
}: {
  bot: BotDTO;
  computer: ComputerDTO | null;
  /** The part to open, and which of its tabs or agents. */
  start: { part: Part; tab?: string; agent?: string };
  /** Opened from a step the bot handed over: its screen is yours at once. */
  take?: ApprovalDTO;
  onClose: () => void;
}) {
  const asked: Source = take?.input.screen === "desktop" ? "desktop" : "browser";
  const [part, setPart] = useState<Part>(take ? asked : start.part);
  /** The screen that is shown; with the agents none is. */
  const source: Source | null = part === "agents" ? null : part;
  /** The tab you look at (null: wherever the bot is). The server may move it, when it closes say. */
  const [tab, setTab] = useState<string | null>(start.tab ?? null);
  const tabs = useStore((s) => s.tabs[bot.id]);
  const runs = useStore((s) => (computer ? s.agentRuns[computer.id] : undefined));
  const computerId = computer?.id;
  useEffect(() => {
    loadTabs(bot.id).catch(() => {});
    if (computerId) loadAgentRuns(computerId).catch(() => {});
  }, [bot.id, computerId]);
  /** A desktop that takes no input from OpenBot: it can be watched, not controlled. */
  const watchOnly = computer?.capabilities.desktop?.input === false;
  /** The step this bot handed over on this screen, while it waits (also when you came through Watch). */
  const handoff = useStore((s) =>
    s.approvals.find(
      (a) => a.group === "handoff" && a.botId === bot.id && (a.input.screen === "desktop" ? "desktop" : "browser") === source,
    ),
  );
  /** Control is taken once by itself, for a hand-over. */
  const takeAtOnce = useRef(!!take);
  const [problem, setProblem] = useState("");
  /** A word about what just happened: copied, or control given back by itself. */
  const [word, setWord] = useState("");
  /** What your typing goes into on the page. */
  const [field, setField] = useState<FocusField>("none");
  /** The video: what the computer sends, and this device's side of the connection it comes on. */
  const [video, setVideo] = useState<MediaStream | null>(null);
  const rtc = useRef<ScreenVideo | null>(null);
  /** The view of the browser you are on (a tab's, or the bot's own): the video says when it shows that one. */
  const viewNow = useRef("");
  /** When the server was last told that you still use the screen (your input does not pass through it). */
  const toldActive = useRef(0);
  /** A picture arrived since this connection started (an older one is not live). */
  const [fresh, setFresh] = useState(false);
  /**
   * How many tries in a row brought no picture: each is followed by a longer wait. Only a picture
   * makes the view quick again. That the server took the view ("started") is not yet a picture:
   * counted as one, a video that will not come was asked for every second and a half, for ever.
   */
  const tries = useRef(0);
  /**
   * This page's own name for itself, the same on every connection it makes: when its network
   * changes it connects anew, and the server retires the old connection of that name at once
   * (which it would otherwise believe in for two minutes, control and all).
   */
  const me = useRef(localId());
  useEffect(() => {
    if (fresh) tries.current = 0;
  }, [fresh]);
  const [phase, setPhase] = useState<Phase>("connecting");
  const [state, setState] = useState<ViewState>("live");
  /** The same, for what runs between two drawings of this dialog: the count of the video's pictures. */
  const stateNow = useRef<ViewState>("live");
  stateNow.current = state;
  /** What the page asks (with the state "dialog"): it stands still until it is answered. */
  const [dialogAsks, setDialogAsks] = useState<PageDialog | null>(null);
  const [reason, setReason] = useState("");
  const [control, setControl] = useState<{ you: boolean; held: boolean }>({ you: false, held: false });
  const ws = useRef<WebSocket | null>(null);
  /** The hidden field that takes your keys while you are in control. */
  const keys = useRef<HTMLTextAreaElement & HTMLInputElement>(null);
  /** Wheel movement not sent yet. */
  const scroll = useRef<{ x: number; y: number; dx: number; dy: number } | null>(null);
  /** The picture, and where the pointer went on it since the last move was sent. */
  const picture = useRef<HTMLVideoElement | null>(null);
  const moved = useRef<{ x: number; y: number } | null>(null);
  /** Ends a drag that is still going when the view closes. */
  const letGo = useRef<(() => void) | null>(null);
  useEffect(() => () => letGo.current?.(), []);
  const dialog = useRef<HTMLDialogElement>(null);
  /** The tab to ask for when the view connects again. */
  const tabNow = useRef(tab);
  /** The picture takes its time: only then words say so (a tab's first picture takes a moment). */
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const d = dialog.current;
    if (d && !d.open) d.showModal();
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a view is of a bot and a screen; its computer is read when a video starts
  useEffect(() => {
    setVideo(null);
    setFresh(false);
    setPhase("connecting");
    setState("live");
    setDialogAsks(null);
    setReason("");
    setControl({ you: false, held: false });
    if (!source) return;
    let left = false;
    tries.current = 0;
    /** The video was sent through the server because no direct way was found, and that way failed. */
    let relayFailed = false;
    let viaRelay = false;
    let again: ReturnType<typeof setTimeout> | undefined;
    const connect = () => {
      const socket = new WebSocket(
        `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/bots/${bot.id}/view?source=${source}&viewer=${me.current}${
          source === "browser" && tabNow.current ? `&tab=${tabNow.current}` : ""
        }`,
      );
      ws.current = socket;
      // The server said that waiting will not help.
      let final = false;
      // This connection is over for the view, whether or not the browser has said so yet.
      let over = false;
      /**
       * The view your video shows, as the computer's end last said on the video's own connection.
       * That word and the server's (which view you are on now) come two ways and in any order:
       * the picture is live once they name the same view.
       */
      let shown = "";
      let waits = 0;
      const match = () => {
        const mine = ++waits;
        if (shown !== viewNow.current) return;
        // Live with the next picture (the one that was announced is still on its way), or in a moment.
        const live = () => mine === waits && ws.current === socket && setFresh(true);
        const el = picture.current as (HTMLVideoElement & { requestVideoFrameCallback?: (f: () => void) => void }) | null;
        el?.requestVideoFrameCallback?.(live);
        setTimeout(live, PICTURED_MS);
      };
      /** The video comes from the computer itself: this device offers, the computer answers. */
      const watch = (v: { relay?: RelaySide | null; relayOnly?: boolean }) => {
        rtc.current?.close();
        // Where the app found no direct way to this computer, the video goes through the server
        // from its first moment. If that way fails too, the next try is free to take any.
        const through = v.relay ? wayTo(computerId) === "server" && !relayFailed : false;
        viaRelay = through;
        rtc.current = watchScreen({
          source,
          relay: v.relay ?? null,
          relayOnly: v.relayOnly === true || through,
          offer: (sdp) => socket.readyState === WebSocket.OPEN && socket.send(JSON.stringify({ type: "offer", sdp })),
          onVideo: setVideo,
          pictures: () => stateNow.current === "live",
          // No way to the computer, or it broke: the view starts again by itself, as after any lost connection.
          onLost: (why) => {
            if (viaRelay) relayFailed = true;
            // Said in words (the server has none for this: it never sees the video's way).
            if (why === "none") setReason("No way to the computer was found.");
            socket.close();
            // Not waited for: when the way to the server died with the video's, nobody answers that goodbye,
            // and a browser waits a long time for the answer before it calls the connection closed.
            lost();
          },
          onPictured: (view) => {
            if (ws.current !== socket) return;
            shown = view;
            match();
          },
        });
      };
      socket.onmessage = (ev) => {
        if (over) return;
        const m = JSON.parse(String(ev.data));
        if (m.type === "started") {
          tabNow.current = m.tab ?? null;
          viewNow.current = String(m.view ?? "");
          setTab(tabNow.current);
          setPhase("open");
          setState("live");
          setDialogAsks(null);
          setFresh(false);
          setReason("");
          // Without a video of its own it is another tab of the same browser: the video you have shows it next
          // (or does already: the computer may have been told before this device was).
          if (m.video) {
            shown = "";
            watch(m.video);
          } else match();
          if (takeAtOnce.current) socket.send(JSON.stringify({ type: "control", take: true }));
          takeAtOnce.current = false;
        } else if (m.type === "video") {
          // The video ended on the computer (its browser closed and opened again, say): a new one.
          setFresh(false);
          shown = "";
          waits++;
          watch(m);
        } else if (m.type === "answer") {
          rtc.current?.answer(String(m.sdp));
        } else if (m.type === "state") {
          setState(m.state);
          setDialogAsks(m.dialog ?? null);
          // A browser that closed has no picture any more, and its video went with it; the next one is a first picture again.
          if (m.state === "no-browser") {
            rtc.current?.close();
            rtc.current = null;
            setVideo(null);
            setFresh(false);
          }
        } else if (m.type === "control") {
          setControl({ you: m.you, held: m.held });
          if (m.you) setWord("");
        } else if (m.type === "idle") setWord("idle");
        else if (m.type === "focus") setField(m.field);
        else if (m.type === "copied") {
          copy(String(m.text));
          setWord("copied");
        } else if (m.type === "end") {
          final = !m.again;
          setReason(String(m.reason));
        }
      };
      /** The view's connection is over: closed, or its video gave no picture any more. Once. */
      const lost = () => {
        if (left || over || ws.current !== socket) return;
        over = true;
        // The video went with the view; its last picture stays, dimmed, until the next one.
        rtc.current?.close();
        rtc.current = null;
        setFresh(false);
        setControl({ you: false, held: false });
        if (final) return setPhase("ended");
        // Ended for a reason that can pass, or the connection broke: try again, less and less often.
        setPhase("lost");
        again = setTimeout(connect, Math.min(10_000, 1500 * 2 ** tries.current++));
      };
      socket.onclose = lost;
    };
    connect();
    return () => {
      left = true;
      clearTimeout(again);
      rtc.current?.close();
      rtc.current = null;
      ws.current?.close();
    };
  }, [bot.id, source]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: another tab starts waiting anew
  useEffect(() => {
    setSlow(false);
    if (fresh) return;
    const t = setTimeout(() => setSlow(true), SLOW_MS);
    return () => clearTimeout(t);
  }, [fresh, tab, source]);
  const live = phase === "open" && state === "live" && fresh;
  /** The page asks something: no live picture, but it can be answered. */
  const asks = phase === "open" && state === "dialog" ? dialogAsks : null;
  /** Nothing to take control of: this computer's desktop takes no input. */
  const fixed = source === "desktop" && watchOnly;
  /** Why there is no live picture ("" while there is one). */
  const note =
    phase === "ended"
      ? reason
      : phase === "lost"
        ? `${reason || "Connection lost."} Trying again…`
        : phase === "connecting"
          ? "Connecting…"
          : state === "no-browser"
            ? `${bot.name}'s browser is not open. The picture starts when ${bot.name} opens it.`
            : asks
              ? ""
              : state === "not-responding"
                ? "The page is not responding."
                : fresh || !slow
                  ? ""
                  : "Waiting for the first picture…";

  // In control, what you type goes to the screen at once, without a click on the picture
  // first. (On a phone the keyboard would cover the picture.)
  // "Copied" is a word for a moment.
  useEffect(() => {
    if (word !== "copied") return;
    const t = setTimeout(() => setWord(""), 2500);
    return () => clearTimeout(t);
  }, [word]);
  /** A keyboard has to be asked for: what you type goes into a field you can tap. */
  const touch = !window.matchMedia("(pointer: fine)").matches;
  const secret = control.you && field === "password";
  const answering = asks !== null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a password field is another element, focused again
  useEffect(() => {
    if (control.you && !answering && window.matchMedia("(pointer: fine)").matches) keys.current?.focus();
  }, [control.you, answering, secret]);

  const send = (msg: unknown) => ws.current?.readyState === WebSocket.OPEN && ws.current.send(JSON.stringify(msg));
  /** The picture's own size, in which a place on it is counted. */
  const sizeNow = () => {
    const el = picture.current;
    return el && el.videoWidth > 0 ? { width: el.videoWidth, height: el.videoHeight } : null;
  };
  /**
   * Your mouse and keyboard while in control. They go the way the video came, straight to the
   * computer; the server is only told now and then that you are still at it, so that control
   * is not taken back from someone who is using it.
   */
  const act = (input: ScreenInput) => {
    const size = sizeNow();
    if (!rtc.current || !size) return;
    rtc.current.input(input, size);
    if (Date.now() - toldActive.current > 15_000) {
      toldActive.current = Date.now();
      send({ type: "active" });
    }
  };
  /** A point on the picture in the page's or screen's own coordinates, never outside it. */
  const at = (e: { clientX: number; clientY: number }) => {
    const r = picture.current?.getBoundingClientRect();
    const size = sizeNow();
    const within = (v: number, max: number) => Math.min(max, Math.max(0, Math.round(v)));
    if (!r || !size) return { x: 0, y: 0 };
    return {
      x: within(((e.clientX - r.left) / r.width) * size.width, size.width),
      y: within(((e.clientY - r.top) / r.height) * size.height, size.height),
    };
  };
  /** Where the pointer is: sent at most every MOVE_MS, and before anything that depends on it. */
  const sendMove = () => {
    const p = moved.current;
    moved.current = null;
    if (p) act({ kind: "move", ...p });
  };
  const move = (p: { x: number; y: number }) => {
    const waiting = moved.current !== null;
    moved.current = p;
    if (!waiting) setTimeout(sendMove, MOVE_MS);
  };
  /**
   * A press on the picture goes to the other screen as it happens, and so do the way the
   * pointer takes and the release (also outside the picture): a click, a double click, a
   * press that is held and a drag are then whatever they would be on one's own screen.
   */
  const press = (e: MouseEvent<HTMLElement>) => {
    if (!control.you || !live || !sizeNow() || (e.button !== 0 && e.button !== 2)) return;
    e.preventDefault();
    if (window.matchMedia("(pointer: fine)").matches) keys.current?.focus();
    const button = e.button === 2 ? "right" : "left";
    // The second press of a double click says so (the browser counts them).
    const count = e.detail === 2 || e.detail === 3 ? { count: e.detail } : {};
    const mods = [e.ctrlKey ? "Control" : "", e.metaKey ? "Meta" : "", e.altKey ? "Alt" : "", e.shiftKey ? "Shift" : ""].filter(Boolean);
    let last = at(e);
    sendMove();
    act({ kind: "down", ...last, button, ...count, ...(mods.length ? { mods } : {}) });
    const onMove = (ev: globalThis.MouseEvent) => {
      last = at(ev);
      move(last);
    };
    const end = (ev?: globalThis.MouseEvent) => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", end);
      letGo.current = null;
      sendMove();
      act({ kind: "up", ...(ev ? at(ev) : last), button, ...count });
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", end);
    letGo.current = () => end();
  };
  /** The pointer passing over the picture (menus that open when pointed at). */
  const hover = (e: MouseEvent<HTMLElement>) => {
    if (control.you && live && sizeNow() && !letGo.current) move(at(e));
  };
  /** A trackpad sends a hundred small steps a second: they go out added up, a few times a second. */
  const wheel = (e: WheelEvent<HTMLElement>) => {
    if (!control.you || !live || !sizeNow()) return;
    sendMove();
    const lines = e.deltaMode === 1 ? 40 : 1; // some browsers count lines, not pixels
    const p = at(e);
    if (scroll.current) {
      scroll.current = { ...p, dx: scroll.current.dx + e.deltaX * lines, dy: scroll.current.dy + e.deltaY * lines };
      return;
    }
    scroll.current = { ...p, dx: e.deltaX * lines, dy: e.deltaY * lines };
    setTimeout(() => {
      const s = scroll.current;
      scroll.current = null;
      if (!s) return;
      const whole = (v: number) => Math.max(-MAX_WHEEL, Math.min(MAX_WHEEL, Math.round(v)));
      if (whole(s.dx) || whole(s.dy)) act({ kind: "scroll", x: s.x, y: s.y, dx: whole(s.dx), dy: whole(s.dy) });
    }, WHEEL_MS);
  };
  /** Keys that are not characters, and shortcuts, go as keys; characters arrive as text (`typed`). */
  const key = (e: KeyboardEvent<HTMLTextAreaElement | HTMLInputElement>) => {
    if (!control.you || !live || e.nativeEvent.isComposing) return;
    const sent = sentKey({
      key: e.key,
      ctrlKey: e.ctrlKey,
      metaKey: e.metaKey,
      altKey: e.altKey,
      shiftKey: e.shiftKey,
      altGraph: e.getModifierState("AltGraph"),
    });
    if (sent === null) return;
    e.preventDefault();
    act({ kind: "key", key: sent });
  };
  /** What was typed, composed or pasted into the field since last time goes as text. */
  const typed = (e: FormEvent<HTMLTextAreaElement | HTMLInputElement>) => {
    // While an input method composes, wait for what it settles on.
    if (e.type === "input" && (e.nativeEvent as InputEvent).isComposing) return;
    const field = e.currentTarget;
    const written = field.value.slice(0, MAX_PASTE);
    field.value = "";
    if (!control.you || !live) return;
    for (let i = 0; i < written.length; i += TEXT_CHUNK) act({ kind: "type", text: written.slice(i, i + TEXT_CHUNK) });
  };

  /** The field your keys go through: hidden, or on a touch screen the one you tap. */
  const keyboard = {
    "aria-label": `Keyboard for ${bot.name}'s ${source ?? "computer"}`,
    autoCapitalize: "off",
    autoCorrect: "off",
    autoComplete: "off",
    spellCheck: false,
    onKeyDown: key,
    onInput: typed,
    onCompositionEnd: typed,
  };
  /** Giving the screen back; a step the bot handed over is then done. */
  const giveBack = async () => {
    send({ type: "control", take: false });
    if (!handoff) return;
    try {
      setProblem("");
      await api.patch(`/api/approvals/${handoff.id}`, { decision: "allow" });
    } catch (err) {
      setProblem(errorText(err));
    }
  };

  const list = tabs ?? [];
  const botTab = list.find((t) => t.active);
  const shown = list.find((t) => t.id === tab) ?? botTab;
  /** You look at another tab than the bot's. */
  const away = source === "browser" && tab !== null && shown !== undefined && shown !== botTab;
  const look = (t: BrowserTab | undefined) => {
    const id = !t || t.active ? null : t.id;
    setTab(id);
    tabNow.current = id;
    send({ type: "tab", tab: id });
  };
  const working = (runs ?? []).filter((r) => r.status === "working").length;
  const badges: Record<Part, number> = { desktop: 0, browser: list.length, agents: working };
  const where = computer?.name ?? "its computer";
  const title =
    part === "agents" ? `Agents on ${where}` : part === "desktop" ? `The desktop of ${where}` : `${bot.name}'s browser on ${where}`;

  return (
    <dialog
      ref={dialog}
      className="live-dialog"
      aria-label={`Watch ${bot.name}`}
      onClose={(e) => e.target === dialog.current && onClose()}
      // In control, Escape is a key for the other screen, not the way out of this view.
      onCancel={(e) => control.you && e.preventDefault()}
    >
      <div className="live-top">
        <fieldset className="live-switch" aria-label="What to watch">
          {PART_NAMES.map(([p, name]) => (
            <button key={p} type="button" aria-pressed={p === part} onClick={() => setPart(p)}>
              {name}
              {badges[p] ? <span className="live-badge">{badges[p]}</span> : null}
            </button>
          ))}
        </fieldset>
        {/* Always whose screen this is; the light means the picture is live. */}
        <span className={(source ? live : working > 0) ? "live-status on" : "live-status"}>{title}</span>
        <button type="button" className="round-icon dark" aria-label="Close" title="Close" onClick={onClose}>
          <Icon name="minimize" />
        </button>
      </div>
      {source === null ? (
        computer ? (
          <AgentsView bot={bot} computer={computer} first={start.agent} />
        ) : null
      ) : (
        <>
          <div className={control.you ? "live-frame controlling" : "live-frame"}>
            {source === "browser" && list.length ? (
              <>
                <TabStrip
                  bot={bot}
                  tabs={list}
                  shown={shown}
                  handed={handoff !== undefined}
                  inControl={control.you}
                  onPick={look}
                  onNew={() => send({ type: "tab.new" })}
                  onClose={(t) => send({ type: "tab.close", tab: t.id })}
                />
                <div className="live-address">
                  {control.you && shown ? (
                    <Address
                      key={`${shown.id} ${shown.url}`}
                      url={shown.url}
                      onGo={(url) => {
                        send({ type: "tab.go", url });
                        keys.current?.focus();
                      }}
                      onLeave={() => keys.current?.focus()}
                    />
                  ) : (
                    <span className="part-cut">{shown ? readableUrl(shown.url) : ""}</span>
                  )}
                  {away && !control.you ? (
                    <button type="button" className="live-follow" onClick={() => look(botTab)}>
                      Back to {bot.name}'s tab
                    </button>
                  ) : null}
                </div>
              </>
            ) : null}
            <div className={control.you ? "live-screen controlling" : "live-screen"}>
              {secret ? (
                <input {...keyboard} ref={keys} className="live-keys" type="password" tabIndex={0} />
              ) : (
                <textarea {...keyboard} ref={keys} className="live-keys" tabIndex={control.you ? 0 : -1} />
              )}
              {video ? (
                <video
                  ref={(el) => {
                    picture.current = el;
                    if (el && el.srcObject !== video) el.srcObject = video;
                  }}
                  className={live ? undefined : "stale"}
                  aria-label={`${bot.name}'s ${source}`}
                  autoPlay
                  muted
                  playsInline
                  // The first picture of this video is there: the view is live.
                  onLoadedData={() => setFresh(true)}
                  onMouseDown={press}
                  onMouseMove={hover}
                  // The right button goes to the other screen; this one's menu stays away.
                  onContextMenu={(e) => control.you && e.preventDefault()}
                  onWheel={wheel}
                />
              ) : null}
              {asks ? (
                <PageAsks
                  key={`${asks.type} ${asks.message}`}
                  dialog={asks}
                  botName={bot.name}
                  inControl={control.you}
                  onAnswer={(accept, text) => send({ type: "dialog", accept, ...(text === undefined ? {} : { text }) })}
                />
              ) : null}
              {note ? (
                <div className={video ? "live-note" : "live-empty"} role="status">
                  {note}
                </div>
              ) : null}
            </div>
          </div>
          <div className="live-bottom">
            <fieldset className="live-control" aria-label="Control">
              <button type="button" aria-pressed={!control.you} onClick={() => control.you && void giveBack()}>
                <Icon name="eye" size={18} />{" "}
                {control.you ? (handoff ? `Done, give back to ${bot.name}` : `Give back to ${bot.name}`) : "Watching"}
              </button>
              <button
                type="button"
                aria-pressed={control.you}
                disabled={(!live && !asks) || fixed || (control.held && !control.you)}
                onClick={() => !control.you && send({ type: "control", take: true })}
                title={fixed ? NO_INPUT : "Use the mouse and keyboard yourself; the bot waits"}
              >
                <Icon name="pointer" size={18} />{" "}
                {control.held && !control.you ? "Someone else is in control" : control.you ? "In control" : "Take control"}
              </button>
            </fieldset>
            {touch && control.you && live ? (
              <input
                {...keyboard}
                className="live-type"
                aria-label="Type here"
                placeholder="Type here"
                type={secret ? "password" : "text"}
                // The key next to the space bar sends Enter to the page, whatever it says.
                enterKeyHint="enter"
              />
            ) : null}
            {problem ? (
              <p className="live-hint" role="alert">
                {problem}
              </p>
            ) : word === "copied" && control.you ? (
              <p className="live-hint" role="status">
                Copied to this device.
              </p>
            ) : word === "idle" && !control.you ? (
              <p className="live-hint" role="status">
                Control went back to {bot.name} after 5 minutes without input.
              </p>
            ) : secret ? (
              <p className="live-hint">You are in a password field. What you type goes to the page only.</p>
            ) : control.you && handoff ? (
              <p className="live-hint">
                <b>{bot.name} asks: </b>
                {handoff.title}
              </p>
            ) : control.you ? (
              <p className="live-hint">You are in control. {bot.name} waits until you give it back.</p>
            ) : fixed ? (
              <p className="live-hint">{NO_INPUT}</p>
            ) : asks || (phase === "open" && state === "live") ? (
              // Also while a tab's first picture is on its way: a line that comes and goes would move the picture.
              <p className="live-hint">
                {source === "desktop"
                  ? "Every bot on this computer shares this desktop."
                  : away
                    ? `You are looking at another tab. ${bot.name} stays on its own.`
                    : `You are following ${bot.name}.`}
              </p>
            ) : null}
          </div>
        </>
      )}
    </dialog>
  );
}

/** All tabs of the bot's browser: its face marks the one it is on; in control they are yours to open and close. */
function TabStrip({
  bot,
  tabs,
  shown,
  handed,
  inControl,
  onPick,
  onNew,
  onClose,
}: {
  bot: BotDTO;
  tabs: BrowserTab[];
  shown: BrowserTab | undefined;
  /** The bot handed a step over: the tab it is on waits for you. */
  handed: boolean;
  inControl: boolean;
  onPick: (t: BrowserTab) => void;
  onNew: () => void;
  onClose: (t: BrowserTab) => void;
}) {
  return (
    <ul className="live-tabs" aria-label="Tabs">
      {tabs.map((t) => {
        const mark = siteMark(t.url);
        const need = tabNeed(t) || (handed && t.active ? "Asks you" : "");
        return (
          <li key={t.id} className={t === shown ? "on" : undefined}>
            <button type="button" className="live-tab" aria-current={t === shown} title={tabTitle(t)} onClick={() => onPick(t)}>
              <span className="site-mark" style={{ background: mark.color }} aria-hidden="true">
                {mark.letter}
              </span>
              <span className="part-cut">{tabTitle(t)}</span>
              {t.active ? (
                <span className="live-tab-bot" role="img" aria-label={`${bot.name} is here`}>
                  <BotMark bot={bot} size={16} still decorative />
                </span>
              ) : null}
              {need ? <span className="part-dot need" role="img" aria-label={need} /> : null}
            </button>
            {inControl ? (
              <button type="button" className="live-tab-close" aria-label={`Close ${tabTitle(t)}`} onClick={() => onClose(t)}>
                <Icon name="close" size={14} />
              </button>
            ) : null}
          </li>
        );
      })}
      {inControl ? (
        <li className="live-plus">
          <button type="button" aria-label="New tab" title="New tab" onClick={onNew}>
            <Icon name="plus" size={16} />
          </button>
        </li>
      ) : null}
    </ul>
  );
}

/** The address of the tab you use: type another and press Enter. */
function Address({ url, onGo, onLeave }: { url: string; onGo: (url: string) => void; onLeave: () => void }) {
  const [text, setText] = useState(readableUrl(url));
  const [wrong, setWrong] = useState(false);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const to = typedUrl(text);
        setWrong(!to);
        if (to) onGo(to);
      }}
    >
      <input
        aria-label="Address"
        className="live-field"
        value={text}
        placeholder="Type an address, like example.com"
        autoCapitalize="off"
        autoCorrect="off"
        autoComplete="off"
        spellCheck={false}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => {
          setText(e.target.value);
          setWrong(false);
        }}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          setText(readableUrl(url));
          onLeave();
        }}
      />
      {wrong ? <span role="alert">That is not a web address.</span> : null}
    </form>
  );
}

/** What a page asks with a dialog of its own (alert, confirm, prompt): in control, you answer it. */
function PageAsks({
  dialog: d,
  botName,
  inControl,
  onAnswer,
}: {
  dialog: PageDialog;
  botName: string;
  inControl: boolean;
  onAnswer: (accept: boolean, text?: string) => void;
}) {
  const [value, setValue] = useState(d.value ?? "");
  return (
    <form
      className="live-ask"
      aria-label="The page asks"
      onKeyDown={(e) => {
        if (e.key === "Escape" && inControl) onAnswer(false);
      }}
      onSubmit={(e) => {
        e.preventDefault();
        onAnswer(true, d.type === "prompt" ? value : undefined);
      }}
    >
      <div className="live-ask-top">
        <span>{d.site ? `${d.site} ${d.type === "alert" ? "says" : "asks"}` : d.type === "alert" ? "The page says" : "The page asks"}</span>
        <span className="live-ask-text">{d.type === "beforeunload" ? "Leave this page? Changes may not be saved." : d.message}</span>
      </div>
      {d.type === "prompt" && inControl ? (
        <input
          className="live-ask-field"
          aria-label="Your answer"
          // biome-ignore lint/a11y/noAutofocus: the page stands still until this is answered
          autoFocus
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
      ) : null}
      {inControl ? (
        <div className="live-ask-bar">
          {d.type === "alert" ? null : (
            <button type="button" className="live-ask-btn" onClick={() => onAnswer(false)}>
              Cancel
            </button>
          )}
          <button
            type="submit"
            className="live-ask-btn ok"
            // biome-ignore lint/a11y/noAutofocus: Enter answers, as in any dialog
            autoFocus={d.type !== "prompt"}
          >
            {d.type === "beforeunload" ? "Leave" : "OK"}
          </button>
        </div>
      ) : (
        <span className="live-hint">{botName} answers it, or take control to answer it yourself.</span>
      )}
    </form>
  );
}
