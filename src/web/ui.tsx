import { type CSSProperties, type ReactNode, useEffect, useRef } from "react";
import type { ComputerDTO } from "../shared/api.ts";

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
  "#2b3240",
  "#3047d1",
  "#1d8fe1",
  "#0f9e8f",
  "#2e9a4f",
  "#7aa619",
  "#e3a008",
  "#e8590c",
  "#d6363c",
  "#c2367f",
  "#7048e8",
  "#7b8597",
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

/** Dark text on light colors (yellow, lime), white on the rest. */
export function onColor(hex: string): string {
  return luminance(hex) > 0.4 ? "#1a2130" : "#fff";
}

/** The bot's color for its chat: its cable, its name, focus rings. */
export const accentStyle = (color: string) => ({ "--bot": color, "--on-bot": onColor(color) }) as CSSProperties;

/**
 * The machines a bot's picture can be, in a 100×100 box: the body (in the
 * bot's color), small details (drawn like the eyes, fainter) and where the
 * two LED eyes sit.
 */
const MACHINES: Record<string, { body: ReactNode; detail?: ReactNode; eyes: [number, number, number]; r?: number }> = {
  screen: {
    body: (
      <>
        <rect x="6" y="10" width="88" height="62" rx="15" />
        <rect x="43" y="70" width="14" height="12" />
        <rect x="27" y="80" width="46" height="9" rx="4.5" />
      </>
    ),
    eyes: [38, 62, 41],
  },
  laptop: {
    body: (
      <>
        <rect x="14" y="14" width="72" height="52" rx="11" />
        <rect x="4" y="69" width="92" height="12" rx="6" />
      </>
    ),
    eyes: [40, 60, 40],
  },
  terminal: {
    body: <rect x="6" y="12" width="88" height="76" rx="15" />,
    detail: (
      <>
        <circle cx="19" cy="25" r="3.4" />
        <circle cx="30" cy="25" r="3.4" />
        <circle cx="41" cy="25" r="3.4" />
      </>
    ),
    eyes: [38, 62, 56],
  },
  phone: {
    body: <rect x="25" y="4" width="50" height="92" rx="15" />,
    detail: <rect x="42" y="11" width="16" height="4" rx="2" />,
    eyes: [40, 60, 48],
    r: 6.5,
  },
  robot: {
    body: (
      <>
        <rect x="47" y="10" width="6" height="18" rx="3" />
        <circle cx="50" cy="10" r="7" />
        <rect x="3" y="46" width="12" height="22" rx="5" />
        <rect x="85" y="46" width="12" height="22" rx="5" />
        <rect x="11" y="26" width="78" height="64" rx="20" />
      </>
    ),
    eyes: [37, 63, 57],
  },
  tv: {
    body: (
      <>
        <path d="M50 28 33 8M50 28 67 8" fill="none" strokeWidth="6" strokeLinecap="round" />
        <rect x="6" y="26" width="88" height="64" rx="17" />
      </>
    ),
    eyes: [38, 62, 58],
  },
  server: {
    body: <rect x="16" y="5" width="68" height="90" rx="13" />,
    detail: (
      <>
        <rect x="28" y="64" width="44" height="5" rx="2.5" />
        <rect x="28" y="76" width="44" height="5" rx="2.5" />
      </>
    ),
    eyes: [39, 61, 34],
  },
  chip: {
    body: (
      <>
        {[30, 47, 64].map((x) => (
          <g key={x}>
            <rect x={x - 3} y="6" width="6" height="14" rx="2" />
            <rect x={x - 3} y="80" width="6" height="14" rx="2" />
            <rect x="6" y={x - 3} width="14" height="6" rx="2" />
            <rect x="80" y={x - 3} width="14" height="6" rx="2" />
          </g>
        ))}
        <rect x="17" y="17" width="66" height="66" rx="14" />
      </>
    ),
    eyes: [39, 61, 50],
  },
  handheld: {
    body: <rect x="22" y="4" width="56" height="92" rx="15" />,
    detail: (
      <>
        <rect x="30" y="69" width="15" height="5" rx="2" />
        <rect x="35" y="64" width="5" height="15" rx="2" />
        <circle cx="62" cy="67" r="3.6" />
        <circle cx="69" cy="75" r="3.6" />
      </>
    ),
    eyes: [40, 60, 33],
    r: 6.5,
  },
  watch: {
    body: (
      <>
        <rect x="33" y="2" width="34" height="96" rx="10" opacity="0.55" />
        <rect x="16" y="22" width="68" height="56" rx="20" />
      </>
    ),
    eyes: [40, 60, 50],
  },
};

/** A stable number from a name, so each bot blinks at its own moment. */
function seed(name: string): number {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h;
}

/**
 * A bot's picture: a little machine in its color whose LED eyes are alive.
 * They blink now and then, scan while the bot works and look up while it
 * waits for you (still for people who ask for reduced motion, and with `still`).
 */
export function BotMark({
  name,
  color,
  shape = "screen",
  size = 22,
  state,
  still,
}: {
  name: string;
  color: string;
  shape?: string;
  size?: number;
  state?: string;
  still?: boolean;
}) {
  const m = MACHINES[shape] ?? MACHINES.screen;
  const eyes = onColor(color);
  const r = m.r ?? 7;
  const mood = still ? "still" : state === "running" ? "working" : state === "waiting_approval" ? "waiting" : "idle";
  const s = seed(name);
  const style = { "--blink-delay": `-${s % 6000}ms`, "--blink-every": `${4800 + (s % 2400)}ms` } as CSSProperties;
  return (
    <svg
      className={`botmark ${mood}${luminance(color) < 0.03 ? " deep" : ""}`}
      width={size}
      height={size}
      viewBox="0 0 100 100"
      role="img"
      aria-label={name}
      style={style}
    >
      <g fill={color} stroke={color}>
        {m.body}
      </g>
      {m.detail ? (
        <g fill={eyes} opacity="0.55">
          {m.detail}
        </g>
      ) : null}
      <g className="eyes">
        <g className="lids" fill={eyes}>
          <circle cx={m.eyes[0]} cy={m.eyes[2]} r={r} />
          <circle cx={m.eyes[1]} cy={m.eyes[2]} r={r} />
        </g>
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
