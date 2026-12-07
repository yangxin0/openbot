// Windows: a small C# helper (compiled once with the csc.exe that ships with
// the .NET Framework, kept in ~/.openbot/bin) sends input through SendInput
// and captures, crops and resizes screenshots with System.Drawing.
//
// It counts in the screen's real pixels (it tells Windows so before anything else). A
// program that does not is given a smaller, made-up screen wherever text is shown larger
// (125 % is usual on a laptop): it then captured only the top left part of the real one,
// and a bot clicked beside what it saw (seen on a real laptop; LESSONS.md, Libraries). The
// agent asks for the screen's size the same way (capabilities.ts), so that every number
// about a Windows screen means the same pixels.

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Button, InputDriver, Point } from "../desktop.ts";
import { readAndRemove, remove, run, tempPng } from "./common.ts";

/** Virtual-key codes for key names; single characters go through VkKeyScan. */
const VK: Record<string, number> = {
  ctrl: 0x11,
  shift: 0x10,
  alt: 0x12,
  super: 0x5b,
  return: 0x0d,
  escape: 0x1b,
  backspace: 0x08,
  tab: 0x09,
  space: 0x20,
  delete: 0x2e,
  insert: 0x2d,
  home: 0x24,
  end: 0x23,
  pageup: 0x21,
  pagedown: 0x22,
  left: 0x25,
  up: 0x26,
  right: 0x27,
  down: 0x28,
};

/** Key names to virtual-key codes, or "c:<char>" for characters the helper maps itself. */
export function windowsKeys(keys: string[]): string[] {
  return keys.map((k) => {
    const lower = k.toLowerCase();
    if (VK[lower] !== undefined) return String(VK[lower]);
    const f = /^f(\d{1,2})$/.exec(lower);
    if (f && Number(f[1]) >= 1 && Number(f[1]) <= 24) return String(0x6f + Number(f[1]));
    return `c:${k}`;
  });
}

/** The helper's source (tests read it: no Windows computer runs them). */
export const HELPER_SOURCE = `
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

static class OpenBotInput {
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public uint data, flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort vk, scan; public uint flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public INPUTUNION u; }
  [DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern short VkKeyScan(char c);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();

  static void Send(INPUT i) { SendInput(1, new[] { i }, Marshal.SizeOf(typeof(INPUT))); }
  static void Mouse(uint flags, uint data = 0) { var i = new INPUT { type = 0 }; i.u.mi.flags = flags; i.u.mi.data = data; Send(i); }
  static void Key(ushort vk, bool up) { var i = new INPUT { type = 1 }; i.u.ki.vk = vk; i.u.ki.flags = up ? 2u : 0u; Send(i); }
  static void Unicode(char c, bool up) { var i = new INPUT { type = 1 }; i.u.ki.scan = c; i.u.ki.flags = 4u | (up ? 2u : 0u); Send(i); }
  static uint Down(string b) { return b == "right" ? 0x8u : b == "middle" ? 0x20u : 0x2u; }
  static uint Up(string b) { return b == "right" ? 0x10u : b == "middle" ? 0x40u : 0x4u; }
  static int I(string s) { return (int)Math.Round(double.Parse(s, System.Globalization.CultureInfo.InvariantCulture)); }

  // Returns the virtual keys to press for a "<vk>" or "c:<char>" argument.
  static ushort[] Keys(string k) {
    if (!k.StartsWith("c:")) return new[] { (ushort)int.Parse(k) };
    short s = VkKeyScan(k[2]);
    if (s == -1) return new ushort[0];
    var list = new System.Collections.Generic.List<ushort>();
    if ((s & 0x100) != 0) list.Add(0x10);
    if ((s & 0x200) != 0) list.Add(0x11);
    if ((s & 0x400) != 0) list.Add(0x12);
    list.Add((ushort)(s & 0xff));
    return list.ToArray();
  }
  static void Mods(string list, bool up) {
    if (list == "" || list == "-") return;
    foreach (var k in list.Split(',')) Key((ushort)int.Parse(k), up);
  }

  static void Resize(Image src, Rectangle from, int w, int h, string output, bool jpeg = false) {
    using (var dst = new Bitmap(w, h))
    using (var g = Graphics.FromImage(dst)) {
      g.InterpolationMode = InterpolationMode.HighQualityBicubic;
      g.DrawImage(src, new Rectangle(0, 0, w, h), from, GraphicsUnit.Pixel);
      dst.Save(output, jpeg ? ImageFormat.Jpeg : ImageFormat.Png);
    }
  }

  static int Main(string[] a) {
    // Real pixels from here on: the screen's size, where the pointer is, and what is captured.
    SetProcessDPIAware();
    switch (a[0]) {
      case "pos": var p = Cursor.Position; Console.WriteLine(p.X + " " + p.Y); break;
      case "move": SetCursorPos(I(a[1]), I(a[2])); break;
      case "click":
        Mods(a[5], false); SetCursorPos(I(a[2]), I(a[3]));
        for (int n = 0; n < int.Parse(a[4]); n++) { Mouse(Down(a[1])); Mouse(Up(a[1])); Thread.Sleep(40); }
        Mods(a[5], true); break;
      case "button": SetCursorPos(I(a[3]), I(a[4])); Mouse(a[1] == "down" ? Down(a[2]) : Up(a[2])); break;
      case "drag": {
        Mods(a[5], false); int x1 = I(a[1]), y1 = I(a[2]), x2 = I(a[3]), y2 = I(a[4]);
        SetCursorPos(x1, y1); Mouse(0x2);
        for (int s = 1; s <= 12; s++) { SetCursorPos(x1 + (x2 - x1) * s / 12, y1 + (y2 - y1) * s / 12); Thread.Sleep(8); }
        Mouse(0x4); Mods(a[5], true); break;
      }
      case "scroll": {
        Mods(a[5], false); SetCursorPos(I(a[1]), I(a[2])); int dx = I(a[3]), dy = I(a[4]);
        // One notch a message, a moment apart, as a hand turns a wheel. A program takes one
        // message for one turn however much it says, and scrolls a page of it at most: five
        // notches in one moved 300 points where five messages moved 500. And notches with no
        // time between them are taken as one by a page that listens to the wheel: with 20 ms
        // all arrived in every kind of page, with 10 ms nearly all (measured in Chrome on a
        // real laptop).
        for (int n = 0; n < Math.Abs(dy); n++) { if (n > 0) Thread.Sleep(20); Mouse(0x800, unchecked((uint)(dy > 0 ? -120 : 120))); }
        for (int n = 0; n < Math.Abs(dx); n++) { if (n > 0) Thread.Sleep(20); Mouse(0x1000, unchecked((uint)(dx > 0 ? 120 : -120))); }
        Mods(a[5], true); break;
      }
      case "key": {
        var all = new System.Collections.Generic.List<ushort>();
        for (int n = 2; n < a.Length; n++) all.AddRange(Keys(a[n]));
        if (a[1] != "up") foreach (var k in all) Key(k, false);
        if (a[1] != "down") { all.Reverse(); foreach (var k in all) Key(k, true); }
        break;
      }
      case "type": foreach (var c in a[1]) { Unicode(c, false); Unicode(c, true); Thread.Sleep(4); } break;
      case "capture": {
        var b = Screen.PrimaryScreen.Bounds;
        using (var bmp = new Bitmap(b.Width, b.Height))
        using (var g = Graphics.FromImage(bmp)) { g.CopyFromScreen(b.Location, Point.Empty, b.Size); bmp.Save(a[1], ImageFormat.Png); }
        break;
      }
      case "resize": using (var img = Image.FromFile(a[1])) Resize(img, new Rectangle(0, 0, img.Width, img.Height), int.Parse(a[2]), int.Parse(a[3]), a[4], a.Length > 5 && a[5] == "jpeg"); break;
      case "crop": using (var img = Image.FromFile(a[1])) Resize(img, new Rectangle(int.Parse(a[2]), int.Parse(a[3]), int.Parse(a[4]), int.Parse(a[5])), int.Parse(a[6]), int.Parse(a[7]), a[8]); break;
      default: Console.Error.WriteLine("unknown command"); return 2;
    }
    return 0;
  }
}
`;

