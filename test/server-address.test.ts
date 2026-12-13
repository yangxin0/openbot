// A server made without an address (`Bun.serve` without `hostname`) listens on IPv6's `::`, which takes IPv4 too,
// and macOS hands such a server a port another program already holds on 127.0.0.1 alone: requests to
// 127.0.0.1 then reach that program, not the server (a test's fake provider got "404 (not found)" from one of
// the Mac's apps). A server on 127.0.0.1 or 0.0.0.0 is never given that port. So every server the code and its
// tests make names its address.

import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dir, "..");
const PLACES = ["src", "test", "scripts", "apps/desktop/src", "apps/desktop/test", "apps/mobile/ui-tests", "apps/mobile/scripts"];

function files(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    if (name === "node_modules" || name === "build") return [];
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : /\.tsx?$/.test(name) ? [path] : [];
  });
}

/** Where a `Bun.serve({ … })` in this source has no `hostname` among its options. */
export function serversWithoutAddress(source: string): number[] {
  const found: number[] = [];
  for (const call of source.matchAll(/Bun\.serve(?:<[^>]*>)?\(\{/g)) {
    // Its options: the object up to its closing brace.
    let end = (call.index ?? 0) + call[0].length;
    for (let depth = 1; depth > 0 && end < source.length; end++) {
      if (source[end] === "{") depth++;
      else if (source[end] === "}") depth--;
    }
    if (!/\bhostname\s*:/.test(source.slice(call.index, end))) found.push(source.slice(0, call.index).split("\n").length);
  }
  return found;
}

describe("servers name their address", () => {
  test("the check finds a server without one", () => {
    expect(serversWithoutAddress('const s = Bun.serve({ port: 0, fetch: () => new Response("") });')).toEqual([1]);
    expect(serversWithoutAddress('const s = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("") });')).toEqual([]);
  });

  test("every Bun.serve in the code and its tests has a hostname", () => {
    const found: string[] = [];
    for (const path of PLACES.flatMap((p) => files(join(ROOT, p)))) {
      if (path === import.meta.path) continue;
      for (const line of serversWithoutAddress(readFileSync(path, "utf8"))) found.push(`${relative(ROOT, path)}:${line}`);
    }
    expect(found).toEqual([]);
  });
});
