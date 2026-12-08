// The project runs one Bun, the one in `.bun-version` (AGENTS.md, Commands). The Docker image builds the server and
// the agents a Docker-made server hands out: an older Bun there would ship its faults with them (LESSONS.md, Bun:
// 1.3.11 closed a finished program's pipes twice, which killed bots' browsers).

import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");

test("every stage of the Docker image uses the project's own Bun", () => {
  const wanted = readFileSync(join(root, ".bun-version"), "utf8").trim();
  const stages = [...readFileSync(join(root, "Dockerfile"), "utf8").matchAll(/^FROM\s+(?:--\S+\s+)*oven\/bun:(\S+)/gm)].map((m) => m[1]);
  expect(stages.length).toBeGreaterThan(0);
  for (const tag of stages) expect(tag?.replace(/-slim$/, "")).toBe(wanted);
});
