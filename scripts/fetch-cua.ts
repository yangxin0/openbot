// Fetches Cua Driver for the computer agent (src/computer/cua.ts) at the version that
// src/computer/cua-driver.lock.json pins. The release file is checked against its SHA-256 and each
// program in it against its own; for a Mac only the slice for the target's chip is kept (a
// two-chip program carries a signature in each slice).
//
//   bun scripts/fetch-cua.ts                 this computer's platform
//   bun scripts/fetch-cua.ts linux-x64 ...   these
//
// Output: vendor/cua-driver/<target>/, which build-computer.ts builds into the agent.

import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import lock from "../src/computer/cua-driver.lock.json";
import { unzip } from "../src/computer/unzip.ts";

export type CuaTarget = keyof typeof lock.targets;
const VENDOR = join(import.meta.dir, "..", "vendor", "cua-driver");

const sha256 = (data: Uint8Array) => new Bun.CryptoHasher("sha256").update(data).digest("hex");

/** The slice of a two-chip Mac program for one chip: the bytes as they are, with their own signature. */
export function macSlice(program: Uint8Array, arch: "arm64" | "x86_64"): Uint8Array {
  const view = new DataView(program.buffer, program.byteOffset, program.byteLength);
  if (view.getUint32(0) !== 0xcafebabe) throw new Error("Not a two-chip Mac program.");
  const cpu = arch === "arm64" ? 0x0100000c : 0x01000007;
  for (let i = 0, n = view.getUint32(4); i < n; i++) {
    const at = 8 + i * 20;
    if (view.getUint32(at) !== cpu) continue;
    const offset = view.getUint32(at + 8);
    return program.slice(offset, offset + view.getUint32(at + 12));
  }
  throw new Error(`No ${arch} slice in the program.`);
}

/** Cua Driver's programs for one target, fetched and checked once; returns their folder. */
export async function fetchCua(target: CuaTarget): Promise<string> {
  const entry = lock.targets[target];
  if (!entry) throw new Error(`Cua Driver has no programs for ${target}.`);
  const dir = join(VENDOR, target);
  const stamp = join(dir, ".lock");
  const want = JSON.stringify({ version: lock.version, ...entry });
  const names = Object.keys(entry.files);
  if (
    (await Bun.file(stamp)
      .text()
      .catch(() => "")) === want &&
    (await Promise.all(names.map((n) => Bun.file(join(dir, n)).exists()))).every(Boolean)
  ) {
    return dir;
  }

  const archives = join(VENDOR, "archives");
  mkdirSync(archives, { recursive: true });
  const archive = join(archives, entry.archive);
  let bytes = (await Bun.file(archive).exists()) ? new Uint8Array(await Bun.file(archive).arrayBuffer()) : null;
  if (!bytes || sha256(bytes) !== entry.sha256) {
    console.log(`Fetching ${entry.archive}`);
    const res = await fetch(lock.release + entry.archive);
    if (!res.ok) throw new Error(`${entry.archive}: ${res.status} ${res.statusText}`);
    bytes = new Uint8Array(await res.arrayBuffer());
    if (sha256(bytes) !== entry.sha256) throw new Error(`${entry.archive} is not the file the lock names (SHA-256 differs).`);
    await Bun.write(archive, bytes);
  }

  const scratch = mkdtempSync(join(VENDOR, ".unpack-"));
  try {
    if (entry.archive.endsWith(".zip")) await unzip(archive, scratch);
    else {
      const tar = Bun.spawnSync(["tar", "-xzf", archive, "-C", scratch, ...names]);
      if (tar.exitCode !== 0) throw new Error(`tar: ${tar.stderr.toString().trim()}`);
    }
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    for (const [name, hash] of Object.entries(entry.files)) {
      const program = new Uint8Array(await Bun.file(join(scratch, name)).arrayBuffer());
      if (sha256(program) !== hash) throw new Error(`${name} in ${entry.archive} is not the program the lock names.`);
      const slice = "slice" in entry ? macSlice(program, entry.slice as "arm64" | "x86_64") : program;
      await Bun.write(join(dir, name), slice);
      chmodSync(join(dir, name), 0o755);
    }
    await Bun.write(stamp, want);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  return dir;
}

/** This computer's target, as the lock names it. */
export function hostTarget(): CuaTarget {
  const os = process.platform === "win32" ? "windows" : process.platform;
  return `${os}-${process.arch}` as CuaTarget;
}

if (import.meta.main) {
  const wanted = process.argv.slice(2);
  for (const t of (wanted.length ? wanted : [hostTarget()]) as CuaTarget[]) console.log(await fetchCua(t));
}
