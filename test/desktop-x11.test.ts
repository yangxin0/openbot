// The real xdotool driver on an X server. CI runs this under Xvfb
// (OPENBOT_TEST_X11=1); elsewhere it is skipped.

import { describe, expect, test } from "bun:test";
import { detectCapabilities } from "../src/computer/capabilities.ts";
import { Desktop } from "../src/computer/desktop.ts";
import { XdotoolDriver } from "../src/computer/drivers/xdotool.ts";

const enabled = process.env.OPENBOT_TEST_X11 === "1" && !!process.env.DISPLAY;

/** Width and height from a PNG header. */
function pngSize(data: string): [number, number] {
  const b = Buffer.from(data, "base64");
  expect(b.subarray(1, 4).toString()).toBe("PNG");
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}

describe.skipIf(!enabled)("xdotool driver", () => {
  test("detects the X display", async () => {
    const caps = await detectCapabilities(null);
    expect(caps.desktop).toEqual({ driver: "xdotool", width: 1280, height: 800, scale: 1, screen: true, input: true });
  });

  test("takes screenshots, moves the mouse and types", async () => {
    const caps = (await detectCapabilities(null)).desktop;
    const d = new Desktop(caps, new XdotoolDriver());

    const shot = await d.exec("screenshot", {});
    expect(shot.isError).toBe(false);
    expect(pngSize((shot.content[0] as { data: string }).data)).toEqual([1280, 800]);

    const zoom = await d.exec("zoom", { region: [0, 0, 320, 200] });
    expect(zoom.isError).toBe(false);
    expect(pngSize((zoom.content[0] as { data: string }).data)).toEqual([1280, 800]);

    expect((await d.exec("mouse_move", { coordinate: [300, 200] })).isError).toBe(false);
    expect((await d.exec("cursor_position", {})).content[0]).toEqual({ type: "text", text: "X=300, Y=200" });
    for (const [member, input] of [
      ["left_click", { coordinate: [100, 100], text: "shift" }],
      ["double_click", {}],
      ["left_click_drag", { start_coordinate: [10, 10], coordinate: [50, 60] }],
      ["scroll", { coordinate: [200, 200], scroll_direction: "down", scroll_amount: 2 }],
      ["type", { text: "hello\nworld" }],
      ["key", { text: "ctrl+a" }],
      ["hold_key", { text: "shift", duration: 0.1 }],
    ] as const) {
      const r = await d.exec(member, input);
      expect({ member, ...r }).toEqual({ member, isError: false, content: [{ type: "text", text: "OK" }] });
    }
    expect((await d.exec("cursor_position", {})).content[0]).toEqual({ type: "text", text: "X=200, Y=200" });
  }, 30_000);
});
