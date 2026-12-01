import { type CSSProperties, type ReactNode, useEffect, useRef } from "react";
import type { ComputerDTO } from "../shared/api.ts";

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
      onClose={onClose}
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

/** Colors to pick for a bot's picture (any #rrggbb also works). */
export const PICTURE_COLORS = [
  "#1d1d1f",
  "#a0673a",
  "#f0303f",
  "#ff6a13",
  "#f59e0b",
  "#f2c200",
  "#16b364",
  "#12a594",
  "#1e7cf2",
  "#8b5cf6",
  "#ec4899",
  "#8e8e93",
];

/** How light a color is (0 black, 1 white). */
function luminance(hex: string): number {
  const n = Number.parseInt(hex.replace("#", ""), 16);
  if (Number.isNaN(n)) return 0.5;
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Dark text on light colors (yellow, amber), white on the rest. */
export function onColor(hex: string): string {
  return luminance(hex) > 0.45 ? "#1d1d1f" : "#fff";
}

/** The bot's color for its chat: your messages, the send button, focus rings. */
export const accentStyle = (color: string) => ({ "--accent": color, "--on-accent": onColor(color) }) as CSSProperties;

/** The outline of each picture shape, in a 100×100 box. */
const SHAPE_SVG: Record<string, ReactNode> = {
  circle: <circle cx="50" cy="50" r="46" />,
  rounded: <rect x="6" y="6" width="88" height="88" rx="28" />,
  hexagon: <path d="M50 5 89 27.5v45L50 95 11 72.5v-45Z" strokeWidth="9" strokeLinejoin="round" />,
  diamond: <rect x="20" y="20" width="60" height="60" rx="16" transform="rotate(45 50 50)" />,
  flower: (
    <>
      <circle cx="50" cy="27" r="23" />
      <circle cx="73" cy="50" r="23" />
      <circle cx="50" cy="73" r="23" />
      <circle cx="27" cy="50" r="23" />
      <circle cx="50" cy="50" r="26" />
    </>
  ),
  cloud: (
    <>
      <circle cx="32" cy="58" r="24" />
      <circle cx="56" cy="40" r="30" />
      <circle cx="72" cy="62" r="22" />
      <rect x="32" y="56" width="40" height="28" />
    </>
  ),
  shield: <path d="M50 5 89 18v31c0 24-16 40-39 46C27 89 11 73 11 49V18Z" />,
  capsule: <rect x="4" y="20" width="92" height="60" rx="30" />,
  burst: (
    <path
      d="M50 4 61 17 77 11 79 28 95 33 87 48 95 63 79 69 77 86 61 81 50 94 39 81 23 86 21 69 5 63 13 48 5 33 21 28 23 11 39 17Z"
      strokeWidth="6"
      strokeLinejoin="round"
    />
  ),
  octagon: <path d="M33 5h34l28 28v34L67 95H33L5 67V33Z" strokeWidth="8" strokeLinejoin="round" />,
  leaf: <path d="M34 6h60v60c0 15.5-12.5 28-28 28H6V34C6 18.5 18.5 6 34 6Z" />,
  ticket: (
    <path d="M18 14h64a12 12 0 0 1 12 12v12a12 12 0 0 0 0 24v12a12 12 0 0 1-12 12H18A12 12 0 0 1 6 74V62a12 12 0 0 0 0-24V26a12 12 0 0 1 12-12Z" />
  ),
};

/** A bot's picture: its shape in its color, with two eyes. */
export function BotMark({ name, color, shape = "circle", size = 22 }: { name: string; color: string; shape?: string; size?: number }) {
  const eyes = onColor(color) === "#fff" ? "#fff" : "#1d1d1f";
  return (
    <svg
      className={luminance(color) < 0.03 ? "botmark deep" : "botmark"}
      width={size}
      height={size}
      viewBox="0 0 100 100"
      role="img"
      aria-label={name}
    >
      <g fill={color} stroke={color}>
        {SHAPE_SVG[shape] ?? SHAPE_SVG.circle}
      </g>
      <g fill={eyes}>
        <circle cx="38" cy="50" r="7.5" />
        <circle cx="62" cy="50" r="7.5" />
      </g>
    </svg>
  );
}

/** A person: their initials on grey. */
export function UserMark({ name, size = 32 }: { name: string; size?: number }) {
  const letters = name.trim().slice(0, 2).toUpperCase() || "?";
  return (
    <span className="usermark" style={{ width: size, height: size, fontSize: size * 0.38 }} aria-hidden="true">
      {letters}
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

export function copy(text: string) {
  void navigator.clipboard?.writeText(text);
}
