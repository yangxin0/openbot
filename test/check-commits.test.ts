import { describe, expect, test } from "bun:test";
import { checkMessage } from "../scripts/check-commits.ts";

describe("commit message check", () => {
  test("a wrapped message passes", () => {
    expect(checkMessage("Add the vault\n\nValues are encrypted at rest and bots use them\nthrough placeholders.\n")).toEqual([]);
    expect(checkMessage("Fix a typo")).toEqual([]);
  });

  test("long lines, a missing blank line and AI markers fail", () => {
    expect(checkMessage(`Plan things\n\n${"x".repeat(73)}`)).toEqual(["line 3 has 73 characters (at most 72)"]);
    expect(checkMessage(`${"s".repeat(73)}`)[0]).toContain("the subject has 73 characters");
    expect(checkMessage("Subject\nbody right away")).toEqual(["the subject must be followed by a blank line"]);
    expect(checkMessage("Subject\n\nCo-Authored-By: Claude <noreply@anthropic.com>")).toEqual(["it contains an AI attribution marker"]);
  });

  test("a line that is only a URL may be long", () => {
    expect(checkMessage(`Subject\n\nSee:\nhttps://example.com/${"a".repeat(80)}`)).toEqual([]);
  });
});
