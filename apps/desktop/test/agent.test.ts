// The computer agent run by the desktop app: pairing, status from the
// agent's output, restarts after a crash, removal, and stopping.

import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AgentState, agentCommand, ComputerAgent } from "../src/agent.ts";

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function agent(mode = "stay", onRemoved?: () => void) {
  const home = mkdtempSync(join(tmpdir(), "openbot-agent-"));
  dirs.push(home);
  const states: AgentState[] = [];
  process.env.FAKE_AGENT = mode;
  const a = new ComputerAgent({
    command: ["bun", join(import.meta.dir, "fixtures", "fake-agent.ts")],
    home,
    firstRetryMs: 50,
    onChange: (s) => states.push(s),
    onRemoved,
  });
  return { a, home, states };
}

async function waitFor<T>(fn: () => T | null | undefined | false, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(20);
  }
}

describe("the computer agent in the desktop app", () => {
  test("pairs once with a code from the server, then runs and reports its name", async () => {
    const { a, home, states } = agent();
    let asked = 0;
    await a.enable(
      "https://bots.example.com",
      async () => {
        asked++;
        return "good-code";
      },
      "studio-mac",
    );
    await waitFor(() => a.state.status === "connected");
    expect(a.state).toEqual({ status: "connected", detail: "studio-mac" });
    expect(states.map((s) => s.status)).toEqual(["pairing", "starting", "connected"]);
    await a.stop();
    expect(a.state.status).toBe("off");

    // Paired already: turning it on again runs it without a new code.
    await a.enable("https://bots.example.com", async () => "never", "studio-mac");
    await waitFor(() => a.state.status === "connected");
    expect(asked).toBe(1);
    await a.stop();
    expect(readFileSync(join(home, "runs"), "utf8")).toBe("2");
  });

  test("a refused code or no sign-in is an error", async () => {
    const { a } = agent();
    await a.enable("https://x.example", async () => "bad-code", "m");
    expect(a.state).toEqual({ status: "error", detail: "The server refused to join: That pairing code is not valid." });
    await a.enable(
      "https://x.example",
      async () => {
        throw new Error("Sign in to OpenBot first.");
      },
      "m",
    );
    expect(a.state).toEqual({ status: "error", detail: "Sign in to OpenBot first." });
  });

  test("a crash restarts the agent", async () => {
    const { a, home, states } = agent("crash");
    await a.enable("https://x.example", async () => "good-code", "m");
    const runs = () => (existsSync(join(home, "runs")) ? readFileSync(join(home, "runs"), "utf8") : "0");
    await waitFor(() => runs() === "2" && a.state.status === "connected");
    expect(states.some((s) => s.status === "reconnecting")).toBe(true);
    await a.stop();
  });

  test("a sign-in and the app's start at once pair only once", async () => {
    const { a } = agent();
    let asked = 0;
    const code = async () => {
      asked++;
      await Bun.sleep(50);
      return "good-code";
    };
    await Promise.all([a.enable("https://x.example", code, "m"), a.enable("https://x.example", code, "m")]);
    await waitFor(() => a.state.status === "connected");
    expect(asked).toBe(1);
    await a.stop();
  });

  test("removed in the web app: the pairing is forgotten and it stays off", async () => {
    let removed = 0;
    const { a, home } = agent("removed", () => removed++);
    await a.enable("https://x.example", async () => "good-code", "m");
    await waitFor(() => removed === 1);
    expect(a.state).toEqual({ status: "off", detail: "This computer was removed in OpenBot." });
    expect(existsSync(join(home, "computer.json"))).toBe(false);
    await Bun.sleep(200);
    expect(a.state.status).toBe("off");
  });

  test("where the agent program is", () => {
    expect(agentCommand({}, "/Applications/OpenBot.app/Contents/Resources", "/x", true)[0]).toMatch(
      /^\/Applications\/OpenBot\.app\/Contents\/Resources\/openbot-computer(\.exe)?$/,
    );
    expect(agentCommand({}, "/r", "/repo/apps/desktop", false)).toEqual(["bun", "/repo/src/computer/main.ts"]);
    expect(agentCommand({ OPENBOT_COMPUTER_COMMAND: '["node","agent.js"]' }, "/r", "/a", true)).toEqual(["node", "agent.js"]);
  });
});
