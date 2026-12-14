// The desktop on the computer: the agent's `desktop` tool goes to Cua Driver (src/computer/cua.ts,
// tested with a stand-in in cua.test.ts); and the keys of the input helpers that a person in control
// of a live view uses.

import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { redactResult } from "../src/computer/connection.ts";
import { type InputDriver, parseChord } from "../src/computer/desktop.ts";
import { macKeys } from "../src/computer/drivers/macos.ts";
import { HELPER_SOURCE, WindowsDriver, windowsKeys } from "../src/computer/drivers/windows.ts";
import { applyToDesktop, letGo, nothingHeld } from "../src/computer/screen-video.ts";
import { runTool } from "../src/computer/tools.ts";
import { Redactor } from "../src/shared/redact.ts";

describe("the desktop tool", () => {
  test("goes to Cua Driver for the bot that asked, with its time; without Cua Driver it says why", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "openbot-desktop-"));
    try {
      const calls: unknown[][] = [];
      const cua = {
        call: async (...args: unknown[]) => {
          calls.push(args.slice(0, 3).concat(args[4]));
          return { isError: false, content: [{ type: "text" as const, text: "Done." }] };
        },
      };
      const run = (cua: unknown) =>
        runTool({
          tool: "desktop",
          input: { tool: "click", args: { element_token: "s00000001:5" } },
          context: { botId: "b1", botName: "Bot", workspace },
          timeoutSeconds: 10,
          signal: new AbortController().signal,
          onOutput: () => {},
          cua: cua as never,
        });
      expect((await run(cua)).isError).toBe(false);
      expect(calls).toEqual([["b1", "click", { element_token: "s00000001:5" }, 10_000]]);
      const none = await run(null);
      expect(none.isError).toBe(true);
      expect(none.content[0]).toMatchObject({ text: expect.stringContaining("Cua Driver is not running here") });
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });
});

describe("vault values in desktop results", () => {
  test("are hidden in the note too: the app, the rows read, the controls acted on", () => {
    const r = redactResult(new Redactor([{ value: "pw-123", label: "bank" }]), {
      isError: false,
      content: [{ type: "text", text: "typed pw-123" }],
      meta: { desktop: { app: "pw-123 Bank", rows: { "3": ["text field", "pw-123"] }, targets: [["text field", "pw-123"]] } },
    });
    expect(JSON.stringify(r)).not.toContain("pw-123");
    expect(r.meta?.desktop?.rows?.["3"]?.[0]).toBe("text field");
  });
});

