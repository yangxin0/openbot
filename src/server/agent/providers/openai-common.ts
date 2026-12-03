import type { ModelOption } from "../../../shared/api.ts";
import type { ProxyRoute } from "../../proxy.ts";
import { ProviderError } from "./types.ts";

export interface OpenAIProviderOptions {
  id: string;
  label: string;
  baseUrl: string;
  apiKey?: string;
  /** Shown when the endpoint cannot list its models. */
  models?: string[];
  headers?: Record<string, string>;
  /** Send the key in this header instead of "Authorization: Bearer". */
  apiKeyHeader?: string;
  /** false: the models take no images; they get a text note instead. */
  images?: boolean;
  /** How it connects: through a proxy, or directly (the default). */
  route?: ProxyRoute;
}

/** What a text-only model gets in place of an image. */
/** What a service wrote when it refused, for the end of a sentence: " (Incorrect API key provided)". */
function said(text: string): string {
  let message = text.trim().slice(0, 200);
  try {
    const body = JSON.parse(text);
    message = String(body.error?.message ?? body.message ?? message).slice(0, 200);
  } catch {
    // not JSON
  }
  return message ? ` (${message.replace(/\.$/, "")})` : "";
}

export const NO_IMAGE_NOTE = "[An image was returned here, but this model cannot see images.]";

/** Shared parts of the two OpenAI API styles (Chat Completions and Responses). */
export abstract class OpenAIBase {
  readonly id: string;
  readonly label: string;
  protected baseUrl: string;
  protected apiKey: string | undefined;
  protected images: boolean;
  private fallbackModels: string[];
  private extraHeaders: Record<string, string>;
  private apiKeyHeader: string | undefined;
  private route: ProxyRoute | undefined;

  constructor(opts: OpenAIProviderOptions) {
    this.id = opts.id;
    this.label = opts.label;
    this.baseUrl = opts.baseUrl.replace(/\/+$/, "");
    this.apiKey = opts.apiKey;
    this.fallbackModels = opts.models ?? [];
    this.extraHeaders = opts.headers ?? {};
    this.apiKeyHeader = opts.apiKeyHeader;
    this.images = opts.images !== false;
    this.route = opts.route;
  }

  close() {
    this.route?.close();
  }

  private fetch(url: string, init: RequestInit): Promise<Response> {
    return (this.route?.fetch ?? fetch)(url, init);
  }

  get asksForModels(): boolean {
    return this.fallbackModels.length === 0;
  }

  /** What the service lists at /models, unless an admin wrote the list. */
  async listModels(): Promise<ModelOption[]> {
    const configured = this.fallbackModels.map((m) => ({ id: `${this.id}/${m}`, label: `${this.label} ${m}` }));
    if (configured.length) return configured;
    let res: Response;
    try {
      // A proxy has its time too (src/server/proxy.ts).
      res = await this.fetch(`${this.baseUrl}/models`, {
        headers: this.headers(),
        signal: AbortSignal.timeout(this.route ? 25_000 : 10_000),
      });
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      throw new ProviderError(`${this.label} could not be reached: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (!res.ok) throw new ProviderError(`${this.label} answered ${res.status}${said(await res.text().catch(() => ""))}`);
    const body = (await res.json().catch(() => null)) as { data?: { id: string }[] } | null;
    if (!Array.isArray(body?.data)) throw new ProviderError(`${this.label} did not answer with a list of models: check its address.`);
    return body.data
      .map((m) => m.id)
      .sort()
      .map((id) => ({ id: `${this.id}/${id}`, label: `${this.label} ${id}` }));
  }

  protected headers(): Record<string, string> {
    const auth = !this.apiKey ? {} : this.apiKeyHeader ? { [this.apiKeyHeader]: this.apiKey } : { authorization: `Bearer ${this.apiKey}` };
    return { ...this.extraHeaders, ...auth };
  }

  protected async post(path: string, body: unknown, signal: AbortSignal): Promise<ReadableStream<Uint8Array>> {
    const res = await this.fetch(`${this.baseUrl}${path}`, {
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
  const changes = (b.state_changes ?? []) as any[];
  const opened = changes.filter((c) => c.type === "tab_opened").map((c) => c.tab_id);
  const lines = tabs.map(
    (t) => `  - ${t.tab_id}: "${t.title}" (${t.url})${t.active ? " (current)" : ""}${opened.includes(t.tab_id) ? " (just opened)" : ""}`,
  );
  const files = changes.flatMap((c) => {
    const from = c.url ? ` from ${c.url}` : "";
    if (c.type === "download_started") return [`Download ${c.download_id} started${from}.`];
    if (c.type === "download_completed") {
      return [
        `Download ${c.download_id}${from} completed${c.path ? `, saved to ${c.path}` : ""}${c.size_bytes !== undefined ? ` (${c.size_bytes} bytes)` : ""}.`,
      ];
    }
    return c.type === "download_failed" ? [`Download ${c.download_id}${from} failed${c.error ? `: ${c.error}` : ""}.`] : [];
  });
  return [lines.length ? `Tabs:\n${lines.join("\n")}` : "No tabs open.", ...files].join("\n");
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
