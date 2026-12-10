// Builds the computer agent as one self-contained executable per platform.
//
//   bun scripts/build-computer.ts                 all platforms
//   bun scripts/build-computer.ts linux-x64 ...   only these
//
// Output: dist/openbot-computer-<os>-<arch>[.exe]. The server serves these
// files at /download and its /install.sh script fetches them. Cua Driver goes inside each
// (fetched and checked by scripts/fetch-cua.ts): a computer needs nothing but the agent.

import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { BunPlugin } from "bun";
import { VERSION } from "../src/shared/version.ts";
import { fetchCua } from "./fetch-cua.ts";

const ALL = ["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64", "windows-x64"] as const;
type Target = (typeof ALL)[number];
const wanted = process.argv.slice(2);
const targets = (wanted.length ? wanted : ALL) as Target[];
for (const t of targets) {
  if (!ALL.includes(t)) {
    console.error(`Unknown target "${t}". Known: ${ALL.join(", ")}`);
    process.exit(2);
  }
}

/**
 * Playwright reads its own package.json and browsers.json from `__dirname` when it loads,
 * and the bundler writes `__dirname` as the folder on the machine that built the agent:
 * the agent then stopped at once on every other computer. It gets both files at build
 * time instead. (Its other uses of that folder are for its own CLI, browser downloads,
 * WebKit and stack traces, none of which the agent uses.)
 */
const PLAYWRIGHT_FILES = ["package.json", "browsers.json"];
const playwrightFiles: BunPlugin = {
  name: "playwright-files",
  setup(build) {
    build.onLoad({ filter: /playwright-core[\\/]lib[\\/]coreBundle\.js$/ }, async ({ path }) => {
      let code = await Bun.file(path).text();
      for (const file of PLAYWRIGHT_FILES) {
        const read = new RegExp(`require\\(import_path\\d+\\.default\\.join\\(packageRoot, "${file.replace(".", "\\.")}"\\)\\)`);
        if (!read.test(code))
          throw new Error(`Playwright reads its ${file} another way now: see playwrightFiles in scripts/build-computer.ts.`);
        code = code.replace(read, `require("../${file}")`);
      }
      return { contents: code, loader: "js" };
    });
  },
};

/** Cua Driver's programs for one target, built into the agent where cua-programs.ts names none. */
const cuaPrograms = (dir: string): BunPlugin => ({
  name: "cua-programs",
  setup(build) {
    build.onLoad({ filter: /src[\\/]computer[\\/]cua-programs\.ts$/ }, () => {
      const names = readdirSync(dir).filter((n) => !n.startsWith("."));
      const imports = names.map((n, i) => `import p${i} from ${JSON.stringify(join(dir, n))} with { type: "file" };`);
      const entries = names.map((n, i) => `${JSON.stringify(n)}: p${i}`);
      return { contents: `${imports.join("\n")}\nexport default { ${entries.join(", ")} };\n`, loader: "ts" };
    });
  },
});

mkdirSync("dist", { recursive: true });
for (const target of targets) {
  const outfile = `dist/openbot-computer-${target}${target.startsWith("windows") ? ".exe" : ""}`;
  const cua = await fetchCua(target);
  console.log(`Building ${outfile} (${VERSION})`);
  const result = await Bun.build({
    entrypoints: ["src/computer/main.ts"],
    compile: {
      target: `bun-${target}`,
      outfile,
      // The agent's environment reaches every bot command; never pick up a
      // .env or bunfig.toml from whatever folder it was started in.
      autoloadDotenv: false,
      autoloadBunfig: false,
    },
    minify: true,
    plugins: [playwrightFiles, cuaPrograms(cua)],
  });
  if (!result.success) {
    for (const log of result.logs) console.error(log);
    process.exit(1);
  }
}
