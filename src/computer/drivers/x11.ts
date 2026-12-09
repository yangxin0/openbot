// Linux: the agent uses the screen itself, over the X server's own socket (src/computer/x11.ts).
// Mouse and keyboard go as if a person used them (XTEST); pictures are read from the screen
// and cut, sized and written by the agent's own code. Nothing else has to be installed: no
// xdotool, no ImageMagick. It works on any X screen of this computer, also one that exists
// only in memory.

import type { Button, InputDriver, Point } from "../desktop.ts";
import { crop, fromBgrx, type Pixels, scale, toPng } from "../picture.ts";
import { FAKE, Keys, keysymOf, X11 } from "../x11.ts";

const BUTTONS: Record<Button, number> = { left: 1, middle: 2, right: 3 };
/** The wheel is four more buttons: up, down, left, right. */
const WHEEL = { up: 4, down: 5, left: 6, right: 7 } as const;
const SHIFT = 0xffe1;
/** Between two characters. */
const TYPE_GAP_MS = 8;
/**
 * The moment a program needs to learn what keys make after that was changed. A key that was
 * lent a character is pressed only this long after, and keeps the character this long after
 * its last press. Pressed at once it made what it had made before: of twenty texts in
 * Chinese seven arrived with a character wrong in Chrome (measured; LESSONS.md).
 */
const BIND_MS = 25;
const DRAG_STEPS = 12;
/**
 * Between two notches of the wheel, as a hand turns it. Notches with no time between them
 * are taken as one by a program, which then scrolls a page at most: of five, one arrived in
 * some runs and all in others (measured in Chrome on a screen in memory; LESSONS.md).
 */
