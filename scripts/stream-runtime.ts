// Fetches the two programs that make a desktop's live view, Sunshine and Moonlight Web, as
// their makers publish them, checks each file against stream-runtime.lock.json and lays them
// out to be packed with OpenBot:
//
//   dist/stream-runtime/<os>-<arch>/sunshine/...        the program that captures and encodes
//   dist/stream-runtime/<os>-<arch>/moonlight-web/...   the program that sends it to a view
//   dist/stream-runtime/<os>-<arch>/NOTICE.md           what they are and where their source is
//
// Usage: bun scripts/stream-runtime.ts [darwin-arm64 ...]   (default: this machine)
// A download is kept under dist/stream-runtime/.cache and never trusted without its checksum.

import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

interface Build {
  url: string;
  sha256: string;
}
interface Program {
  version: string;
  licence: string;
  source: string;
  builds: Record<string, Build>;
}
interface Lock {
  sunshine: Program;
  moonlightWeb: Program;
}

const root = join(import.meta.dir, "..");
const lock = JSON.parse(readFileSync(join(root, "stream-runtime.lock.json"), "utf8")) as Lock;
const out = join(root, "dist", "stream-runtime");
const cache = join(out, ".cache");

const run = (cmd: string[]) => {
  const r = Bun.spawnSync(cmd, { stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`${cmd.join(" ")}: ${r.stderr.toString().trim() || `exit ${r.exitCode}`}`);
};

/** The file of a build, downloaded once; refused unless it is byte for byte what the lock names. */
async function fetched(name: string, build: Build): Promise<string> {
  mkdirSync(cache, { recursive: true });
  const path = join(cache, build.sha256);
  if (!existsSync(path)) {
    console.log(`Getting ${name}: ${build.url}`);
    const res = await fetch(build.url);
    if (!res.ok) throw new Error(`${build.url}: ${res.status}`);
    writeFileSync(`${path}.part`, new Uint8Array(await res.arrayBuffer()));
    renameSync(`${path}.part`, path);
  }
  const sum = createHash("sha256").update(readFileSync(path)).digest("hex");
  if (sum !== build.sha256) {
    rmSync(path, { force: true });
    throw new Error(`${name} is not the file stream-runtime.lock.json names (sha256 ${sum}). Nothing was unpacked.`);
  }
  return path;
}

async function prepare(target: string) {
  const [sun, web] = [lock.sunshine.builds[target], lock.moonlightWeb.builds[target]];
  if (!sun || !web) throw new Error(`stream-runtime.lock.json has no builds for ${target} yet.`);
  if (!target.startsWith("darwin-") || process.platform !== "darwin")
    throw new Error(`The ${target} programs are unpacked on a Mac (their image needs it).`);
  const [sunFile, webFile] = [await fetched("Sunshine", sun), await fetched("Moonlight Web", web)];
  const dir = join(out, target);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, "sunshine"), { recursive: true });

  // Sunshine comes as a disk image with its app in it.
  const mount = mkdtempSync(join(tmpdir(), "openbot-sunshine-"));
  run(["hdiutil", "attach", "-nobrowse", "-readonly", "-mountpoint", mount, sunFile]);
  try {
    cpSync(join(mount, "Sunshine.app"), join(dir, "sunshine", "Sunshine.app"), { recursive: true, verbatimSymlinks: true });
  } finally {
    run(["hdiutil", "detach", mount]);
    rmSync(mount, { recursive: true, force: true });
  }

  // Moonlight Web comes as an archive of its server and the files it serves.
  const unpacked = mkdtempSync(join(tmpdir(), "openbot-moonlight-"));
  run(["tar", "-xzf", webFile, "-C", unpacked]);
  cpSync(join(unpacked, "package"), join(dir, "moonlight-web"), { recursive: true });
  rmSync(unpacked, { recursive: true, force: true });
  chmodSync(join(dir, "moonlight-web", "web-server"), 0o755);

  writeFileSync(
    join(dir, "NOTICE.md"),
    [
      "# Programs that ship with OpenBot for the live view of a desktop",
      "",
      "OpenBot starts these two programs, unchanged, only while someone watches a computer's desktop.",
      "They are not part of OpenBot's own code and keep their own licence.",
      "",
      `- Sunshine ${lock.sunshine.version} (${lock.sunshine.licence}): captures the screen, encodes it as video and applies mouse and keyboard. Source: ${lock.sunshine.source}`,
      `- Moonlight Web ${lock.moonlightWeb.version} (${lock.moonlightWeb.licence}): sends that video to the view. Source: ${lock.moonlightWeb.source}`,
      "",
      "The exact files are named, with their checksums, in stream-runtime.lock.json of OpenBot's source.",
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(dir, "versions.json"),
    `${JSON.stringify({ sunshine: lock.sunshine.version, moonlightWeb: lock.moonlightWeb.version })}\n`,
  );
  console.log(`Ready: ${dir}`);
}

const targets = process.argv.slice(2);
for (const target of targets.length ? targets : [`${process.platform}-${process.arch}`]) await prepare(target);
