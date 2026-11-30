import { z } from "zod";
import type { ComputerCapabilities, ComputerToolName } from "../../shared/protocol.ts";
import type { BotRow, PermissionGroup } from "../db.ts";
import type { ToolSpec } from "./providers/types.ts";

export type { PermissionGroup };

interface BaseTool {
  name: string;
  description: string;
  schema: z.ZodObject<any>;
  /** Offered only when the bound computer can do this. */
  requires?: (caps: ComputerCapabilities) => boolean;
}

/**
 * Which permission a tool needs: "shell" for commands and screenshots, "write"
 * for file changes, "browser" for clicks and typing in the browser, "desktop"
 * for mouse and keyboard control. null: reads, which never need approval.
 */
export interface ComputerTool extends BaseTool {
  where: "computer";
  name: ComputerToolName;
  permission: PermissionGroup | null;
  timeoutSeconds: (input: any) => number;
}

export interface ServerTool extends BaseTool {
  where: "server";
}

export type ToolDef = ComputerTool | ServerTool;

const path = z.string().min(1).describe("Absolute path, `~/...`, or a path relative to your working folder.");

export const TOOLS: ToolDef[] = [
  {
    where: "computer",
    name: "shell",
    permission: "shell",
    description:
      "Run a shell command on your computer (bash or zsh on macOS/Linux, PowerShell on Windows). " +
      "It starts in your working folder unless `cwd` is given. Output (stdout and stderr together) is returned, " +
      "cut to about 30,000 characters. Each call is a new process: `cd` and variables do not persist. " +
      "For long jobs, start them in the background and write output to a file.",
    schema: z.object({
      command: z.string().min(1).describe("The command to run."),
      cwd: z.string().optional().describe("Folder to run in. Default: your working folder."),
      timeout_seconds: z.number().int().min(1).max(3600).optional().describe("Default 120, at most 3600."),
    }),
    timeoutSeconds: (i) => i.timeout_seconds ?? 120,
  },
  {
    where: "computer",
    name: "read_file",
    permission: null,
    description:
      "Read a text file on your computer, with line numbers. Images (png, jpg, gif, webp) are returned as images you can see. " +
      "Use offset/limit for large files.",
    schema: z.object({
      path,
      offset: z.number().int().min(1).optional().describe("First line to read (1-based)."),
      limit: z.number().int().min(1).max(5000).optional().describe("Number of lines. Default 2000."),
    }),
    timeoutSeconds: () => 60,
  },
  {
    where: "computer",
    name: "write_file",
    permission: "write",
    description: "Create or overwrite a text file on your computer. Parent folders are created.",
    schema: z.object({ path, content: z.string().describe("The full new content of the file.") }),
    timeoutSeconds: () => 60,
  },
  {
    where: "computer",
    name: "edit_file",
    permission: "write",
    description:
      "Replace text in a file on your computer. `old_text` must match exactly once unless `replace_all` is true. " +
      "Read the file first so the match is exact.",
    schema: z.object({
      path,
      old_text: z.string().min(1),
      new_text: z.string(),
      replace_all: z.boolean().optional(),
    }),
    timeoutSeconds: () => 60,
  },
  {
    where: "computer",
    name: "list_files",
    permission: null,
    description: "List files and folders on your computer (default: your working folder). Hidden entries and node_modules are skipped.",
    schema: z.object({
      path: path.optional(),
      depth: z.number().int().min(1).max(5).optional().describe("How many levels deep. Default 2."),
    }),
    timeoutSeconds: () => 60,
  },
  {
    where: "computer",
    name: "screenshot",
    permission: "shell",
    description: "Take a screenshot of your computer's main screen and see it. Works only on computers with a desktop session.",
    schema: z.object({}),
    timeoutSeconds: () => 60,
  },
  {
    where: "computer",
    name: "code_agent",
    permission: null, // each action the agent takes asks through its own permission requests
    requires: (caps) => caps.acp.length > 0,
    description:
      "Hand a coding task to a coding agent (Claude or Codex) running on your computer, in your working folder. It plans, edits files " +
      "and runs commands itself, asking the user before risky actions, and returns its final message with a list of what it did. " +
      "Use it for real programming work: features, fixes, refactors, tests. Follow-ups continue the same session unless new_session is true. " +
      "The agents your computer offers are listed in the context block.",
    schema: z.object({
      agent: z.string().min(1).describe('The coding agent\'s id, for example "claude" or "codex".'),
      prompt: z.string().min(1).max(50_000).describe("The task, with everything the agent needs to know."),
      new_session: z.boolean().optional().describe("Start over without the agent's earlier context."),
    }),
    timeoutSeconds: () => 3600,
  },
  {
    where: "server",
    name: "memory_save",
    description:
      "Save a short fact to your long-term memory (user preferences, recurring details, how to do a task). " +
      "Saved memories appear in your instructions in every future conversation. Do not save secrets.",
    schema: z.object({ text: z.string().min(1).max(2000) }),
  },
  {
    where: "server",
    name: "memory_forget",
    description: "Delete a memory by its id (shown in brackets in your memory list).",
    schema: z.object({ id: z.string().min(1) }),
  },
  {
    where: "server",
    name: "routine_create",
    description:
      "Create a routine: a prompt that is sent to you automatically on a schedule, so you can do recurring work " +
      "(for example a daily report at 08:00). Use a 5-field cron expression (minute hour day month weekday) and an IANA time zone.",
    schema: z.object({
      name: z.string().min(1).max(100),
      cron: z.string().min(1).describe('For example "0 8 * * *" for every day at 08:00, or "*/30 * * * *" for every 30 minutes.'),
      timezone: z.string().optional().describe('IANA time zone such as "Europe/Rome". Default: the user\'s time zone if known, else UTC.'),
      prompt: z.string().min(1).max(10000).describe("What you should do each time the routine runs."),
    }),
  },
  {
    where: "server",
    name: "routine_list",
    description: "List your routines with their schedules and next run times.",
    schema: z.object({}),
  },
  {
    where: "server",
    name: "routine_delete",
    description: "Delete one of your routines by id.",
    schema: z.object({ id: z.string().min(1) }),
  },
  {
    where: "server",
    name: "list_bots",
    description:
      "List the other bots of your user: their names, roles, the computer each works on (and whether it is online), and whether they are busy.",
    schema: z.object({}),
  },
  {
    where: "server",
    name: "ask_bot",
    description:
      "Ask another bot of your user to do something and wait for its answer. Use it when the work belongs on that bot's computer or fits its role " +
      "(see list_bots), for example checking a server that only that bot can reach. The other bot works on its own computer and replies with text. " +
      "Write a complete request: it does not see your conversation. Calls nest at most 3 deep.",
    schema: z.object({
      bot: z.string().min(1).describe("The other bot's name."),
      message: z.string().min(1).max(20000).describe("What it should do, with everything it needs to know."),
    }),
  },
];

