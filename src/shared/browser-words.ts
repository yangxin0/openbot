// What a browser script's actions say in the chat, on an approval card and in its title (the canvas's "A bot
// using its browser" board, "Words for each action"): an element by the label the page gives it, else by its kind.

import { type BrowserNote, type BrowserStep, type BrowserTarget, type BrowserWhy, cleanLabel } from "./browser-steps.ts";

/** What ran, what runs now, what is asked. */
export type WordsMode = "done" | "now" | "ask";

const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** Three forms of a verb: what ran, what runs now, what is asked. */
const VERBS = {
  went: ["Went to", "Going to", "Go to"],
  back: ["Went back", "Going back", "Go back"],
  forward: ["Went forward", "Going forward", "Go forward"],
  reload: ["Reloaded the page", "Reloading the page", "Reload the page"],
  read: ["Read", "Reading", "Read"],
  find: ["Looked for", "Looking for", "Look for"],
  picture: ["Took a picture of", "Taking a picture of", "Take a picture of"],
  press: ["Pressed", "Pressing", "Press"],
  click: ["Clicked at", "Clicking at", "Click at"],
  right: ["Right-clicked", "Right-clicking", "Right-click"],
  middle: ["Middle-clicked", "Middle-clicking", "Middle-click"],
  double: ["Double-clicked", "Double-clicking", "Double-click"],
  triple: ["Triple-clicked", "Triple-clicking", "Triple-click"],
  point: ["Pointed at", "Pointing at", "Point at"],
  type: ["Typed", "Typing", "Type"],
  choose: ["Chose", "Choosing", "Choose"],
  check: ["Checked", "Checking", "Check"],
  uncheck: ["Unchecked", "Unchecking", "Uncheck"],
  scroll: ["Scrolled", "Scrolling", "Scroll"],
  drag: ["Dragged to", "Dragging to", "Drag to"],
  upload: ["Uploaded", "Uploading", "Upload"],
  wait: ["Waited", "Waiting", "Wait"],
  waitFor: ["Waited for", "Waiting for", "Wait for"],
  answer: ["Answered", "Answering", "Answer"],
  list: ["Listed the tabs", "Listing the tabs", "List the tabs"],
  open: ["Opened a new tab", "Opening a new tab", "Open a new tab"],
  switch: ["Switched to", "Switching to", "Switch to"],
  close: ["Closed", "Closing", "Close"],
  save: ["Saved", "Saving", "Save"],
} as const satisfies Record<string, readonly [string, string, string]>;
const verb = (v: keyof typeof VERBS, mode: WordsMode) => VERBS[v][mode === "done" ? 0 : mode === "now" ? 1 : 2];

/** A control's kind in words: "a button", "a text field". */
const KINDS: Record<string, string> = {
  button: "a button",
  link: "a link",
  textbox: "a text field",
  searchbox: "a search field",
  combobox: "a list",
  listbox: "a list",
  checkbox: "a checkbox",
  radio: "a choice",
  switch: "a switch",
  option: "an option",
  menuitem: "a menu item",
  tab: "a tab",
  slider: "a slider",
  img: "a picture",
  heading: "a heading",
};

const VAULT = /^\{\{vault:([a-z0-9][a-z0-9_-]{0,47})(?:\.[a-z]+)?\}\}$/;

/** A vault placeholder said as whose it is ("your “bank”"), or null for any other text. */
export function vaultWords(text: string): string | null {
  const vault = VAULT.exec(text);
  return vault ? `your “${vault[1]}”` : null;
}

