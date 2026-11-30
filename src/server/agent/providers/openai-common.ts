import type { ModelOption } from "../../../shared/api.ts";
import { ProviderError } from "./types.ts";

export interface OpenAIProviderOptions {
  id: string;
  label: string;
  baseUrl: string;
  apiKey?: string;
  /** Shown when the endpoint cannot list its models. */
  models?: string[];
}

/** Shared parts of the two OpenAI API styles (Chat Completions and Responses). */
export abstract class OpenAIBase {
  readonly id: string;
  readonly label: string;
  protected baseUrl: string;
  protected apiKey: string | undefined;
  private fallbackModels: string[];

  constructor(opts: OpenAIProviderOptions) {
    this.id = opts.id;
    this.label = opts.label;
    this.baseUrl = opts.baseUrl.replace(/\/+$/, "");
    this.apiKey = opts.apiKey;
    this.fallbackModels = opts.models ?? [];
  }

  async listModels(): Promise<ModelOption[]> {
    const configured = this.fallbackModels.map((m) => ({ id: `${this.id}/${m}`, label: `${this.label} ${m}` }));
    if (configured.length) return configured;
    try {
      const res = await fetch(`${this.baseUrl}/models`, { headers: this.headers(), signal: AbortSignal.timeout(10_000) });
      if (!res.ok) return [];
      const body = (await res.json()) as { data?: { id: string }[] };
      return (body.data ?? [])
        .map((m) => m.id)
        .sort()
        .map((id) => ({ id: `${this.id}/${id}`, label: `${this.label} ${id}` }));
    } catch {
      return [];
    }
  }

  protected headers(): Record<string, string> {
    return this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {};
  }

  protected async post(path: string, body: unknown, signal: AbortSignal): Promise<ReadableStream<Uint8Array>> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      method: "POST",
      headers: { ...this.headers(), "content-type": "application/json", accept: "text/event-stream" },
      body: JSON.stringify(body),
      signal,
    });
    if (!res.ok || !res.body) {
      const text = await res.text().catch(() => "");
      let message = text.slice(0, 500);
      try {
        message = JSON.parse(text).error?.message ?? message;
      } catch {
        // not JSON
      }
      if (res.status === 401) message = `the API key was rejected (${message})`;
      throw new ProviderError(`${this.label} returned HTTP ${res.status}: ${message}`);
    }
    return res.body;
  }
}

/** Text of a stored tool_result block; images become a short note. */
export function toolResultText(block: any): string {
  const prefix = block.is_error ? "ERROR: " : "";
  if (typeof block.content === "string") return prefix + block.content;
  const parts = (block.content ?? []).map((c: any) =>
    c.type === "text" ? c.text : c.type === "browser_state" ? browserStateText(c) : "[image attached below]",
  );
  return prefix + parts.join("\n");
}

/** The tab list the Anthropic API would render from a browser_state block. */
export function browserStateText(b: any): string {
  const tabs = (b.tabs ?? []) as { tab_id: string; title: string; url: string; active?: boolean }[];
  const opened = ((b.state_changes ?? []) as { tab_id: string }[]).map((c) => c.tab_id);
  const lines = tabs.map(
    (t) => `  - ${t.tab_id}: "${t.title}" (${t.url})${t.active ? " (current)" : ""}${opened.includes(t.tab_id) ? " (just opened)" : ""}`,
  );
  return lines.length ? `Tabs:\n${lines.join("\n")}` : "No tabs open.";
}

export function toolResultImages(block: any): string[] {
  if (!Array.isArray(block.content)) return [];
  return block.content
    .filter((c: any) => c.type === "image" && c.source?.type === "base64")
    .map((c: any) => `data:${c.source.media_type};base64,${c.source.data}`);
}

/** A Claude compaction summary as plain text, so a bot can switch providers. */
export function compactionText(block: any): string {
  return block.type === "compaction" && block.content ? `Summary of the earlier conversation:\n${block.content}\n\n` : "";
}

export function parseArguments(args: string): unknown {
  if (!args) return {};
  try {
    return JSON.parse(args);
  } catch {
    return { __invalid_json: args };
  }
}
