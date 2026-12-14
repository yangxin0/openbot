// A scripted model for tests and for trying OpenBot without an API key: pi's faux provider answers with
// this script (models.ts, `mockEntry`). Enable it with OPENBOT_MOCK_MODEL=1 and pick "mock/scripted".
//
//   /sh <command>            run a shell command on the bot's computer
//   /read <path>             read a file
//   /screenshot              a picture of the computer's whole screen (screenshot)
//   /write <path> <text>     write a file
//   /remember <text>         save a memory
//   /routine <cron> | <text> create a schedule routine
//   /ask <bot> <message>     ask another bot (ask_bot)
//   /code <agent> <prompt>   hand a task to a coding agent (code_agent)
//   /browse <script>         use the browser with a script, e.g. /browse await navigate("https://example.com")
//   /vault-list              list the vault items shared with the bot
//   /vault-request <name> <kind> <reason>   ask the user for a secret
//   /handover <what>         hand a step to the user on the bot's browser (hand_over)
//   /desktop <purpose>        start on the desktop's apps (desktop)
//   /app <tool> <json>       one of Cua Driver's tools, e.g. /app click {"element_token":"s00000001:5"}
//   /bots                    list the other bots
//   /say <text>              reply with exactly this text (\n in it begins a new line: paragraphs, a list)
//   /fail <text>             the provider fails with this text
//   anything else            echoed back
//
// From a channel a line looks like "Name: text"; the name and leading
// @mentions are skipped, so "alex: @Ops /sh uptime" runs the command.

import type { Message } from "@earendil-works/pi-ai";
import { stripContext } from "./context.ts";

export type MockReply =
  | { kind: "text"; text: string }
  | { kind: "tool"; name: string; input: Record<string, unknown> }
  | { kind: "fail"; text: string };

const COMMANDS: Record<string, (arg: string) => { name: string; input: Record<string, unknown> }> = {
  "/sh": (arg) => ({ name: "shell", input: { command: arg } }),
  "/read": (arg) => ({ name: "read_file", input: { path: arg } }),
  "/send": (arg) => ({ name: "send_files", input: { paths: arg.split(/\s+/).filter(Boolean) } }),
  "/screenshot": () => ({ name: "screenshot", input: {} }),
  "/write": (arg) => {
    const [path, ...rest] = arg.split(" ");
    return { name: "write_file", input: { path, content: rest.join(" ") } };
  },
  "/remember": (arg) => ({ name: "memory_save", input: { text: arg } }),
  "/vault-list": () => ({ name: "vault_list", input: {} }),
  "/vault-request": (arg) => {
    const [name, kind, ...reason] = arg.split(" ");
    return { name: "vault_request", input: { name, kind, reason: reason.join(" ") || "needed" } };
  },
  "/browse": (arg) => ({ name: "browser", input: { doing: "Using the browser", done: "Used the browser", script: arg } }),
  "/handover": (arg) => ({ name: "hand_over", input: { what: arg } }),
  "/desktop": (arg) => ({ name: "desktop", input: { purpose: arg || "use an app" } }),
  "/app": (arg) => {
    const space = arg.indexOf(" ");
    const tool = space < 0 ? arg : arg.slice(0, space);
    const json = space < 0 ? "{}" : arg.slice(space + 1);
    return { name: tool, input: JSON.parse(json) };
  },
  "/code": (arg) => {
    const [agent, ...rest] = arg.split(" ");
    return { name: "code_agent", input: { agent, prompt: rest.join(" ") } };
  },
  "/ask": (arg) => {
    const [bot, ...rest] = arg.split(" ");
    return { name: "ask_bot", input: { bot, message: rest.join(" ") } };
  },
  "/routine": (arg) => {
    const [cron, prompt] = arg.split("|").map((s) => s.trim());
    return { name: "routine_create", input: { name: "Mock routine", cron, prompt } };
  },
};

function parseCommand(text: string): { name: string; input: Record<string, unknown> } | null {
  if (text === "/bots") return { name: "list_bots", input: {} };
  const space = text.indexOf(" ");
  const make = COMMANDS[space < 0 ? text : text.slice(0, space)];
  return make ? make(space < 0 ? "" : text.slice(space + 1).trim()) : null;
}

const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((c: any) => (c.type === "text" ? c.text : `[${c.type}]`)).join("\n")
      : "";

function lastUserText(messages: readonly Message[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i] as Message;
    if (m.role !== "user") continue;
    const parts = typeof m.content === "string" ? [m.content] : m.content.filter((c) => c.type === "text").map((c) => stripContext(c.text));
    const joined = parts.join("\n").trim();
    if (!joined) continue;
    let line = joined.split("\n").pop()!.trim();
    // Channel input: the last line is "Name: text".
    if (/^\[[A-Z][\w ]{1,30} "/.test(joined)) line = line.replace(/^.{1,120}?: /, "");
    return line.replace(/^(@\S+\s+)+(?=\/)/, "");
  }
  return "";
}

/** What the scripted model says next, given the conversation so far. */
export function mockReply(context: { messages: readonly Message[] }): MockReply {
  const messages = context.messages;
  // After tool results: say what they were.
  const results: Message[] = [];
  for (let i = messages.length - 1; i >= 0 && messages[i]?.role === "toolResult"; i--) results.unshift(messages[i] as Message);
  if (results.length > 0) {
    const lines = results.map((r: any) => `${r.isError ? "Tool error" : "Tool result"}:\n${textOf(r.content)}`);
    return { kind: "text", text: lines.join("\n\n") };
  }
  const text = lastUserText(messages);
  if (text.startsWith("/say ")) return { kind: "text", text: text.slice(5).replaceAll("\\n", "\n") };
  if (text.startsWith("/fail ")) return { kind: "fail", text: text.slice(6) };
  const call = parseCommand(text);
  if (call) return { kind: "tool", ...call };
  return { kind: "text", text: `Echo: ${text}` };
}
