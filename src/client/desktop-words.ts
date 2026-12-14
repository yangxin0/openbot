// What a desktop step says in the chat, and what its approval card asks: each control by its name and
// the app by its own (the canvas's "A bot using apps on its desktop"). The names come from what the
// bot read before: the notes the computer adds to desktop results (src/shared/desktop.ts).

import { cleanLabel } from "../shared/browser-steps.ts";
import { vaultWords, type WordsMode } from "../shared/browser-words.ts";
import { DESKTOP_TOOLS, type DesktopControl, type DesktopNote, namedControl } from "../shared/desktop.ts";

/** "done": a step that ran; "now": one that runs or waits; "ask": what an approval card asks. */
export type { WordsMode };

const DESKTOP = new Set<string>([...DESKTOP_TOOLS, "desktop"]);

/** Whether a tool is one on the desktop: `desktop` itself, or one of Cua Driver's. */
export const isDesktopName = (name: string) => DESKTOP.has(name);

/** What the chat knows from earlier desktop results: apps by process, and the rows of window reads. */
export class DesktopIndex {
  private apps = new Map<number, string>();
  private reads = new Map<string, { pid?: number; rows: Record<string, DesktopControl> }>();

  add(note: DesktopNote | undefined) {
    if (!note) return;
    if (note.pid !== undefined && note.app) this.apps.set(note.pid, note.app);
    if (note.snapshot && note.rows) this.reads.set(note.snapshot, { pid: note.pid, rows: note.rows });
  }

  app(pid: unknown): string | undefined {
    return typeof pid === "number" ? this.apps.get(pid) : undefined;
  }

  control(token: unknown): { pid?: number; control?: DesktopControl } {
    if (typeof token !== "string") return {};
    const [snapshot, n] = token.split(":");
    const read = this.reads.get(snapshot ?? "");
    return read ? { pid: read.pid, control: read.rows[n ?? ""] } : {};
  }
}

/** The index of the desktop results among these messages (tool results with notes). */
export function desktopIndexOf(results: Iterable<{ desktop?: DesktopNote }>): DesktopIndex {
  const index = new DesktopIndex();
  for (const r of results) index.add(r.desktop);
  return index;
}

const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
// What an app wrote in a label stays on one line, without quote marks of its own (as a browser card's).
const named = (c: DesktopControl | undefined | null) => {
  if (!c) return null;
  if (c[1]) return `“${cleanLabel(c[1], 40)}”`;
  return /^[aeiou]/.test(c[0]) ? `an ${c[0]}` : `a ${c[0]}`;
};
/** "cmd", "s" -> "cmd+S"; "return" -> "Return": modifiers as they are, the key with a capital. */
const chord = (keys: string[]) => keys.map((k, i) => (i === keys.length - 1 && k ? k.charAt(0).toUpperCase() + k.slice(1) : k)).join("+");

/** Three forms of a verb: what ran, what runs now, what is asked. */
const VERBS: Record<string, [string, string, string]> = {
  open: ["Opened", "Opening", "Open"],
  list: ["Listed", "Listing", "List"],
  look: ["Looked at", "Looking at", "Look at"],
  find: ["Looked for", "Looking for", "Look for"],
  press: ["Pressed", "Pressing", "Press"],
  click: ["Clicked", "Clicking", "Click"],
  double: ["Double-clicked", "Double-clicking", "Double-click"],
  right: ["Right-clicked", "Right-clicking", "Right-click"],
  type: ["Typed", "Typing", "Type"],
  set: ["Set", "Setting", "Set"],
  scroll: ["Scrolled", "Scrolling", "Scroll"],
  choose: ["Chose", "Choosing", "Choose"],
  start: ["Started on the desktop", "Starting on the desktop", "Use the desktop"],
};
const verb = (v: keyof typeof VERBS, mode: WordsMode) =>
  (VERBS[v] as [string, string, string])[mode === "done" ? 0 : mode === "now" ? 1 : 2];

