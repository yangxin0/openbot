// The agent speaks to a Linux screen itself: the X server's own protocol over its local
// socket, so that nothing else has to be installed for bots to use a desktop (no xdotool, no
// ImageMagick). Only what OpenBot needs of it: who the screen is, where the pointer is, a
// picture of the screen (GetImage), the keyboard's layout, and mouse and keyboard as if a
// person used them (the XTEST extension, which every X server has, also a screen in memory).
//
// Only screens on this computer (":0", ":99"): the agent never reaches for another machine's.

import { existsSync, readFileSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";

export interface XScreen {
  root: number;
  width: number;
  height: number;
  depth: number;
  bitsPerPixel: number;
}

/** What a window is told of the mouse and keyboard (tests read these). */
export interface XEvent {
  /** 2 key down, 3 key up, 4 button down, 5 button up, 6 pointer moved. */
  type: number;
  /** The key's code or the button's number. */
  detail: number;
  x: number;
  y: number;
  /** The modifiers and buttons held just before. */
  state: number;
}

export const FAKE = { keyDown: 2, keyUp: 3, buttonDown: 4, buttonUp: 5, motion: 6 } as const;
const NO_SYMBOL = 0;
const ANSWER_MS = 10_000;

/** The number of a screen on this computer, from what DISPLAY says; null for anything else. */
export function displayNumber(display: string | undefined): number | null {
  const m = /^(?:unix)?:(\d{1,5})(?:\.\d+)?$/.exec(display ?? "");
  return m ? Number(m[1]) : null;
}

/** The cookie a screen asks of its clients, from an Xauthority file; null when it has none for this screen. */
export function cookieFor(file: Uint8Array, display: number): Buffer | null {
  const b = Buffer.from(file.buffer, file.byteOffset, file.byteLength);
  let at = 0;
  const field = () => {
    const n = b.readUInt16BE(at);
    at += 2;
    const v = b.subarray(at, at + n);
    if (v.length !== n) throw new Error("cut short");
    at += n;
    return v;
  };
  try {
    while (at + 2 <= b.length) {
      at += 2; // the family of the address
      field(); // the address
      const number = field().toString();
      const name = field().toString();
      const data = field();
      if (name === "MIT-MAGIC-COOKIE-1" && (number === "" || number === String(display))) return Buffer.from(data);
    }
  } catch {
    // A file that ends in the middle of an entry has no more entries.
  }
  return null;
}

const pad4 = (n: number) => (n + 3) & ~3;

/** A request: its number, the one byte that travels in its head, and its body (padded to whole words). */
export function xRequest(opcode: number, data: number, body: Uint8Array = new Uint8Array(0)): Buffer {
  const out = Buffer.alloc(4 + pad4(body.length));
  out[0] = opcode;
  out[1] = data;
  out.writeUInt16LE(out.length / 4, 2);
  out.set(body, 4);
  return out;
}

interface Waiting {
  resolve: (reply: Buffer) => void;
  reject: (err: Error) => void;
}

export class X11 {
  screen: XScreen = { root: 0, width: 0, height: 0, depth: 0, bitsPerPixel: 0 };
  minKeycode = 8;
  maxKeycode = 255;
  /** Whether mouse and keyboard can be sent (the XTEST extension). */
  hasTest = false;
  onEvent: ((e: XEvent) => void) | null = null;

  private pending: Buffer[] = [];
  private size = 0;
  private seq = 0;
  private waiting = new Map<number, Waiting>();
  /** What the server refused since the last `sync`, of requests that have no answer. */
  private refused: Error | null = null;
  private gone: Error | null = null;
  private idBase = 0;
  private idMask = 0;
  private ids = 0;
  private testOpcode = 0;
  private setup: { resolve: () => void; reject: (err: Error) => void } | null = null;

  private constructor(private socket: Socket) {}

  /** Connects to the screen DISPLAY names. Throws with the reason when there is none to connect to. */
  static async open(
    display: string | undefined = process.env.DISPLAY,
    env: Record<string, string | undefined> = process.env,
  ): Promise<X11> {
    const number = displayNumber(display);
    if (number === null)
      throw new Error(display ? `Only a screen on this computer can be used, not "${display}".` : "No screen is set (DISPLAY).");
    const path = `/tmp/.X11-unix/X${number}`;
    const authFile = env.XAUTHORITY || join(env.HOME || homedir(), ".Xauthority");
    const cookie = existsSync(authFile) ? cookieFor(readFileSync(authFile), number) : null;
    const socket = connect(path);
    const x = new X11(socket);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`The screen ${display} did not answer.`)), ANSWER_MS);
      x.setup = {
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      };
      socket.once("error", (err) =>
        x.end(new Error(`There is no screen ${display} to connect to (${(err as NodeJS.ErrnoException).code ?? err.message}).`)),
      );
      socket.once("close", () => x.end(new Error("The screen closed the connection.")));
      socket.on("data", (chunk: Buffer) => x.take(chunk));
      socket.once("connect", () => {
        const name = cookie ? Buffer.from("MIT-MAGIC-COOKIE-1") : Buffer.alloc(0);
        const data = cookie ?? Buffer.alloc(0);
        const hello = Buffer.alloc(12 + pad4(name.length) + pad4(data.length));
        hello[0] = 0x6c; // numbers with their lowest byte first
        hello.writeUInt16LE(11, 2);
        hello.writeUInt16LE(0, 4);
        hello.writeUInt16LE(name.length, 6);
        hello.writeUInt16LE(data.length, 8);
        name.copy(hello, 12);
        data.copy(hello, 12 + pad4(name.length));
        socket.write(hello);
      });
    }).catch((err) => {
      socket.destroy();
      throw err;
    });
    // The extension that sends mouse and keyboard: asked for once.
    const name = Buffer.from("XTEST");
    const body = Buffer.alloc(4 + name.length);
    body.writeUInt16LE(name.length, 0);
    name.copy(body, 4);
    const ext = await x.ask(xRequest(98, 0, body));
    x.hasTest = ext[8] === 1;
    x.testOpcode = ext[9] as number;
    return x;
  }

  /** Whether the screen is still there to talk to. */
  get open(): boolean {
    return this.gone === null;
  }

  close() {
    this.end(new Error("The connection to the screen was closed."));
  }

  /** An id for something this client makes (a window). */
  newId(): number {
    return this.idBase | (++this.ids & this.idMask);
  }

  /** Sends a request that is answered, and gives the answer whole. */
  ask(request: Buffer): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      if (this.gone) return reject(this.gone);
      this.seq = (this.seq + 1) & 0xffff;
      const seq = this.seq;
      const timer = setTimeout(() => {
        if (this.waiting.delete(seq)) reject(new Error("The screen did not answer."));
      }, ANSWER_MS);
      this.waiting.set(seq, {
        resolve: (reply) => {
          clearTimeout(timer);
          resolve(reply);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.socket.write(request);
    });
  }

  /** Sends a request that has no answer. What the server refuses of these is said by the next `sync`. */
  send(request: Buffer) {
    if (this.gone) throw this.gone;
    this.seq = (this.seq + 1) & 0xffff;
    this.socket.write(request);
  }

  /** Over when the server has taken everything sent so far; throws what it refused of it. */
  async sync(): Promise<void> {
    await this.ask(xRequest(43, 0)); // GetInputFocus: the smallest question there is
    const refused = this.refused;
    this.refused = null;
    if (refused) throw refused;
  }

  /** Makes a name known to the screen (programs ask for a property by a name's number), and gives its number. */
  async atom(name: string): Promise<number> {
    const text = Buffer.from(name, "latin1");
    const body = Buffer.alloc(4 + text.length);
    body.writeUInt16LE(text.length, 0);
    text.copy(body, 4);
    return (await this.ask(xRequest(16, 0, body))).readUInt32LE(8);
  }

  /** Where the pointer is. */
  async pointer(): Promise<{ x: number; y: number }> {
    const body = Buffer.alloc(4);
    body.writeUInt32LE(this.screen.root, 0);
    const r = await this.ask(xRequest(38, 0, body));
    return { x: r.readInt16LE(16), y: r.readInt16LE(18) };
  }

  /** A part of the screen as the server holds it: rows of pixels, four bytes each (blue, green, red, nothing). */
  async image(x: number, y: number, width: number, height: number): Promise<Buffer> {
    if (this.screen.depth !== 24 || this.screen.bitsPerPixel !== 32)
      throw new Error(`A screen with ${this.screen.depth} bits of colour is not read (only 24).`);
    const body = Buffer.alloc(16);
    body.writeUInt32LE(this.screen.root, 0);
    body.writeInt16LE(x, 4);
    body.writeInt16LE(y, 6);
    body.writeUInt16LE(width, 8);
    body.writeUInt16LE(height, 10);
    body.writeUInt32LE(0xffffffff, 12);
    const r = await this.ask(xRequest(73, 2, body)); // ZPixmap: whole pixels
    const data = r.subarray(32, 32 + width * height * 4);
    if (data.length !== width * height * 4) throw new Error("The screen sent less of the picture than asked.");
    return data;
  }

  /** The keyboard's layout: for each key code from `minKeycode` on, the characters it makes (plain, with Shift, …). */
  async keyboard(): Promise<{ per: number; syms: number[] }> {
    const body = Buffer.from([this.minKeycode, this.maxKeycode - this.minKeycode + 1, 0, 0]);
    const r = await this.ask(xRequest(101, 0, body));
    const n = r.readUInt32LE(4);
    const syms: number[] = [];
    for (let i = 0; i < n; i++) syms.push(r.readUInt32LE(32 + i * 4));
    return { per: r[1] as number, syms };
  }

  /** Gives a key code other characters (to type one the layout does not have). */
  setKey(keycode: number, syms: number[]) {
    const body = Buffer.alloc(4 + syms.length * 4);
    body[0] = keycode;
    body[1] = syms.length;
    for (let i = 0; i < syms.length; i++) body.writeUInt32LE(syms[i] as number, 4 + i * 4);
    this.send(xRequest(100, 1, body));
  }

  /** Mouse or keyboard as if a person used them: a key or button going down or up, or the pointer at a place. */
  fake(type: number, detail: number, x = 0, y = 0) {
    if (!this.hasTest) throw new Error("This screen takes no mouse or keyboard from programs (no XTEST).");
    const body = Buffer.alloc(32);
    body[0] = type;
    body[1] = type === FAKE.motion ? 0 : detail; // for the pointer: 0 means "at this place", not "by this much"
    body.writeUInt32LE(0, 4); // at once
    body.writeUInt32LE(type === FAKE.motion ? this.screen.root : 0, 8);
    body.writeInt16LE(x, 20);
    body.writeInt16LE(y, 22);
    this.send(xRequest(this.testOpcode, 2, body));
  }

  private end(err: Error) {
    if (this.gone) return;
    this.gone = err;
    this.setup?.reject(err);
    this.setup = null;
    for (const w of this.waiting.values()) w.reject(err);
    this.waiting.clear();
    this.socket.destroy();
  }

  private take(chunk: Buffer) {
    this.pending.push(chunk);
    this.size += chunk.length;
    for (;;) {
      const head = this.setup ? 8 : 32;
      if (this.size < head) return;
      if ((this.pending[0] as Buffer).length < head) this.pending = [Buffer.concat(this.pending)];
      const first = this.pending[0] as Buffer;
      // How long this message is: the greeting says so in words; an answer and a long event say how much follows 32 bytes.
      const kind = first[0] as number;
      const total = this.setup ? 8 + first.readUInt16LE(6) * 4 : kind === 1 || (kind & 0x7f) === 35 ? 32 + first.readUInt32LE(4) * 4 : 32;
      if (this.size < total) return;
      // Put together once, when the whole message is there (a picture of the screen comes in many pieces).
      const all = this.pending.length === 1 ? first : Buffer.concat(this.pending);
      const rest = all.subarray(total);
      this.pending = rest.length ? [rest] : [];
      this.size = rest.length;
      const message = all.subarray(0, total);
      if (this.setup) this.greeted(message);
      else this.heard(message);
    }
  }

  private greeted(m: Buffer) {
    const setup = this.setup;
    this.setup = null;
    if (m[0] !== 1) {
      const why = m[0] === 0 ? m.subarray(8, 8 + (m[1] as number)).toString() : "it asks for a sign-in this agent does not know";
      const err = new Error(`The screen refused the connection: ${why.trim() || "no reason given"}.`);
      this.gone = err;
      this.socket.destroy();
      setup?.reject(err);
      return;
    }
    const d = m.subarray(8);
    this.idBase = d.readUInt32LE(4);
    this.idMask = d.readUInt32LE(8);
    const vendor = d.readUInt16LE(16);
    const formats = d[21] as number;
    this.minKeycode = d[26] as number;
    this.maxKeycode = d[27] as number;
    const formatsAt = 32 + pad4(vendor);
    const s = formatsAt + formats * 8;
    const depth = d[s + 38] as number;
    let bitsPerPixel = 0;
    for (let i = 0; i < formats; i++) if (d[formatsAt + i * 8] === depth) bitsPerPixel = d[formatsAt + i * 8 + 1] as number;
    this.screen = { root: d.readUInt32LE(s), width: d.readUInt16LE(s + 20), height: d.readUInt16LE(s + 22), depth, bitsPerPixel };
    // Pictures are read as "lowest byte first"; a server that keeps them the other way round is not read.
    if (d[22] !== 0) this.screen.bitsPerPixel = 0;
    setup?.resolve();
  }

  private heard(m: Buffer) {
    const kind = m[0] as number;
    if (kind === 1 || kind === 0) {
      const seq = m.readUInt16LE(2);
      const w = this.waiting.get(seq);
      if (kind === 1) {
        if (w) {
          this.waiting.delete(seq);
          w.resolve(m);
        }
        return;
      }
      const err = new Error(`The screen refused a request (error ${m[1]}, request ${m[10]}.${m.readUInt16LE(8)}).`);
      if (w) {
        this.waiting.delete(seq);
        w.reject(err);
      } else this.refused ??= err;
      return;
    }
    const type = kind & 0x7f;
    // Keys, buttons and the pointer; and the word that what the keys make has changed (34), which every client is told.
    if ((type >= 2 && type <= 6) || type === 34)
      this.onEvent?.({ type, detail: m[1] as number, x: m.readInt16LE(20), y: m.readInt16LE(22), state: m.readUInt16LE(28) });
  }
}

