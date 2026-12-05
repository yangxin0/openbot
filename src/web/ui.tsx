import { type CSSProperties, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ComputerDTO } from "../shared/api.ts";
import { BRAND, CREW, DROP, eyeRects, FACE } from "../shared/brand.ts";
import { luminance } from "../shared/pictures.ts";
import { BotPicture, type Mood, type PictureSource } from "./pictures.tsx";

/** Three hopping dots: a bot is working (still with reduced motion). */
export function Working({ label = "Working" }: { label?: string }) {
  return (
    <span className="working" role="img" aria-label={label} title={label}>
      <i />
      <i />
      <i />
    </span>
  );
}

export function Led({ on, title }: { on: boolean; title?: string }) {
  return <span className={on ? "led on" : "led"} role="img" aria-label={title ?? (on ? "online" : "offline")} title={title} />;
}

export function osLabel(c: Pick<ComputerDTO, "platform" | "arch">): string {
  const os = c.platform === "darwin" ? "macOS" : c.platform === "win32" ? "Windows" : c.platform === "linux" ? "Linux" : (c.platform ?? "");
  return [os, c.arch].filter(Boolean).join(" ");
}

export function timeAgo(ms: number | null): string {
  if (!ms) return "never";
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(ms).toLocaleDateString();
}

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  return (
    // Escape closes a modal dialog natively; the click only handles the backdrop.
    // biome-ignore lint/a11y/useKeyWithClickEvents: keyboard users close with Escape
    <dialog
      ref={ref}
      className={wide ? "modal wide" : "modal"}
      // React passes on the close of a dialog inside this one; only its own counts.
      onClose={(e) => e.target === ref.current && onClose()}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
    >
      <div className="modal-head">
        <h2>{title}</h2>
        <button type="button" className="icon" aria-label="Close" onClick={onClose}>
          ×
        </button>
      </div>
      {children}
    </dialog>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the control is passed as a child
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint ? <span className="field-hint">{hint}</span> : null}
    </label>
  );
}

/** Dark text on light colors (yellow, lime), white on the rest. */
export function onColor(hex: string): string {
  return luminance(hex) > 0.4 ? "#1a2130" : "#fff";
}

/** The bot's color for its chat: its cable, its name, focus rings. */
export const accentStyle = (color: string) => ({ "--bot": color, "--on-bot": onColor(color) }) as CSSProperties;

/** A bot's picture with its mood from a run state (or a mood given directly). */
export function BotMark({
  bot,
  size = 22,
  state,
  mood,
  still,
  decorative,
}: {
  bot: PictureSource;
  size?: number;
  state?: string;
  mood?: Mood;
  still?: boolean;
  decorative?: boolean;
}) {
  const m: Mood = mood ?? (state === "running" ? "working" : state === "waiting_approval" ? "waiting" : "idle");
  return <BotPicture bot={bot} size={size} mood={m} still={still} decorative={decorative} />;
}

/** A person: their initials on grey. */
/** Muted colours for people, so bots keep the bright ones. */
const PERSON_COLORS = ["#3f7d60", "#3b6fd8", "#b4572e", "#7a6a9a", "#9a7b2f", "#4a7f8c"];

/** A person: their initial on a muted colour of their own. */
export function UserMark({ name, size = 32 }: { name: string; size?: number }) {
  const letter = [...name.trim()][0]?.toUpperCase() ?? "?";
  let seed = 0;
  for (const ch of name) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
  return (
    <span
      className="usermark"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.41), background: PERSON_COLORS[seed % PERSON_COLORS.length] }}
      aria-hidden="true"
    >
      {letter}
    </span>
  );
}

/**
 * A small menu under a button. Closes on a choice, a click elsewhere or Escape.
 * `align` puts it under the button's left or right edge, or above it ("up").
 */
export function Menu({ onClose, align = "left", children }: { onClose: () => void; align?: "left" | "right" | "up"; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const down = (e: MouseEvent) => {
      if (ref.current && !ref.current.parentElement?.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("mousedown", down);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("mousedown", down);
      document.removeEventListener("keydown", key);
    };
  }, [onClose]);
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes it (above)
    <div ref={ref} className={`menu ${align}`} role="menu" onClick={onClose}>
      {children}
    </div>
  );
}

/**
 * A menu where you right-clicked (the canvas's "Right-click on a bot" board): at the pointer,
 * kept inside the window. A choice, a click elsewhere, Escape, or the window changing closes
 * it. It is drawn at the end of the page, over everything, and never moves the window.
 */
