// macOS: input through a small Swift helper built on CoreGraphics (compiled
// once with the Command Line Tools and kept in ~/.openbot/bin), screenshots
// through screencapture and sips. The agent needs Accessibility and Screen
// Recording permission.

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Button, InputDriver, Point } from "../desktop.ts";
import { readAndRemove, remove, run, tempPng } from "./common.ts";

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
    if (code !== undefined) codes.push(code);
    else text = k; // a character without a key code (é, ü): type it instead
  }
  // "ctrl+A" means ctrl+shift+a.
  const last = keys[keys.length - 1] ?? "";
  if (last.length === 1 && last !== last.toLowerCase()) flags |= FLAGS.shift;
  return { flags, codes, text };
}

const HELPER_SOURCE = String.raw`
import Foundation
import CoreGraphics

let a = Array(CommandLine.arguments.dropFirst())
func num(_ i: Int) -> Double { return i < a.count ? (Double(a[i]) ?? 0) : 0 }
func flags(_ i: Int) -> CGEventFlags { return CGEventFlags(rawValue: UInt64(i < a.count ? (UInt64(a[i]) ?? 0) : 0)) }
let src = CGEventSource(stateID: .hidSystemState)
func post(_ e: CGEvent?) { e?.post(tap: .cghidEventTap) }
func mouse(_ type: CGEventType, _ p: CGPoint, _ b: CGMouseButton, _ f: CGEventFlags = [], click: Int64 = 1) {
  let e = CGEvent(mouseEventSource: src, mouseType: type, mouseCursorPosition: p, mouseButton: b)
  e?.setIntegerValueField(.mouseEventClickState, value: click)
  e?.flags = f
  post(e)
}
func btn(_ s: String) -> (CGMouseButton, CGEventType, CGEventType) {
  switch s {
  case "right": return (.right, .rightMouseDown, .rightMouseUp)
  case "middle": return (.center, .otherMouseDown, .otherMouseUp)
  default: return (.left, .leftMouseDown, .leftMouseUp)
  }
}
switch a.first ?? "" {
case "pos":
  let p = CGEvent(source: nil)?.location ?? .zero
  print("\(p.x) \(p.y)")
case "move":
  mouse(.mouseMoved, CGPoint(x: num(1), y: num(2)), .left)
case "click":
  let (b, down, up) = btn(a[1]); let p = CGPoint(x: num(2), y: num(3)); let f = flags(5)
  mouse(.mouseMoved, p, b)
  for i in 1...max(1, Int(num(4))) { mouse(down, p, b, f, click: Int64(i)); mouse(up, p, b, f, click: Int64(i)); usleep(30000) }
case "button":
  let (b, down, up) = btn(a[2])
  mouse(a[1] == "down" ? down : up, CGPoint(x: num(3), y: num(4)), b)
case "drag":
  let f = flags(5); let p1 = CGPoint(x: num(1), y: num(2)); let p2 = CGPoint(x: num(3), y: num(4))
  mouse(.mouseMoved, p1, .left); mouse(.leftMouseDown, p1, .left, f)
  for i in 1...12 {
    let t = Double(i) / 12
    mouse(.leftMouseDragged, CGPoint(x: p1.x + (p2.x - p1.x) * t, y: p1.y + (p2.y - p1.y) * t), .left, f)
    usleep(8000)
  }
  mouse(.leftMouseUp, p2, .left, f)
case "scroll":
  mouse(.mouseMoved, CGPoint(x: num(1), y: num(2)), .left)
  let e = CGEvent(scrollWheelEvent2Source: src, units: .line, wheelCount: 2, wheel1: Int32(-num(4)), wheel2: Int32(-num(3)), wheel3: 0)
  e?.flags = flags(5)
  post(e)
case "key":
  let f = flags(2)
  let codes = a.dropFirst(3).compactMap { CGKeyCode($0) }
  if a[1] != "up" { for c in codes { let e = CGEvent(keyboardEventSource: src, virtualKey: c, keyDown: true); e?.flags = f; post(e) } }
  if a[1] != "down" { for c in codes.reversed() { let e = CGEvent(keyboardEventSource: src, virtualKey: c, keyDown: false); e?.flags = f; post(e) } }
case "type":
  let text = a.dropFirst().joined(separator: " ")
  for ch in text {
    var u = Array(String(ch).utf16)
    let d = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: true)
    d?.keyboardSetUnicodeString(stringLength: u.count, unicodeString: &u)
    post(d)
    let up = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: false)
    up?.keyboardSetUnicodeString(stringLength: u.count, unicodeString: &u)
    post(up)
    usleep(4000)
  }
default:
  FileHandle.standardError.write("unknown command\n".data(using: .utf8)!)
  exit(2)
}
`;

