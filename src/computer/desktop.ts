// Computer use: runs the members of Anthropic's computer toolset
// (computer_toolset_20260801) on this computer's desktop.
//
// Coordinates: the model works in the pixel space of the screenshots we send.
// Screenshots are the logical screen scaled by `factor` to fit the model's
// image limits; a model coordinate becomes a screen point by dividing by it.

import type { DesktopCapability, ToolResultContent, ViewInputMessage } from "../shared/protocol.ts";

/** Image limits that every model with the computer toolset accepts. */
type ViewInput = ViewInputMessage["input"];

/** The owner's input in the live view waits this long behind a bot's action, then is dropped. */
const CONTROL_WAIT_MS = 3000;
const MAX_LONG_EDGE = 1568;
const MAX_PIXELS = 1_150_000;

export interface Point {
  x: number;
  y: number;
}

export type Button = "left" | "right" | "middle";

/** The OS-specific part: input in logical screen points, and image work. */
export interface InputDriver {
  /** A full-resolution PNG of the main display; returns its path. */
  capture(): Promise<string>;
  /** The PNG at `path` resized to exactly w x h (as JPEG for live-view frames). */
  resize(path: string, w: number, h: number, format?: "png" | "jpeg"): Promise<Buffer>;
  /** A region of the PNG at `path` (in its own pixels), resized to w x h. */
  crop(path: string, region: { x: number; y: number; w: number; h: number }, w: number, h: number): Promise<Buffer>;
  cleanup(path: string): Promise<void>;
  position(): Promise<Point>;
  move(p: Point): Promise<void>;
  click(p: Point, button: Button, count: number, modifiers: string[]): Promise<void>;
  button(p: Point, button: Button, down: boolean): Promise<void>;
  drag(from: Point, to: Point, modifiers: string[]): Promise<void>;
  scroll(p: Point, dx: number, dy: number, modifiers: string[]): Promise<void>;
  type(text: string): Promise<void>;
  /** keys: normalized names such as "ctrl", "shift", "return", "a". */
  key(keys: string[], down: boolean | "press"): Promise<void>;
}

export interface DesktopOutcome {
  isError: boolean;
  content: ToolResultContent[];
}

/** The scale from logical screen points to screenshot pixels. */
export function imageScale(width: number, height: number): number {
  return Math.min(1, MAX_LONG_EDGE / Math.max(width, height), Math.sqrt(MAX_PIXELS / (width * height)));
}

const INPUT_MEMBERS = new Set([
  "left_click",
  "right_click",
  "middle_click",
  "double_click",
  "triple_click",
  "left_click_drag",
  "mouse_move",
  "left_mouse_down",
  "left_mouse_up",
  "scroll",
  "type",
  "key",
  "hold_key",
]);

export class Desktop {
  private factor: number;
  private imageW: number;
  private imageH: number;
  /** One action at a time: bots on one computer share its mouse and keyboard. */
  private queue: Promise<unknown> = Promise.resolve();
  /** Wheel movement from the live view not yet turned into whole lines. */
  private wheel = { x: 0, y: 0 };
  /** Keys the owner holds with a press in the live view; a release that a double click already made. */
  private heldKeys: string[] = [];
  private released = false;

  constructor(
    private cap: DesktopCapability | null,
    private driver: InputDriver | null,
  ) {
    const w = cap?.width || 1280;
    const h = cap?.height || 800;
    this.factor = imageScale(w, h);
    this.imageW = Math.round(w * this.factor);
    this.imageH = Math.round(h * this.factor);
  }

  /** Model (screenshot) pixels to logical screen points. */
  toScreen(c: unknown): Point {
    const [x, y] = Array.isArray(c) ? c.map(Number) : [Number.NaN, Number.NaN];
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error("A coordinate must be [x, y].");
    if (x < 0 || y < 0 || x > this.imageW || y > this.imageH) {
      throw new Error(`[${x}, ${y}] is outside the screenshot (${this.imageW}x${this.imageH}).`);
    }
    const w = this.cap?.width || 1280;
    const h = this.cap?.height || 800;
    const point = (v: number, max: number) => Math.min(max - 1, Math.round((v / this.factor) * 10) / 10);
    return { x: point(x, w), y: point(y, h) };
  }

  get screenshotSize() {
    return { width: this.imageW, height: this.imageH };
  }

  /** Whether the live view can show this screen. */
  get canView(): boolean {
    return !!this.cap?.screen && !!this.driver;
  }

  /**
   * Input from the owner in the live view, in logical screen coordinates. It takes its
   * turn with the bots' actions (there is one mouse and one keyboard): an action a bot
   * had already started finishes first. Input that waited too long behind one is
   * dropped: a click that lands seconds late is worse than none.
   */
  control(input: ViewInput): Promise<void> {
    const asked = Date.now();
    const next = this.queue.then(() => (Date.now() - asked > CONTROL_WAIT_MS ? undefined : this.applyControl(input)));
    this.queue = next.catch(() => {});
    return next;
  }

