// The Linux driver on a real X screen: CI runs it under Xvfb with nothing else installed
// (no xdotool, no ImageMagick). What the driver sends is read back by a window of the test's
// own, the way any program on that screen would get it.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { detectCapabilities } from "../src/computer/capabilities.ts";
import { Desktop } from "../src/computer/desktop.ts";
import { X11Driver } from "../src/computer/drivers/x11.ts";
import { X11, type XEvent, xRequest } from "../src/computer/x11.ts";

const enabled = process.env.OPENBOT_TEST_X11 === "1" && !!process.env.DISPLAY;

/** Width and height from a PNG header. */
function pngSize(data: string): [number, number] {
  const b = Buffer.from(data, "base64");
  expect(b.subarray(1, 4).toString()).toBe("PNG");
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const NAMES: Record<number, string> = { 65505: "<shift>", 65507: "<ctrl>", 65293: "<return>", 65535: "<delete>" };
/** What a key means, as a program reads it: the character, or a name for a key that makes none. */
const meaning = (sym: number) => NAMES[sym] ?? String.fromCodePoint(sym > 0x01000000 ? sym - 0x01000000 : sym);

/** A window on the screen that writes down the mouse and keyboard it gets. */
async function watcher() {
  const x = await X11.open();
  const id = x.newId();
  const body = Buffer.alloc(40);
  body.writeUInt32LE(id, 0);
  body.writeUInt32LE(x.screen.root, 4);
  body.writeInt16LE(100, 8);
  body.writeInt16LE(100, 10);
  body.writeUInt16LE(600, 12);
  body.writeUInt16LE(400, 14);
  body.writeUInt16LE(1, 18); // a window that is drawn and takes input
  body.writeUInt32LE(0x0002 | 0x0200 | 0x0800, 24); // its colour, no window manager needed, what it wants to hear of
  body.writeUInt32LE(0x3366cc, 28);
  body.writeUInt32LE(1, 32);
  body.writeUInt32LE(0x01 | 0x02 | 0x04 | 0x08 | 0x40 | 0x2000, 36); // keys and buttons down and up, the pointer
  x.send(xRequest(1, 0, body));
  const map = Buffer.alloc(4);
  map.writeUInt32LE(id, 0);
  x.send(xRequest(8, 0, map));
  await x.sync();
  const seen: (XEvent & { means?: string })[] = [];
  const reading: Promise<void>[] = [];
  x.onEvent = (e) => {
    const entry: XEvent & { means?: string } = { ...e };
    seen.push(entry);
    if (e.type === 2 || e.type === 3) {
      // Looked up now, as a program does when the key arrives: a key may make another character a moment later.
      reading.push(
        // (Not at once: a program has other things to do first. The driver has to leave it the time.)
        sleep(12)
          .then(() => x.keyboard())
          .then(({ per, syms }) => {
            const at = (e.detail - x.minKeycode) * per;
            entry.means = meaning((e.state & 1 && syms[at + 1] ? syms[at + 1] : syms[at]) as number);
          }),
      );
    }
  };
  return {
    x,
    seen,
    /** What came since the last look, once everything on its way has arrived. */
    async take() {
      await sleep(120);
      await Promise.all(reading.splice(0));
      return seen.splice(0);
    },
  };
}

describe.skipIf(!enabled)("the Linux driver on a real screen", () => {
  let w: Awaited<ReturnType<typeof watcher>>;
  let driver: X11Driver;
  let d: Desktop;

  beforeAll(async () => {
    w = await watcher();
    driver = new X11Driver();
    d = new Desktop((await detectCapabilities(null)).desktop, driver);
  });
  afterAll(async () => {
    w?.x.close();
    await driver?.close();
  });

  const run = async (member: string, input: Record<string, unknown>) => {
    const r = await d.exec(member, input);
    expect({ member, ...r }).toEqual({ member, isError: false, content: [{ type: "text", text: "OK" }] });
    return w.take();
  };
  const buttons = (l: XEvent[]) =>
    l.filter((e) => e.type === 4 || e.type === 5).map((e) => `${e.type === 4 ? "down" : "up"}${e.detail}@${e.x},${e.y}`);
  const keys = (l: (XEvent & { means?: string })[]) =>
    l.filter((e) => e.type === 2 || e.type === 3).map((e) => `${e.type === 2 ? "+" : "-"}${e.means}`);

  test("the screen is found by asking it, with nothing else installed", async () => {
    const caps = await detectCapabilities(null);
    expect(caps.desktop).toEqual({ driver: "x11", width: 1280, height: 800, scale: 1, screen: true, input: true });
    expect(caps.tools).toContain("screenshot");
  });

  test("a picture of the screen, a part of it bigger, and what is really on it", async () => {
    const shot = await d.exec("screenshot", {});
    expect(shot.isError).toBe(false);
    expect(pngSize((shot.content[0] as { data: string }).data)).toEqual([1280, 800]);
    const zoom = await d.exec("zoom", { region: [0, 0, 320, 200] });
    expect(zoom.isError).toBe(false);
    expect(pngSize((zoom.content[0] as { data: string }).data)).toEqual([1280, 800]);
    // The test's window is on it, in its own colour (blue, green, red, as the screen holds them).
    const px = await w.x.image(300, 300, 1, 1);
    expect([px[2], px[1], px[0]]).toEqual([0x33, 0x66, 0xcc]);
  });

  test("the pointer goes where it is sent, and says where it is", async () => {
    await w.take();
    const seen = await run("mouse_move", { coordinate: [300, 200] });
    expect(seen.at(-1)).toMatchObject({ type: 6, x: 300, y: 200 });
    expect((await d.exec("cursor_position", {})).content[0]).toEqual({ type: "text", text: "X=300, Y=200" });
  });

  test("clicks: one, with Shift held, two, three, the right button", async () => {
    expect(buttons(await run("left_click", { coordinate: [200, 200] }))).toEqual(["down1@200,200", "up1@200,200"]);
    const shifted = await run("left_click", { coordinate: [210, 200], text: "shift" });
    expect(keys(shifted)).toEqual(["+<shift>", "-<shift>"]);
    expect(shifted.find((e) => e.type === 4)).toMatchObject({ detail: 1, state: 1 });
    expect(buttons(await run("double_click", { coordinate: [220, 200] }))).toEqual([
      "down1@220,200",
      "up1@220,200",
      "down1@220,200",
      "up1@220,200",
    ]);
    expect(buttons(await run("triple_click", { coordinate: [220, 200] }))).toHaveLength(6);
    expect(buttons(await run("right_click", { coordinate: [230, 200] }))).toEqual(["down3@230,200", "up3@230,200"]);
  });

  test("a button pressed and let go later, with the pointer moved in between; a drag", async () => {
    await run("mouse_move", { coordinate: [150, 150] });
    expect(buttons(await run("left_mouse_down", {}))).toEqual(["down1@150,150"]);
    const moved = await run("mouse_move", { coordinate: [400, 300] });
    // The button is held while it moves (0x100 in what is held).
    expect(moved.at(-1)).toMatchObject({ type: 6, x: 400, y: 300, state: 0x100 });
    expect(buttons(await run("left_mouse_up", {}))).toEqual(["up1@400,300"]);
    const drag = await run("left_click_drag", { start_coordinate: [160, 160], coordinate: [500, 400] });
    expect(buttons(drag)).toEqual(["down1@160,160", "up1@500,400"]);
    expect(drag.filter((e) => e.type === 6 && e.state & 0x100).length).toBeGreaterThanOrEqual(12);
  });

  test("a button goes down at the place that is named, wherever the pointer was", async () => {
    await run("mouse_move", { coordinate: [150, 150] });
    await driver.button({ x: 250, y: 260 }, "left", true);
    await driver.button({ x: 255, y: 265 }, "left", false);
    expect(buttons(await w.take())).toEqual(["down1@250,260", "up1@255,265"]);
  });

  test("the wheel", async () => {
    const down = await run("scroll", { coordinate: [300, 300], scroll_direction: "down", scroll_amount: 2 });
    expect(buttons(down)).toEqual(["down5@300,300", "up5@300,300", "down5@300,300", "up5@300,300"]);
    expect(buttons(await run("scroll", { coordinate: [300, 300], scroll_direction: "up", scroll_amount: 1 }))).toEqual([
      "down4@300,300",
      "up4@300,300",
    ]);
    expect(buttons(await run("scroll", { coordinate: [300, 300], scroll_direction: "right", scroll_amount: 1 }))).toEqual([
      "down7@300,300",
      "up7@300,300",
    ]);
  });

  test("text in any script, and the keyboard as it was afterwards", async () => {
    const before = await w.x.keyboard();
    const typed = await run("type", { text: "hello\nWorld ü中😀?" });
    const text = keys(typed)
      .filter((k) => k.startsWith("+") && k !== "+<shift>")
      .map((k) => (k === "+<return>" ? "\n" : k.slice(1)))
      .join("");
    expect(text).toBe("hello\nWorld ü中😀?");
    // A key that was lent a character is given back.
    expect(await w.x.keyboard()).toEqual(before);
  }, 20_000);

  test("keys: a shortcut, a key that needs Shift, a key held", async () => {
    expect(keys(await run("key", { text: "ctrl+a" }))).toEqual(["+<ctrl>", "+a", "-a", "-<ctrl>"]);
    expect(keys(await run("key", { text: "ctrl+A" }))).toEqual(["+<shift>", "+<ctrl>", "+A", "-A", "-<ctrl>", "-<shift>"]);
    expect(keys(await run("key", { text: "Delete", repeat: 2 }))).toEqual(["+<delete>", "-<delete>", "+<delete>", "-<delete>"]);
    const t0 = Date.now();
    expect(keys(await run("hold_key", { text: "shift", duration: 0.3 }))).toEqual(["+<shift>", "-<shift>"]);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(300);
    const none = await d.exec("key", { text: "ctrl+nosuchkey" });
    expect(none).toEqual({ isError: true, content: [{ type: "text", text: 'Error: "nosuchkey" is no key on this keyboard.' }] });
  });
});