function compiler(): string | null {
  const root = process.env.WINDIR ?? "C:\\Windows";
  for (const dir of ["Framework64", "Framework"]) {
    const csc = join(root, "Microsoft.NET", dir, "v4.0.30319", "csc.exe");
    if (existsSync(csc)) return csc;
  }
  return null;
}

export class WindowsDriver implements InputDriver {
  private ready: Promise<string> | null = null;
  /** How far one notch of the wheel scrolls a page there, in the page's own points (measured; the same at 125 %). */
  wheelPixels = 100;

  constructor(private home: string) {}

  helper(): Promise<string> {
    this.ready ??= (async () => {
      // The version in the name rebuilds the helper when its source changes.
      const bin = join(this.home, "bin", "openbot-input-4.exe");
      if (existsSync(bin)) return bin;
      const csc = compiler();
      if (!csc) throw new Error("csc.exe from the .NET Framework 4 was not found");
      mkdirSync(join(this.home, "bin"), { recursive: true });
      const src = join(this.home, "bin", "openbot-input.cs");
      writeFileSync(src, HELPER_SOURCE);
      await run([csc, "/nologo", "/optimize", "/target:exe", `/out:${bin}`, "/r:System.Drawing.dll", "/r:System.Windows.Forms.dll", src], {
        timeoutMs: 120_000,
      });
      return bin;
    })().catch((err) => {
      this.ready = null;
      throw new Error(`Could not build the Windows input helper: ${err instanceof Error ? err.message : err}`);
    });
    return this.ready;
  }

  private async h(...args: (string | number)[]): Promise<string> {
    return run([await this.helper(), ...args.map(String)]);
  }

  private mods(modifiers: string[]): string {
    return windowsKeys(modifiers).join(",") || "-";
  }

  async capture(): Promise<string> {
    const path = tempPng("shot");
    await this.h("capture", path);
    return path;
  }
  async resize(path: string, w: number, h: number, format: "png" | "jpeg" = "png") {
    const out = tempPng("resized").replace(/\.png$/, format === "jpeg" ? ".jpg" : ".png");
    await this.h("resize", path, w, h, out, format);
    return readAndRemove(out);
  }
  async crop(path: string, r: { x: number; y: number; w: number; h: number }, w: number, h: number) {
    const out = tempPng("crop");
    await this.h("crop", path, r.x, r.y, r.w, r.h, w, h, out);
    return readAndRemove(out);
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
    await this.h("click", button, p.x, p.y, count, this.mods(modifiers));
  }
  async button(p: Point, button: Button, down: boolean) {
    await this.h("button", down ? "down" : "up", button, p.x, p.y);
  }
  async drag(from: Point, to: Point, modifiers: string[]) {
    await this.h("drag", from.x, from.y, to.x, to.y, this.mods(modifiers));
  }
  async scroll(p: Point, dx: number, dy: number, modifiers: string[]) {
    await this.h("scroll", p.x, p.y, dx, dy, this.mods(modifiers));
  }
  async type(text: string) {
    if (text) await this.h("type", text);
  }
  async key(keys: string[], down: boolean | "press") {
    await this.h("key", down === "press" ? "press" : down ? "down" : "up", ...windowsKeys(keys));
  }
}
