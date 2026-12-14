// macOS: mouse and keyboard through a small helper built on CoreGraphics (mac-input.swift),
// which ships ready-made inside the agent and stays running while the agent does. The agent
// needs the Accessibility permission.

import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Button, InputDriver, Point } from "../desktop.ts";
import helperFile from "./mac-input.bin" with { type: "file" };
import lock from "./mac-input.lock.json";

/** CGEventFlags for modifier names. */
const FLAGS: Record<string, number> = { shift: 0x20000, ctrl: 0x40000, alt: 0x80000, super: 0x100000 };

/** Virtual key codes (US layout) for names and characters. */
const KEYCODES: Record<string, number> = {
  a: 0x00,
  s: 0x01,
  d: 0x02,
  f: 0x03,
  h: 0x04,
  g: 0x05,
  z: 0x06,
  x: 0x07,
  c: 0x08,
  v: 0x09,
  b: 0x0b,
  q: 0x0c,
  w: 0x0d,
  e: 0x0e,
  r: 0x0f,
  y: 0x10,
  t: 0x11,
  "1": 0x12,
  "2": 0x13,
  "3": 0x14,
  "4": 0x15,
  "6": 0x16,
  "5": 0x17,
  "=": 0x18,
  "9": 0x19,
  "7": 0x1a,
  "-": 0x1b,
  "8": 0x1c,
  "0": 0x1d,
  "]": 0x1e,
  o: 0x1f,
  u: 0x20,
  "[": 0x21,
  i: 0x22,
  p: 0x23,
  l: 0x25,
  j: 0x26,
  "'": 0x27,
  k: 0x28,
  ";": 0x29,
  "\\": 0x2a,
  ",": 0x2b,
  "/": 0x2c,
  n: 0x2d,
  m: 0x2e,
  ".": 0x2f,
  "`": 0x32,
  return: 0x24,
  tab: 0x30,
  space: 0x31,
  backspace: 0x33,
  escape: 0x35,
  delete: 0x75,
  home: 0x73,
  end: 0x77,
  pageup: 0x74,
  pagedown: 0x79,
  left: 0x7b,
  right: 0x7c,
  down: 0x7d,
  up: 0x7e,
  f1: 0x7a,
  f2: 0x78,
  f3: 0x63,
  f4: 0x76,
  f5: 0x60,
  f6: 0x61,
  f7: 0x62,
  f8: 0x64,
  f9: 0x65,
  f10: 0x6d,
  f11: 0x67,
  f12: 0x6f,
  ctrl: 0x3b,
  shift: 0x38,
  alt: 0x3a,
  super: 0x37,
};

/** Characters typed with Shift, and the key each is on in the layout the key codes above are of (US). */
const SHIFTED: Record<string, string> = {
  "~": "`",
  "!": "1",
  "@": "2",
  "#": "3",
  $: "4",
  "%": "5",
  "^": "6",
  "&": "7",
  "*": "8",
  "(": "9",
  ")": "0",
  _: "-",
  "+": "=",
  "{": "[",
  "}": "]",
  "|": "\\",
  ":": ";",
  '"': "'",
  "<": ",",
  ">": ".",
  "?": "/",
};

/** Splits a chord into the CGEventFlags of its modifiers and the key codes to press. */
export function macKeys(keys: string[]): { flags: number; codes: number[]; text: string | null } {
  let flags = 0;
  const codes: number[] = [];
  let text: string | null = null;
  for (const k of keys) {
    const lower = k.toLowerCase();
    if (FLAGS[lower] !== undefined) {
      flags |= FLAGS[lower];
      if (keys.length === 1) codes.push(KEYCODES[lower]); // a lone modifier is pressed itself
      continue;
    }
    const code = KEYCODES[lower];
    const base = SHIFTED[k];
    if (code !== undefined) codes.push(code);
    else if (keys.length > 1 && base !== undefined) {
      // In a shortcut, a character typed with Shift is its key with Shift (Cmd+Shift+? opens Help).
      codes.push(KEYCODES[base] as number);
      flags |= FLAGS.shift as number;
    } else text = k; // a character without a key code (é, ü): type it instead
  }
  // "ctrl+A" means ctrl+shift+a.
  const last = keys[keys.length - 1] ?? "";
  if (last.length === 1 && last !== last.toLowerCase()) flags |= FLAGS.shift;
  return { flags, codes, text };
}

const ANSWER_MS = 10_000;

