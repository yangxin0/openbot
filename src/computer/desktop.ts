// This computer's mouse and keyboard, for its owner in control in a live view (screen-video.ts).
// Bots use apps through Cua Driver instead (cua.ts), never this.

export interface Point {
  x: number;
  y: number;
}

export type Button = "left" | "right" | "middle";

/** The OS-specific part: input in logical screen points. */
export interface InputDriver {
  /** Where the pointer is (scripts/try-desktop-input.ts puts it back there). */
  position(): Promise<Point>;
  move(p: Point): Promise<void>;
  click(p: Point, button: Button, count: number, modifiers: string[]): Promise<void>;
  /** `count`: 2 for the second press of a double click (a Mac's programs are told; elsewhere they see it by the time). */
  button(p: Point, button: Button, down: boolean, count?: number): Promise<void>;
  /** How many pixels a page moves for one notch of this system's wheel (about; 60 when not said). */
  wheelPixels?: number;
  scroll(p: Point, dx: number, dy: number, modifiers: string[]): Promise<void>;
  type(text: string): Promise<void>;
  /** keys: normalized names such as "ctrl", "shift", "return", "a". */
  key(keys: string[], down: boolean | "press"): Promise<void>;
}

const KEY_ALIASES: Record<string, string> = {
  control: "ctrl",
  cmd: "super",
  command: "super",
  meta: "super",
  win: "super",
  windows: "super",
  option: "alt",
  enter: "return",
  esc: "escape",
  backspace: "backspace",
  del: "delete",
  pgup: "pageup",
  page_up: "pageup",
  prior: "pageup",
  pgdn: "pagedown",
  page_down: "pagedown",
  next: "pagedown",
  arrowup: "up",
  arrowdown: "down",
  arrowleft: "left",
  arrowright: "right",
  spacebar: "space",
  " ": "space",
};

/**
 * "ctrl+Shift+T" -> ["ctrl", "shift", "t"]; names as people write them, such as "Return" and "Page_Down". The
 * plus key is "+" itself: "Meta+Shift++" ends in it.
 */
export function parseChord(text: string): string[] {
  const plus = text === "+" || text.endsWith("++");
  const keys = (plus ? text.slice(0, -1) : text)
    .split("+")
    .map((k) => k.trim())
    .filter(Boolean)
    .map((k) => {
      const lower = k.toLowerCase();
      return KEY_ALIASES[lower] ?? (k.length === 1 ? k : lower);
    });
  return plus ? [...keys, "+"] : keys;
}