  private async applyControl(input: ViewInput) {
    if (!this.cap?.input || !this.driver) return;
    const d = this.driver;
    if (input.kind === "click") await d.click({ x: input.x, y: input.y }, input.button ?? "left", input.count ?? 1, []);
    else if (input.kind === "move") await d.move({ x: input.x, y: input.y });
    else if (input.kind === "down") {
      const keys = parseChord((input.mods ?? []).join("+"));
      if ((input.count ?? 1) > 1) {
        // The system counts clicks by itself only from whole clicks: the second press of a
        // double click is sent as one, and its release is already in it.
        await d.click({ x: input.x, y: input.y }, input.button ?? "left", input.count ?? 2, keys);
        this.released = true;
      } else {
        if (keys.length) await d.key(keys, true);
        this.heldKeys = keys;
        await d.button({ x: input.x, y: input.y }, input.button ?? "left", true);
      }
    } else if (input.kind === "up") {
      if (this.released) this.released = false;
      else await d.button({ x: input.x, y: input.y }, input.button ?? "left", false);
      if (this.heldKeys.length) await d.key(this.heldKeys.splice(0), false);
    } else if (input.kind === "scroll") {
      // Browser wheel deltas are pixels; the drivers scroll in lines (100 pixels each).
      // What is left over is kept: a trackpad sends a few pixels at a time, and counting
      // each as a line would scroll dozens of times too far.
      const lines = (axis: "x" | "y", v: number) => {
        this.wheel[axis] += v / 100;
        const whole = Math.round(this.wheel[axis]);
        this.wheel[axis] -= whole;
        return whole;
      };
      const dx = lines("x", input.dx);
      const dy = lines("y", input.dy);
      if (dx !== 0 || dy !== 0) await d.scroll({ x: input.x, y: input.y }, dx, dy, []);
    } else if (input.kind === "type") await d.type(input.text);
    else if (input.kind === "key") await d.key(parseCombo(input.key), "press");
  }

  /**
   * One live-view frame: a JPEG at most maxWidth wide. width/height are the
   * logical screen size, the coordinates that input in the view uses.
   * Runs beside bot actions (not in their queue): it only looks.
   */
  async frame(maxWidth: number): Promise<{ mime: "image/jpeg"; data: string; width: number; height: number }> {
    if (!this.cap || !this.driver) throw new Error("This computer has no desktop.");
    const w = this.cap.width || 1280;
    const h = this.cap.height || 800;
    const k = Math.min(1, maxWidth / w);
    const path = await this.driver.capture();
    try {
      const jpeg = await this.driver.resize(path, Math.round(w * k), Math.round(h * k), "jpeg");
      return { mime: "image/jpeg", data: jpeg.toString("base64"), width: w, height: h };
    } finally {
      await this.driver.cleanup(path);
    }
  }

  exec(member: string, a: Record<string, any>, signal?: AbortSignal): Promise<DesktopOutcome> {
    // Waiting uses neither mouse nor keyboard: it holds nobody up.
    if (member === "wait") return this.run(member, a, signal);
    const next = this.queue.then(() => this.run(member, a, signal));
    this.queue = next.catch(() => {});
    return next;
  }

