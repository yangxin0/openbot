import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AcpHooks, AcpManager, groupOf, inside } from "../src/computer/acp.ts";
import { lineChanges } from "../src/computer/agent-steps.ts";
import type { AgentStep } from "../src/shared/protocol.ts";

let dir: string;
let manager: AcpManager;
const fake = { acp: { fake: { command: ["bun", join(import.meta.dir, "fixtures/fake-acp-agent.ts")] } } };

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "openbot-acp-")));
  manager = new AcpManager(fake);
});

afterAll(() => {
  manager.closeAll();
  rmSync(dir, { recursive: true, force: true });
});

function hooks(answer: { allow: boolean; scope?: "once" | "run" | "always" }, signal = new AbortController().signal) {
  const asked: { group: string; title: string; detail?: string }[] = [];
  const output: string[] = [];
  const h: AcpHooks = {
    onOutput: (t) => output.push(t),
    requestApproval: async (req) => {
      asked.push(req);
      return { allow: answer.allow, scope: answer.scope ?? "once" };
    },
    signal,
  };
  return { h, asked, output };
}

describe("ACP client", () => {
  test("runs a turn: progress, a permission request, a file write, and a summary", async () => {
    const ws = join(dir, "bot1");
    const { h, asked, output } = hooks({ allow: true });
    const r = await manager.prompt({ botId: "b1", agentId: "fake", workspace: ws, prompt: "add a greeting", hooks: h });
    expect(r.isError).toBe(false);
    expect(r.text).toContain("Turn 1: add a greeting. Wrote hello.txt (yes).");
    expect(r.text).toContain("Actions:\n- Write hello.txt (completed)");
    expect(asked).toEqual([{ group: "write", title: "Write hello.txt", detail: '{\n "path": "hello.txt"\n}' }]);
    expect(output.join("")).toContain("▸ Write hello.txt");
    expect(readFileSync(join(ws, "hello.txt"), "utf8")).toBe("hello from turn 1");
  });

  test("what it did is told as steps, with the files it changed", async () => {
    const ws = join(dir, "steps");
    const told: { steps: AgentStep[]; reply: string }[] = [];
    const { h } = hooks({ allow: true });
    await manager.prompt({
      botId: "b7",
      agentId: "fake",
      workspace: ws,
      prompt: "diff",
      hooks: { ...h, onSteps: (steps, reply) => told.push({ steps, reply }) },
    });
    expect(told.at(-1)).toEqual({
      steps: [
        // Written through us: its changes are counted here.
        { id: "t1", title: "Write hello.txt", kind: "edit", status: "done", files: [{ path: "hello.txt", added: 1, removed: 0 }] },
        {
          id: "t2",
          title: "Edit login.ts",
          kind: "edit",
          status: "done",
          path: "src/login.ts",
          files: [{ path: "src/login.ts", added: 2, removed: 1 }],
        },
      ],
      reply: "Turn 1: diff. Wrote hello.txt (yes).",
    });
  });

  test("follow-ups continue the session; new_session starts over", async () => {
    const ws = join(dir, "bot1");
    const second = await manager.prompt({ botId: "b1", agentId: "fake", workspace: ws, prompt: "again", hooks: hooks({ allow: true }).h });
    expect(second.text).toStartWith("Turn 2:");
    const fresh = await manager.prompt({
      botId: "b1",
      agentId: "fake",
      workspace: ws,
      prompt: "fresh",
      newSession: true,
      hooks: hooks({ allow: true }).h,
    });
    expect(fresh.text).toStartWith("Turn 1:");
  });

  test("a denial reaches the agent; “always” picks its allow-always option", async () => {
    const ws = join(dir, "bot2");
    const denied = await manager.prompt({ botId: "b2", agentId: "fake", workspace: ws, prompt: "try", hooks: hooks({ allow: false }).h });
    expect(denied.text).toContain("Not allowed (no).");
    expect(denied.text).toContain("Write hello.txt (failed)");
    expect(existsSync(join(ws, "hello.txt"))).toBe(false);
    const always = await manager.prompt({
      botId: "b2",
      agentId: "fake",
      workspace: ws,
      prompt: "try",
      hooks: hooks({ allow: true, scope: "always" }).h,
    });
    expect(always.text).toContain("Wrote hello.txt (always).");
  });

  test("the agent cannot write outside the working folder", async () => {
    const r = await manager.prompt({
      botId: "b3",
      agentId: "fake",
      workspace: join(dir, "bot3"),
      prompt: "escape",
      hooks: hooks({ allow: true }).h,
    });
    expect(r.text).toContain("Refused outside the folder.");
  });

  test("stop cancels the turn", async () => {
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 200);
    const r = await manager.prompt({
      botId: "b4",
      agentId: "fake",
      workspace: join(dir, "bot4"),
      prompt: "slow task",
      hooks: hooks({ allow: true }, abort.signal).h,
    });
    expect(r.text).toContain("[The agent stopped: cancelled]");
  });

  test("a crash is reported, and the next prompt starts a new agent", async () => {
    const ws = join(dir, "bot5");
    const crashed = await manager.prompt({ botId: "b5", agentId: "fake", workspace: ws, prompt: "crash", hooks: hooks({ allow: true }).h });
    expect(crashed.isError).toBe(true);
    expect(crashed.text).toContain("stopped unexpectedly");
    const again = await manager.prompt({ botId: "b5", agentId: "fake", workspace: ws, prompt: "hi", hooks: hooks({ allow: true }).h });
    expect(again.text).toStartWith("Turn 1:");
  });

  test("an unknown agent is refused", async () => {
    const r = await manager.prompt({
      botId: "b6",
      agentId: "nope",
      workspace: join(dir, "bot6"),
      prompt: "hi",
      hooks: hooks({ allow: true }).h,
    });
    expect(r).toEqual({ isError: true, text: 'This computer cannot start the "nope" coding agent.' });
  });
});

describe("helpers", () => {
  test("the lines a change added and removed", () => {
    expect(lineChanges(null, "a\nb\n")).toEqual({ added: 2, removed: 0 });
    expect(lineChanges("a\nb\nc\n", "")).toEqual({ added: 0, removed: 3 });
    expect(lineChanges("a\nb\nc", "a\nb\nc")).toEqual({ added: 0, removed: 0 });
    expect(lineChanges("1\n2\n3\n4\n5", "1\nx\n3\ny\n5")).toEqual({ added: 2, removed: 2 });
    expect(lineChanges("a\nb", "b\na\nb")).toEqual({ added: 1, removed: 0 });
    const long = Array.from({ length: 4000 }, (_, i) => `l${i}`).join("\n");
    expect(lineChanges(long, long.replace(/l/g, "m"))).toEqual({ added: 4000, removed: 4000 });
  });

  test("ACP tool kinds map to OpenBot permissions", () => {
    expect(["edit", "delete", "move"].map(groupOf)).toEqual(["write", "write", "write"]);
    expect(["read", "search", "think", "fetch"].map(groupOf)).toEqual(["read", "read", "read", "read"]);
    expect(["execute", "other", "switch_mode"].map(groupOf)).toEqual(["shell", "shell", "shell"]);
  });

  test("paths outside the folder are refused", () => {
    expect(inside("/w", "a/b.txt")).toBe("/w/a/b.txt");
    expect(inside("/w", "/w/c")).toBe("/w/c");
    expect(() => inside("/w", "../etc/passwd")).toThrow("outside the working folder");
    expect(() => inside("/w", "/etc/passwd")).toThrow("outside the working folder");
  });
});
