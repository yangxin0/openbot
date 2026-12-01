import { type KeyboardEvent, type MouseEvent, useEffect, useRef, useState, type WheelEvent } from "react";
import type { BotDTO, ComputerDTO } from "../../shared/api.ts";
import { Icon } from "../icons.tsx";

type Source = "browser" | "desktop";

interface Frame {
  src: string;
  width: number;
  height: number;
}

/** Keys sent as keys (the rest of what you type goes as text). */
const SPECIAL = new Set([
  "Enter",
  "Backspace",
  "Tab",
  "Escape",
  "Delete",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);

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
 */
export function LiveView({ bot, sources, onClose }: { bot: BotDTO; sources: Source[]; onClose: () => void }) {
  const [source, setSource] = useState<Source>(sources[0]);
  const [frame, setFrame] = useState<Frame | null>(null);
  const [status, setStatus] = useState("Connecting…");
  const [control, setControl] = useState<{ you: boolean; held: boolean }>({ you: false, held: false });
  const ws = useRef<WebSocket | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = dialog.current;
    if (d && !d.open) d.showModal();
  }, []);

  useEffect(() => {
    setFrame(null);
    setStatus("Connecting…");
    setControl({ you: false, held: false });
    const socket = new WebSocket(
      `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/bots/${bot.id}/view?source=${source}`,
    );
    ws.current = socket;
    socket.onmessage = (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.type === "started") setStatus("Waiting for the first picture…");
      else if (m.type === "frame") {
        setFrame({ src: `data:${m.mime};base64,${m.data}`, width: m.width, height: m.height });
        setStatus("Live");
      } else if (m.type === "control") setControl({ you: m.you, held: m.held });
      else if (m.type === "end") setStatus(m.reason);
    };
    socket.onclose = () => setStatus((s) => (s === "Live" || s.startsWith("Waiting") || s === "Connecting…" ? "The view closed." : s));
    return () => socket.close();
  }, [bot.id, source]);

  const send = (msg: unknown) => ws.current?.readyState === WebSocket.OPEN && ws.current.send(JSON.stringify(msg));
  /** A point on the picture in the page's or screen's own coordinates. */
  const at = (e: { clientX: number; clientY: number; currentTarget: Element }) => {
    const r = e.currentTarget.getBoundingClientRect();
    return {
      x: Math.round(((e.clientX - r.left) / r.width) * (frame?.width ?? 0)),
      y: Math.round(((e.clientY - r.top) / r.height) * (frame?.height ?? 0)),
    };
  };
  const click = (e: MouseEvent<HTMLImageElement>, button: "left" | "right") => {
    if (!control.you || !frame) return;
    e.preventDefault();
    area.current?.focus();
    send({ type: "input", input: { kind: "click", ...at(e), button } });
  };
  const wheel = (e: WheelEvent<HTMLImageElement>) => {
    if (!control.you || !frame) return;
    send({ type: "input", input: { kind: "scroll", ...at(e), dx: Math.round(e.deltaX), dy: Math.round(e.deltaY) } });
  };
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!control.you) return;
    const combo = (e.ctrlKey || e.metaKey) && e.key.length === 1;
    if (SPECIAL.has(e.key) || combo) {
      e.preventDefault();
      const mods = [e.ctrlKey ? "Control" : "", e.metaKey ? "Meta" : "", e.altKey ? "Alt" : "", e.shiftKey && combo ? "Shift" : ""].filter(
        Boolean,
      );
      send({ type: "input", input: { kind: "key", key: [...mods, e.key].join("+") } });
    } else if (e.key.length === 1 && !e.altKey) {
      e.preventDefault();
      send({ type: "input", input: { kind: "type", text: e.key } });
    }
  };

  return (
    <dialog ref={dialog} className="live-dialog" aria-label={`Watch ${bot.name}`} onClose={onClose}>
      <div className="live-top">
        {sources.length > 1 ? (
          <fieldset className="live-switch" aria-label="What to watch">
            {sources.map((s) => (
              <button key={s} type="button" aria-pressed={s === source} onClick={() => setSource(s)}>
                {s === "browser" ? "Browser" : "Desktop"}
              </button>
            ))}
          </fieldset>
        ) : (
          <span />
        )}
        <span className={status === "Live" ? "live-status on" : "live-status"}>
          {status === "Live" ? `${bot.name}'s ${source}` : status}
        </span>
        <button type="button" className="round-icon dark" aria-label="Close" title="Close" onClick={onClose}>
          <Icon name="minimize" />
        </button>
      </div>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the picture takes keys while you control it */}
      <div ref={area} className={control.you ? "live-screen controlling" : "live-screen"} tabIndex={control.you ? 0 : -1} onKeyDown={key}>
        {frame ? (
          // biome-ignore lint/a11y/useKeyWithClickEvents: keys go to the surrounding area
          <img
            src={frame.src}
            alt={`${bot.name}'s ${source}`}
            draggable={false}
            onClick={(e) => click(e, "left")}
            onContextMenu={(e) => click(e, "right")}
            onWheel={wheel}
          />
        ) : (
          <div className="live-empty">{status}</div>
        )}
      </div>
      <div className="live-bottom">
        <fieldset className="live-control" aria-label="Control">
          <button type="button" aria-pressed={!control.you} onClick={() => control.you && send({ type: "control", take: false })}>
            <Icon name="eye" size={18} /> {control.you ? `Give back to ${bot.name}` : "Watching"}
          </button>
          <button
            type="button"
            aria-pressed={control.you}
            disabled={!frame || (control.held && !control.you)}
            onClick={() => !control.you && send({ type: "control", take: true })}
            title="Use the mouse and keyboard yourself; the bot waits"
          >
            <Icon name="pointer" size={18} />{" "}
            {control.held && !control.you ? "Someone else is in control" : control.you ? "In control" : "Take control"}
          </button>
        </fieldset>
        {control.you ? <p className="live-hint">Click and type on the picture; {bot.name} waits until you give it back.</p> : null}
      </div>
    </dialog>
  );
}
