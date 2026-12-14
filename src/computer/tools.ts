// Tool executors. They run as the user who started the computer agent.

import { type ChildProcess, spawn } from "node:child_process";
import { constants, existsSync, type Stats } from "node:fs";
import { mkdir, open, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { DesktopNote } from "../shared/desktop.ts";
import { sizeLabel } from "../shared/message-files.ts";
import {
  type AgentStep,
  type ApprovalGroup,
  type ComputerToolName,
  PICTURE_UPLOAD_MAX_BYTES,
  SENT_FILE_MAX_BYTES,
  SENT_FILES_MAX,
  type ToolCallContext,
  type ToolResultContent,
} from "../shared/protocol.ts";
import type { AcpManager } from "./acp.ts";
import type { BrowserManager } from "./browser.ts";
import type { CuaDriver } from "./cua.ts";
import { fromBgrx, scale, toPng } from "./picture.ts";
import { X11 } from "./x11.ts";

export interface ToolRun {
  tool: ComputerToolName;
  input: Record<string, any>;
  context: ToolCallContext;
  timeoutSeconds: number;
  /** A browser action allowed for this site only. */
  site?: string;
  signal: AbortSignal;
  onOutput: (chunk: string) => void;
  /** What a coding agent did so far. */
  onSteps?: (steps: AgentStep[], reply: string) => void;
  /** Ask the user, through the server, to allow something a tool wants to do. */
  requestApproval?: (req: {
    group: ApprovalGroup;
    title: string;
    detail?: string;
    site?: string;
  }) => Promise<{ allow: boolean; scope: "once" | "run" | "always" }>;
  acp?: AcpManager;
  browser?: BrowserManager;
  /** Apps on this desktop (Cua Driver); none while it is not running here. */
  cua?: CuaDriver | null;
  /** Sends a file of this call to the server by its own upload (send_files); the id the server gave it. */
  upload?: (file: { name: string; bytes: Uint8Array }, signal: AbortSignal) => Promise<string>;
}

export interface ToolOutcome {
  isError: boolean;
  content: ToolResultContent[];
  meta?: { url?: string; title?: string; desktop?: DesktopNote; files?: { id: string; name: string }[] };
}

const MAX_OUTPUT_CHARS = 30_000;
/** A picture goes to the server by one upload (PLAN 158). */
const MAX_IMAGE_BYTES = PICTURE_UPLOAD_MAX_BYTES;
const IMAGE_TYPES: Record<string, "image/png" | "image/jpeg" | "image/gif" | "image/webp"> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

export async function runTool(run: ToolRun): Promise<ToolOutcome> {
  try {
    const workspace = expandHome(run.context.workspace);
    await mkdir(workspace, { recursive: true });
    switch (run.tool) {
      case "shell":
        return await shell(run, workspace);
      case "read_file":
        return await readFileTool(resolvePath(workspace, run.input.path), run.input.offset, run.input.limit);
      case "write_file":
        return await writeFileTool(resolvePath(workspace, run.input.path), String(run.input.content ?? ""));
      case "edit_file":
        return await editFileTool(resolvePath(workspace, run.input.path), run.input);
      case "list_files":
        return await listFiles(resolvePath(workspace, run.input.path ?? "."), run.input.depth ?? 2);
      case "send_files":
        return await sendFiles(run, workspace);
      case "screenshot":
        return await screenshot(run.signal);
      case "browser": {
        if (!run.browser) return fail("This computer has no browser.");
        return await run.browser.exec(
          run.context.botId,
          String(run.input.member),
          (run.input.input as Record<string, any>) ?? {},
          run.signal,
          workspace,
          run.site,
        );
      }
      case "restart_browser":
        if (!run.browser) return fail("This computer has no browser.");
        return await run.browser.exec(run.context.botId, "restart", {}, run.signal, workspace);
      case "desktop": {
        if (!run.cua) return fail("Apps on this computer's desktop cannot be used: Cua Driver is not running here.");
        return await run.cua.call(run.context.botId, String(run.input.tool), run.input.args ?? {}, run.signal, run.timeoutSeconds * 1000);
      }
      case "code_agent": {
        if (!run.acp) return fail("Coding agents are not available on this computer.");
        const r = await run.acp.prompt({
          botId: run.context.botId,
          agentId: String(run.input.agent),
          workspace,
          prompt: String(run.input.prompt),
          newSession: Boolean(run.input.new_session),
          hooks: {
            onOutput: run.onOutput,
            onSteps: run.onSteps,
            requestApproval: run.requestApproval ?? (async () => ({ allow: false, scope: "once" as const })),
            signal: run.signal,
          },
        });
        return r.isError ? fail(r.text) : ok(r.text);
      }
      default:
        return fail(`This computer does not know the tool "${run.tool}". Update the OpenBot computer agent.`);
    }
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err));
  }
}

