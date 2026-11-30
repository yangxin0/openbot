// ACP client: runs coding agents (Claude, Codex, ...) that speak the Agent
// Client Protocol over stdio, one process and one session per bot and agent.
// Their permission requests become OpenBot approvals; their file reads and
// writes stay inside the bot's working folder.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import * as acp from "@agentclientprotocol/sdk";
import type { Subprocess } from "bun";
import type { ApprovalGroup } from "../shared/protocol.ts";
import { VERSION } from "../shared/version.ts";
import { acpCommand, type DetectEnv, realEnv } from "./capabilities.ts";
import type { ComputerConfig } from "./config.ts";

export const ACP_IDLE_MS = 30 * 60 * 1000;

export interface AcpHooks {
  /** Live progress for the tool card. */
  onOutput(text: string): void;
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
  stderr: string[];
  agentInfo: { name: string; version?: string | null } | null;
}

interface ToolCallInfo {
  title: string;
  kind: string;
  status: string;
}

export class AcpManager {
  private running = new Map<string, Running>();
  private sweeper: ReturnType<typeof setInterval>;

  constructor(
    private config: Pick<ComputerConfig, "acp"> | null,
    private log: (line: string) => void = () => {},
    private env: DetectEnv = realEnv(),
    private idleMs = ACP_IDLE_MS,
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
        r = await this.startOnce(key, opts.agentId, opts.workspace);
      } catch (err) {
        return { isError: true, text: err instanceof Error ? err.message : String(err) };
      }
    }

    r.busy = true;
    r.hooks = opts.hooks;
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
          return { isError: stop === "refusal", text: summarize(reply, calls, stop) };
        }
        const u = msg.update;
        switch (u.sessionUpdate) {
          case "agent_message_chunk":
            if (u.content.type === "text") {
              reply += u.content.text;
              opts.hooks.onOutput(u.content.text);
            }
            break;
          case "tool_call":
            calls.set(u.toolCallId, { title: u.title, kind: u.kind ?? "other", status: u.status ?? "pending" });
            opts.hooks.onOutput(`\n▸ ${u.title}\n`);
            break;
          case "tool_call_update": {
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
      const message = err instanceof Error ? err.message : String(err);
      // A crashed agent shows up as a closed connection or an exited process.
      const crashed = r.proc.exitCode !== null || r.proc.killed || /connection closed/i.test(message);
      const text = crashed ? `The ${opts.agentId} agent stopped unexpectedly.${tail(r.stderr)}` : message;
      this.close(key);
      return { isError: true, text };
    } finally {
      opts.hooks.signal.removeEventListener("abort", onAbort);
      const still = this.running.get(key);
      if (still) {
        still.busy = false;
        still.hooks = null;
        still.lastUsed = Date.now();
      }
    }
  }

  /**
   * Starts an agent, does the ACP handshake and opens a session, then stops it.
   * Sends no prompt, so it costs no model tokens. For `doctor --check-agents`.
   */
  async check(agentId: string, workspace: string): Promise<{ ok: boolean; text: string }> {
    const key = `check:${agentId}:${Date.now()}`;
    try {
      const r = await this.startOnce(key, agentId, workspace);
      const info = r.agentInfo ? `${r.agentInfo.name}${r.agentInfo.version ? ` ${r.agentInfo.version}` : ""}` : "an ACP agent";
      this.close(key);
      return { ok: true, text: `started ${info} and opened a session` };
    } catch (err) {
      this.close(key);
      return { ok: false, text: err instanceof Error ? err.message : String(err) };
    }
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

  /**
   * Starts an agent, trying a second time after EBADF on its stdin: on Linux,
   * Bun 1.3.11 can close a file descriptor of an earlier subprocess twice, and
   * the new pipe may have reused that number (seen in CI after browser tests).
   */
  private async startOnce(key: string, agentId: string, workspace: string): Promise<Running> {
    try {
      return await this.start(key, agentId, workspace);
    } catch (err) {
      if (!(err instanceof Error && err.message.includes("EBADF"))) throw err;
      this.log(`Starting the ${agentId} coding agent failed (${err.message}); trying again.`);
      return this.start(key, agentId, workspace);
    }
  }

  protected async start(key: string, agentId: string, workspace: string): Promise<Running> {
    const cmd = acpCommand(agentId, this.config, this.env);
    if (!cmd) throw new Error(`This computer cannot start the "${agentId}" coding agent.`);
    await mkdir(workspace, { recursive: true });
    this.log(`Starting the ${agentId} coding agent: ${cmd.join(" ")}`);
    const proc = Bun.spawn(cmd, { cwd: workspace, stdin: "pipe", stdout: "pipe", stderr: "pipe", env: process.env });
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
    const holder: { r?: Running } = {};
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
        await writeFile(path, params.content);
        return {};
      });
    const conn = app.connect(acp.ndJsonStream(input, proc.stdout as ReadableStream<Uint8Array>));

    try {
      const init = await withExit(
        conn.agent.request("initialize", {
          protocolVersion: acp.PROTOCOL_VERSION,
          clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: false },
          clientInfo: { name: "OpenBot", version: VERSION },
        }),
        proc,
      );
      let session: acp.ActiveSession;
      try {
        session = await withExit(conn.agent.buildSession(workspace).start(), proc);
      } catch (err) {
        if (init.authMethods?.length) {
          throw new Error(
            `The ${agentId} agent needs you to log in on this computer first (${init.authMethods.map((m) => m.name).join(", ")}). ` +
              (agentId === "claude"
                ? "Run `claude` once to log in, or set ANTHROPIC_API_KEY."
                : agentId === "codex"
                  ? "Run `codex login`, or set OPENAI_API_KEY."
                  : ""),
          );
        }
        throw err;
      }
      const r: Running = {
        key,
        proc,
        conn,
        session,
        workspace,
        lastUsed: Date.now(),
        busy: false,
        hooks: null,
        stderr,
        agentInfo: init.agentInfo ? { name: init.agentInfo.name, version: init.agentInfo.version } : null,
      };
      holder.r = r;
      this.running.set(key, r);
      return r;
    } catch (err) {
      conn.close();
      proc.kill();
      const message = err instanceof Error ? err.message : String(err);
      throw new Error(`Could not start the ${agentId} coding agent: ${message}${tail(stderr)}`);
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