describe("keys", () => {
  test("chords use common names", () => {
    expect(parseChord("ctrl+Shift+T")).toEqual(["ctrl", "shift", "T"]);
    expect(parseChord("cmd+Return")).toEqual(["super", "return"]);
    expect(parseChord("Page_Down")).toEqual(["pagedown"]);
    expect(parseChord("Escape")).toEqual(["escape"]);
    // A live view sends the plus key as it is named: "+" (Cmd+Shift+= zooms in).
    expect(parseChord("Meta+Shift++")).toEqual(["super", "shift", "+"]);
    expect(parseChord("+")).toEqual(["+"]);
  });

  test("macOS: a character typed with Shift is its key with Shift (Cmd+Shift+? opens Help)", () => {
    expect(macKeys(["super", "shift", "?"])).toEqual({ flags: 0x100000 | 0x20000, codes: [0x2c], text: null });
    expect(macKeys(["super", "shift", "+"])).toEqual({ flags: 0x100000 | 0x20000, codes: [0x18], text: null });
    expect(macKeys(["ctrl", "_"])).toEqual({ flags: 0x40000 | 0x20000, codes: [0x1b], text: null });
  });

  test("a key held with one press and let go before the next comes up then; all that is held, when control ends", async () => {
    const done: string[] = [];
    const d: InputDriver = {
      position: async () => ({ x: 0, y: 0 }),
      move: async () => {},
      click: async () => {},
      button: async (_p, button, down) => void done.push(`${button} ${down ? "down" : "up"}`),
      scroll: async () => {},
      type: async () => {},
      key: async (keys, down) => void done.push(`${keys.join("+")} ${down === true ? "down" : down === false ? "up" : "press"}`),
    };
    const held = nothingHeld();
    await applyToDesktop(d, { kind: "down", x: 1, y: 1, button: "left", mods: ["Shift"] }, held);
    await applyToDesktop(d, { kind: "down", x: 2, y: 2, button: "right" }, held);
    await letGo(d, held);
    expect(done).toEqual(["shift down", "left down", "shift up", "right down", "left up", "right up"]);
  });

  test("on a Mac each held key goes down and comes up by itself, stays while a button does, and is let go when control ends", async () => {
    // As the Mac helper does: key events only for the codes macKeys gives (a chord of modifiers gives none).
    const down = new Set<number>();
    const mac: InputDriver = {
      position: async () => ({ x: 0, y: 0 }),
      move: async () => {},
      click: async () => {},
      button: async () => {},
      scroll: async () => {},
      type: async () => {},
      key: async (keys, d) => {
        const { codes } = macKeys(keys);
        if (d !== false) for (const c of codes) down.add(c);
        if (d !== true) for (const c of codes) down.delete(c);
      },
    };
    const keys = () => [...down].sort((a, b) => a - b);
    const held = nothingHeld();
    await applyToDesktop(mac, { kind: "down", x: 1, y: 1, button: "left", mods: ["Shift"] }, held);
    await applyToDesktop(mac, { kind: "down", x: 1, y: 1, button: "right", mods: ["Shift", "Meta"] }, held);
    expect(keys()).toEqual([0x37, 0x38]);
    await applyToDesktop(mac, { kind: "up", x: 1, y: 1, button: "right" }, held);
    // The left button is still down: a Shift drag keeps its Shift.
    expect(keys()).toEqual([0x37, 0x38]);
    await applyToDesktop(mac, { kind: "up", x: 1, y: 1, button: "left" }, held);
    expect(keys()).toEqual([]);
    await applyToDesktop(mac, { kind: "down", x: 1, y: 1, button: "left", mods: ["Control", "Alt"] }, held);
    await letGo(mac, held);
    expect(keys()).toEqual([]);
    // A key that failed part way is still let go: what is held is noted before it goes down.
    const failing: InputDriver = {
      ...mac,
      key: async (k, d) => {
        await mac.key(k, d);
        if (d === true && k.includes("super")) throw new Error("the helper stopped");
      },
    };
    await applyToDesktop(failing, { kind: "down", x: 1, y: 1, button: "left", mods: ["Shift", "Meta"] }, held).catch(() => {});
    await letGo(mac, held);
    expect(keys()).toEqual([]);
  });

  test("a key this keyboard does not have spoils one press, not every press after it", async () => {
    const done: string[] = [];
    const d: InputDriver = {
      position: async () => ({ x: 0, y: 0 }),
      move: async () => {},
      click: async () => {},
      button: async (_p, button, down) => void done.push(`${button} ${down ? "down" : "up"}`),
      scroll: async () => {},
      type: async () => {},
      key: async (keys) => {
        if (keys.includes("super")) throw new Error("no key on this keyboard");
      },
    };
    const held = nothingHeld();
    await applyToDesktop(d, { kind: "down", x: 1, y: 1, button: "left", mods: ["Meta"] }, held).catch(() => {});
    await applyToDesktop(d, { kind: "up", x: 1, y: 1, button: "left" }, held).catch(() => {});
    await applyToDesktop(d, { kind: "down", x: 2, y: 2, button: "left", mods: ["Shift"] }, held);
    expect(done.at(-1)).toBe("left down");
    expect(held.mods).toEqual(["shift"]);
  });

  test("macOS: modifiers become flags, a capital letter adds shift", () => {
    expect(macKeys(["super", "c"])).toEqual({ flags: 0x100000, codes: [0x08], text: null });
    expect(macKeys(["ctrl", "A"])).toEqual({ flags: 0x40000 | 0x20000, codes: [0x00], text: null });
    expect(macKeys(["shift"])).toEqual({ flags: 0x20000, codes: [0x38], text: null });
    expect(macKeys(["é"])).toEqual({ flags: 0, codes: [], text: "é" });
  });

  test("Windows names", () => {
    expect(windowsKeys(["ctrl", "return", "f5", "a"])).toEqual(["17", "13", "116", "c:a"]);
  });

  test("the Windows helper counts in real pixels before it does anything", () => {
    // Where text is shown larger (125 % on a laptop), Windows gives a program that has not said
    // so a smaller, made-up screen: a click landed beside where it was meant (seen on a real laptop).
    // No test can have such a screen, so this holds the one line that mends it in its place: first
    // in the program, before the pointer is asked or moved.
    const main = HELPER_SOURCE.slice(HELPER_SOURCE.indexOf("static int Main("));
    const told = main.indexOf("SetProcessDPIAware();");
    expect(told).toBeGreaterThan(0);
    for (const use of ["Cursor.Position", "SetCursorPos("]) {
      expect(main.indexOf(use)).toBeGreaterThan(told);
    }
    expect(HELPER_SOURCE).toContain('[DllImport("user32.dll")] static extern bool SetProcessDPIAware();');
  });

  test("the Windows wheel: a notch is a message of its own, a moment after the one before", () => {
    // Measured in Chrome on a real laptop: several notches said in one message scrolled a page at
    // most (five moved 300 points, not 500), and notches with no time between them were taken as
    // one by a page that listens to the wheel. One notch scrolls 100 of a page's points there,
    // which is what turns the pixels a viewer's wheel says into notches.
    const scroll = HELPER_SOURCE.slice(HELPER_SOURCE.indexOf('case "scroll"'), HELPER_SOURCE.indexOf('case "key"'));
    expect(scroll).toContain("for (int n = 0; n < Math.Abs(dy); n++) { if (n > 0) Thread.Sleep(20); Mouse(0x800,");
    expect(scroll).toContain("for (int n = 0; n < Math.Abs(dx); n++) { if (n > 0) Thread.Sleep(20); Mouse(0x1000,");
    // Never the turn's whole amount in one message.
    expect(scroll).not.toMatch(/d[xy] \* 120/);
    expect(new WindowsDriver("/nowhere").wheelPixels).toBe(100);
  });
});