/** What a desktop call says, for one of the three modes. */
export function desktopWords(tool: string, input: any, note: DesktopNote | undefined, index: DesktopIndex, mode: WordsMode): string {
  const a = (input ?? {}) as Record<string, any>;
  // A step says what typed text begins with; a card asks with all of it, since the person decides on it.
  const quote = (text: string) => vaultWords(text) ?? `“${mode === "ask" ? text : cut(text, 40)}”`;
  if (tool === "desktop") return `${verb("start", mode)}${a.purpose ? `: ${a.purpose}` : ""}`;

  const steps: Record<string, any>[] = tool === "run_steps" && Array.isArray(a.steps) ? a.steps.map((s: any) => s?.args ?? {}) : [a];
  // A step aimed by role and name says them before it runs, as one aimed by its token says what was read.
  const found = steps.map((s) => {
    const read = index.control(s.element_token);
    return read.control || tool === "launch_app" ? read : { ...read, control: namedControl(s) ?? undefined };
  });
  const pid = a.pid ?? a.target?.pid ?? steps.find((s) => s.pid ?? s.target?.pid)?.pid ?? found.find((f) => f.pid !== undefined)?.pid;
  const app = note?.app ?? index.app(pid) ?? (tool === "launch_app" ? (a.name ?? a.bundle_id) : undefined);
  const inApp = app ? ` in ${app}` : "";
  const controls: (DesktopControl | undefined)[] = note?.targets?.length ? note.targets : found.map((f) => f.control);
  const control = named(controls[0]);
  const at = typeof a.x === "number" && typeof a.y === "number" ? `at (${Math.round(a.x)}, ${Math.round(a.y)})` : null;

  switch (tool) {
    case "launch_app":
      return `${verb("open", mode)} ${app ?? "an app"}`;
    case "list_windows":
      return `${verb("list", mode)} the windows${app ? ` of ${app}` : ""}`;
    case "get_window_state":
      return typeof a.query === "string" && a.query
        ? `${verb("find", mode)} ${quote(a.query)}${inApp}`
        : `${verb("look", mode)} ${app ?? "a window"}`;
    case "click": {
      const kind = a.button === "right" ? "right" : (a.count ?? 1) >= 2 ? "double" : control ? "press" : "click";
      const how = [
        Array.isArray(a.modifier) && a.modifier.length ? ` with ${a.modifier.map(String).join("+")}` : "",
        typeof a.action === "string" && a.action !== "press" ? ` (${a.action.replace(/_/g, " ")})` : "",
      ].join("");
      return `${verb(kind, mode)} ${control ?? at ?? "in a window"}${how}${inApp}`;
    }
    case "type_text":
      return `${verb("type", mode)} ${quote(String(a.text ?? ""))}${controls[0]?.[1] ? ` in ${named(controls[0])}` : ""}${inApp}`;
    case "set_value":
      return `${verb("set", mode)} ${control ?? "a field"} to ${quote(String(a.value ?? ""))}${inApp}`;
    case "press_key": {
      const mods = Array.isArray(a.modifiers) ? a.modifiers.map(String) : [];
      return `${verb("press", mode)} ${chord([...mods, String(a.key ?? "")])}${inApp}`;
    }
    case "hotkey":
      return `${verb("press", mode)} ${chord(Array.isArray(a.keys) ? a.keys.map(String) : [])}${inApp}`;
    case "scroll":
      return `${verb("scroll", mode)} ${a.direction ?? "down"}${inApp}`;
    case "invoke_menu":
      return `${verb("choose", mode)} ${(Array.isArray(a.path) ? a.path.map(String) : []).join(" > ")}${inApp}`;
    case "run_steps": {
      const all = Array.isArray(a.steps) ? a.steps : [];
      // A card asks with every step, one a line: one approval may stand for many actions.
      if (mode === "ask") {
        const lines = all.map(
          (step: any, i: number) => `${i + 1}. ${desktopWords(String(step?.tool), step?.args ?? {}, undefined, index, "ask")}`,
        );
        return [`${all.length} ${all.length === 1 ? "step" : "steps"}${inApp}:`, ...lines].join("\n");
      }
      const presses =
        all.every((s: any) => s?.tool === "click" && !s?.args?.action && !s?.args?.modifier) &&
        controls.length === all.length &&
        controls.every(Boolean);
      if (presses && all.length) return `${verb("press", mode)} ${controls.map(named).join(", ")}${inApp}`;
      return `${all.length} ${all.length === 1 ? "step" : "steps"}${inApp}`;
    }
    default:
      return tool;
  }
}
