import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AcpHooks, AcpManager, groupOf, inside } from "../src/computer/acp.ts";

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

  test("check starts the agent and opens a session without a prompt", async () => {
    expect(await manager.check("fake", join(dir, "check"))).toEqual({ ok: true, text: "started an ACP agent and opened a session" });
    expect((await manager.check("nope", join(dir, "check"))).ok).toBe(false);
  });

  test("a start that fails with EBADF is tried once more", async () => {
    const log: string[] = [];
    let failures = 1;
    class Flaky extends AcpManager {
      protected override async start(key: string, agentId: string, workspace: string) {
        if (failures-- > 0) throw new Error(`Could not start the ${agentId} coding agent: EBADF: bad file descriptor, write`);
        return super.start(key, agentId, workspace);
      }
    }
    const flaky = new Flaky(fake, (line) => log.push(line));
    try {
      const r = await flaky.prompt({
        botId: "b9",
        agentId: "fake",
        workspace: join(dir, "bot9"),
        prompt: "escape",
        hooks: hooks({ allow: true }).h,
      });
      expect(r.text).toContain("Refused outside the folder.");
      expect(log.some((l) => l.includes("trying again"))).toBe(true);
      // Other errors are not retried.
      let starts = 0;
      const other = new (class extends AcpManager {
        protected override async start(): Promise<never> {
          starts++;
          throw new Error("no such agent binary");
        }
      })(fake);
      expect(await other.check("fake", join(dir, "bot10"))).toEqual({ ok: false, text: "no such agent binary" });
      expect(starts).toBe(1);
      other.closeAll();
    } finally {
      flaky.closeAll();
    }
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