/** Names of keys that are not characters, as X calls them by number. */
const NAMED: Record<string, number> = {
  return: 0xff0d,
  tab: 0xff09,
  space: 0x20,
  backspace: 0xff08,
  escape: 0xff1b,
  delete: 0xffff,
  insert: 0xff63,
  home: 0xff50,
  left: 0xff51,
  up: 0xff52,
  right: 0xff53,
  down: 0xff54,
  pageup: 0xff55,
  pagedown: 0xff56,
  end: 0xff57,
  shift: 0xffe1,
  ctrl: 0xffe3,
  alt: 0xffe9,
  super: 0xffeb,
};

/** What X calls a key: a named one, an F key, or one character (any script). Null for anything else. */
export function keysymOf(key: string): number | null {
  const lower = key.toLowerCase();
  if (NAMED[lower] !== undefined) return NAMED[lower];
  const f = /^f(\d{1,2})$/.exec(lower);
  if (f && Number(f[1]) >= 1 && Number(f[1]) <= 24) return 0xffbe + Number(f[1]) - 1;
  if ([...key].length !== 1) return null;
  const cp = key.codePointAt(0) as number;
  if (cp === 0x09) return NAMED.tab as number;
  // Latin-1 has its own numbers; every other character is its Unicode number with a mark.
  if ((cp >= 0x20 && cp <= 0x7e) || (cp >= 0xa0 && cp <= 0xff)) return cp;
  return cp >= 0x100 ? 0x01000000 | cp : null;
}

