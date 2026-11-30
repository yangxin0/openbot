// Linux (X11): input through xdotool, screenshots through ImageMagick or scrot.
// Pointer moves use --sync, so the next command starts once the pointer is there.

import type { Button, InputDriver, Point } from "../desktop.ts";
import { readAndRemove, remove, run, tempPng } from "./common.ts";

const BUTTONS: Record<Button, string> = { left: "1", middle: "2", right: "3" };
const NAMES: Record<string, string> = {
  ctrl: "ctrl",
  shift: "shift",
  alt: "alt",
  super: "super",
  return: "Return",
  escape: "Escape",
  backspace: "BackSpace",
  delete: "Delete",
  tab: "Tab",
  space: "space",
  up: "Up",
  down: "Down",
  left: "Left",
  right: "Right",
  home: "Home",
  end: "End",
  pageup: "Prior",
  pagedown: "Next",
  insert: "Insert",
};

export function xdotoolKey(k: string): string {
  if (NAMES[k]) return NAMES[k];
  if (/^f\d{1,2}$/.test(k)) return k.toUpperCase();
  return k;
}

export class XdotoolDriver implements InputDriver {
  constructor(private magick = Bun.which("magick") ? ["magick"] : ["convert"]) {}

  async capture(): Promise<string> {
    const path = tempPng("shot");
    if (Bun.which("import")) await run(["import", "-window", "root", path]);
    else await run(["scrot", "-o", path]);
    return path;
  }
  async resize(path: string, w: number, h: number, format: "png" | "jpeg" = "png") {
    const out = tempPng("resized").replace(/\.png$/, format === "jpeg" ? ".jpg" : ".png");
    await run([...this.magick, path, "-resize", `${w}x${h}!`, ...(format === "jpeg" ? ["-quality", "60"] : []), out]);
    return readAndRemove(out);
  }
  async crop(path: string, r: { x: number; y: number; w: number; h: number }, w: number, h: number) {
    const out = tempPng("crop");
    await run([...this.magick, path, "-crop", `${r.w}x${r.h}+${r.x}+${r.y}`, "+repage", "-resize", `${w}x${h}!`, out]);
    return readAndRemove(out);
  }
  cleanup = remove;

  async position(): Promise<Point> {
    const out = await run(["xdotool", "getmouselocation", "--shell"]);
    return { x: Number(/X=(\d+)/.exec(out)?.[1] ?? 0), y: Number(/Y=(\d+)/.exec(out)?.[1] ?? 0) };
  }
  async move(p: Point) {
    await run(["xdotool", "mousemove", "--sync", String(Math.round(p.x)), String(Math.round(p.y))]);
  }
  async click(p: Point, button: Button, count: number, modifiers: string[]) {
    const mods = modifiers.map(xdotoolKey);
    const cmd = ["xdotool", "mousemove", "--sync", String(Math.round(p.x)), String(Math.round(p.y))];
    if (mods.length) cmd.push("keydown", mods.join("+"));
    cmd.push("click", "--repeat", String(count), "--delay", "80", BUTTONS[button]);
    if (mods.length) cmd.push("keyup", mods.join("+"));
    await run(cmd);
  }
  async button(p: Point, button: Button, down: boolean) {
    await run([
      "xdotool",
      "mousemove",
      "--sync",
      String(Math.round(p.x)),
      String(Math.round(p.y)),
      down ? "mousedown" : "mouseup",
      BUTTONS[button],
    ]);
  }
  async drag(from: Point, to: Point, modifiers: string[]) {
    const mods = modifiers.map(xdotoolKey);
    const cmd = ["xdotool", "mousemove", "--sync", String(Math.round(from.x)), String(Math.round(from.y))];
    if (mods.length) cmd.push("keydown", mods.join("+"));
    cmd.push("mousedown", "1", "mousemove", "--sync", String(Math.round(to.x)), String(Math.round(to.y)), "mouseup", "1");
    if (mods.length) cmd.push("keyup", mods.join("+"));
    await run(cmd);
  }
  async scroll(p: Point, dx: number, dy: number, modifiers: string[]) {
    const mods = modifiers.map(xdotoolKey);
    const cmd = ["xdotool", "mousemove", "--sync", String(Math.round(p.x)), String(Math.round(p.y))];
    if (mods.length) cmd.push("keydown", mods.join("+"));
    if (dy) cmd.push("click", "--repeat", String(Math.abs(dy)), dy < 0 ? "4" : "5");
    if (dx) cmd.push("click", "--repeat", String(Math.abs(dx)), dx < 0 ? "6" : "7");
    if (mods.length) cmd.push("keyup", mods.join("+"));
    await run(cmd);
  }
  async type(text: string) {
    await run(["xdotool", "type", "--delay", "8", "--", text]);
  }
  async key(keys: string[], down: boolean | "press") {
    const chord = keys.map(xdotoolKey).join("+");
    await run(["xdotool", down === "press" ? "key" : down ? "keydown" : "keyup", "--", chord]);
  }
}
