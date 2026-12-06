// Mouse and keyboard for a desktop shown as video (src/web/stream-input.ts): the packets must
// be, byte for byte, what Sunshine takes from every Moonlight client. The expected bytes are
// those of the protocol's own tests (moonlight-common-rust, packet_tests.rs).

import { describe, expect, test } from "bun:test";
import {
  keyCode,
  keyPacket,
  keyStroke,
  MOD,
  modifierKeys,
  mouseButton,
  pointerAt,
  textPackets,
  wheel,
  wheelAcross,
  wheelAmount,
} from "../src/web/stream-input.ts";

const bytes = (p: Uint8Array) => [...p];

describe("input packets, as the protocol's own tests write them", () => {
  test("where the pointer is", () => {
    expect(bytes(pointerAt(0, 1, 1000, 1000))).toEqual([
      0x06, 0x02, 0x12, 0x00, 0x00, 0x00, 0x00, 0x0e, 0x05, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 3, 232, 3, 232,
    ]);
    // A place is a whole number inside what two bytes hold.
    expect(bytes(pointerAt(1839.6, 99999, 1840, 1196)).slice(12, 16)).toEqual([0x07, 0x30, 0x7f, 0xff]);
  });

  test("a mouse button down and up", () => {
    expect(bytes(mouseButton(true, "left"))).toEqual([0x06, 0x02, 0x09, 0x00, 0x00, 0x00, 0x00, 0x05, 0x08, 0x00, 0x00, 0x00, 0x01]);
    expect(bytes(mouseButton(false, "left"))).toEqual([0x06, 0x02, 0x09, 0x00, 0x00, 0x00, 0x00, 0x05, 0x09, 0x00, 0x00, 0x00, 0x01]);
    expect(bytes(mouseButton(true, "right")).at(-1)).toBe(3);
    expect(bytes(mouseButton(true, "middle")).at(-1)).toBe(2);
  });

  test("the wheel, both ways", () => {
    expect(bytes(wheel(2))).toEqual([0x06, 0x02, 0x0e, 0x00, 0x00, 0x00, 0x00, 0x0a, 0x0a, 0x00, 0x00, 0x00, 0, 2, 0, 2, 0x00, 0x00]);
    expect(bytes(wheelAcross(10))).toEqual([0x06, 0x02, 0x0a, 0x00, 0x00, 0x00, 0x00, 0x06, 0x01, 0x00, 0x00, 0x55, 0x00, 10]);
    // Down on this device is less than zero there.
    expect(bytes(wheel(-120)).slice(12, 16)).toEqual([0xff, 0x88, 0xff, 0x88]);
    expect(wheelAmount(100)).toBe(120);
    expect(wheelAmount(-3)).toBe(-4);
  });

  test("a key down and up, with what is held", () => {
    expect(bytes(keyPacket(true, 0x41, MOD.Control))).toEqual([
      0x06, 0x02, 0x0e, 0x00, 0x00, 0x00, 0x00, 0x0a, 0x03, 0x00, 0x00, 0x00, 0x00, 0x41, 0x00, 0x02, 0x00, 0x00,
    ]);
    expect(bytes(keyPacket(false, 0x41, MOD.Shift)).slice(8)).toEqual([0x04, 0x00, 0x00, 0x00, 0x00, 0x41, 0x00, 0x01, 0x00, 0x00]);
  });

  test("text, 32 bytes a packet, no character cut in two", () => {
    expect(textPackets("hello").map(bytes)).toEqual([[6, 2, 13, 0, 0, 0, 0, 9, 23, 0, 0, 0, 104, 101, 108, 108, 111]]);
    const full = textPackets("X".repeat(32));
    expect(full).toHaveLength(1);
    expect(bytes(full[0] as Uint8Array).slice(0, 12)).toEqual([6, 2, 40, 0, 0, 0, 0, 36, 23, 0, 0, 0]);
    expect(textPackets("X".repeat(33))).toHaveLength(2);
    // Eleven characters of three bytes each: ten fit, the eleventh starts the next packet whole.
    const parts = textPackets("日".repeat(11));
    expect(parts.map((p) => p.length - 12)).toEqual([30, 3]);
    expect(new TextDecoder().decode(Uint8Array.from(parts.flatMap((p) => bytes(p).slice(12))))).toBe("日".repeat(11));
    expect(textPackets("")).toEqual([]);
    // One character of four bytes is never split.
    expect(textPackets("😀".repeat(9)).map((p) => p.length - 12)).toEqual([32, 4]);
  });
});

