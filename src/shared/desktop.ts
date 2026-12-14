// Apps on a computer's desktop, through Cua Driver (src/computer/cua.ts): the tools bots get, the
// arguments none may give, and what a call was about (for the chat's words).

/**
 * Cua Driver's tools that bots get, named and described as Cua does. A bot gets them for the rest of
 * a task once it calls `desktop` (their definitions are long: every request would carry them).
 */
export const DESKTOP_TOOLS = [
  "list_windows",
  "launch_app",
  "get_window_state",
  "click",
  "type_text",
  "set_value",
  "press_key",
  "hotkey",
  "scroll",
  "invoke_menu",
  "run_steps",
] as const;
export type DesktopToolName = (typeof DESKTOP_TOOLS)[number];

/**
 * The arguments a bot may give each tool; every other is taken out of the tool's definition and refused
 * in a call (a list of what is allowed: a Cua release or another system adds arguments of its own).
 * Left out on purpose: `session` (the agent sets it), `delivery_mode` and `scope` (the person's front
 * app, the whole desktop), `locked_input` (typing while the screen is locked), files written anywhere,
 * a launch's paths, addresses and program arguments, and what only makes answers longer.
 */
export const ALLOWED_ARGS: Record<DesktopToolName, readonly string[]> = {
  list_windows: ["app", "on_screen_only", "pid"],
  launch_app: ["bundle_id", "name"],
  get_window_state: [
    "pid",
    "window_id",
    "query",
    "since",
    "include_screenshot",
    "include_accessibility_tree",
    "max_depth",
    "max_elements",
    "max_image_dimension",
    "timeout_ms",
  ],
  click: [
    "element_token",
    "x",
    "y",
    "pid",
    "window_id",
    "target",
    "button",
    "count",
    "modifier",
    "action",
    "ui_tree_revision",
    "capture_id",
  ],
  type_text: ["element_token", "text", "pid", "window_id", "target", "x", "y", "literal", "delay_ms", "ui_tree_revision"],
  set_value: ["element_token", "value", "pid", "window_id", "ui_tree_revision"],
  press_key: ["key", "modifiers", "element_token", "pid", "window_id", "target", "x", "y", "ui_tree_revision"],
  hotkey: ["keys", "element_token", "pid", "window_id", "target", "x", "y", "ui_tree_revision"],
  scroll: ["direction", "amount", "by", "element_token", "pid", "window_id", "target", "x", "y", "ui_tree_revision"],
  invoke_menu: ["path", "pid", "window_id"],
  run_steps: ["steps", "observe", "pid", "window_id", "app", "window", "delay_ms"],
};

/** A target is a window, never the whole desktop. */
export const TARGET_ARGS = ["kind", "pid", "window_id"] as const;
/** What a step of `run_steps` may hold, and what its arguments may add to its tool's to name the target. */
export const STEP_KEYS = ["tool", "args", "timeout_ms"] as const;
export const STEP_TARGET_ARGS = ["role", "name", "nth", "app", "window"] as const;
/** The tools a step may run. */
export const STEP_TOOLS = ["click", "type_text", "set_value", "press_key", "hotkey", "scroll"] as const;
/** The accessibility actions a click may take: never `raise`, which brings a window to the front. */
export const CLICK_ACTIONS = ["press", "show_menu", "pick", "confirm", "cancel", "open", "show_alternate_ui", "show_default_ui"] as const;

/** One of Cua Driver's tools as a computer offers it: its own name, description and input schema. */
export interface DesktopToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/** A control as the chat names it: its kind ("button") and its label ("Save", or "" without one). */
export type DesktopControl = [kind: string, label: string];

/** "AXPopUpButton" or "PopUpButton" -> "pop up button". */
export function kindOf(role: string): string {
  return role
    .replace(/^AX/, "")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase();
}

/** The control a step of `run_steps` names by `role` and `name` instead of a token, or null when it names none. */
export function namedControl(args: Record<string, unknown>): DesktopControl | null {
  const name = typeof args.name === "string" ? args.name : "";
  const kind = typeof args.role === "string" ? kindOf(args.role) : "";
  return name || kind ? [kind || "control", name] : null;
}

