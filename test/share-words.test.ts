// What a share from another app becomes (src/client/share.ts): its title, text and link, each once.

import { expect, test } from "bun:test";
import { sharedMessage } from "../src/client/share.ts";

test("title, text and link, each once, one a line", () => {
  expect(sharedMessage(["Release notes", "Read this first", "https://example.com/r"])).toBe(
    "Release notes\nRead this first\nhttps://example.com/r",
  );
  // A link already in the text, a title that is the text, empty and missing parts.
  expect(sharedMessage([null, "Read this: https://example.com/r", "https://example.com/r"])).toBe("Read this: https://example.com/r");
  expect(sharedMessage(["Same", "Same", "", "  ", undefined])).toBe("Same");
  expect(sharedMessage([])).toBe("");
});
