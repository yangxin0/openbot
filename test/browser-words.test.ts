// What a browser script's actions say in the chat and on an approval card (src/shared/browser-words.ts): the
// canvas's "A bot using its browser" board, "Words for each action". An element is named by the label the
// page gave it when the bot read it, else by its kind; the site once per script.

import { describe, expect, test } from "bun:test";
import type { BrowserStep } from "../src/shared/browser-steps.ts";
import { asked, browserWords, failedWords } from "../src/shared/browser-words.ts";

const site = "shop.example";
const order: BrowserStep = { do: "click", site, target: { ref: "ref_12", role: "button", name: "Place order" } };
const name = { ref: "ref_4", role: "textbox", name: "Name" };

describe("a script's actions, by name", () => {
  test("each action's step, as the board's table says", () => {
    expect(browserWords({ do: "navigate", site, url: "https://shop.example/order" }, "done")).toBe("Went to shop.example/order");
    expect(browserWords({ do: "snapshot", site }, "done", true)).toBe("Read the page on shop.example");
    expect(browserWords(order, "done", true)).toBe("Pressed “Place order” on shop.example");
    expect(browserWords({ do: "click", site, target: { x: 812, y: 430 } }, "done", true)).toBe("Clicked at (812, 430) on shop.example");
    expect(browserWords({ do: "type", site, target: name, text: "Ada" }, "done")).toBe("Typed “Ada” in “Name”");
    expect(browserWords({ do: "type", site, target: { role: "textbox", name: "Token" }, text: "{{vault:github-token}}" }, "done")).toBe(
      "Typed your “github-token” in “Token”",
    );
    expect(browserWords({ do: "select", site, target: { role: "combobox", name: "Delivery" }, value: "Express" }, "done")).toBe(
      "Chose “Express” in “Delivery”",
    );
    // Where a key goes the page decides: it is named by itself.
    expect(browserWords({ do: "press", site, keys: "Enter" }, "done")).toBe("Pressed Enter");
    expect(browserWords({ do: "scroll", site, direction: "down" }, "done", true)).toBe("Scrolled down on shop.example");
    expect(browserWords({ do: "newTab", site }, "done")).toBe("Opened a new tab");
    expect(browserWords({ do: "switchTab", site, tab: "Orders" }, "done")).toBe("Switched to “Orders”");
    expect(browserWords({ do: "closeTab", site, tab: "Orders" }, "done")).toBe("Closed “Orders”");
    expect(browserWords({ do: "waitFor", site, text: "Order placed", seen: true }, "done")).toBe("Waited for “Order placed”");
    expect(browserWords({ do: "dialog", site, accept: true, asks: 'A confirm dialog is open: "Delete this order?".' }, "done")).toBe(
      "Answered “Delete this order?” with OK",
    );
    expect(browserWords({ do: "upload", site, target: { role: "button", name: "Attach" }, files: ["invoice.pdf"] }, "done", true)).toBe(
      "Uploaded invoice.pdf to shop.example",
    );
    expect(browserWords({ do: "download", site, text: "invoice.pdf" }, "done", true)).toBe("Saved invoice.pdf from shop.example");
    expect(browserWords({ do: "screenshot", site }, "done")).toBe("Took a picture of shop.example");
  });

  test("while it runs, and as an approval card asks", () => {
    expect(browserWords(order, "now")).toBe("Pressing “Place order”");
    expect(browserWords(order, "ask")).toBe("Press “Place order”");
    expect(browserWords({ do: "type", site, target: name, text: "Ada" }, "ask")).toBe("Type “Ada” in “Name”");
    expect(browserWords({ do: "select", site, target: { role: "combobox", name: "Delivery" }, value: "Express" }, "ask")).toBe(
      "Choose “Express” in “Delivery”",
    );
    expect(browserWords({ do: "dialog", site, accept: true, asks: 'A confirm dialog is open: "Delete this order?".' }, "ask")).toBe(
      "Answer “Delete this order?” with OK",
    );
    // A card asks with the whole text; a step says how it begins.
    const long = "a".repeat(60);
    expect(browserWords({ do: "type", target: name, text: long }, "ask")).toBe(`Type “${long}” in “Name”`);
    expect(browserWords({ do: "type", target: name, text: long }, "done")).toBe(`Typed “${"a".repeat(39)}…” in “Name”`);
  });

  test("a control without a label is called by its kind; a site is named only when the step stands alone", () => {
    expect(browserWords({ do: "click", site, target: { ref: "ref_3", role: "button" } }, "done")).toBe("Pressed a button");
    expect(browserWords({ do: "click", site, target: { ref: "ref_3" } }, "done")).toBe("Pressed an element");
    expect(browserWords({ do: "select", site, target: { role: "checkbox", name: "Remember me" }, value: true }, "done")).toBe(
      "Checked “Remember me”",
    );
    expect(browserWords({ do: "click", site, button: "right", target: name }, "done")).toBe("Right-clicked “Name”");
    expect(browserWords({ do: "click", site, count: 2, target: name }, "done")).toBe("Double-clicked “Name”");
    expect(browserWords({ do: "waitFor", text: "Order placed", seen: false }, "done")).toBe("“Order placed” did not show");
    expect(browserWords({ do: "navigate", url: "back" }, "done")).toBe("Went back");
    expect(browserWords({ do: "press", keys: "ctrl+a" }, "done")).toBe("Pressed ctrl+A");
  });

  test("an action that could not happen says why in a few words", () => {
    expect(failedWords({ ...order, error: "ref_12 is covered by an element of the page: …", why: "covered" })).toBe(
      "Press “Place order”: something on the page covers it",
    );
    expect(failedWords({ ...order, error: "The user denied this action. Do not try it again; ask the user what to do instead." })).toBe(
      "Press “Place order”: The user denied this action",
    );
    expect(failedWords({ ...order, why: "gone", error: "x" }, true)).toBe(
      "Press “Place order” on shop.example: it is not on the page any more",
    );
  });

  test("what a page asked, from the computer's sentence", () => {
    // The page's words, its own quote marks plain: they cannot end the quote they stand in.
    expect(asked('A confirm dialog is open: "Delete \\"all\\"?".')).toBe("Delete 'all'?");
    expect(asked("The page asks whether to leave it (changes may not be saved).")).toBe(
      "The page asks whether to leave it (changes may not be saved)",
    );
  });
});
