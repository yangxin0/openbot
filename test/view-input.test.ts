// An owner's mouse and keyboard on the way to a bot's browser (shared/view-input.ts): they
// travel with the video and never pass the server, so the computer checks what arrives.

import { describe, expect, test } from "bun:test";
import { cleanInput, MAX_INPUT_CHARS, picturedView, sizedInput, withSize } from "../src/shared/view-input.ts";

describe("input for a bot's browser", () => {
  test("input is checked", () => {
    expect(cleanInput({ kind: "click", x: 1, y: 2 })).toEqual({ kind: "click", x: 1, y: 2, button: "left" });
    expect(cleanInput({ kind: "click", x: -1, y: 2 })).toBeNull();
    expect(cleanInput({ kind: "scroll", x: 1, y: 1, dx: 0, dy: 1e9 })).toBeNull();
    expect(cleanInput({ kind: "type", text: "" })).toBeNull();
    expect(cleanInput({ kind: "type", text: "x".repeat(2001) })).toBeNull();
    expect(cleanInput({ kind: "key", key: "Control+a" })).toEqual({ kind: "key", key: "Control+a" });
    expect(cleanInput({ kind: "key", key: "rm -rf /;" })).toBeNull();
    expect(cleanInput({ kind: "eval", js: "x" })).toBeNull();
    // What a page asks is answered through the server, by whoever it says is in control: never here.
    expect(cleanInput({ kind: "dialog", accept: true })).toBeNull();
    for (const nothing of [null, undefined, "click", 5, []]) expect(cleanInput(nothing)).toBeNull();
    // Shift with a named key, shortcuts with punctuation, and the plus key itself.
    for (const key of ["Shift+Tab", "Control+/", "Meta+=", "Control++", "Alt+ArrowLeft", "F5"]) {
      expect(cleanInput({ kind: "key", key })).toEqual({ kind: "key", key });
    }
    for (const key of ["Control+", "Hyper+a", "Control+ab cd", ""]) expect(cleanInput({ kind: "key", key })).toBeNull();
    expect(cleanInput({ kind: "scroll", x: -3, y: 1, dx: 0, dy: 10 })).toBeNull();
    // A drag is a press, the way and a release; a double click says so.
    expect(cleanInput({ kind: "down", x: 3, y: 4 })).toEqual({ kind: "down", x: 3, y: 4, button: "left" });
    expect(cleanInput({ kind: "down", x: 3, y: 4, count: 2, mods: ["Shift", "Hyper", "Meta"] })).toEqual({
      kind: "down",
      x: 3,
      y: 4,
      button: "left",
      count: 2,
      mods: ["Meta", "Shift"],
    });
    expect(cleanInput({ kind: "up", x: 3, y: 4, count: 2, mods: ["Shift"] })).toEqual({ kind: "up", x: 3, y: 4, button: "left", count: 2 });
    expect(cleanInput({ kind: "up", x: 9, y: 4, button: "right" })).toEqual({ kind: "up", x: 9, y: 4, button: "right" });
    expect(cleanInput({ kind: "move", x: 5, y: 6, button: "left" })).toEqual({ kind: "move", x: 5, y: 6 });
    expect(cleanInput({ kind: "move", x: -1, y: 6 })).toBeNull();
    expect(cleanInput({ kind: "click", x: 1, y: 2, count: 2 })).toEqual({ kind: "click", x: 1, y: 2, button: "left", count: 2 });
    expect(cleanInput({ kind: "click", x: 1, y: 2, count: 99 })).toEqual({ kind: "click", x: 1, y: 2, button: "left" });
  });

  test("a place is said with the size of the picture it counts in, and lands at the same place on the page", () => {
    const page = { width: 1440, height: 900 };
    // The video at the page's own size: the same numbers.
    expect(sizedInput(withSize({ kind: "move", x: 720, y: 450 }, page), page)).toEqual({ kind: "move", x: 720, y: 450 });
    // The video arrived smaller (a narrow way): the middle is still the middle.
    expect(sizedInput(withSize({ kind: "down", x: 360, y: 225, button: "right" }, { width: 720, height: 450 }), page)).toEqual({
      kind: "down",
      x: 720,
      y: 450,
      button: "right",
    });
    expect(sizedInput(withSize({ kind: "scroll", x: 10, y: 10, dx: 0, dy: 120 }, { width: 720, height: 450 }), page)).toEqual({
      kind: "scroll",
      x: 20,
      y: 20,
      dx: 0,
      dy: 120,
    });
    // Never outside the page.
    expect(sizedInput(withSize({ kind: "move", x: 800, y: 500 }, { width: 720, height: 450 }), page)).toEqual({
      kind: "move",
      x: 1440,
      y: 900,
    });
    // Keys and text have no place.
    expect(sizedInput(withSize({ kind: "key", key: "Enter" }, page), page)).toEqual({ kind: "key", key: "Enter" });
    expect(sizedInput(JSON.stringify({ kind: "type", text: "hello" }), page)).toEqual({ kind: "type", text: "hello" });
  });

  test("what is not input is dropped", () => {
    const page = { width: 1440, height: 900 };
    expect(sizedInput("not json", page)).toBeNull();
    expect(sizedInput("null", page)).toBeNull();
    expect(sizedInput(JSON.stringify({ kind: "run", command: "rm" }), page)).toBeNull();
    // A place without the size it counts in, or with one that is none.
    expect(sizedInput(JSON.stringify({ kind: "move", x: 5, y: 5 }), page)).toBeNull();
    for (const [w, h] of [
      [0, 900],
      [1440, -1],
      ["1440", 900],
      [1e9, 900],
      [Number.NaN, 900],
    ]) {
      expect(sizedInput(JSON.stringify({ kind: "move", x: 5, y: 5, w, h }), page)).toBeNull();
    }
    // Longer than anything a view says.
    expect(sizedInput(JSON.stringify({ kind: "type", text: "x", pad: "y".repeat(MAX_INPUT_CHARS) }), page)).toBeNull();
  });

  test("the computer's word that the video shows a view now", () => {
    expect(picturedView(JSON.stringify({ pictured: "view_1" }))).toBe("view_1");
    expect(picturedView(JSON.stringify({ pictured: 5 }))).toBeNull();
    expect(picturedView(JSON.stringify({ other: "view_1" }))).toBeNull();
    expect(picturedView("pictured")).toBeNull();
    expect(picturedView(new ArrayBuffer(4))).toBeNull();
    expect(picturedView(JSON.stringify({ pictured: "v".repeat(300) }))).toBeNull();
  });
});