export function expandHome(p: string): string {
  if (p === "~") return homedir();
  if (p.startsWith("~/") || p.startsWith("~\\")) return join(homedir(), p.slice(2));
  return p;
}

export function resolvePath(workspace: string, p: string): string {
  const expanded = expandHome(String(p));
  return isAbsolute(expanded) ? expanded : resolve(workspace, expanded);
}

const ok = (text: string): ToolOutcome => ({ isError: false, content: [{ type: "text", text }] });
const fail = (text: string): ToolOutcome => ({ isError: true, content: [{ type: "text", text }] });

// ---------- send_files ----------

/**
 * Files from the bot's working folder, sent to its user with its answer (the canvas's "A bot sends you a
 * picture or a file"): each is checked before any goes (in the folder, also through links; a file; at most
 * 20 MB), then each by its own upload. The result names those that went.
 */
async function sendFiles(run: ToolRun, workspace: string): Promise<ToolOutcome> {
  if (!run.upload) return fail("Files cannot be sent from here.");
  const asked: unknown[] = Array.isArray(run.input.paths) ? run.input.paths : [];
  if (asked.length === 0) return fail("Name the files to send (paths).");
  if (asked.length > SENT_FILES_MAX) return fail(`At most ${SENT_FILES_MAX} files go with one answer.`);
  const folder = await realpath(workspace);
  const files: { path: string; name: string; size: number; checked: Stats }[] = [];
  for (const p of asked.map(String)) {
    const path = resolvePath(workspace, p);
    let real: string;
    try {
      real = await realpath(path);
    } catch {
      return fail(`${p}: there is no such file.`);
    }
    const inside = relative(folder, real);
    if (!inside || inside.startsWith("..") || isAbsolute(inside)) {
      return fail(
        `${p} is not in your working folder (${run.context.workspace}): only files there can be sent. Save or copy it there first.`,
      );
    }
    const info = await stat(real);
    if (!info.isFile()) return fail(`${p} is not a file.`);
    if (info.size === 0) return fail(`${p} is empty.`);
    if (info.size > SENT_FILE_MAX_BYTES) return fail(`${p} is ${sizeLabel(info.size)}: a file sent is at most 20 MB.`);
    files.push({ path: real, name: basename(path), size: info.size, checked: info });
  }
  const sent: { id: string; name: string; size: number }[] = [];
  const said = (list: typeof sent) => list.map((f) => `${f.name} (${sizeLabel(f.size)})`).join(", ");
  for (const f of files) {
    try {
      sent.push({
        id: await run.upload({ name: f.name, bytes: await readChecked(f.path, f.checked) }, run.signal),
        name: f.name,
        size: f.size,
      });
    } catch (err) {
      const why = (err instanceof Error ? err.message : String(err)).replace(/\.$/, "");
      const before = sent.length ? ` These went before it: ${said(sent)}.` : "";
      return {
        isError: true,
        content: [{ type: "text", text: `${f.name} could not be sent: ${why}.${before}` }],
        ...(sent.length ? { meta: { files: sent.map(({ id, name }) => ({ id, name })) } } : {}),
      };
    }
  }
  return {
    isError: false,
    content: [{ type: "text", text: `Sent your user ${said(sent)}: they show with your answer.` }],
    meta: { files: sent.map(({ id, name }) => ({ id, name })) },
  };
}

