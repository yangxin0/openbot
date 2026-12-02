import { type FormEvent, type KeyboardEvent, type MouseEvent, useEffect, useRef, useState, type WheelEvent } from "react";
import type { ApprovalDTO, BotDTO, ComputerDTO } from "../../shared/api.ts";
import type { FocusField, PageDialog, ViewState } from "../../shared/protocol.ts";
import { api, errorText } from "../api.ts";
import { Icon } from "../icons.tsx";
import { sentKey } from "../live-keys.ts";
import { useStore } from "../store.ts";
import { copy } from "../ui.tsx";

type Source = "browser" | "desktop";
/** connecting: the first try; lost: the view ended or broke and is tried again; ended: for good. */
type Phase = "connecting" | "open" | "lost" | "ended";

interface Frame {
  src: string;
  width: number;
  height: number;
}

/** Where the pointer is goes out at most this often. */
const MOVE_MS = 40;
/** One wheel message at most this often, and no more scrolling in one than the server takes. */
const WHEEL_MS = 60;
const MAX_WHEEL = 5000;
/** The server takes this much text at a time; a paste longer than a few of these is cut. */
const TEXT_CHUNK = 2000;
const MAX_PASTE = 20_000;

const NO_INPUT = "This computer does not let OpenBot use its mouse and keyboard.";

/** What a computer can show: its browser, its desktop, or neither. */
export function viewSources(computer: ComputerDTO | null): Source[] {
  const caps = computer?.capabilities;
  if (!computer?.online || !caps?.view) return [];
  return [...(caps.browser ? (["browser"] as const) : []), ...(caps.desktop?.screen ? (["desktop"] as const) : [])];
}

/**
 * Watch the bot's browser or desktop live, and take over the mouse and
 * keyboard (for a login, an MFA prompt). The bot's actions there wait while
 * you are in control.
 *
 * The middle always shows a live picture or the reason there is none (the
 * canvas's "Watching a bot work" board): a picture that is not live stays,
 * dimmed, under the reason, and the view comes back by itself after a lost
 * connection, a restarted browser or a computer that reconnects.
 */
