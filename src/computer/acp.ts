// ACP client: runs coding agents (Claude, Codex, ...) that speak the Agent
// Client Protocol over stdio, one process and one session per bot and agent.
// Their permission requests become OpenBot approvals; their file reads and
// writes stay inside the bot's working folder.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import * as acp from "@agentclientprotocol/sdk";
import type { Subprocess } from "bun";
import type { AgentStatus, AgentStep, ApprovalGroup } from "../shared/protocol.ts";
import { VERSION } from "../shared/version.ts";
import { Steps } from "./agent-steps.ts";
import { acpCommand, type DetectEnv, realEnv } from "./capabilities.ts";
import type { ComputerConfig } from "./config.ts";

export const ACP_IDLE_MS = 30 * 60 * 1000;

export interface AcpHooks {
  /** Live progress for the tool card. */
  onOutput(text: string): void;
  /** What it did so far, each action with the files it changed, and what it said. */
  onSteps?(steps: AgentStep[], reply: string): void;
  /** Ask the user through the server. */
  requestApproval(req: {
    group: ApprovalGroup;
    title: string;
    detail?: string;
  }): Promise<{ allow: boolean; scope: "once" | "run" | "always" }>;
  signal: AbortSignal;
}

export interface AcpResult {
  isError: boolean;
  text: string;
}

interface Running {
  key: string;
  proc: Subprocess;
  conn: acp.ClientConnection;
  session: acp.ActiveSession;
  workspace: string;
  lastUsed: number;
  busy: boolean;
  /** Hooks of the prompt in progress, used by the permission and file handlers. */
  hooks: AcpHooks | null;
  steps: Steps | null;
  stderr: string[];
}

/** An agent's program after the handshake. */
interface Opened {
  proc: Subprocess<"pipe", "pipe", "pipe">;
  conn: acp.ClientConnection;
  init: acp.InitializeResponse;
  stderr: string[];
}

/** One way to sign in: with `args`, the agent's program runs the sign-in itself in a terminal. */
export interface SignInMethod {
  id: string;
  name: string;
  args: string[] | null;
}

/** The agent is not signed in on this computer. */
class SignIn extends Error {}

const words = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** ACP's "authentication required", or an agent saying so in its own words. */
function needsSignIn(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return (
    code === -32000 ||
    /auth(entication|orization)? (is )?required|not (logged|signed) in|please (log|sign) in|run \/login/i.test(words(err))
  );
}

const signInText = (agentId: string) =>
  `The ${agentId} agent is not signed in on this computer. Ask your user to sign in: in the app, Settings, Computers; ` +
  `or on that computer: openbot-computer agents sign-in ${agentId}`;

interface ToolCallInfo {
  title: string;
  kind: string;
  status: string;
}

export class AcpManager {
  private running = new Map<string, Running>();
  private sweeper: ReturnType<typeof setInterval>;
  /** Told how an agent turned out to stand when it was used. */
  onOutcome: ((agentId: string, status: AgentStatus, detail?: string) => void) | null = null;

  constructor(
    private config: Pick<ComputerConfig, "acp"> | null,
    private log: (line: string) => void = () => {},
    private env: DetectEnv = realEnv(),
    private idleMs = ACP_IDLE_MS,
    /** Where `agents install` puts agents. */
    private folder: string | null = null,
  ) {
    this.sweeper = setInterval(() => this.closeIdle(), 60_000);
    this.sweeper.unref?.();
  }

