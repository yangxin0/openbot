import Anthropic from "@anthropic-ai/sdk";
import type { ModelOption } from "../../../shared/api.ts";
import type { ProxyRoute } from "../../proxy.ts";
import {
  type ConversationMessage,
  type ModelProvider,
  ProviderError,
  type StopReason,
  type TurnRequest,
  type TurnResult,
} from "./types.ts";

// Models that run the preserved-thinking conversation check. For these we send
// `block_binding.prefix_mismatch_behavior: "drop_block"`, so an edit to the
// system prompt (new memory, changed instructions) drops stale thinking blocks
// instead of failing the request.
const CHECKED_THINKING = /^claude-(opus-5-5|sonnet-5-5|haiku-5-5|fable-5-[12]|mythos-5-[12])\b/;
// Models that accept adaptive thinking and `output_config.effort`.
const ADAPTIVE = /^claude-(opus-(5-5|5|4-[678])|sonnet-(5-5|5|4-6)|haiku-5-5|fable-5(-[12])?|mythos-5(-[12])?)\b/;
// Server-side compaction (beta) keeps a bot's single long conversation inside the context window.
const COMPACTION = ADAPTIVE;
// Server-side refusal fallbacks ("default" routing).
const FALLBACKS = /^claude-(fable-5-[12]|mythos-5-[12]|opus-5-5|opus-5|sonnet-5-5)\b/;
// Anthropic's client toolsets for browser use and computer use, and the models
// that take them; the others get our function tool instead.
const TOOLSET_MODELS = {
  browser: /^claude-(fable-5(-[12])?|mythos-5(-[12])?|opus-(5-5|5|4-8)|sonnet-(5-5|5)|haiku-5-5)\b/,
  computer: /^claude-(fable-5-2|mythos-5-2|opus-5-5|sonnet-5-5|haiku-5-5)\b/,
} as const;
const TOOLSETS = {
  // Uploads come only from the bot's uploads folder, and need the browser permission.
  browser: { type: "browser_toolset_20260801", configs: { file_upload: { enabled: true } } },
  computer: { type: "computer_toolset_20260801" },
} as const;

/** What a provider said when it refused: "Anthropic answered 403 (Request not allowed)". */
function answerOf(label: string, err: unknown): string {
  if (err instanceof Anthropic.APIError && err.status) {
    const said = (err.error as { error?: { message?: string } } | undefined)?.error?.message ?? err.message;
    return `${label} answered ${err.status} (${String(said).slice(0, 200)})`;
  }
  return proxySaid(err)?.message ?? `${label} could not be reached: ${err instanceof Error ? err.message : String(err)}`;
}

/** What a proxy on the way said (the SDK wraps it). */
function proxySaid(err: unknown): ProviderError | undefined {
  for (let e = err; e instanceof Error; e = e.cause) if (e instanceof ProviderError) return e;
  return undefined;
}

export function usesToolset(model: string, toolset: "browser" | "computer"): boolean {
  return TOOLSET_MODELS[toolset].test(model);
}

// Web search / fetch with dynamic filtering.
const WEB_TOOLS = /^claude-(opus-(5-5|5|4-[678])|sonnet-(5-5|5|4-6)|fable-5(-[12])?|mythos-5(-[12])?)\b/;

const MAX_TOKENS = 64000;
const COMPACTED_STUB = "(Earlier conversation was compacted; see the summary that follows.)";

export class AnthropicProvider implements ModelProvider {
  readonly id: string;
  readonly label: string;
  private client: Anthropic;
  private models: string[] | undefined;
  private route: ProxyRoute | undefined;
  private env: string | undefined;

  constructor(
    opts: {
      id?: string;
      label?: string;
      apiKey?: string;
      authToken?: string;
      profile?: string;
      baseURL?: string;
      models?: string[];
      /** The environment variable its key comes from; none: it was added in the server console. */
      env?: string;
      /** How it connects: through a proxy, or directly (the default). */
      route?: ProxyRoute;
    } = {},
  ) {
    this.id = opts.id ?? "anthropic";
    this.label = opts.label ?? "Anthropic";
    this.models = opts.models;
    // One credential, the first given: an API key, a bearer token, or an `ant auth login`
    // profile (the SDK takes only one of them).
    const credential = opts.apiKey
      ? { apiKey: opts.apiKey }
      : opts.authToken
        ? { authToken: opts.authToken }
        : opts.profile
          ? { profile: opts.profile }
          : {};
    this.route = opts.route;
    this.env = opts.env;
    this.client = new Anthropic({ ...credential, baseURL: opts.baseURL, maxRetries: 3, fetch: opts.route?.fetch });
  }

  close() {
    this.route?.close();
  }

  get asksForModels(): boolean {
    return !this.models?.length;
  }

  /** What Anthropic lists for this key (the Models API), unless an admin wrote the list. */
  async listModels(): Promise<ModelOption[]> {
    if (this.models?.length) return this.models.map((m) => ({ id: `${this.id}/${m}`, label: `${this.label} ${m}` }));
    const found: ModelOption[] = [];
    try {
      for await (const m of this.client.models.list({}, { timeout: this.route ? 25_000 : 15_000, maxRetries: 1 })) {
        found.push({ id: `${this.id}/${m.id}`, label: m.display_name });
      }
    } catch (err) {
      throw new ProviderError(answerOf(this.label, err));
    }
    return found;
  }