describe("keys by name", () => {
  test("named keys, letters, digits and the characters of shortcuts have their code", () => {
    expect([keyCode("Enter"), keyCode("Escape"), keyCode("ArrowUp"), keyCode("Delete"), keyCode("Tab")]).toEqual([
      0x0d, 0x1b, 0x26, 0x2e, 0x09,
    ]);
    expect([keyCode("a"), keyCode("Z"), keyCode("7"), keyCode("&"), keyCode("/"), keyCode("?"), keyCode("="), keyCode("+")]).toEqual([
      0x41, 0x5a, 0x37, 0x37, 0xbf, 0xbf, 0xbb, 0xbb,
    ]);
    expect([keyCode("é"), keyCode("F13"), keyCode("")]).toEqual([null, null, null]);
  });

  test("a shortcut presses its modifiers, the key, and lets them go in turn", () => {
    const sent = keyStroke("Control+Shift+t").map((p) => bytes(p).slice(8));
    expect(sent).toEqual([
      [0x03, 0, 0, 0, 0, 0xa2, 0, MOD.Control, 0, 0],
      [0x03, 0, 0, 0, 0, 0xa0, 0, MOD.Control | MOD.Shift, 0, 0],
      [0x03, 0, 0, 0, 0, 0x54, 0, MOD.Control | MOD.Shift, 0, 0],
      [0x04, 0, 0, 0, 0, 0x54, 0, MOD.Control | MOD.Shift, 0, 0],
      [0x04, 0, 0, 0, 0, 0xa0, 0, MOD.Control, 0, 0],
      [0x04, 0, 0, 0, 0, 0xa2, 0, 0, 0, 0],
    ]);
    expect(keyStroke("Enter").map((p) => bytes(p)[8])).toEqual([0x03, 0x04]);
    // Command on a Mac keyboard is the key Windows calls its own.
    expect(bytes(keyStroke("Meta+c")[0] as Uint8Array).slice(13, 16)).toEqual([0x5b, 0, MOD.Meta]);
    // The plus key itself, alone and in a shortcut.
    expect(keyStroke("+").map((p) => bytes(p)[13])).toEqual([0xbb, 0xbb]);
    expect(keyStroke("Meta++").map((p) => bytes(p)[13])).toEqual([0x5b, 0xbb, 0xbb, 0x5b]);
    // A key that has no code, or a modifier that is none, sends nothing.
    expect(keyStroke("Control+é")).toEqual([]);
    expect(keyStroke("Hyper+a")).toEqual([]);
  });

  test("the modifiers held with a press on the picture go down before it and up after it", () => {
    expect(modifierKeys(true, ["Shift", "Meta"]).map((p) => bytes(p).slice(8, 16))).toEqual([
      [0x03, 0, 0, 0, 0, 0xa0, 0, MOD.Shift],
      [0x03, 0, 0, 0, 0, 0x5b, 0, MOD.Shift | MOD.Meta],
    ]);
    expect(modifierKeys(false, ["Shift", "Meta"]).map((p) => bytes(p).slice(8, 16))).toEqual([
      [0x04, 0, 0, 0, 0, 0x5b, 0, MOD.Shift],
      [0x04, 0, 0, 0, 0, 0xa0, 0, 0],
    ]);
    expect(modifierKeys(true, [])).toEqual([]);
  });
});