  /** Sends one prompt to the bot's session with the agent and waits for the turn to end. */
  async prompt(opts: {
    botId: string;
    agentId: string;
    workspace: string;
    prompt: string;
    newSession?: boolean;
    hooks: AcpHooks;
  }): Promise<AcpResult> {
    const key = `${opts.botId}:${opts.agentId}`;
    if (opts.newSession) this.close(key);
    let r = this.running.get(key);
    if (r && (r.workspace !== opts.workspace || r.proc.exitCode !== null)) {
      this.close(key);
      r = undefined;
    }
    if (r?.busy) return { isError: true, text: `${opts.agentId} is already working on a task for this bot. Wait for it to finish.` };
    if (!r) {
      try {
        r = await this.start(key, opts.agentId, opts.workspace);
      } catch (err) {
        this.onOutcome?.(opts.agentId, err instanceof SignIn ? "sign-in" : "failed", words(err));
        return { isError: true, text: words(err) };
      }
    }

    r.busy = true;
    r.hooks = opts.hooks;
    const steps = new Steps(opts.workspace, (all, said) => opts.hooks.onSteps?.(all, said));
    r.steps = steps;
    r.lastUsed = Date.now();
    const calls = new Map<string, ToolCallInfo>();
    let reply = "";
    const onAbort = () => void r.conn.agent.notify("session/cancel", { sessionId: r.session.sessionId }).catch(() => {});
    opts.hooks.signal.addEventListener("abort", onAbort, { once: true });
    try {
      const done = r.session.prompt(opts.prompt);
      done.catch(() => {}); // the stop message below carries the outcome
      for (;;) {
        const msg = await Promise.race([r.session.nextUpdate(), exited(r.proc)]);
        if (msg === "exited") throw new Error(`The ${opts.agentId} agent stopped unexpectedly.${tail(r.stderr)}`);
        if (msg.kind === "stop") {
          const stop = msg.stopReason;
          this.onOutcome?.(opts.agentId, "ready");
          return { isError: stop === "refusal", text: summarize(reply, calls, stop) };
        }
        const u = msg.update;
        switch (u.sessionUpdate) {
          case "agent_message_chunk":
            if (u.content.type === "text") {
              reply += u.content.text;
              steps.say(u.content.text);
              opts.hooks.onOutput(u.content.text);
            }
            break;
          case "tool_call":
            steps.call(u);
            calls.set(u.toolCallId, { title: u.title, kind: u.kind ?? "other", status: u.status ?? "pending" });
            opts.hooks.onOutput(`\n▸ ${u.title}\n`);
            break;
          case "tool_call_update": {
            steps.call(u);
            const c = calls.get(u.toolCallId);
            if (c) {
              if (u.title) c.title = u.title;
              if (u.status) c.status = u.status;
              if (u.status === "failed") opts.hooks.onOutput(`  (failed: ${c.title})\n`);
            }
            break;
          }
          case "plan":
            opts.hooks.onOutput(
              `\nPlan:\n${u.entries.map((e) => `  [${e.status === "completed" ? "x" : " "}] ${e.content}`).join("\n")}\n`,
            );
            break;
          default:
            break;
        }
      }
    } catch (err) {
      const message = words(err);
      if (needsSignIn(err)) {
        this.onOutcome?.(opts.agentId, "sign-in");
        this.close(key);
        return { isError: true, text: signInText(opts.agentId) };
      }
      // A crashed agent shows up as a closed connection or an exited process.
      const crashed = r.proc.exitCode !== null || r.proc.killed || /connection closed/i.test(message);
      const text = crashed ? `The ${opts.agentId} agent stopped unexpectedly.${tail(r.stderr)}` : message;
      this.close(key);
      return { isError: true, text };
    } finally {
      opts.hooks.signal.removeEventListener("abort", onAbort);
      steps.end();
      const still = this.running.get(key);
      if (still) {
        still.busy = false;
        still.hooks = null;
        still.steps = null;
        still.lastUsed = Date.now();
      }
    }
  }