/** What a desktop call was about, for the chat's words. Made by the computer from what Cua Driver said. */
export interface DesktopNote {
  /** The app, as the system names it. */
  app?: string;
  pid?: number;
  /** A window read: its snapshot, and its numbered rows. */
  snapshot?: string;
  rows?: Record<string, DesktopControl>;
  /** An action: the controls it acted on, in order. */
  targets?: DesktopControl[];
}

const OFFERED = new Set<string>(DESKTOP_TOOLS);
const MAX_SPEC = 40_000;

/**
 * Cua Driver's tools as a computer reports them, kept only as far as they are on the fixed list (so
 * none is ever named like one of OpenBot's own), once each, and of a bounded size.
 */
export function cleanDesktopTools(raw: unknown): DesktopToolSpec[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  return raw.flatMap((t): DesktopToolSpec[] => {
    if (!t || typeof t !== "object") return [];
    const { name, description, inputSchema } = t as Record<string, unknown>;
    if (typeof name !== "string" || !OFFERED.has(name) || seen.has(name)) return [];
    if (!inputSchema || typeof inputSchema !== "object" || Array.isArray(inputSchema)) return [];
    if (JSON.stringify(inputSchema).length > MAX_SPEC) return [];
    seen.add(name);
    return [
      {
        name,
        description: typeof description === "string" ? description.slice(0, 8000) : "",
        inputSchema: inputSchema as Record<string, unknown>,
      },
    ];
  });
}

const MAX_ROWS = 200;
const MAX_TARGETS = 64;
/** Text an app gave, without characters that steer or hide what is around them (bidi marks, controls). */
const hidden = (c: number) =>
  c < 0x20 ||
  (c >= 0x7f && c <= 0x9f) ||
  (c >= 0x200b && c <= 0x200f) ||
  (c >= 0x202a && c <= 0x202e) ||
  (c >= 0x2066 && c <= 0x2069) ||
  c === 0xfeff;
const plain = (s: string) => [...s].filter((ch) => !hidden(ch.codePointAt(0) ?? 0)).join("");
const short = (v: unknown, max: number) => (typeof v === "string" ? plain(v).slice(0, max) : "");
const control = (v: unknown): DesktopControl | null =>
  Array.isArray(v) && typeof v[0] === "string" ? [short(v[0], 40), short(v[1], 80)] : null;

/** A note with each text of it passed through `f` (to hide vault values). */
export function mapNote(note: DesktopNote, f: (s: string) => string): DesktopNote {
  return {
    ...note,
    ...(note.app ? { app: f(note.app) } : {}),
    ...(note.rows ? { rows: Object.fromEntries(Object.entries(note.rows).map(([n, [k, l]]) => [n, [k, f(l)]])) } : {}),
    ...(note.targets ? { targets: note.targets.map(([k, l]): DesktopControl => [k, f(l)]) } : {}),
  };
}

/** A note from the network, kept only as far as it has the right shape and size. */
export function cleanNote(raw: unknown): DesktopNote | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const note: DesktopNote = {};
  if (typeof r.app === "string" && r.app) note.app = short(r.app, 120);
  if (typeof r.pid === "number" && Number.isInteger(r.pid)) note.pid = r.pid;
  if (typeof r.snapshot === "string" && /^s[0-9a-f]{1,16}$/.test(r.snapshot)) note.snapshot = r.snapshot;
  if (r.rows && typeof r.rows === "object") {
    // Only the rows with a label: the chat names a control by it (each read would be heavy otherwise).
    const rows: Record<string, DesktopControl> = {};
    for (const [n, v] of Object.entries(r.rows)) {
      const c = control(v);
      if (/^\d{1,6}$/.test(n) && c?.[1]) rows[n] = c;
      if (Object.keys(rows).length >= MAX_ROWS) break;
    }
    note.rows = rows;
  }
  if (Array.isArray(r.targets)) {
    note.targets = r.targets.slice(0, MAX_TARGETS).flatMap((v): DesktopControl[] => {
      const c = control(v);
      return c ? [c] : [];
    });
  }
  return Object.keys(note).length ? note : undefined;
}
