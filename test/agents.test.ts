// A computer's coding agents: what each really says about itself, and the commands that change
// which there are.

import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AcpManager } from "../src/computer/acp.ts";
import { addAgent, splitCommand } from "../src/computer/agent-commands.ts";
import { Agents } from "../src/computer/agents.ts";
import { realEnv } from "../src/computer/capabilities.ts";
import type { ComputerConfig } from "../src/computer/config.ts";
import { addLoginPath, loginPath } from "../src/computer/login-path.ts";

const dir = mkdtempSync(join(tmpdir(), "openbot-agents-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const fake = (mode: string) => ({ command: [process.execPath, join(import.meta.dir, "fixtures/fake-acp-agent.ts"), mode] });
// None of the real agents: a test must not start them.
const none = { claude: { disabled: true }, codex: { disabled: true }, gemini: { disabled: true }, opencode: { disabled: true } };

function setUp(acp: Record<string, { command: string[] }>) {
  const config: Pick<ComputerConfig, "acp"> = { acp: { ...none, ...acp } };
  const manager = new AcpManager(config);
  const seen: string[] = [];
  const agents: Agents = new Agents(config, manager, null, () =>
    seen.push(
      agents
        .list()
        .map((a) => a.status)
        .join(),
    ),
  );
  return { config, manager, agents, seen };
}

describe("how an agent stands", () => {
  test("it is started and asked: signed in, not signed in, or why it does not start", async () => {
    const { agents, seen } = setUp({ a: fake("signed-in"), b: fake("signed-out"), c: fake("refuses"), d: fake(""), e: fake("broken") });
    expect(agents.list().map((a) => a.status)).toEqual(["unchecked", "unchecked", "unchecked", "unchecked", "unchecked"]);
    await agents.check();
    const list = agents.list();
    expect(list.map((a) => a.status)).toEqual(["ready", "sign-in", "sign-in", "ready", "failed"]);
    expect(list[4].detail).toContain("cannot find the fake model");
    expect(seen[0]).toBe("checking,checking,checking,checking,checking");
  }, 20_000);

  test("naming one checks only that one, and one that was just ready is not asked again", async () => {
    const { agents, manager } = setUp({ a: fake("signed-in"), b: fake("signed-in") });
    const probed: string[] = [];
    const probe = manager.probe.bind(manager);
    manager.probe = (id, ms) => {
      probed.push(id);
      return probe(id, ms);
    };
    await agents.check("b");
    await agents.check();
    expect(probed).toEqual(["b", "a"]);
    await Promise.all([agents.check("a"), agents.check("a")]);
    expect(probed).toEqual(["b", "a", "a"]);
  }, 20_000);

  test("a task says as much as a check: it worked, or it needs a sign-in", async () => {
    const { agents, manager } = setUp({ a: fake(""), b: fake("refuses") });
    const hooks = {
      onOutput: () => {},
      requestApproval: async () => ({ allow: true, scope: "once" as const }),
      signal: new AbortController().signal,
    };
    const run = (agentId: string) => manager.prompt({ botId: "b1", agentId, workspace: join(dir, agentId), prompt: "hi", hooks });
    expect((await run("a")).isError).toBe(false);
    const refused = await run("b");
    expect(refused).toMatchObject({ isError: true });
    expect(refused.text).toContain("not signed in on this computer");
    expect(refused.text).toContain("openbot-computer agents sign-in b");
    expect(agents.list().map((a) => a.status)).toEqual(["ready", "sign-in"]);
    manager.closeAll();
  }, 20_000);

  test("its sign-ins that a person can use: in the browser, or with its own program in a terminal", async () => {
    const { manager } = setUp({ a: fake("signed-out") });
    const s = await manager.signInMethods("a");
    s.close();
    expect(s.methods).toEqual([
      { id: "web", name: "Web sign-in", args: null },
      { id: "term", name: "Terminal", args: ["--login"] },
    ]);
  });
});

describe("adding an agent", () => {
  const config = () => ({ server: "http://x", computerId: "c", name: "n", token: "t" }) as ComputerConfig;

  test("it gets an id from its name, and its command is words, not a shell line", () => {
    const c = config();
    expect(addAgent(c, " My Goose ", "bun x 'a b' \"c d\"")).toBe("my-goose");
    expect(c.acp).toEqual({ "my-goose": { name: "My Goose", command: ["bun", "x", "a b", "c d"] } });
    expect(splitCommand("  ")).toEqual([]);
  });

  test("one OpenBot knows, a missing program and an empty name are refused", () => {
    expect(() => addAgent(config(), "Claude", "bun x")).toThrow("agents install claude");
    expect(() => addAgent(config(), "Goose", "no-such-program-here acp")).toThrow('no program "no-such-program-here"');
    expect(() => addAgent(config(), "!!", "bun x")).toThrow("name");
    expect(() => addAgent(config(), "Goose", "")).toThrow("command");
  });
});

describe.skipIf(process.platform === "win32")("the PATH of a terminal", () => {
  test("what a login shell finds is found without one", async () => {
    const shell = join(dir, "shell.sh");
    // A shell that sets PATH in its start-up file, as nvm and Homebrew do, and says other things too.
    writeFileSync(shell, '#!/bin/sh\necho "Welcome back"\nPATH=/opt/tools/bin:/usr/bin\nexport PATH\nshift\neval "$1"\n', { mode: 0o755 });
    const env: Record<string, string | undefined> = { ...process.env, SHELL: shell, PATH: "/usr/bin:/mine" };
    expect(await loginPath(env)).toBe("/opt/tools/bin:/usr/bin");
    await addLoginPath(env);
    expect(env.PATH).toBe("/opt/tools/bin:/usr/bin:/mine");
  });

  test("a shell that hangs is not waited for", async () => {
    const shell = join(dir, "stuck.sh");
    writeFileSync(shell, "#!/bin/sh\nsleep 30\n", { mode: 0o755 });
    const started = Date.now();
    expect(await loginPath({ ...process.env, SHELL: shell }, 300)).toBeNull();
    expect(Date.now() - started).toBeLessThan(3000);
  });

  test("a program on the new PATH is found", () => {
    const before = process.env.PATH;
    writeFileSync(join(dir, "openbot-test-tool"), "#!/bin/sh\n", { mode: 0o755 });
    process.env.PATH = `${dir}:${before}`;
    expect(realEnv().which("openbot-test-tool")).toBe(join(dir, "openbot-test-tool"));
    process.env.PATH = before;
  });
});