export function LiveView({
  bot,
  sources,
  watchOnly,
  take,
  onClose,
}: {
  bot: BotDTO;
  sources: Source[];
  /** A desktop that takes no input from OpenBot: it can be watched, not controlled. */
  watchOnly: boolean;
  /** Opened from a step the bot handed over: its screen is yours at once. */
  take?: ApprovalDTO;
  onClose: () => void;
}) {
  const asked: Source = take?.input.screen === "desktop" ? "desktop" : "browser";
  const [source, setSource] = useState<Source>(take && sources.includes(asked) ? asked : sources[0]);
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
  const [frame, setFrame] = useState<Frame | null>(null);
  /** A picture arrived since this connection started (an older one is not live). */
  const [fresh, setFresh] = useState(false);
  const [phase, setPhase] = useState<Phase>("connecting");
  const [state, setState] = useState<ViewState>("live");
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
  const picture = useRef<HTMLImageElement>(null);
  const moved = useRef<{ x: number; y: number } | null>(null);
  /** Ends a drag that is still going when the view closes. */
  const letGo = useRef<(() => void) | null>(null);
  useEffect(() => () => letGo.current?.(), []);
  const dialog = useRef<HTMLDialogElement>(null);
  // What can be watched stays offered while the computer reconnects (it offers nothing then),
  // and a bot that moved to a computer without this source shows what the new one has.
  const [known, setKnown] = useState(sources);
  const offered = sources.join();
  // biome-ignore lint/correctness/useExhaustiveDependencies: `offered` is `sources` by value
  useEffect(() => {
    if (sources.length) setKnown(sources);
  }, [offered]);
  useEffect(() => {
    if (known.length && !known.includes(source)) setSource(known[0]);
  }, [known, source]);
  useEffect(() => {
    const d = dialog.current;
    if (d && !d.open) d.showModal();
  }, []);

  useEffect(() => {
    setFrame(null);
    setFresh(false);
    setPhase("connecting");
    setState("live");
    setDialogAsks(null);
    setReason("");
    setControl({ you: false, held: false });
    let left = false;
    let tries = 0;
    let again: ReturnType<typeof setTimeout> | undefined;
    const connect = () => {
      const socket = new WebSocket(
        `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/bots/${bot.id}/view?source=${source}`,
      );
      ws.current = socket;
      // The server said that waiting will not help.
      let final = false;
      socket.onmessage = (ev) => {
        const m = JSON.parse(String(ev.data));
        if (m.type === "started") {
          tries = 0;
          setPhase("open");
          setState("live");
          setDialogAsks(null);
          setFresh(false);
          setReason("");
          if (takeAtOnce.current) socket.send(JSON.stringify({ type: "control", take: true }));
          takeAtOnce.current = false;
        } else if (m.type === "frame") {
          setFrame({ src: `data:${m.mime};base64,${m.data}`, width: m.width, height: m.height });
          setFresh(true);
        } else if (m.type === "state") {
          setState(m.state);
          setDialogAsks(m.dialog ?? null);
          // A browser that closed has no picture any more; the next one is a first picture again.
          if (m.state === "no-browser") {
            setFrame(null);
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
      socket.onclose = () => {
        if (left || ws.current !== socket) return;
        setControl({ you: false, held: false });
        if (final) return setPhase("ended");
        // Ended for a reason that can pass, or the connection broke: try again, less and less often.
        setPhase("lost");
        again = setTimeout(connect, Math.min(10_000, 1500 * 2 ** tries++));
      };
    };
    connect();
    return () => {
      left = true;
      clearTimeout(again);
      ws.current?.close();
    };
  }, [bot.id, source]);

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
                : fresh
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
  /** A point on the picture in the page's or screen's own coordinates, never outside it. */
  const at = (e: { clientX: number; clientY: number }) => {
    const r = picture.current?.getBoundingClientRect();
    const within = (v: number, max: number) => Math.min(max, Math.max(0, Math.round(v)));
    if (!r || !frame) return { x: 0, y: 0 };
    return {
      x: within(((e.clientX - r.left) / r.width) * frame.width, frame.width),
      y: within(((e.clientY - r.top) / r.height) * frame.height, frame.height),
    };
  };
  /** Where the pointer is: sent at most every MOVE_MS, and before anything that depends on it. */
  const sendMove = () => {
    const p = moved.current;
    moved.current = null;
    if (p) send({ type: "input", input: { kind: "move", ...p } });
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
  const press = (e: MouseEvent<HTMLImageElement>) => {
    if (!control.you || !live || !frame || (e.button !== 0 && e.button !== 2)) return;
    e.preventDefault();
    if (window.matchMedia("(pointer: fine)").matches) keys.current?.focus();
    const button = e.button === 2 ? "right" : "left";
    // The second press of a double click says so (the browser counts them).
    const count = e.detail === 2 || e.detail === 3 ? { count: e.detail } : {};
    const mods = [e.ctrlKey ? "Control" : "", e.metaKey ? "Meta" : "", e.altKey ? "Alt" : "", e.shiftKey ? "Shift" : ""].filter(Boolean);
    let last = at(e);
    sendMove();
    send({ type: "input", input: { kind: "down", ...last, button, ...count, ...(mods.length ? { mods } : {}) } });
    const onMove = (ev: globalThis.MouseEvent) => {
      last = at(ev);
      move(last);
    };
    const end = (ev?: globalThis.MouseEvent) => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", end);
      letGo.current = null;
      sendMove();
      send({ type: "input", input: { kind: "up", ...(ev ? at(ev) : last), button, ...count } });
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", end);
    letGo.current = () => end();
  };
  /** The pointer passing over the picture (menus that open when pointed at). */
  const hover = (e: MouseEvent<HTMLImageElement>) => {
    if (control.you && live && frame && !letGo.current) move(at(e));
  };
  /** A trackpad sends a hundred small steps a second: they go out added up, a few times a second. */
  const wheel = (e: WheelEvent<HTMLImageElement>) => {
    if (!control.you || !live || !frame) return;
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
      if (whole(s.dx) || whole(s.dy)) send({ type: "input", input: { kind: "scroll", x: s.x, y: s.y, dx: whole(s.dx), dy: whole(s.dy) } });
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
    send({ type: "input", input: { kind: "key", key: sent } });
  };
  /** What was typed, composed or pasted into the field since last time goes as text. */
  const typed = (e: FormEvent<HTMLTextAreaElement | HTMLInputElement>) => {
    // While an input method composes, wait for what it settles on.
    if (e.type === "input" && (e.nativeEvent as InputEvent).isComposing) return;
    const field = e.currentTarget;
    const written = field.value.slice(0, MAX_PASTE);
    field.value = "";
    if (!control.you || !live) return;
    for (let i = 0; i < written.length; i += TEXT_CHUNK)
      send({ type: "input", input: { kind: "type", text: written.slice(i, i + TEXT_CHUNK) } });
  };

  /** The field your keys go through: hidden, or on a touch screen the one you tap. */
  const keyboard = {
    "aria-label": `Keyboard for ${bot.name}'s ${source}`,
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

  return (
    <dialog
      ref={dialog}
      className="live-dialog"
      aria-label={`Watch ${bot.name}`}
      onClose={onClose}
      // In control, Escape is a key for the other screen, not the way out of this view.
      onCancel={(e) => control.you && e.preventDefault()}
    >
      <div className="live-top">
        {known.length > 1 ? (
          <fieldset className="live-switch" aria-label="What to watch">
            {known.map((s) => (
              <button key={s} type="button" aria-pressed={s === source} onClick={() => setSource(s)}>
                {s === "browser" ? "Browser" : "Desktop"}
              </button>
            ))}
          </fieldset>
        ) : (
          <span />
        )}
        {/* Always whose screen this is; the light means the picture is live. */}
        <span className={live ? "live-status on" : "live-status"}>
          {bot.name}'s {source}
        </span>
        <button type="button" className="round-icon dark" aria-label="Close" title="Close" onClick={onClose}>
          <Icon name="minimize" />
        </button>
      </div>
      <div className={control.you ? "live-screen controlling" : "live-screen"}>
        {secret ? (
          <input {...keyboard} ref={keys} className="live-keys" type="password" tabIndex={0} />
        ) : (
          <textarea {...keyboard} ref={keys} className="live-keys" tabIndex={control.you ? 0 : -1} />
        )}
        {frame ? (
          <img
            ref={picture}
            className={live ? undefined : "stale"}
            src={frame.src}
            alt={`${bot.name}'s ${source}`}
            draggable={false}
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
            onAnswer={(accept, text) => send({ type: "input", input: { kind: "dialog", accept, ...(text === undefined ? {} : { text }) } })}
          />
        ) : null}
        {note ? (
          <div className={frame ? "live-note" : "live-empty"} role="status">
            {note}
          </div>
        ) : null}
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
          <p className="live-hint">Click and type on the picture; {bot.name} waits until you give it back.</p>
        ) : fixed ? (
          <p className="live-hint">{NO_INPUT}</p>
        ) : null}
      </div>
    </dialog>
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