  /**
   * Starts an agent, asks it whether it is signed in, and stops it. Sends no prompt, so it costs
   * no model tokens.
   */
  async probe(agentId: string, waitMs = 60_000): Promise<{ status: AgentStatus; detail?: string; text: string }> {
    const cmd = acpCommand(agentId, this.config, this.env, this.folder);
    if (!cmd) return { status: "missing", text: "not on this computer" };
    const cwd = join(this.folder ?? tmpdir(), "openbot-check");
    let opened: Opened | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`it did not answer within ${Math.round(waitMs / 1000)} seconds`)), waitMs);
    });
    late.catch(() => {});
    try {
      const work = (async () => {
        opened = await this.open(agentId, cmd, cwd);
        const name = opened.init.agentInfo ? `${opened.init.agentInfo.name} ${opened.init.agentInfo.version ?? ""}`.trim() : "an ACP agent";
        const state = await this.signedIn(opened);
        if (state !== "unknown") return { state, name };
        // It cannot say: opening a session is refused when it is not signed in.
        try {
          await withExit(opened.conn.agent.buildSession(cwd).start(), opened.proc);
          return { state: "authenticated", name };
        } catch (err) {
          if (needsSignIn(err)) return { state: "unauthenticated", name };
          throw err;
        }
      })();
      work.catch(() => {});
      const { state, name } = await Promise.race([work, late]);
      return state === "authenticated"
        ? { status: "ready", text: `${name}, signed in` }
        : { status: "sign-in", text: `${name}, not signed in` };
    } catch (err) {
      const stderr = (opened as Opened | null)?.stderr ?? [];
      const detail = `${words(err)}${tail(stderr)}`.slice(0, 600);
      return { status: "failed", detail, text: detail };
    } finally {
      clearTimeout(timer);
      (opened as Opened | null)?.conn.close();
      (opened as Opened | null)?.proc.kill();
    }
  }

  /** What an agent says about its own sign-in (`auth/status`), when it can say. */
  private async signedIn(o: Opened): Promise<string> {
    const caps = o.init.agentCapabilities as { auth?: { status?: unknown } } | undefined;
    if (!caps?.auth?.status) return "unknown";
    const ask = o.conn.agent.request as (method: string, params: unknown) => Promise<unknown>;
    // The answer is "unknown" while it is still looking.
    for (let i = 0; i < 20; i++) {
      const r = (await withExit(ask.call(o.conn.agent, "auth/status", {}), o.proc)) as { state?: unknown } | null;
      if (r?.state === "authenticated" || r?.state === "unauthenticated") return r.state;
      await Bun.sleep(500);
    }
    return "unknown";
  }

  /** How an agent's sign-in can be started here: its own methods, for `agents sign-in`. */
  async signInMethods(
    agentId: string,
  ): Promise<{ command: string[]; methods: SignInMethod[]; authenticate(id: string): Promise<void>; close(): void }> {
    const cmd = acpCommand(agentId, this.config, this.env, this.folder);
    if (!cmd) throw new Error(`This computer does not have the "${agentId}" agent.`);
    const o = await this.open(agentId, cmd, this.folder ?? this.env.home);
    const raw = (o.init.authMethods ?? []) as {
      id: string;
      name: string;
      type?: string;
      args?: string[];
      _meta?: Record<string, unknown>;
    }[];
    const methods = raw
      // A key is put into the environment, not signed in with.
      .filter((m) => m.type !== "env_var" && !m._meta?.["api-key"])
      .map((m) => ({ id: m.id, name: m.name, args: m.type === "terminal" ? (m.args ?? []) : null }));
    return {
      command: cmd,
      methods,
      authenticate: async (id) => void (await withExit(o.conn.agent.request("authenticate", { methodId: id }), o.proc)),
      close: () => {
        o.conn.close();
        o.proc.kill();
      },
    };
  }

  closeAll() {
    clearInterval(this.sweeper);
    for (const key of [...this.running.keys()]) this.close(key);
  }

  private closeIdle() {
    const limit = Date.now() - this.idleMs;
    for (const r of this.running.values()) if (!r.busy && r.lastUsed < limit) this.close(r.key);
  }

  private close(key: string) {
    const r = this.running.get(key);
    if (!r) return;
    this.running.delete(key);
    r.conn.close();
    r.proc.kill();
  }

  /** Starts an agent's program and does the ACP handshake; no session yet. */
  private async open(agentId: string, cmd: string[], workspace: string, holder: { r?: Running } = {}): Promise<Opened> {
    await mkdir(workspace, { recursive: true });
    this.log(`Starting the ${agentId} coding agent: ${cmd.join(" ")}`);
    const proc = Bun.spawn([this.env.which(cmd[0]) ?? cmd[0], ...cmd.slice(1)], {
      cwd: workspace,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: process.env,
    });
    const stderr: string[] = [];
    void (async () => {
      for await (const chunk of proc.stderr as ReadableStream<Uint8Array>) {
        stderr.push(new TextDecoder().decode(chunk));
        if (stderr.length > 50) stderr.shift();
      }
    })().catch(() => {});

    const input = new WritableStream<Uint8Array>({
      write(chunk) {
        proc.stdin.write(chunk);
        proc.stdin.flush();
      },
      close() {
        proc.stdin.end();
      },
    });
    const app = acp
      .client({ name: "OpenBot" })
      .onRequest("session/request_permission", async ({ params }) => this.permission(holder.r, params))
      .onRequest("fs/read_text_file", async ({ params }) => {
        const path = inside(workspace, params.path);
        const text = await readFile(path, "utf8");
        if (params.line == null && params.limit == null) return { content: text };
        const lines = text.split("\n");
        const start = Math.max(0, (params.line ?? 1) - 1);
        return { content: lines.slice(start, params.limit == null ? undefined : start + params.limit).join("\n") };
      })
      .onRequest("fs/write_text_file", async ({ params }) => {
        const path = inside(workspace, params.path);
        await mkdir(dirname(path), { recursive: true });
        const before = holder.r?.steps ? await readFile(path, "utf8").catch(() => null) : null;
        await writeFile(path, params.content);
        holder.r?.steps?.wrote(path, before, params.content);
        return {};
      });
    const conn = app.connect(acp.ndJsonStream(input, proc.stdout as ReadableStream<Uint8Array>));
    try {
      const init = await withExit(
        conn.agent.request("initialize", {
          protocolVersion: acp.PROTOCOL_VERSION,
          // It may offer sign-ins that run in a terminal: `agents sign-in` gives them one.
          clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: false, auth: { terminal: true } } as never,
          clientInfo: { name: "OpenBot", version: VERSION },
        }),
        proc,
      );
      return { proc, conn, init, stderr };
    } catch (err) {
      conn.close();
      proc.kill();
      throw new Error(`${words(err)}${tail(stderr)}`);
    }
  }

  private async start(key: string, agentId: string, workspace: string): Promise<Running> {
    const cmd = acpCommand(agentId, this.config, this.env, this.folder);
    if (!cmd) throw new Error(`This computer cannot start the "${agentId}" coding agent.`);
    const holder: { r?: Running } = {};
    let o: Opened;
    try {
      o = await this.open(agentId, cmd, workspace, holder);
    } catch (err) {
      throw new Error(`Could not start the ${agentId} coding agent: ${words(err)}`);
    }
    try {
      const session = await withExit(o.conn.agent.buildSession(workspace).start(), o.proc);
      const r: Running = {
        key,
        proc: o.proc,
        conn: o.conn,
        session,
        workspace,
        lastUsed: Date.now(),
        busy: false,
        hooks: null,
        steps: null,
        stderr: o.stderr,
      };
      holder.r = r;
      this.running.set(key, r);
      return r;
    } catch (err) {
      o.conn.close();
      o.proc.kill();
      if (needsSignIn(err)) throw new SignIn(signInText(agentId));
      throw new Error(`Could not start the ${agentId} coding agent: ${words(err)}${tail(o.stderr)}`);
    }
  }

  /** An ACP permission request: ask the user (through the server) and pick the matching option. */
  private async permission(r: Running | undefined, params: acp.RequestPermissionRequest): Promise<acp.RequestPermissionResponse> {
    const pick = (kinds: acp.PermissionOptionKind[]) => params.options.find((o) => kinds.includes(o.kind));
    if (!r?.hooks) {
      const reject = pick(["reject_once", "reject_always"]);
      return { outcome: reject ? { outcome: "selected", optionId: reject.optionId } : { outcome: "cancelled" } };
    }
    const tc = params.toolCall;
    const group = groupOf(tc.kind ?? "other");
    const title = tc.title ?? "An action";
    const detail = tc.rawInput === undefined ? undefined : JSON.stringify(tc.rawInput, null, 1).slice(0, 2000);
    const answer = await r.hooks.requestApproval({ group, title, detail });
    if (!answer.allow) {
      const reject = pick(["reject_once", "reject_always"]);
      return { outcome: reject ? { outcome: "selected", optionId: reject.optionId } : { outcome: "cancelled" } };
    }
    const allow = (answer.scope === "always" ? pick(["allow_always"]) : undefined) ?? pick(["allow_once", "allow_always"]);
    return { outcome: allow ? { outcome: "selected", optionId: allow.optionId } : { outcome: "cancelled" } };
  }
}

