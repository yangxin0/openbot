// The Mac's helper for mouse and keyboard ships ready-made (src/computer/drivers/mac-input.bin,
// built by scripts/mac-input.ts). What is kept in the repository must be what the source says;
// and on a Mac it is started for real and asked what needs no permission.
// (What it does to a screen is tried with scripts/try-desktop-input.ts, on a Mac a person sits at.)

import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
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

  test("a copy in the agent's folder that someone changed is written again before it is started", async () => {
    const home = mkdtempSync(join(tmpdir(), "openbot-mac-input-"));
    try {
      const program = await helperProgram(home);
      expect(sha(program)).toBe(lock.binary);
      // Another program of the same size in its place.
      const size = statSync(program).size;
      writeFileSync(program, Buffer.alloc(size, 0x41));
      expect(await helperProgram(home)).toBe(program);
      expect(sha(program)).toBe(lock.binary);
      expect(statSync(program).mode & 0o111).not.toBe(0);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("the wheel: a notch is an event of its own, a moment after the one before", () => {
    // Measured on a real Mac with the trial script: five notches said in one event moved 95
    // points of a low box where one notch moved 40. A program scrolls a page at most for one
    // event, however many notches it says. No test can turn a wheel on a screen, so this holds
    // the lines that mend it in their place.
    const source = readFileSync(join(DIR, "mac-input.swift"), "utf8");
    const scroll = source.slice(source.indexOf('case "scroll":'), source.indexOf('case "key":'));
    expect(scroll).toContain("for n in 0..<max(abs(dx), abs(dy)) {");
    expect(scroll).toContain("if n > 0 { usleep(20_000) }");
    expect(scroll).toContain("wheel1: n < abs(dy) ? (dy > 0 ? -1 : 1) : 0, wheel2: n < abs(dx) ? (dx > 0 ? -1 : 1) : 0");
    // Never the turn's whole amount in one event.
    expect(scroll).not.toContain("wheel1: Int32(-num(4))");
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