/**
 * The bytes of the file that was checked, read from the file itself: opened without following a link and without
 * waiting on a pipe put in its place since, the same file (device, inode, size and times), at most 20 MB.
 */
async function readChecked(path: string, checked: Stats): Promise<Uint8Array> {
  const changed = () => new Error("it changed since it was checked");
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)).catch(() => {
    throw changed();
  });
  try {
    const now = await file.stat();
    // The same file, unchanged: a freed inode can be given at once to a new file (ext4), so its size and times too.
    const same =
      now.dev === checked.dev &&
      now.ino === checked.ino &&
      now.size === checked.size &&
      now.mtimeMs === checked.mtimeMs &&
      now.ctimeMs === checked.ctimeMs;
    if (!now.isFile() || !same) throw changed();
    const parts: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { bytesRead, buffer } = await file.read(Buffer.alloc(1 << 20), 0, 1 << 20, null);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > SENT_FILE_MAX_BYTES) throw new Error("it is over 20 MB now");
      parts.push(buffer.subarray(0, bytesRead));
    }
    return Buffer.concat(parts, total);
  } finally {
    await file.close();
  }
}

// ---------- shell ----------

function shellCommand(command: string): [string, string[]] {
  if (process.platform === "win32") return ["powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command]];
  const userShell = process.env.SHELL && existsSync(process.env.SHELL) ? process.env.SHELL : "/bin/sh";
  // A login shell picks up the PATH the user set up (Homebrew, nvm, ...).
  return [userShell, ["-lc", command]];
}

/** Environment variables a shell call asks for (vault values usually go here). */
function extraEnv(env: unknown): Record<string, string> {
  if (typeof env !== "object" || env === null) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(k) && typeof v === "string") out[k] = v;
  return out;
}

async function shell(run: ToolRun, workspace: string): Promise<ToolOutcome> {
  if (run.signal.aborted) return fail("Cancelled before it started.");
  const cwd = run.input.cwd ? resolvePath(workspace, run.input.cwd) : workspace;
  const [file, args] = shellCommand(String(run.input.command));
  const out = new OutputBuffer();
  let pending = "";
  const flush = () => {
    if (pending) run.onOutput(pending);
    pending = "";
  };
  const flusher = setInterval(flush, 250);

  const child: ChildProcess = spawn(file, args, {
    cwd,
    env: { ...process.env, ...extraEnv(run.input.env), OPENBOT_BOT: run.context.botName, OPENBOT_WORKSPACE: workspace, TERM: "dumb" },
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32", // own process group, so a timeout kills the whole tree
  });
  const onData = (buf: Buffer) => {
    const text = buf.toString("utf8");
    out.push(text);
    pending += text;
    if (pending.length > 8000) flush();
  };
  child.stdout?.on("data", onData);
  child.stderr?.on("data", onData);

  let killedFor: string | null = null;
  const kill = (why: string) => {
    if (killedFor || child.exitCode !== null) return;
    killedFor = why;
    killTree(child, "SIGTERM");
    setTimeout(() => killTree(child, "SIGKILL"), 3000).unref();
  };
  const timer = setTimeout(() => kill(`timed out after ${run.timeoutSeconds} s`), run.timeoutSeconds * 1000);
  const onAbort = () => kill("cancelled");
  run.signal.addEventListener("abort", onAbort, { once: true });
  if (run.signal.aborted) onAbort(); // cancelled while the process was starting

  const code = await new Promise<number | null>((resolveExit, reject) => {
    child.once("error", reject);
    // "exit", not "close": a background job may keep the pipes open.
    child.once("exit", (c) => resolveExit(c));
  }).finally(() => {
    clearTimeout(timer);
    run.signal.removeEventListener("abort", onAbort);
  });
  await Bun.sleep(100); // let the last output arrive
  child.stdout?.destroy();
  child.stderr?.destroy();
  clearInterval(flusher);
  flush();

  const text = out.text() || "(no output)";
  if (killedFor) return fail(`${text}\n[command ${killedFor}]`);
  return code === 0 ? ok(`${text}\n[exit code 0]`) : fail(`${text}\n[exit code ${code ?? "unknown"}]`);
}

