// The Mac's helper for mouse and keyboard ships ready-made (src/computer/drivers/mac-input.bin,
// built by scripts/mac-input.ts). What is kept in the repository must be what the source says;
// and on a Mac it is started for real and asked what needs no permission.
// (What it does to a screen is tried with scripts/try-desktop-input.ts, on a Mac a person sits at.)

import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { helperProgram, MacDriver } from "../src/computer/drivers/macos.ts";

const DIR = join(import.meta.dir, "..", "src", "computer", "drivers");
const sha = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
const lock = JSON.parse(readFileSync(join(DIR, "mac-input.lock.json"), "utf8")) as { source: string; binary: string };

describe("the Mac's input helper", () => {
  test("what ships was built from the source as it is now (else: bun scripts/mac-input.ts)", () => {
    expect(sha(join(DIR, "mac-input.swift"))).toBe(lock.source);
    expect(sha(join(DIR, "mac-input.bin"))).toBe(lock.binary);
    // One file for both kinds of Mac ("fat": its first bytes say so).
    expect(readFileSync(join(DIR, "mac-input.bin")).subarray(0, 4).toString("hex")).toBe("cafebabe");
  });

  test.skipIf(process.platform !== "darwin")(
    "it is written into the agent's folder once, started once, and answers; no compiler is asked for",
    async () => {
      const home = mkdtempSync(join(tmpdir(), "openbot-mac-input-"));
      try {
        const program = await helperProgram(home);
        expect(readdirSync(join(home, "bin"))).toEqual([`openbot-input-${lock.binary.slice(0, 12)}`]);
        expect(statSync(program).mode & 0o111).not.toBe(0);
        expect(sha(program)).toBe(lock.binary);
        const written = statSync(program).mtimeMs;
        const driver = new MacDriver(home);
        // Where the pointer is: asking needs no permission, and moves nothing.
        const a = await driver.position();
        const b = await driver.position();
        expect(Number.isFinite(a.x) && Number.isFinite(a.y)).toBe(true);
        expect(Math.abs(a.x - b.x) + Math.abs(a.y - b.y)).toBeLessThan(2000);
        expect(statSync(program).mtimeMs).toBe(written);
        // One program for all of it: twenty questions, answered by the one that was started.
        const t0 = performance.now();
        for (let i = 0; i < 20; i++) await driver.position();
        expect(performance.now() - t0).toBeLessThan(1000);
        await driver.close();
        // After it was ended it is started again by the next call.
        expect(Number.isFinite((await driver.position()).x)).toBe(true);
        await driver.close();
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    },
  );
});