/** Which OpenBot permission an ACP tool kind needs. */
export function groupOf(kind: string): ApprovalGroup {
  if (kind === "edit" || kind === "delete" || kind === "move") return "write";
  if (kind === "read" || kind === "search" || kind === "think" || kind === "fetch") return "read";
  return "shell"; // execute, switch_mode, other
}

/** Resolves an agent's path and refuses anything outside the working folder. */
export function inside(root: string, path: string): string {
  const full = resolve(root, path);
  const rel = relative(root, full);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error(`${path} is outside the working folder.`);
  return full;
}

function summarize(reply: string, calls: Map<string, ToolCallInfo>, stop: string): string {
  const parts = [reply.trim() || "(The agent sent no message.)"];
  const done = [...calls.values()].filter((c) => c.kind !== "think");
  if (done.length) {
    const lines = done.slice(-40).map((c) => `- ${c.title} (${c.status})`);
    parts.push(`Actions:\n${lines.join("\n")}${done.length > 40 ? `\n(and ${done.length - 40} earlier)` : ""}`);
  }
  if (stop !== "end_turn") parts.push(`[The agent stopped: ${stop}]`);
  return parts.join("\n\n");
}

function tail(lines: string[]): string {
  const text = lines.join("").trim();
  return text ? `\nAgent output:\n${text.slice(-1500)}` : "";
}

async function exited(proc: Subprocess): Promise<"exited"> {
  await proc.exited;
  return "exited";
}

async function withExit<T>(p: Promise<T>, proc: Subprocess): Promise<T> {
  const r = await Promise.race([p, exited(proc)]);
  if (r === "exited") throw new Error("the agent exited");
  return r as T;
}