function killTree(child: ChildProcess, signal: NodeJS.Signals) {
  try {
    if (process.platform !== "win32" && child.pid) process.kill(-child.pid, signal);
    else child.kill(signal);
  } catch {
    // already gone
  }
}

/** Keeps the start and the end of long output. */
class OutputBuffer {
  private head = "";
  private tail = "";
  private dropped = 0;

  push(text: string) {
    const half = MAX_OUTPUT_CHARS / 2;
    if (this.head.length < half) {
      const take = text.slice(0, half - this.head.length);
      this.head += take;
      text = text.slice(take.length);
    }
    if (!text) return;
    this.tail += text;
    if (this.tail.length > half) {
      this.dropped += this.tail.length - half;
      this.tail = this.tail.slice(-half);
    }
  }

  text(): string {
    if (!this.dropped) return this.head + this.tail;
    return `${this.head}\n\n[... ${this.dropped} characters omitted ...]\n\n${this.tail}`;
  }
}

// ---------- files ----------

async function readFileTool(path: string, offset = 1, limit = 2000): Promise<ToolOutcome> {
  const info = await stat(path).catch(() => null);
  if (!info) return fail(`${path} does not exist.`);
  if (info.isDirectory()) return fail(`${path} is a folder; use list_files.`);

  const imageType = IMAGE_TYPES[extension(path)];
  if (imageType) {
    if (info.size > MAX_IMAGE_BYTES) return fail(`The image is too large to view (${info.size} bytes).`);
    const data = (await readFile(path)).toString("base64");
    return { isError: false, content: [{ type: "image", mediaType: imageType, data }] };
  }
  if (info.size > 20_000_000) return fail(`${path} is ${info.size} bytes; read a part of it with shell tools (head, sed -n, grep).`);

  const buf = await readFile(path);
  if (buf.subarray(0, 8000).includes(0)) return fail(`${path} looks like a binary file.`);
  const lines = buf.toString("utf8").split("\n");
  const start = Math.max(1, offset);
  const end = Math.min(lines.length, start + limit - 1);
  const body = lines
    .slice(start - 1, end)
    .map((line, i) => `${String(start + i).padStart(6)}\t${line.length > 2000 ? `${line.slice(0, 2000)}…` : line}`)
    .join("\n");
  const footer = end < lines.length || start > 1 ? `\n[lines ${start}-${end} of ${lines.length}]` : "";
  return ok((body || "(empty file)") + footer);
}

async function writeFileTool(path: string, content: string): Promise<ToolOutcome> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content);
  return ok(`Wrote ${Buffer.byteLength(content)} bytes to ${path}.`);
}

async function editFileTool(path: string, input: Record<string, any>): Promise<ToolOutcome> {
  const original = await readFile(path, "utf8").catch(() => null);
  if (original === null) return fail(`${path} does not exist.`);
  const oldText = String(input.old_text);
  const newText = String(input.new_text ?? "");
  const count = original.split(oldText).length - 1;
  if (count === 0) return fail(`old_text was not found in ${path}. Read the file and copy the text exactly, including spaces.`);
  if (count > 1 && !input.replace_all) {
    return fail(`old_text appears ${count} times in ${path}. Add more surrounding text to make it unique, or set replace_all.`);
  }
  const updated = input.replace_all ? original.split(oldText).join(newText) : original.replace(oldText, () => newText);
  await writeFile(path, updated);
  return ok(`Replaced ${input.replace_all ? count : 1} occurrence(s) in ${path}.`);
}