const NOTCH_GAP_MS = 20;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class X11Driver implements InputDriver {
  private conn: Promise<X11> | null = null;
  private shots = new Map<string, Pixels>();
  private n = 0;

  constructor(
    private display: string | undefined = process.env.DISPLAY,
    /** Where the screen's password file is named (XAUTHORITY); the agent's own environment unless given. */
    private env: Record<string, string | undefined> = process.env,
  ) {}

  /** The connection to the screen: made once and kept; made again when the screen was started again. */
  private async screen(): Promise<X11> {
    const now = this.conn ? await this.conn.catch(() => null) : null;
    if (now?.open) return now;
    this.conn = X11.open(this.display, this.env);
    return this.conn;
  }

  /** Ends the connection (tests; the agent keeps it for as long as it runs). */
  async close() {
    (await this.conn?.catch(() => null))?.close();
    this.conn = null;
  }

  private async layout(x: X11): Promise<Keys> {
    // Asked each time: a person may change the keyboard's layout while the agent runs.
    const { per, syms } = await x.keyboard();
    return new Keys(x.minKeycode, per, syms);
  }

  async capture(): Promise<string> {
    const x = await this.screen();
    const { width, height } = x.screen;
    const id = `x11:${++this.n}`;
    this.shots.set(id, fromBgrx(await x.image(0, 0, width, height), width, height));
    return id;
  }

  private shot(id: string): Pixels {
    const p = this.shots.get(id);
    if (!p) throw new Error("That picture of the screen is gone.");
    return p;
  }

  async resize(id: string, w: number, h: number): Promise<Buffer> {
    return toPng(scale(this.shot(id), w, h));
  }

  async crop(id: string, r: { x: number; y: number; w: number; h: number }, w: number, h: number): Promise<Buffer> {
    return toPng(scale(crop(this.shot(id), r.x, r.y, r.w, r.h), w, h));
  }

  async cleanup(id: string) {
    this.shots.delete(id);
  }

  async position(): Promise<Point> {
    return (await this.screen()).pointer();
  }

  async move(p: Point) {
    const x = await this.screen();
    x.fake(FAKE.motion, 0, Math.round(p.x), Math.round(p.y));
    await x.sync();
  }

  /** The key codes of modifiers by name ("shift", "ctrl", "alt", "super"). */
  private async held(x: X11, modifiers: string[]): Promise<number[]> {
    if (modifiers.length === 0) return [];
    const keys = await this.layout(x);
    return modifiers.map((m) => {
      const sym = keysymOf(m);
      const hit = sym === null ? null : keys.find(sym);
      if (!hit) throw new Error(`This keyboard has no "${m}" key.`);
      return hit.code;
    });
  }

  async click(p: Point, button: Button, count: number, modifiers: string[]) {
    const x = await this.screen();
    const held = await this.held(x, modifiers);
    x.fake(FAKE.motion, 0, Math.round(p.x), Math.round(p.y));
    for (const code of held) x.fake(FAKE.keyDown, code);
    try {
      for (let i = 0; i < Math.max(1, count); i++) {
        x.fake(FAKE.buttonDown, BUTTONS[button]);
        x.fake(FAKE.buttonUp, BUTTONS[button]);
        await x.sync();
      }
    } finally {
      for (const code of held.reverse()) x.fake(FAKE.keyUp, code);
      await x.sync();
    }
  }

  /** How far one notch of the wheel scrolls a page there, in the page's own points (measured in Chrome; 53 had been assumed). */
  wheelPixels = 120;

  async button(p: Point, button: Button, down: boolean) {
    const x = await this.screen();
    x.fake(FAKE.motion, 0, Math.round(p.x), Math.round(p.y));
    x.fake(down ? FAKE.buttonDown : FAKE.buttonUp, BUTTONS[button]);
    await x.sync();
  }

  async drag(from: Point, to: Point, modifiers: string[]) {
    const x = await this.screen();
    const held = await this.held(x, modifiers);
    x.fake(FAKE.motion, 0, Math.round(from.x), Math.round(from.y));
    for (const code of held) x.fake(FAKE.keyDown, code);
    x.fake(FAKE.buttonDown, BUTTONS.left);
    try {
      for (let i = 1; i <= DRAG_STEPS; i++) {
        const t = i / DRAG_STEPS;
        x.fake(FAKE.motion, 0, Math.round(from.x + (to.x - from.x) * t), Math.round(from.y + (to.y - from.y) * t));
        await x.sync();
        await sleep(8);
      }
    } finally {
      // Whatever went wrong on the way, the button and the keys are let go.
      x.fake(FAKE.buttonUp, BUTTONS.left);
      for (const code of held.reverse()) x.fake(FAKE.keyUp, code);
      await x.sync();
    }
  }

  async scroll(p: Point, dx: number, dy: number, modifiers: string[]) {
    const x = await this.screen();
    const held = await this.held(x, modifiers);
    x.fake(FAKE.motion, 0, Math.round(p.x), Math.round(p.y));
    // DIAGNOSTIC (a draft pull request, never merged): a pause between the pointer's move and the first notch.
    const pause = Number(process.env.OPENBOT_DIAG_WHEEL_PAUSE ?? 0);
    if (pause > 0) {
      await x.sync();
      await sleep(pause);
    }
    for (const code of held) x.fake(FAKE.keyDown, code);
    const turn = async (button: number, times: number) => {
      for (let i = 0; i < Math.abs(Math.round(times)); i++) {
        if (i > 0) {
          // The notch before is on its way before the pause begins.
          await x.sync();
          await sleep(NOTCH_GAP_MS);
        }
        x.fake(FAKE.buttonDown, button);
        x.fake(FAKE.buttonUp, button);
      }
    };
    await turn(dy > 0 ? WHEEL.down : WHEEL.up, dy);
    await turn(dx > 0 ? WHEEL.right : WHEEL.left, dx);
    for (const code of held.reverse()) x.fake(FAKE.keyUp, code);
    await x.sync();
  }

  async type(text: string) {
    const x = await this.screen();
    const keys = await this.layout(x);
    const shift = keys.find(SHIFT)?.code;
    // Characters this layout has no key for are typed with keys that make nothing: each such
    // character gets a key of its own, as many at a time as there are such keys, so that no
    // key changes what it makes while the text around it is typed.
    const free = keys.spares();
    const chars = [...text];
    const lend = (code: number, sym: number) =>
      x.setKey(
        code,
        Array.from({ length: keys.width }, (_, l) => (l < 2 ? sym : 0)),
      );
    let lent = new Map<number, number>();
    let used = 0;
    try {
      for (let i = 0; i < chars.length; ) {
        // The next stretch of the text whose characters without a key fit the free keys.
        const next = new Map<number, number>();
        let end = i;
        for (; end < chars.length; end++) {
          const sym = keysymOf(chars[end] as string);
          if (sym === null || keys.find(sym) || next.has(sym)) continue;
          if (free.length === 0) throw new Error("This keyboard has no free key to type other characters with.");
          if (next.size === free.length) break;
          next.set(sym, free[next.size] as number);
        }
        if (next.size > 0) {
          // What was typed with the keys as they were has been read by then.
          if (lent.size > 0) await sleep(BIND_MS);
          for (const [sym, code] of next) lend(code, sym);
          used = Math.max(used, next.size);
          await x.sync();
          // And what they make now is known before the first of them is pressed.
          await sleep(BIND_MS);
          lent = next;
        }
        for (; i < end; i++) {
          const sym = keysymOf(chars[i] as string);
          if (sym === null) continue;
          const hit = keys.find(sym) ?? { code: lent.get(sym) as number, shift: false };
          if (hit.shift && shift === undefined) throw new Error("This keyboard has no Shift key.");
          if (hit.shift) x.fake(FAKE.keyDown, shift as number);
          x.fake(FAKE.keyDown, hit.code);
          x.fake(FAKE.keyUp, hit.code);
          if (hit.shift) x.fake(FAKE.keyUp, shift as number);
          await x.sync();
          await sleep(TYPE_GAP_MS);
        }
      }
    } finally {
      if (used > 0) {
        // The keys are given back, once their last press has been read.
        await sleep(BIND_MS);
        for (const code of free.slice(0, used)) lend(code, 0);
        await x.sync().catch(() => {});
      }
    }
  }
  async key(names: string[], down: boolean | "press") {
    const x = await this.screen();
    const keys = await this.layout(x);
    const codes: number[] = [];
    let shifted = false;
    for (const name of names) {
      const sym = keysymOf(name);
      const hit = sym === null ? null : keys.find(sym);
      if (!hit) throw new Error(`"${name}" is no key on this keyboard.`);
      codes.push(hit.code);
      if (hit.shift) shifted = true;
    }
    // "ctrl+A" means Ctrl, Shift and a: a character that needs Shift gets it.
    const shift = keys.find(SHIFT)?.code;
    if (shifted && shift !== undefined && !codes.includes(shift)) codes.unshift(shift);
    if (down !== false) for (const code of codes) x.fake(FAKE.keyDown, code);
    if (down !== true) for (const code of [...codes].reverse()) x.fake(FAKE.keyUp, code);
    await x.sync();
  }
}
