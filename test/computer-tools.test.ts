import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { expandHome, resolvePath, runTool, type ToolRun } from "../src/computer/tools.ts";

let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "openbot-tools-"));
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

function call(tool: ToolRun["tool"], input: Record<string, unknown>, extra: Partial<ToolRun> = {}) {
  const chunks: string[] = [];
  const promise = runTool({
    tool,
    input,
    context: { botId: "bot_t", botName: "Tester", workspace: join(dir, "ws") },
    timeoutSeconds: 10,
    signal: new AbortController().signal,
    onOutput: (c) => chunks.push(c),
    ...extra,
  });
  return { promise, chunks };
}

const text = (r: Awaited<ReturnType<typeof runTool>>) => (r.content[0] as { text: string }).text;

describe("paths", () => {
  test("~ and relative paths", () => {
    expect(expandHome("~/x")).toBe(join(homedir(), "x"));
    expect(resolvePath("/w", "a/b")).toBe("/w/a/b");
    expect(resolvePath("/w", "/etc/hosts")).toBe("/etc/hosts");
  });
});

describe.skipIf(process.platform === "win32")("shell", () => {
  test("runs in the workspace with the bot's name in the environment", async () => {
    const { promise } = call("shell", { command: 'pwd; echo "$OPENBOT_BOT"' });
    const r = await promise;
    expect(r.isError).toBe(false);
    expect(text(r)).toContain(join(dir, "ws"));
    expect(text(r)).toContain("Tester");
    expect(text(r)).toContain("[exit code 0]");
  });

  test("a failing command is an error with its exit code", async () => {
    const r = await call("shell", { command: "echo oops >&2; exit 3" }).promise;
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("oops");
    expect(text(r)).toContain("[exit code 3]");
  });

  test("a timeout kills the command", async () => {
    const started = Date.now();
    const r = await call("shell", { command: "sleep 30" }, { timeoutSeconds: 1 }).promise;
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("timed out after 1 s");
    expect(Date.now() - started).toBeLessThan(5000);
  });

  test("cancel stops the command", async () => {
    const abort = new AbortController();
    const { promise } = call("shell", { command: "sleep 30" }, { signal: abort.signal });
    setTimeout(() => abort.abort(), 100);
    const r = await promise;
    expect(text(r)).toContain("[command cancelled]");
  });

  test("a background job does not block the result", async () => {
    const started = Date.now();
    const r = await call("shell", { command: "(sleep 5 &) ; echo started" }).promise;
    expect(text(r)).toContain("started");
    expect(Date.now() - started).toBeLessThan(3000);
  });

  test("live output streams and long output keeps head and tail", async () => {
    const { promise, chunks } = call("shell", { command: "seq 1 20000" });
    const r = await promise;
    expect(chunks.join("").length).toBeGreaterThan(30_000);
    expect(text(r)).toContain("characters omitted");
    expect(text(r).startsWith("1\n2\n3\n")).toBe(true);
    expect(text(r)).toContain("20000");
  });
});

describe("files", () => {
  test("write, read with line numbers, edit, list", async () => {
    expect((await call("write_file", { path: "notes/todo.md", content: "one\ntwo\nthree\n" }).promise).isError).toBe(false);
    const read = await call("read_file", { path: "notes/todo.md" }).promise;
    expect(text(read)).toContain("     2\ttwo");

    const edit = await call("edit_file", { path: "notes/todo.md", old_text: "two", new_text: "2" }).promise;
    expect(text(edit)).toContain("Replaced 1");
    const missing = await call("edit_file", { path: "notes/todo.md", old_text: "four", new_text: "4" }).promise;
    expect(missing.isError).toBe(true);

    const list = await call("list_files", {}).promise;
    expect(text(list)).toContain("notes/");
    expect(text(list)).toContain("notes/todo.md");
  });

  test("an ambiguous edit is refused unless replace_all", async () => {
    await call("write_file", { path: "dup.txt", content: "a a a" }).promise;
    expect((await call("edit_file", { path: "dup.txt", old_text: "a", new_text: "b" }).promise).isError).toBe(true);
    const all = await call("edit_file", { path: "dup.txt", old_text: "a", new_text: "b", replace_all: true }).promise;
    expect(text(all)).toContain("Replaced 3");
  });

  test("images come back as images, binaries are refused", async () => {
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
    writeFileSync(join(dir, "ws", "dot.png"), png);
    const img = await call("read_file", { path: "dot.png" }).promise;
    expect(img.content[0]).toMatchObject({ type: "image", mediaType: "image/png" });

    writeFileSync(join(dir, "ws", "blob.bin"), Buffer.from([1, 0, 2, 0]));
    expect((await call("read_file", { path: "blob.bin" }).promise).isError).toBe(true);
  });
});