  private async run(member: string, a: Record<string, any>, signal?: AbortSignal): Promise<DesktopOutcome> {
    if (!this.cap || !this.driver) return fail("This computer has no desktop that bots can control.");
    if (signal?.aborted) return fail("Cancelled.");
    const d = this.driver;
    if ((member === "screenshot" || member === "zoom") && !this.cap.screen) {
      return fail(
        "Screen capture is not allowed for the OpenBot agent on this computer. Allow it in the system settings (on macOS: Privacy & Security > Screen Recording).",
      );
    }
    if (INPUT_MEMBERS.has(member) && !this.cap.input) {
      return fail(
        "Mouse and keyboard control is not allowed for the OpenBot agent on this computer (on macOS: Privacy & Security > Accessibility).",
      );
    }
    try {
      switch (member) {
        case "screenshot": {
          const path = await d.capture();
          try {
            const png = await d.resize(path, this.imageW, this.imageH);
            return image(png);
          } finally {
            await d.cleanup(path);
          }
        }
        case "zoom": {
          const [x0, y0, x1, y1] = (a.region ?? []).map(Number);
          if (![x0, y0, x1, y1].every(Number.isFinite) || x1 <= x0 || y1 <= y0)
            return fail("zoom needs region [x0, y0, x1, y1] with x1 > x0 and y1 > y0.");
          // Screenshot pixels -> physical pixels of the full-resolution capture.
          const k = (this.cap.scale || 1) / this.factor;
          const region = { x: Math.round(x0 * k), y: Math.round(y0 * k), w: Math.round((x1 - x0) * k), h: Math.round((y1 - y0) * k) };
          const fit = Math.min(this.imageW / region.w, this.imageH / region.h);
          const path = await d.capture();
          try {
            return image(await d.crop(path, region, Math.max(1, Math.round(region.w * fit)), Math.max(1, Math.round(region.h * fit))));
          } finally {
            await d.cleanup(path);
          }
        }
        case "cursor_position": {
          const p = await d.position();
          return ok(`X=${Math.round(p.x * this.factor)}, Y=${Math.round(p.y * this.factor)}`);
        }
        case "left_click":
        case "right_click":
        case "middle_click":
        case "double_click":
        case "triple_click": {
          const p = a.coordinate ? this.toScreen(a.coordinate) : await d.position();
          const button: Button = member === "right_click" ? "right" : member === "middle_click" ? "middle" : "left";
          const count = member === "double_click" ? 2 : member === "triple_click" ? 3 : 1;
          await d.click(p, button, count, modifierKeys(a.text));
          return ok("OK");
        }
        case "left_click_drag":
          await d.drag(this.toScreen(a.start_coordinate), this.toScreen(a.coordinate), modifierKeys(a.text));
          return ok("OK");
        case "mouse_move":
          await d.move(this.toScreen(a.coordinate));
          return ok("OK");
        case "left_mouse_down":
        case "left_mouse_up":
          await d.button(await d.position(), "left", member === "left_mouse_down");
          return ok("OK");
        case "scroll": {
          const p = a.coordinate ? this.toScreen(a.coordinate) : await d.position();
          const n = Math.max(1, Math.min(50, Number(a.scroll_amount ?? 3)));
          const [dx, dy] = { up: [0, -n], down: [0, n], left: [-n, 0], right: [n, 0] }[String(a.scroll_direction)] ?? [0, n];
          await d.scroll(p, dx, dy, modifierKeys(a.text));
          return ok("OK");
        }
        case "type": {
          // Line breaks are Return presses; typing a newline character is unreliable.
          const lines = String(a.text ?? "")
            .replace(/\r\n?/g, "\n")
            .split("\n");
          for (let i = 0; i < lines.length; i++) {
            if (i > 0) await d.key(["return"], "press");
            if (lines[i]) await d.type(lines[i]);
          }
          return ok("OK");
        }
        case "key": {
          const keys = parseChord(String(a.text ?? ""));
          if (!keys.length) return fail("key needs text, such as Return or ctrl+s.");
          const repeat = Math.max(1, Math.min(100, Number(a.repeat ?? 1)));
          for (let i = 0; i < repeat; i++) await d.key(keys, "press");
          return ok("OK");
        }
        case "hold_key": {
          const keys = parseChord(String(a.text ?? ""));
          await d.key(keys, true);
          try {
            await sleep(Math.max(0, Math.min(300, Number(a.duration ?? 1))) * 1000, signal);
          } finally {
            await d.key(keys, false);
          }
          return ok("OK");
        }
        case "wait":
          await sleep(Math.max(0, Math.min(300, Number(a.duration ?? 1))) * 1000, signal);
          return ok("OK");
        default:
          return fail(`Unknown computer action "${member}".`);
      }
    } catch (err) {
      return fail(`Error: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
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

/** "ctrl+Shift+T" -> ["ctrl", "shift", "t"]; xdotool-style names such as "Return" and "Page_Down". */
export function parseChord(text: string): string[] {
  return text
    .split("+")
    .map((k) => k.trim())
    .filter(Boolean)
    .map((k) => {
      const lower = k.toLowerCase();
      return KEY_ALIASES[lower] ?? (k.length === 1 ? k : lower);
    });
}

/**
 * A key from the live view, as the page names it: modifiers, then one key, joined by "+"
 * ("Control+a", "Shift+Tab", "Control++" for the plus key itself).
 */
export function parseCombo(text: string): string[] {
  // The key itself may be "+": then the text ends with it.
  const at = text.endsWith("+") ? text.length - 1 : text.lastIndexOf("+") + 1;
  const key = text.slice(at);
  const lower = key.toLowerCase();
  return [...parseChord(text.slice(0, at)), KEY_ALIASES[lower] ?? (key.length === 1 ? key : lower)];
}

function modifierKeys(text: unknown): string[] {
  return text ? parseChord(String(text)).filter((k) => ["ctrl", "shift", "alt", "super"].includes(k)) : [];
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        resolve();
      },
      { once: true },
    );
  });
}

const ok = (text: string): DesktopOutcome => ({ isError: false, content: [{ type: "text", text }] });
const fail = (text: string): DesktopOutcome => ({ isError: true, content: [{ type: "text", text }] });
const image = (png: Buffer): DesktopOutcome => ({
  isError: false,
  content: [{ type: "image", mediaType: "image/png", data: png.toString("base64") }],
});
