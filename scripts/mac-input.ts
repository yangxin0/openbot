// Builds OpenBot's mouse and keyboard helper for the Mac (src/computer/drivers/mac-input.swift)
// ahead of time, for both kinds of Mac in one file, so that no Mac needs a compiler:
//
//   bun scripts/mac-input.ts        (on a Mac with the Xcode Command Line Tools)
//
// The result (mac-input.bin) is kept in the repository and goes into the agent when it is
// built, on any system. mac-input.lock.json says which source it was built from;
// test/mac-input.test.ts fails when the source changed and this was not run again.

import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DIR = join(import.meta.dir, "..", "src", "computer", "drivers");
const source = join(DIR, "mac-input.swift");
const sha = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
const run = (cmd: string[]) => {
  const r = Bun.spawnSync(cmd, { stdout: "inherit", stderr: "inherit" });
  if (r.exitCode !== 0) throw new Error(`${cmd[0]} failed`);
};

if (process.platform !== "darwin") throw new Error("The Mac's helper is built on a Mac.");
const tmp = mkdtempSync(join(tmpdir(), "openbot-mac-input-"));
try {
  for (const arch of ["arm64", "x86_64"]) run(["swiftc", "-O", "-target", `${arch}-apple-macos12.0`, "-o", join(tmp, arch), source]);
  run(["lipo", "-create", "-output", join(DIR, "mac-input.bin"), join(tmp, "arm64"), join(tmp, "x86_64")]);
  run(["strip", "-x", join(DIR, "mac-input.bin")]);
  // Stripping takes the linker's own signature along; a Mac with Apple's chips runs nothing unsigned.
  run(["codesign", "--force", "--sign", "-", join(DIR, "mac-input.bin")]);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
writeFileSync(
  join(DIR, "mac-input.lock.json"),
  `${JSON.stringify({ source: sha(source), binary: sha(join(DIR, "mac-input.bin")) }, null, 2)}\n`,
);
console.log(`Built mac-input.bin (${readFileSync(join(DIR, "mac-input.bin")).length} bytes) from ${sha(source).slice(0, 12)}.`);
