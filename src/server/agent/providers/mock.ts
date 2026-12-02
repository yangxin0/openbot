// A scripted model for tests and for trying OpenBot without an API key.
// Enable it with OPENBOT_MOCK_MODEL=1 and pick the model "mock/scripted".
//
//   /sh <command>            run a shell command on the bot's computer
//   /read <path>             read a file
//   /write <path> <text>     write a file
//   /remember <text>         save a memory
//   /routine <cron> | <text> create a schedule routine
//   /ask <bot> <message>     ask another bot (ask_bot)
//   /code <agent> <prompt>   hand a task to a coding agent (code_agent)
//   /browse <action> <json>  use the browser, e.g. /browse navigate {"url":"https://example.com"}
//   /vault-list              list the vault items shared with the bot
//   /vault-request <name> <kind> <reason>   ask the user for a secret
//   /handover <what>         hand a step to the user on the bot's browser (hand_over)
//   /desktop <action> <json> control the desktop, e.g. /desktop left_click {"coordinate":[10,20]}
//   /bots                    list the other bots
//   /say <text>              reply with exactly this text
//   anything else            echoed back
//
// From a channel a line looks like "Name: text"; the name and leading
// @mentions are skipped, so "alex: @Ops /sh uptime" runs the command.

import type { ModelOption } from "../../../shared/api.ts";
import { stripContext } from "../context.ts";
import type { ConversationMessage, ModelProvider, TurnRequest, TurnResult } from "./types.ts";

export class MockProvider implements ModelProvider {
  readonly id = "mock";
  readonly label = "Mock";
  readonly asksForModels = false;

  async listModels(): Promise<ModelOption[]> {
    return [{ id: "mock/scripted", label: "Mock (scripted, no API key)" }];
  }

  async turn(req: TurnRequest): Promise<TurnResult> {
    const last = req.messages[req.messages.length - 1];
    const results = last?.role === "user" ? last.content.filter((b) => b.type === "tool_result") : [];

    if (results.length > 0) {
      const lines = results.map((r) => {
        const body =
          typeof r.content === "string"
            ? r.content
            : (r.content ?? []).map((c: any) => (c.type === "text" ? c.text : `[${c.type}]`)).join("\n");
        return `${r.is_error ? "Tool error" : "Tool result"}:\n${body}`;
      });
      return this.say(req, lines.join("\n\n"));
    }

    const text = lastUserText(req.messages);
    const id = `toolu_mock_${crypto.randomUUID().slice(0, 8)}`;

    if (text.startsWith("/say ")) return this.say(req, text.slice(5));
    if (text.startsWith("/fail ")) throw new Error(text.slice(6));
    const call = parseCommand(text);
    if (call) {
      await tick(req);
      return { content: [{ type: "tool_use", id, name: call.name, input: call.input }], stopReason: "tool_use" };
    }
    return this.say(req, `Echo: ${text}`);
  }

  private async say(req: TurnRequest, text: string): Promise<TurnResult> {
    for (const piece of text.match(/.{1,24}/gs) ?? []) {
      if (req.signal.aborted) throw new DOMException("aborted", "AbortError");
      req.onText(piece);
      await tick(req);
    }
    // A rough count, so usage shows up in tests.
    return { content: [{ type: "text", text }], stopReason: "end_turn", usage: { input: 100, output: Math.ceil(text.length / 4) } };
  }
}

const COMMANDS: Record<string, (arg: string) => { name: string; input: Record<string, unknown> }> = {
  "/sh": (arg) => ({ name: "shell", input: { command: arg } }),
  "/read": (arg) => ({ name: "read_file", input: { path: arg } }),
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
  "/browse": (arg) => {
    const space = arg.indexOf(" ");
    const action = space < 0 ? arg : arg.slice(0, space);
    const json = space < 0 ? "{}" : arg.slice(space + 1);
    return { name: "browser", input: { action, ...JSON.parse(json) } };
  },
  "/handover": (arg) => ({ name: "hand_over", input: { what: arg } }),
  "/desktop": (arg) => {
    const space = arg.indexOf(" ");
    const action = space < 0 ? arg : arg.slice(0, space);
    const json = space < 0 ? "{}" : arg.slice(space + 1);
    return { name: "computer", input: { action, ...JSON.parse(json) } };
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

function lastUserText(messages: ConversationMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== "user") continue;
    const texts = m.content.filter((b) => b.type === "text").map((b) => stripContext(b.text));
    const joined = texts.join("\n").trim();
    if (!joined) continue;
    let line = joined.split("\n").pop()!.trim();
    // Channel input: the last line is "Name: text".
    if (/^\[[A-Z][\w ]{1,30} "/.test(joined)) line = line.replace(/^.{1,120}?: /, "");
    return line.replace(/^(@\S+\s+)+(?=\/)/, "");
  }
  return "";
}

const tick = (req: TurnRequest) =>
  new Promise<void>((resolve, reject) => {
    if (req.signal.aborted) return reject(new DOMException("aborted", "AbortError"));
    setTimeout(resolve, 5);
  });