export function ContextMenu({
  at,
  label,
  onClose,
  children,
}: {
  at: { x: number; y: number };
  label: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState(at);
  useLayoutEffect(() => {
    const box = ref.current?.getBoundingClientRect();
    if (!box) return;
    const EDGE = 8;
    setPlace({
      x: Math.max(EDGE, Math.min(at.x, window.innerWidth - box.width - EDGE)),
      y: Math.max(EDGE, Math.min(at.y, window.innerHeight - box.height - EDGE)),
    });
  }, [at.x, at.y]);
  useEffect(() => {
    // A menu that opened beside one of its entries is part of it.
    const down = (e: MouseEvent) => {
      if (!(e.target as Element).closest?.(".menu.context")) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      onClose();
    };
    document.addEventListener("mousedown", down, true);
    document.addEventListener("keydown", key, true);
    window.addEventListener("blur", onClose);
    window.addEventListener("resize", onClose);
    return () => {
      document.removeEventListener("mousedown", down, true);
      document.removeEventListener("keydown", key, true);
      window.removeEventListener("blur", onClose);
      window.removeEventListener("resize", onClose);
    };
  }, [onClose]);
  return createPortal(
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes it (above)
    <div
      ref={ref}
      className="menu context"
      role="menu"
      aria-label={label}
      style={{ left: place.x, top: place.y }}
      onClick={onClose}
      onContextMenu={(e) => e.preventDefault()}
    >
      {children}
    </div>,
    document.body,
  );
}

/**
 * An entry of a menu at the pointer that opens a second menu beside it, when it is pointed at
 * or clicked: to its right, or to its left where the window ends. Pointing at another entry
 * closes it; a choice in it closes the whole menu.
 */
export function SubMenu({ name, trigger, children }: { name: string; trigger: ReactNode; children: ReactNode }) {
  const entry = useRef<HTMLButtonElement>(null);
  const sub = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<{ x: number; y: number } | null>(null);
  useLayoutEffect(() => {
    const at = entry.current?.getBoundingClientRect();
    const box = sub.current?.getBoundingClientRect();
    if (!open || !at || !box) return setPlace(null);
    const EDGE = 8;
    const right = at.right - 2;
    setPlace({
      x: right + box.width + EDGE <= window.innerWidth ? right : Math.max(EDGE, at.left + 2 - box.width),
      y: Math.max(EDGE, Math.min(at.top - 7, window.innerHeight - box.height - EDGE)),
    });
  }, [open]);
  useEffect(() => {
    const menu = entry.current?.parentElement;
    if (!open || !menu) return;
    const over = (e: Event) => {
      const other = (e.target as Element).closest?.('[role^="menuitem"]');
      if (other && other !== entry.current && other.parentElement === menu) setOpen(false);
    };
    menu.addEventListener("mouseover", over);
    return () => menu.removeEventListener("mouseover", over);
  }, [open]);
  return (
    <>
      <button
        ref={entry}
        type="button"
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={open}
        className={open ? "at" : undefined}
        onMouseEnter={() => setOpen(true)}
        onClick={(e) => {
          // Opening the second menu is no choice: the first one stays.
          e.stopPropagation();
          setOpen(true);
        }}
      >
        {trigger}
      </button>
      {open
        ? createPortal(
            <div
              ref={sub}
              className="menu context sub"
              role="menu"
              aria-label={name}
              style={place ? { left: place.x, top: place.y } : { left: 0, top: 0, visibility: "hidden" }}
              onContextMenu={(e) => e.preventDefault()}
            >
              {children}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

// The app also runs on plain HTTP (a server on a private network), where browsers leave out
// crypto.randomUUID and navigator.clipboard. test/plain-http.test.ts keeps it that way.

/** Copies text; on plain HTTP, where navigator.clipboard is missing, with the older copy command. */
export function copy(text: string) {
  if (navigator.clipboard) {
    void navigator.clipboard.writeText(text).catch(() => copyByCommand(text));
    return;
  }
  copyByCommand(text);
}

function copyByCommand(text: string) {
  const before = document.activeElement as HTMLElement | null;
  const field = document.createElement("textarea");
  field.value = text;
  field.setAttribute("readonly", "");
  field.style.position = "fixed";
  field.style.opacity = "0";
  // Inside an open modal dialog: everything outside it is inert and cannot take focus.
  (before?.closest("dialog") ?? document.body).append(field);
  // The copy command copies the focused selection.
  field.focus();
  field.select();
  document.execCommand("copy");
  field.remove();
  before?.focus();
}

/** An id for something that lives only in this page (works on plain HTTP, unlike crypto.randomUUID). */
export function localId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** OpenBot's app icon (src/shared/brand.ts): three bots on a light tile; at 32 px and below, one with bigger eyes. */
export function AppMark({ size }: { size: number }) {
  const small = size <= 32;
  const eyes = (kind: "normal" | "big", face: { x: number; y: number }) => (
    <g transform={`translate(${face.x} ${face.y})`} fill={BRAND.eye}>
      {eyeRects(kind).map((e) => (
        <rect key={e.x} x={e.x} y={e.y} width={e.w} height={e.h} rx={e.r} transform={`rotate(-10 ${e.pivot} 0)`} />
      ))}
    </g>
  );
  return (
    <svg className="app-mark" width={size} height={size} viewBox="0 0 100 100" aria-hidden="true">
      <rect width="100" height="100" rx="22.4" fill={BRAND.tile} />
      {small ? (
        <g transform="translate(12 10) scale(.76)">
          <path fill={BRAND.body} d={DROP} />
          {eyes("big", FACE)}
        </g>
      ) : (
        <>
          <rect x="0.5" y="0.5" width="99" height="99" rx="22" fill="none" stroke={BRAND.edge} />
          {CREW.map((c) => (
            <g key={c.color} transform={c.transform}>
              <path fill={c.color} d={c.d} />
              {eyes("normal", c.face)}
            </g>
          ))}
        </>
      )}
    </svg>
  );
}
