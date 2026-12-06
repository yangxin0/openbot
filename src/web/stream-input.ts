// Mouse and keyboard for a desktop that is shown as video (the canvas's "Live view as video"
// board). They travel the same way as the video, on channels of the view's connection, in
// the packets Sunshine takes from every Moonlight client: an "input" control packet (type
// 0x0206, its length, then the input's own length and kind). The bytes are those of the
// protocol's own tests (moonlight-common-rust, stream/proto/control/packet_tests.rs), which
// test/stream-input.test.ts repeats.
//
// Keys are named as Windows names them (virtual-key codes), whatever system the desktop runs;
// Sunshine turns them into the desktop's own. What makes a character is sent as text instead,
// so any layout and any input method on this device works.

/** Keys held with a key or a press, as the packet counts them. */
export const MOD = { Shift: 1, Control: 2, Alt: 4, Meta: 8 } as const;
export type ModName = keyof typeof MOD;

/** The key each modifier is, pressed by itself. */
const MOD_KEY: Record<ModName, number> = { Shift: 0xa0, Control: 0xa2, Alt: 0xa4, Meta: 0x5b };
const NAMED: Record<string, number> = {
  Backspace: 0x08,
  Tab: 0x09,
  Enter: 0x0d,
  Escape: 0x1b,
  PageUp: 0x21,
  PageDown: 0x22,
  End: 0x23,
  Home: 0x24,
  ArrowLeft: 0x25,
  ArrowUp: 0x26,
  ArrowRight: 0x27,
  ArrowDown: 0x28,
  Delete: 0x2e,
};
/** The key a character is on, on the layout these codes are named after (US). */
const ON_KEY: Record<string, number> = {
  " ": 0x20,
  ";": 0xba,
  ":": 0xba,
  "=": 0xbb,
  "+": 0xbb,
  ",": 0xbc,
  "<": 0xbc,
  "-": 0xbd,
  _: 0xbd,
  ".": 0xbe,
  ">": 0xbe,
  "/": 0xbf,
  "?": 0xbf,
  "`": 0xc0,
  "~": 0xc0,
  "[": 0xdb,
  "{": 0xdb,
  "\\": 0xdc,
  "|": 0xdc,
  "]": 0xdd,
  "}": 0xdd,
  "'": 0xde,
  '"': 0xde,
};
const SHIFTED_DIGITS = ")!@#$%^&*(";

/** The code of a key by its name ("Enter", "ArrowUp") or by the character on it ("c", "/"); null when it has none. */
export function keyCode(key: string): number | null {
  if (NAMED[key] !== undefined) return NAMED[key];
  if (key.length !== 1) return null;
  if (/[a-z]/i.test(key)) return key.toUpperCase().charCodeAt(0);
  if (/[0-9]/.test(key)) return key.charCodeAt(0);
  const digit = SHIFTED_DIGITS.indexOf(key);
  if (digit >= 0) return 0x30 + digit;
  return ON_KEY[key] ?? null;
}

/** An input packet: its kind (as four bytes, lowest first) and what follows it. */
function input(kind: number, body: number[]): Uint8Array {
  const size = 4 + body.length;
  return Uint8Array.from([
    0x06,
    0x02,
    (size + 4) & 0xff,
    (size + 4) >> 8,
    (size >>> 24) & 0xff,
    (size >>> 16) & 0xff,
    (size >>> 8) & 0xff,
    size & 0xff,
    kind & 0xff,
    (kind >>> 8) & 0xff,
    (kind >>> 16) & 0xff,
    (kind >>> 24) & 0xff,
    ...body,
  ]);
}
/** A whole number as two bytes, highest first, as these packets write places and amounts. */
const two = (n: number) => {
  const v = Math.max(-32768, Math.min(32767, Math.round(n))) & 0xffff;
  return [v >> 8, v & 0xff];
};

/** Where the pointer is, on a picture of this size. */
export const pointerAt = (x: number, y: number, width: number, height: number) =>
  input(0x05, [...two(x), ...two(y), 0, 0, ...two(width), ...two(height)]);

const BUTTON = { left: 1, middle: 2, right: 3 } as const;
/** A mouse button going down or coming up. */
export const mouseButton = (down: boolean, button: keyof typeof BUTTON) => input(down ? 0x08 : 0x09, [BUTTON[button]]);

/** The wheel, up and down: 120 is one notch, and more than zero is away from you (up). */
export const wheel = (amount: number) => input(0x0a, [...two(amount), ...two(amount), 0, 0]);
/** The wheel, sideways: more than zero is to the right. */
export const wheelAcross = (amount: number) => input(0x55000001, two(amount));

/** A key going down or coming up, with the modifiers held then. */
export const keyPacket = (down: boolean, code: number, mods: number) =>
  input(down ? 0x03 : 0x04, [0, code & 0xff, code >> 8, mods & 0xff, 0, 0]);

/** Text, in as many packets as it needs: each takes 32 bytes, and no character is cut in two. */
export function textPackets(text: string): Uint8Array[] {
  const encoder = new TextEncoder();
  const out: Uint8Array[] = [];
  let part: number[] = [];
  for (const character of text) {
    const bytes = encoder.encode(character);
    if (part.length + bytes.length > 32) {
      out.push(input(0x17, part));
      part = [];
    }
    part.push(...bytes);
  }
  if (part.length) out.push(input(0x17, part));
  return out;
}

/** What a wheel's movement on this device (in pixels, down and right counted up) is in notches of 120. */
export const wheelAmount = (pixels: number) => Math.round(pixels * 1.2);

/**
 * A key with the modifiers held, as the view names it ("Enter", "Shift+Tab", "Control+c"):
 * the packets that press the modifiers, press and release the key, and let the modifiers go.
 * Nothing for a key these packets cannot name.
 */
export function keyStroke(sent: string): Uint8Array[] {
  const parts = sent === "+" ? ["+"] : sent.endsWith("++") ? [...sent.slice(0, -2).split("+"), "+"] : sent.split("+");
  const key = parts.pop() ?? "";
  const code = keyCode(key);
  const held = parts.filter((p): p is ModName => p in MOD);
  if (code === null || held.length !== parts.length) return [];
  const out: Uint8Array[] = [];
  let mask = 0;
  for (const m of held) {
    mask |= MOD[m];
    out.push(keyPacket(true, MOD_KEY[m], mask));
  }
  out.push(keyPacket(true, code, mask), keyPacket(false, code, mask));
  for (const m of held.reverse()) {
    mask &= ~MOD[m];
    out.push(keyPacket(false, MOD_KEY[m], mask));
  }
  return out;
}

/** The modifiers of a press on the picture going down (true) or up, one packet each. */
export function modifierKeys(down: boolean, mods: readonly string[]): Uint8Array[] {
  const held = mods.filter((m): m is ModName => m in MOD);
  let mask = down ? 0 : held.reduce((all, m) => all | MOD[m], 0);
  return (down ? held : [...held].reverse()).map((m) => {
    mask = down ? mask | MOD[m] : mask & ~MOD[m];
    return keyPacket(down, MOD_KEY[m], mask);
  });
}