export const TOOL_BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

/**
 * The tools a bot gets on its current computer. Without a computer the basic
 * computer tools stay listed (they fail with a clear message), but tools that
 * need a capability do not.
 */
export function toolsFor(caps: ComputerCapabilities | null): ToolDef[] {
  return TOOLS.filter((t) => {
    if (t.where === "server") return true;
    if (t.requires) return caps ? t.requires(caps) : false;
    return caps ? caps.tools.includes(t.name) : true;
  });
}

export function toolSpecs(defs: ToolDef[] = TOOLS): ToolSpec[] {
  return defs.map((t) => {
    const schema = z.toJSONSchema(t.schema) as Record<string, unknown>;
    delete schema.$schema;
    return { name: t.name, description: t.description, input_schema: schema };
  });
}

export function permissionOf(bot: BotRow, group: PermissionGroup): "ask" | "allow" {
  return { shell: bot.perm_shell, write: bot.perm_write, browser: bot.perm_browser, desktop: bot.perm_desktop }[group];
}

/** Permissions granted beyond the bot's settings: for this run, or for a site. */
export interface Grants {
  run: Set<string>; // "shell", "browser", "browser:example.com", ...
  sites: string[];
}

export function groupAllowed(bot: BotRow, group: PermissionGroup, grants: Grants, site?: string | null): boolean {
  if (permissionOf(bot, group) === "allow" || grants.run.has(group)) return true;
  return group === "browser" && !!site && (grants.run.has(`browser:${site}`) || grants.sites.includes(site));
}

export function needsApproval(bot: BotRow, tool: ToolDef, grants: Grants = { run: new Set(), sites: [] }, site?: string | null): boolean {
  if (tool.where !== "computer" || tool.permission === null) return false;
  return !groupAllowed(bot, tool.permission, grants, site);
}