/**
 * Where the helper is as a program that can be started: written into the agent's folder, named by
 * what is in it (inside the built agent it is only bytes), and checked against the lock's hash each
 * time: a copy someone changed there would run with the app's Accessibility permission.
 */
export async function helperProgram(home: string): Promise<string> {
  const dir = join(home, "bin");
  const to = join(dir, `openbot-input-${lock.binary.slice(0, 12)}`);
  const same = existsSync(to) && new Bun.CryptoHasher("sha256").update(readFileSync(to)).digest("hex") === lock.binary;
  if (!same) {
    mkdirSync(dir, { recursive: true });
    rmSync(to, { force: true });
    writeFileSync(to, new Uint8Array(await Bun.file(helperFile).arrayBuffer()), { mode: 0o755 });
    chmodSync(to, 0o755);
  }
  return to;
}

export class MacDriver implements InputDriver {
  private proc: ReturnType<typeof Bun.spawn> | null = null;
  private waiting = new Map<number, { resolve: (out: string) => void; reject: (err: Error) => void }>();
  private n = 0;

  constructor(private home: string) {}

  /** The helper, started once and kept; started again if it ended. */
  private async helper() {
    if (this.proc && this.proc.exitCode === null) return this.proc;
    const proc = Bun.spawn([await helperProgram(this.home)], { stdin: "pipe", stdout: "pipe", stderr: "ignore" });
    this.proc = proc;
    void (async () => {
      let buffer = "";
      const decoder = new TextDecoder();
      for await (const chunk of proc.stdout as ReadableStream<Uint8Array>) {
        buffer += decoder.decode(chunk, { stream: true });
        for (let i = buffer.indexOf("\n"); i >= 0; i = buffer.indexOf("\n")) {
          const [id, how, rest] = buffer.slice(0, i).split("\t");
          buffer = buffer.slice(i + 1);
          const w = this.waiting.get(Number(id));
          if (!w) continue;
          this.waiting.delete(Number(id));
          if (how === "ok") w.resolve(rest ?? "");
          else w.reject(new Error(`The Mac's input helper refused: ${rest ?? "no reason given"}`));
        }
      }
      // It ended: whoever still waits is told, and the next call starts a new one.
      for (const w of this.waiting.values()) w.reject(new Error("The Mac's input helper ended."));
      this.waiting.clear();
    })();
    return proc;
  }

  /** One thing for the helper to do; over when it has done it. */
  private async h(...args: (string | number)[]): Promise<string> {
    const proc = await this.helper();
    const id = ++this.n;
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.waiting.delete(id)) reject(new Error("The Mac's input helper did not answer."));
      }, ANSWER_MS);
      this.waiting.set(id, {
        resolve: (out) => {
          clearTimeout(timer);
          resolve(out);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      const stdin = proc.stdin as import("bun").FileSink;
      stdin.write(`${id}\t${args.map(String).join("\t")}\n`);
      stdin.flush();
    });
  }

  /** Ends the helper: it lets go of what it holds and leaves (tests; the agent's own end closes its line too). */
  async close() {
    const proc = this.proc;
    this.proc = null;
    if (!proc || proc.exitCode !== null) return;
    (proc.stdin as import("bun").FileSink).end();
    await proc.exited;
  }

  async position(): Promise<Point> {
    const [x, y] = (await this.h("pos")).trim().split(/\s+/).map(Number);
    return { x: x || 0, y: y || 0 };
  }
  async move(p: Point) {
    await this.h("move", p.x, p.y);
  }
  async click(p: Point, button: Button, count: number, modifiers: string[]) {
    await this.h("click", button, p.x, p.y, count, macKeys(modifiers).flags);
  }
  /** One line of the wheel moves a page 40 pixels (measured in Chrome). */
  wheelPixels = 40;

  async button(p: Point, button: Button, down: boolean, count = 1) {
    await this.h("button", down ? "down" : "up", button, p.x, p.y, count);
  }
  async scroll(p: Point, dx: number, dy: number, modifiers: string[]) {
    await this.h("scroll", p.x, p.y, dx, dy, macKeys(modifiers).flags);
  }
  async type(text: string) {
    // As base64: a line to the helper holds no tab and no line break of the text's own.
    if (text) await this.h("type", Buffer.from(text, "utf8").toString("base64"));
  }
  async key(keys: string[], down: boolean | "press") {
    const { flags, codes, text } = macKeys(keys);
    if (text && !codes.length && !flags) return this.type(text);
    await this.h("key", down === "press" ? "press" : down ? "down" : "up", flags, ...codes);
  }
}
