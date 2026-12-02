// The web app also runs on plain HTTP (a server on a private network, reached by its IP),
// where browsers leave out secure-context APIs. Tests run on localhost, which counts as
// secure, so a call to one of them passes every test and fails for people: adding a
// file once failed with "crypto.randomUUID is not a function". Keep them out of the
// page, except behind a fallback in ui.tsx.

import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const WEB = join(import.meta.dir, "..", "src", "web");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : /\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("the web app on plain HTTP", () => {
  test("uses no secure-context API without a fallback", () => {
    const found: string[] = [];
    for (const path of files(WEB)) {
      const lines = readFileSync(path, "utf8").split("\n");
      lines.forEach((line, i) => {
        if (/^\s*(\/\/|\/?\*)/.test(line)) return;
        const where = `${path.slice(WEB.length + 1)}:${i + 1}`;
        if (/crypto\.randomUUID|crypto\.subtle/.test(line)) found.push(where);
        // The clipboard only in ui.tsx's copy(), which falls back to the copy command.
        if (/navigator\.clipboard/.test(line) && !path.endsWith("ui.tsx")) found.push(where);
      });
    }
    expect(found).toEqual([]);
  });
});
