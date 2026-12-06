// The browser OpenBot brings to a computer that has none (src/computer/own-browser.ts): which
// build, from where, and what it must weigh and hash to. The lock file
// (browser-runtime.lock.json) is read by the agent, which fetches the build itself; this
// script only writes the lock:
//
//   bun scripts/browser-runtime.ts pin              the newest stable Chrome for Testing
//   bun scripts/browser-runtime.ts pin 158.0.8127.107
//
// Its makers publish no check sums one could trust, so each archive is fetched here once,
// hashed, and unpacked with the agent's own code: the lock never names an archive the agent
// could not unpack, or one whose program is not where the lock says.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { unzip } from "../src/computer/unzip.ts";

const KNOWN = "https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json";
const BUILDS = "https://storage.googleapis.com/chrome-for-testing-public";
/** OpenBot's name for a system, the makers' name for it, and where the program is in the archive. */
const TARGETS: Record<string, { theirs: string; executable: string }> = {
  "darwin-arm64": {
    theirs: "mac-arm64",
    executable: "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
  },
  "darwin-x64": { theirs: "mac-x64", executable: "chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing" },
  "linux-x64": { theirs: "linux64", executable: "chrome-linux64/chrome" },
  "linux-arm64": { theirs: "linux-arm64", executable: "chrome-linux-arm64/chrome" },
  "windows-x64": { theirs: "win64", executable: "chrome-win64/chrome.exe" },
};

const [command, wanted] = process.argv.slice(2);
if (command !== "pin") {
  console.error("Usage: bun scripts/browser-runtime.ts pin [version]");
  process.exit(2);
}
const version = wanted ?? ((await (await fetch(KNOWN)).json()) as { channels: { Stable: { version: string } } }).channels.Stable.version;
if (!/^\d+\.\d+\.\d+\.\d+$/.test(version)) throw new Error(`"${version}" is no version of Chrome.`);
const cache = "dist/browser-runtime/.cache";
mkdirSync(cache, { recursive: true });

const targets: Record<string, { url: string; bytes: number; sha256: string; executable: string }> = {};
for (const [target, t] of Object.entries(TARGETS)) {
  const url = `${BUILDS}/${version}/${t.theirs}/chrome-${t.theirs}.zip`;
  const zip = join(cache, `chrome-${version}-${t.theirs}.zip`);
  if (!existsSync(zip)) {
    console.log(`Fetching ${url}`);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: ${res.status}`);
    await Bun.write(`${zip}.part`, res);
    await Bun.$`mv ${`${zip}.part`} ${zip}`.quiet();
  }
  const hash = createHash("sha256");
  for await (const chunk of Bun.file(zip).stream()) hash.update(chunk);
  const dir = join(cache, `unpacked-${t.theirs}`);
  rmSync(dir, { recursive: true, force: true });
  const files = await unzip(zip, dir);
  if (!existsSync(join(dir, t.executable))) throw new Error(`${zip} has no ${t.executable}.`);
  rmSync(dir, { recursive: true, force: true });
  targets[target] = { url, bytes: statSync(zip).size, sha256: hash.digest("hex"), executable: t.executable };
  console.log(`${target}: ${targets[target]?.bytes} bytes, ${files} entries, sha256 ${targets[target]?.sha256}`);
}
writeFileSync(
  "browser-runtime.lock.json",
  `${JSON.stringify({ name: "Chrome for Testing", version, source: "https://googlechromelabs.github.io/chrome-for-testing/", targets }, null, 2)}\n`,
);
console.log("Wrote browser-runtime.lock.json");
