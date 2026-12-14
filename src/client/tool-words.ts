// What a bot's tool calls are called in words (PLAN 160c): a chat's steps and cards, and what a working bot
// does now in your list of bots. The same words in the web app and the phone app.

import type { ApprovalDTO, BotDTO, ComputerDTO, MessageDTO } from "../shared/api.ts";
import type { BrowserStep } from "../shared/browser-steps.ts";
import { browserWords } from "../shared/browser-words.ts";
import type { DesktopNote } from "../shared/desktop.ts";
import { type DesktopIndex, desktopIndexOf, desktopWords, isDesktopName, type WordsMode } from "./desktop-words.ts";
import type { Streaming } from "./store.ts";

/** A call of the browser tool with a script (old calls named one action). */
export const isScript = (name: string, input: any) => name === "browser" && typeof input?.script === "string";

/** No desktop results to name things from. */
export const NO_DESKTOP = desktopIndexOf([]);

/** A browser call that gives a site files. */
export const isUpload = (block: any, input: any) =>
  block?.name === "file_upload" || input?.action === "file_upload" || input?.step?.do === "upload";
export const uploadNames = (input: any): string[] => (Array.isArray(input?.paths) ? input.paths.map(String) : []);

function browserTitle(action: string, input: any): string {
  if (action === "file_upload")
    return `Uploaded ${uploadNames(input)
      .map((p) => p.split("/").pop())
      .join(", ")}`;
  const target = input?.target?.type === "ref" ? input.target.ref : input?.target ? `(${input.target.x}, ${input.target.y})` : "";
  const detail =
    input?.url ?? input?.text ?? input?.query ?? (input?.value !== undefined ? `${target} = ${JSON.stringify(input.value)}` : target) ?? "";
  return `Browser: ${action.replace(/_/g, " ")}${detail ? ` ${detail}` : ""}`;
}

/** Where the names of a desktop step come from, and which of its forms is wanted. */
export interface DesktopWordsFrom {
  index?: DesktopIndex;
  note?: DesktopNote;
  mode?: WordsMode;
}

export function toolTitle(name: string, input: any, desktop: DesktopWordsFrom = {}): string {
  if (isScript(name, input)) {
    // A card about one of its actions asks with that action; otherwise the script is what it is for.
    if (input.step) return browserWords(input.step as BrowserStep, desktop.mode ?? "done");
    return String((desktop.mode === "now" ? input.doing : input.done) ?? "Used the browser");
  }
  if (name === "browser") return browserTitle(String(input?.action ?? ""), input);
  if (isDesktopName(name)) return desktopWords(name, input, desktop.note, desktop.index ?? NO_DESKTOP, desktop.mode ?? "done");
  switch (name) {
    case "shell":
      return `${input?.command ?? ""}`;
    case "read_file":
      return `Read ${input?.path ?? ""}`;
    case "write_file":
      return `Wrote ${input?.path ?? ""}`;
    case "edit_file":
      return `Edited ${input?.path ?? ""}`;
    case "list_files":
      return `Listed ${input?.path ?? "the working folder"}`;
    case "screenshot":
      return "Took a screenshot";
    case "send_files": {
      const names = uploadNames(input).map((p) => p.split(/[\\/]/).pop());
      return names.length === 1 ? `Sent you ${names[0]}` : `Sent you ${names.length} files`;
    }
    case "memory_save":
      return `Remembered: ${input?.text ?? ""}`;
    case "memory_forget":
      return `Forgot memory ${input?.id ?? ""}`;
    case "routine_create":
      return `Made the routine “${input?.name ?? ""}”`;
    case "routine_list":
      return "Listed routines";
    case "routine_delete":
      return `Deleted routine ${input?.id ?? ""}`;
    case "list_bots":
      return "Listed the other bots";
    case "code_agent":
      return `${input?.agent ?? "Coding agent"}: ${input?.prompt ?? ""}`;
    case "ask_bot":
      return `Asked ${input?.bot ?? "a bot"}: ${input?.message ?? ""}`;
    case "vault_list":
      return "Listed vault items";
    case "vault_request":
      return `Asked for “${input?.name ?? ""}”`;
    case "restart_browser":
      return "Restarted its browser";
    case "browser_dialog":
      return `Answered the page: ${input?.accept ? (input?.text ? `“${input.text}”` : "OK") : "Cancel"}`;
    case "hand_over":
      return `Handed over: ${input?.what ?? ""}`;
    default:
      return name;
  }
}