  async turn(req: TurnRequest): Promise<TurnResult> {
    const params = this.buildRequest(req);
    return this.send(req, params);
  }

  /** The Messages API request for one turn (kept separate so tests can inspect it). */
  buildRequest(req: Omit<TurnRequest, "signal" | "onText" | "onThinking" | "onReset">): Anthropic.Beta.MessageCreateParamsStreaming {
    const model = req.model;
    const betas: Anthropic.Beta.AnthropicBeta[] = [];
    const params: Anthropic.Beta.MessageCreateParamsStreaming = {
      model,
      max_tokens: MAX_TOKENS,
      system: [{ type: "text", text: req.system, cache_control: { type: "ephemeral" } }],
      messages: replayable(req.messages) as Anthropic.Beta.BetaMessageParam[],
      tools: [
        ...req.tools.map(
          (t): Anthropic.Beta.BetaToolUnion =>
            t.toolset && usesToolset(model, t.toolset)
              ? (TOOLSETS[t.toolset] as unknown as Anthropic.Beta.BetaToolUnion)
              : {
                  name: t.name,
                  description: t.description,
                  input_schema: t.input_schema as Anthropic.Beta.BetaTool.InputSchema,
                  eager_input_streaming: true,
                },
        ),
        ...(WEB_TOOLS.test(model)
          ? ([
              { type: "web_search_20260209", name: "web_search", max_uses: 5 },
              { type: "web_fetch_20260209", name: "web_fetch", max_uses: 5 },
            ] as Anthropic.Beta.BetaToolUnion[])
          : []),
      ],
      // Cache the growing conversation prefix between turns.
      cache_control: { type: "ephemeral" },
      stream: true,
    };

    if (ADAPTIVE.test(model)) {
      params.thinking = { type: "adaptive", display: "summarized" };
      params.output_config = { effort: req.effort };
    }
    if (CHECKED_THINKING.test(model)) {
      betas.push("thinking-binding-controls-2026-08-01");
      params.thinking = { type: "adaptive", display: "summarized", block_binding: { prefix_mismatch_behavior: "drop_block" } };
    }
    if (COMPACTION.test(model)) {
      betas.push("compact-2026-01-12");
      params.context_management = {
        edits: [
          {
            type: "compact_20260112",
            instructions:
              "Keep the user's goals and preferences, decisions made, open tasks, file paths, commands that worked, " +
              "and anything the user asked to remember.",
          },
        ],
      };
    }
    if (FALLBACKS.test(model)) {
      betas.push("server-side-fallback-2026-07-01");
      params.fallbacks = "default";
    }
    if (betas.length) params.betas = betas;
    return params;
  }

  private async send(req: TurnRequest, params: Anthropic.Beta.MessageCreateParamsStreaming): Promise<TurnResult> {
    // An unparseable streamed tool input or a dropped connection is retried;
    // API errors are not (the SDK already retried the retryable ones).
    for (let attempt = 0; ; attempt++) {
      const stream = this.client.beta.messages.stream(params, { signal: req.signal });
      stream.on("text", (delta) => req.onText(delta));
      stream.on("thinking", (delta) => req.onThinking(delta));
      let message: Anthropic.Beta.BetaMessage;
      try {
        message = await stream.finalMessage();
      } catch (err) {
        if (req.signal.aborted) throw err;
        if (err instanceof Anthropic.AuthenticationError) {
          const where = this.env ? `on the OpenBot server (${this.env})` : "in the server console, under Models";
          throw new ProviderError(`${this.label} rejected the API key. An admin changes it ${where}.`);
        }
        const proxy = proxySaid(err);
        if (proxy) throw proxy;
        if (err instanceof Anthropic.APIError || attempt >= 2) throw err;
        req.onReset();
        continue;
      }
      const u = message.usage;
      const usage = u
        ? {
            input: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
            output: u.output_tokens ?? 0,
          }
        : undefined;
      return { content: message.content, stopReason: mapStop(message.stop_reason), note: refusalNote(message), usage };
    }
  }
}

/**
 * Replays the conversation from the latest compaction block on, without
 * blocks other providers stored (for example OpenAI reasoning items).
 */
export function replayable(all: ConversationMessage[]): ConversationMessage[] {
  const messages = all
    .map((m) => ({ role: m.role, content: m.content.filter((b) => !String(b?.type).startsWith("openai_")) }))
    .filter((m) => m.content.length > 0);
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "assistant" && m.content.some((b) => b?.type === "compaction")) {
      // The API ignores everything before the compaction block, but the
      // request must still start with a user turn.
      return [{ role: "user", content: [{ type: "text", text: COMPACTED_STUB }] }, ...messages.slice(i)];
    }
  }
  return messages;
}

function mapStop(reason: string | null): StopReason {
  switch (reason) {
    case "end_turn":
    case "stop_sequence":
      return "end_turn";
    case "tool_use":
      return "tool_use";
    case "max_tokens":
    case "model_context_window_exceeded":
      return "max_tokens";
    case "refusal":
      return "refusal";
    case "pause_turn":
      return "pause_turn";
    default:
      return "other";
  }
}

function refusalNote(message: Anthropic.Beta.BetaMessage): string | undefined {
  if (message.stop_reason !== "refusal") return undefined;
  const details = (message as { stop_details?: { category?: string | null; explanation?: string | null } | null }).stop_details;
  return `The model declined this request${details?.category ? ` (${details.category})` : ""}.${details?.explanation ? ` ${details.explanation}` : ""}`;
}
