// One rule per selector at the top level of the stylesheet: a second rule for the same selector
// further down silently wins (an old `a.button` once pushed the console's button labels to the
// top, and old invitation rules hid the new cards).

import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

test("no selector has two top-level rules in styles.css", () => {
  const css = readFileSync(join(import.meta.dir, "../src/web/styles.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const seen = new Map<string, number>();
  const twice: string[] = [];
  let depth = 0;
  let buf = "";
  for (const ch of css) {
    if (ch === "{") {
      const selector = buf.split(/\s+/).join(" ").trim();
      if (depth === 0 && !selector.startsWith("@")) {
        seen.set(selector, (seen.get(selector) ?? 0) + 1);
        if (seen.get(selector) === 2) twice.push(selector);
      }
      depth++;
      buf = "";
    } else if (ch === "}") {
      depth--;
      buf = "";
    } else if (ch === ";" && depth === 0) {
      buf = "";
    } else if (depth === 0) {
      buf += ch;
    }
  }
  expect(twice).toEqual([]);
});