async function listFiles(root: string, depth: number): Promise<ToolOutcome> {
  const info = await stat(root).catch(() => null);
  if (!info) return fail(`${root} does not exist.`);
  if (!info.isDirectory()) return ok(`${root} (file, ${info.size} bytes)`);
  const lines: string[] = [];
  const LIMIT = 500;
  const walk = async (dir: string, level: number) => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (lines.length >= LIMIT) return;
      if (e.name.startsWith(".") || e.name === "node_modules") continue;
      const full = join(dir, e.name);
      lines.push(relative(root, full) + (e.isDirectory() ? "/" : ""));
      if (e.isDirectory() && level < depth) await walk(full, level + 1);
    }
  };
  await walk(root, 1);
  if (lines.length === 0) return ok(`${root} is empty.`);
  return ok(`${root}\n${lines.join("\n")}${lines.length >= LIMIT ? `\n[stopped after ${LIMIT} entries]` : ""}`);
}

function extension(path: string): string {
  const i = path.lastIndexOf(".");
  return i < 0 ? "" : path.slice(i).toLowerCase();
}

// ---------- screenshot ----------

async function screenshot(signal: AbortSignal): Promise<ToolOutcome> {
  if (process.platform === "linux") return linuxScreenshot();
  const file = join(tmpdir(), `openbot-shot-${process.pid}-${Date.now()}.png`);
  const attempts: string[][] =
    process.platform === "darwin"
      ? [["screencapture", "-x", "-t", "png", file]]
      : process.platform === "win32"
        ? [["powershell.exe", "-NoProfile", "-Command", windowsScreenshotScript(file)]]
        : [];
  try {
    for (const cmd of attempts) {
      if (signal.aborted) return fail("Cancelled.");
      if ((await tryRun(cmd)) && existsSync(file)) break;
    }
    if (!existsSync(file)) {
      return fail(
        process.platform === "darwin"
          ? "The screenshot failed. Give the terminal or the OpenBot computer agent Screen Recording permission in System Settings."
          : "The screenshot failed.",
      );
    }
    // Shrink large screens; models see at most about 1568 px on the long side.
    if (process.platform === "darwin") await tryRun(["sips", "-Z", "1568", file]);
    const data = await readFile(file);
    if (data.length > MAX_IMAGE_BYTES) return fail("The screenshot is too large to send.");
    return { isError: false, content: [{ type: "image", mediaType: "image/png", data: data.toString("base64") }] };
  } finally {
    await rm(file, { force: true });
  }
}

/** Linux: the screen is read directly and made smaller by the agent's own code; nothing else is needed. */
async function linuxScreenshot(): Promise<ToolOutcome> {
  try {
    const x = await X11.open(process.env.DISPLAY);
    try {
      const { width, height } = x.screen;
      const k = Math.min(1, 1568 / Math.max(width, height));
      const png = toPng(scale(fromBgrx(await x.image(0, 0, width, height), width, height), Math.round(width * k), Math.round(height * k)));
      if (png.length > MAX_IMAGE_BYTES) return fail("The screenshot is too large to send.");
      return { isError: false, content: [{ type: "image", mediaType: "image/png", data: png.toString("base64") }] };
    } finally {
      x.close();
    }
  } catch (err) {
    return fail(`The screenshot failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Runs a program; false when it is missing or fails. */
async function tryRun(cmd: string[]): Promise<boolean> {
  try {
    return (await Bun.spawn(cmd, { stdout: "ignore", stderr: "ignore" }).exited) === 0;
  } catch {
    return false;
  }
}

function windowsScreenshotScript(file: string): string {
  return [
    "Add-Type -AssemblyName System.Windows.Forms,System.Drawing;",
    "$b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds;",
    "$bmp=New-Object System.Drawing.Bitmap $b.Width,$b.Height;",
    "$g=[System.Drawing.Graphics]::FromImage($bmp);",
    "$g.CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size);",
    `$bmp.Save('${file.replace(/'/g, "''")}',[System.Drawing.Imaging.ImageFormat]::Png)`,
  ].join(" ");
}