/** What a working bot does now, from its loaded chat: its running step, else writing, thinking or working. */
export function doingLabel(messages: MessageDTO[] | undefined, streaming: Streaming | undefined): string {
  const last = messages?.at(-1);
  if (last?.role === "assistant") {
    const tool = [...last.content].reverse().find((c) => c?.type === "toolCall");
    if (tool) {
      const index = desktopIndexOf((messages ?? []).filter((m) => m.role === "toolResult"));
      return toolTitle(tool.name, tool.arguments, { index, mode: "now" });
    }
  }
  if (streaming?.text) return "Writing";
  if (streaming?.thinking) return "Thinking";
  return "Working";
}

/** What each kind of step is, for "Always allow …" (an approval's group). */
export const GROUP_LABEL: Record<ApprovalDTO["group"], string> = {
  shell: "commands and screenshots",
  write: "file changes",
  browser: "browser actions",
  desktop: "apps on the desktop",
  vault: "vault use",
  others: "directions from others in this chat",
  handoff: "steps handed to you",
};

/** What an approval asks, in words: a title, a line under it and the code it would run. */
export function approvalWords(a: ApprovalDTO, block: any, bot: BotDTO, computer: ComputerDTO | null, desktop: DesktopIndex) {
  // A card about one action of a browser script holds that action (and the script); else it is about the call.
  const input = (a.input?.step ? a.input : (block?.arguments ?? a.input)) as Record<string, any>;
  const purpose = typeof input.purpose === "string" && input.purpose.trim() ? input.purpose.trim() : null;
  const on = computer?.name ?? "its computer";
  if (a.title)
    return {
      title: a.title,
      sub: `${bot.name} asks through ${toolTitle(a.tool, input, { index: desktop, mode: "ask" })}`,
      code: null as string | null,
      where: null as string | null,
    };
  switch (a.group) {
    case "shell":
      return a.tool === "screenshot"
        ? { title: "Take a screenshot", sub: `Of ${computer?.name ?? "its computer"}`, code: null, where: null }
        : {
            title: "Run a command",
            sub: purpose,
            code: String(input.command ?? toolTitle(a.tool, input)),
            where: `${on}  ${input.cwd ?? bot.workspace}`,
          };
    case "write":
      return {
        title: a.tool === "edit_file" ? "Change a file" : "Write a file",
        sub: purpose,
        code: String(input.path ?? ""),
        where: on,
      };
    case "browser":
      if (isUpload(block, input)) {
        const files: string[] = input.step ? (input.step.files ?? []) : uploadNames(input);
        return {
          title: `Upload ${files.length === 1 ? "a file" : "files"}${a.site ? ` to ${a.site}` : ""}`,
          sub: "From the bot's uploads folder, the only place it may upload from",
          code: files.join("\n"),
          where: null,
        };
      }
      return {
        title: a.site ? `Use the browser on ${a.site}` : "Use the browser",
        sub: "Clicking or typing on a page",
        code: toolTitle(a.tool, input, { mode: "ask" }),
        where: null,
      };
    case "desktop":
      return {
        title: "Use the desktop",
        sub: `Apps on ${computer?.name ?? "its computer"}, for this task`,
        code: a.tool === "desktop" ? String(input.purpose ?? "") || null : toolTitle(a.tool, input, { index: desktop, mode: "ask" }),
        where: null,
      };
    case "vault":
      return { title: "Use a vault item", sub: "The value is filled in after you allow it", code: toolTitle(a.tool, input), where: null };
    default:
      return {
        title: "Act for someone else",
        sub: "Someone other than you asked it to do this",
        code: toolTitle(a.tool, input, { index: desktop, mode: "ask" }),
        where: null,
      };
  }
}
