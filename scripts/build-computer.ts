// Builds the computer agent as one self-contained executable per platform.
//
//   bun scripts/build-computer.ts                 all platforms
//   bun scripts/build-computer.ts linux-x64 ...   only these
//
// Output: dist/openbot-computer-<os>-<arch>[.exe]. The server serves these
// files at /download and its /install.sh script fetches them.

import { mkdirSync } from "node:fs";
import { VERSION } from "../src/shared/version.ts";

const ALL = ["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64", "windows-x64"];
const wanted = process.argv.slice(2);
const targets = wanted.length ? wanted : ALL;
for (const t of targets) {
  if (!ALL.includes(t)) {
    console.error(`Unknown target "${t}". Known: ${ALL.join(", ")}`);
    process.exit(2);
  }
}

mkdirSync("dist", { recursive: true });
for (const target of targets) {
  const outfile = `dist/openbot-computer-${target}${target.startsWith("windows") ? ".exe" : ""}`;
  const cmd = [
    "bun",
    "build",
    "src/computer/main.ts",
    "--compile",
    `--target=bun-${target}`,
    "--minify",
    // The agent's environment reaches every bot command; never pick up a
    // .env or bunfig.toml from whatever folder it was started in.
    "--no-compile-autoload-dotenv",
    "--no-compile-autoload-bunfig",
    `--outfile=${outfile}`,
  ];
  console.log(`Building ${outfile} (${VERSION})`);
  const code = await Bun.spawn(cmd, { stdout: "inherit", stderr: "inherit" }).exited;
  if (code !== 0) process.exit(code);
}