export function browserWords(step: BrowserStep, mode: WordsMode, alone = false): string {
  // A step says what a text begins with; a card asks with all the bot wrote, since the person decides on it.
  const quote = (text: string) => vaultWords(text) ?? `“${mode === "ask" ? text : cut(text, 40)}”`;
  // What the page wrote stays on one line, without quote marks of its own and short, also on a card.
  const label = (text: string) => `“${cleanLabel(text, mode === "ask" ? 80 : 40)}”`;
  const named = (t: BrowserTarget | undefined) => {
    if (!t) return "the page";
    if (t.name) return label(t.name);
    if (t.x !== undefined && t.y !== undefined) return `(${t.x}, ${t.y})`;
    return (t.role && KINDS[t.role]) ?? "an element";
  };
  const site = step.site ?? null;
  const on = alone && site ? ` on ${site}` : "";
  switch (step.do) {
    case "navigate": {
      const url = step.url ?? "";
      if (url === "back" || url === "forward" || url === "reload") return verb(url, mode);
      return `${verb("went", mode)} ${cut(url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, ""), 60)}`;
    }
    case "snapshot":
      return `${verb("read", mode)} ${step.target ? named(step.target) : "the page"}${on}`;
    case "find":
      return `${verb("find", mode)} ${quote(step.text ?? "")}${on}`;
    case "text":
      return `${verb("read", mode)} the page’s text${on}`;
    case "screenshot":
      return `${verb("picture", mode)} ${site ?? "the page"}`;
    case "click": {
      const t = step.target;
      const point = t?.x !== undefined && !t.name && !t.role;
      const kind =
        step.button === "right"
          ? "right"
          : step.button === "middle"
            ? "middle"
            : step.count === 3
              ? "triple"
              : step.count === 2
                ? "double"
                : point
                  ? "click"
                  : "press";
      return `${verb(kind, mode)} ${named(t)}${on}`;
    }
    case "hover":
      return `${verb("point", mode)} ${named(step.target)}${on}`;
    case "type":
      return `${verb("type", mode)} ${quote(step.text ?? "")}${step.target ? ` in ${named(step.target)}` : ""}${on}`;
    case "select":
      if (typeof step.value === "boolean") return `${verb(step.value ? "check" : "uncheck", mode)} ${named(step.target)}${on}`;
      return `${verb("choose", mode)} ${quote(String(step.value ?? ""))} in ${named(step.target)}${on}`;
    case "press":
      return `${verb("press", mode)} ${keysOf(step.keys ?? "")}${step.target ? ` in ${named(step.target)}` : ""}${on}`;
    case "scroll":
      return step.target
        ? `${verb("scroll", mode)} to ${named(step.target)}${on}`
        : `${verb("scroll", mode)} ${step.direction ?? "down"}${on}`;
    case "drag":
      return `${verb("drag", mode)} ${named(step.target)}${on}`;
    case "upload":
      return `${verb("upload", mode)} ${(step.files ?? []).join(", ") || "a file"}${alone && site ? ` to ${site}` : ""}`;
    case "wait":
      return `${verb("wait", mode)} ${step.seconds ?? 0} s`;
    case "waitFor":
      return mode === "done" && step.seen === false
        ? `${quote(step.text ?? "")} did not show`
        : `${verb("waitFor", mode)} ${quote(step.text ?? "")}`;
    case "dialog": {
      const how = step.accept ? (step.text !== undefined ? quote(step.text) : "OK") : "Cancel";
      return `${verb("answer", mode)} ${step.asks ? label(asked(step.asks)) : "the page"} with ${how}${on}`;
    }
    case "tabs":
      return verb("list", mode);
    case "newTab":
      return verb("open", mode);
    case "switchTab":
      return `${verb("switch", mode)} ${label(step.tab ?? "")}`;
    case "closeTab":
      return `${verb("close", mode)} ${label(step.tab ?? "")}`;
    case "download":
      return `${verb("save", mode)} ${step.text ?? "a file"}${alone && site ? ` from ${site}` : ""}`;
  }
}

/** "ctrl+a" -> "ctrl+A", "Tab Tab" as it is: modifiers as they are, a key with a capital. */
function keysOf(keys: string): string {
  return keys
    .split(/\s+/)
    .map((chord) =>
      chord
        .split("+")
        .map((k, i, all) => (i === all.length - 1 && k ? k.charAt(0).toUpperCase() + k.slice(1) : k))
        .join("+"),
    )
    .join(" ");
}

/** What a page asked, from the computer's sentence: its message when it has one, as the page's words. */
export function asked(text: string): string {
  const message = /dialog is open: "((?:\\.|[^"\\])*)"/.exec(text)?.[1]?.replace(/\\"/g, '"') ?? text.replace(/\.$/, "");
  return cleanLabel(message, 200);
}

/** Why an action could not happen, in a few words. */
const WHY: Record<BrowserWhy, string> = {
  covered: "something on the page covers it",
  disabled: "it is disabled",
  hidden: "it is hidden",
  moving: "it keeps moving",
  gone: "it is not on the page any more",
  outside: "it is out of reach",
  slow: "it could not be reached in time",
  changed: "it is not what was allowed any more",
};

/** A step that could not happen: what was asked, and why not. */
export function failedWords(step: BrowserStep, alone = false): string {
  const why = step.why ? WHY[step.why] : cut((step.error ?? "").split(/(?<=\.)\s/)[0]?.replace(/\.$/, "") ?? "", 90);
  return `${browserWords(step, "ask", alone)}${why ? `: ${why}` : ""}`;
}

/** The actions of a script, without what came of them (a saved file). */
export const actionsOf = (note: BrowserNote) => note.steps.filter((s) => s.do !== "download");