/** The keyboard as its layout says: which key code makes a character, with Shift or without. */
export class Keys {
  constructor(
    private min: number,
    private per: number,
    private syms: number[],
  ) {}

  /** The key code for a character or named key, and whether Shift is held for it. */
  find(sym: number): { code: number; shift: boolean } | null {
    const n = this.syms.length / this.per;
    for (const level of [0, 1]) {
      if (level >= this.per) break;
      for (let i = 0; i < n; i++) if (this.syms[i * this.per + level] === sym) return { code: this.min + i, shift: level === 1 };
    }
    // A layout that lists only "a" for a key still makes "A" with Shift.
    if (sym >= 0x41 && sym <= 0x5a) {
      const lower = this.find(sym + 0x20);
      if (lower && !lower.shift) return { code: lower.code, shift: true };
    }
    return null;
  }

  /** The key codes that make nothing: free to be given a character for a moment. None when every key is used. */
  spares(): number[] {
    const out: number[] = [];
    const n = this.syms.length / this.per;
    for (let i = n - 1; i >= 0; i--) {
      let free = true;
      for (let l = 0; l < this.per; l++) if (this.syms[i * this.per + l] !== NO_SYMBOL) free = false;
      if (free) out.push(this.min + i);
    }
    return out;
  }

  get width(): number {
    return this.per;
  }
}