/** Whether the helper exists or can be compiled (Command Line Tools installed). */
export async function macHelperAvailable(home: string): Promise<boolean> {
  if (existsSync(helperPath(home))) return true;
  const p = Bun.spawn(["xcode-select", "-p"], { stdout: "ignore", stderr: "ignore" });
  return (await p.exited) === 0 && existsSync("/usr/bin/swiftc");
}

function helperPath(home: string): string {
  return join(home, "bin", "openbot-input");
}

export class MacDriver implements InputDriver {
  private ready: Promise<string> | null = null;

  constructor(private home: string) {}

  /** Compiles the helper on first use. */
  helper(): Promise<string> {
    this.ready ??= (async () => {
      const bin = helperPath(this.home);
      if (existsSync(bin)) return bin;
      mkdirSync(join(this.home, "bin"), { recursive: true });
      const src = join(this.home, "bin", "openbot-input.swift");
      writeFileSync(src, HELPER_SOURCE);
      await run(["swiftc", "-O", "-o", bin, src], { timeoutMs: 180_000 });
      return bin;
    })().catch((err) => {
      this.ready = null;
      throw new Error(
        `Could not build the macOS input helper (needs the Xcode Command Line Tools: xcode-select --install): ${err instanceof Error ? err.message : err}`,
      );
    });
    return this.ready;
  }

  private async h(...args: (string | number)[]): Promise<string> {
    return run([await this.helper(), ...args.map(String)]);
  }

  async capture(): Promise<string> {
    const path = tempPng("shot");
    await run(["screencapture", "-x", "-t", "png", path]);
    return path;
  }
  async resize(path: string, w: number, h: number, format: "png" | "jpeg" = "png") {
    const out = tempPng("resized").replace(/\.png$/, format === "jpeg" ? ".jpg" : ".png");
    const fmt = format === "jpeg" ? ["-s", "format", "jpeg", "-s", "formatOptions", "60"] : [];
    await run(["sips", ...fmt, "-z", String(h), String(w), path, "--out", out]);
    return readAndRemove(out);
  }
  async crop(path: string, r: { x: number; y: number; w: number; h: number }, w: number, h: number) {
    const cropped = tempPng("crop");
    await run(["sips", "-c", String(r.h), String(r.w), "--cropOffset", String(r.y), String(r.x), path, "--out", cropped]);
    try {
      return await this.resize(cropped, w, h);
    } finally {
      await remove(cropped);
    }
  }
  cleanup = remove;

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
  async button(p: Point, button: Button, down: boolean) {
    await this.h("button", down ? "down" : "up", button, p.x, p.y);
  }
  async drag(from: Point, to: Point, modifiers: string[]) {
    await this.h("drag", from.x, from.y, to.x, to.y, macKeys(modifiers).flags);
  }
  async scroll(p: Point, dx: number, dy: number, modifiers: string[]) {
    await this.h("scroll", p.x, p.y, dx, dy, macKeys(modifiers).flags);
  }
  async type(text: string) {
    if (text) await this.h("type", text);
  }
  async key(keys: string[], down: boolean | "press") {
    const { flags, codes, text } = macKeys(keys);
    if (text && !codes.length && !flags) return this.type(text);
    await this.h("key", down === "press" ? "press" : down ? "down" : "up", flags, ...codes);
  }
}
