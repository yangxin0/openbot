// The server's model providers, as pi providers (`@earendil-works/pi-ai`): each one the admin set up (the
// environment, or the server console) becomes a pi provider with its own address, key, headers and proxy.
// Which models it offers is its own word: pi asks the provider's model list (`fetchModels`), unless an admin
// wrote the list; nothing comes from a list of ours or pi's (the canvas's console board, Models).

import {
  type Api,
  type ClientIdentity,
  createModels,
  createProvider,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  InMemoryCredentialStore,
  InMemoryModelsStore,
  type Model,
  type MutableModels,
} from "@earendil-works/pi-ai";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import { getBuiltinModels } from "@earendil-works/pi-ai/providers/all";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { ModelOption } from "../../shared/api.ts";
import type { Config, ProviderConfig, ProviderType } from "../config.ts";
import { ProxyRoute } from "../proxy.ts";
import { mockReply } from "./mock.ts";
import { ProviderError } from "./provider-error.ts";

export { ProviderError };

/** A model of a provider, as pi's provider factory takes it. */
type ProviderModel<T extends Api> = Parameters<typeof createProvider<T>>[0]["models"][number];

/** Requests say they come from OpenBot, and carry no attribution of pi's. */
export const IDENTITY: ClientIdentity = { userAgent: { custom: "OpenBot" }, attribution: null };

const API: Record<ProviderType, Api> = {
  anthropic: "anthropic-messages",
  "openai-responses": "openai-responses",
  "openai-chat": "openai-completions",
};

/** Where pi's catalog may describe a model a provider lists (what it can do, never whether it exists). */
const FAMILY: Record<ProviderType, string> = { anthropic: "anthropic", "openai-responses": "openai", "openai-chat": "openai" };

/** One configured provider. */
export interface ProviderEntry {
  readonly id: string;
  readonly label: string;
  readonly type: ProviderType | "mock";
  /** The API its models speak (pi's name). */
  readonly api: Api;
  /** Whether its models are asked of it (a real call that shows its key works), not written by an admin. */
  readonly asksForModels: boolean;
  /** The provider's proxy: every request and the model list go through it. */
  readonly route?: ProxyRoute;
  /** What pi reaches it with. */
  readonly pi: ReturnType<typeof createProvider>;
}

/** A model the server can use, with what a request needs to reach it. */
export interface Resolved {
  provider: ProviderEntry;
  model: Model<Api>;
  /** Per-request options: the proxy's fetch, when there is one. */
  fetch?: typeof fetch;
}

function said(body: string): string {
  try {
    const j = JSON.parse(body) as { error?: { message?: string } | string; message?: string };
    const m = typeof j.error === "string" ? j.error : (j.error?.message ?? j.message);
    return m ? ` (${String(m).slice(0, 200)})` : "";
  } catch {
    return body.trim() ? ` (${body.trim().slice(0, 200)})` : "";
  }
}

/** The model as pi needs it: the provider's id and name, and what pi's catalog knows it can do. */
export function piModel(
  provider: { id: string; type: ProviderType },
  baseUrl: string,
  id: string,
  name: string,
  images: boolean,
): ProviderModel<Api> {
  const known = [provider.id, FAMILY[provider.type]]
    .flatMap((p) => {
      try {
        return getBuiltinModels(p as never) as Model<Api>[];
      } catch {
        return [];
      }
    })
    .find((m) => m.id === id);
  return {
    id,
    name,
    api: API[provider.type],
    provider: provider.id,
    baseUrl,
    reasoning: known?.reasoning ?? false,
    ...(known?.thinkingLevelMap ? { thinkingLevelMap: known.thinkingLevelMap } : {}),
    input: images ? ["text", "image"] : ["text"],
    cost: known?.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: known?.contextWindow ?? 128_000,
    maxTokens: known?.maxTokens ?? 16_384,
  } as ProviderModel<Api>;
}

/** Builds a configured provider (the environment's or the console's). */
export function createProviderEntry(p: ProviderConfig): ProviderEntry {
  const label = p.label ?? p.id;
  if (p.type === "anthropic" && !p.apiKey && !p.authToken) {
    throw new ProviderError(`${label} needs an API key${p.profile ? " (an ant profile cannot be used)" : ""}.`);
  }
  const route = p.proxy ? new ProxyRoute(p.proxy) : undefined;
  const baseUrl = (p.baseUrl ?? (p.type === "anthropic" ? "https://api.anthropic.com" : "")).replace(/\/+$/, "");
  const images = p.images !== false;
  // How the key goes: Anthropic's own header, a bearer token, or a header the admin named (pi's own left out).
  // The admin's own headers go with it: pi sends the headers the key resolves to, not a provider's `headers`.
  const extra = p.type !== "anthropic" ? (p.headers ?? {}) : {};
  const auth =
    p.type === "anthropic"
      ? p.apiKey
        ? { apiKey: p.apiKey }
        : { apiKey: "unused", headers: { authorization: `Bearer ${p.authToken}`, "x-api-key": null } }
      : p.apiKeyHeader && p.apiKey
        ? { apiKey: "unused", headers: { ...extra, [p.apiKeyHeader]: p.apiKey, authorization: null } }
        : { apiKey: p.apiKey ?? "unused", ...(p.headers ? { headers: extra } : {}) };
  const listHeaders: Record<string, string> =
    p.type === "anthropic"
      ? { "anthropic-version": "2023-06-01", ...(p.apiKey ? { "x-api-key": p.apiKey } : { authorization: `Bearer ${p.authToken}` }) }
      : {
          ...(p.headers ?? {}),
          ...(p.apiKey ? (p.apiKeyHeader ? { [p.apiKeyHeader]: p.apiKey } : { authorization: `Bearer ${p.apiKey}` }) : {}),
        };
  const written = (p.models ?? []).map((id) => piModel({ id: p.id, type: p.type }, baseUrl, id, id, images));
  const get = route?.fetch ?? fetch;
  // The provider's own list: Anthropic's Models API (in pages, with its names), or an OpenAI-style /models.
  const fetchModels = async (): Promise<readonly ProviderModel<Api>[]> => {
    const out: ProviderModel<Api>[] = [];
    let after: string | null = null;
    for (;;) {
      const url =
        p.type === "anthropic"
          ? `${baseUrl}/v1/models?limit=100${after ? `&after_id=${encodeURIComponent(after)}` : ""}`
          : `${baseUrl}/models`;
      let res: Response;
      try {
        res = await get(url, { headers: listHeaders, signal: AbortSignal.timeout(route ? 25_000 : 15_000) });
      } catch (err) {
        if (err instanceof ProviderError) throw err;
        throw new ProviderError(`${label} could not be reached: ${err instanceof Error ? err.message : String(err)}`);
      }
      if (!res.ok) throw new ProviderError(`${label} answered ${res.status}${said(await res.text().catch(() => ""))}`);
      const body = (await res.json().catch(() => null)) as {
        data?: { id: string; display_name?: string }[];
        has_more?: boolean;
        last_id?: string;
      } | null;
      if (!Array.isArray(body?.data)) throw new ProviderError(`${label} did not answer with a list of models: check its address.`);
      for (const m of body.data) out.push(piModel({ id: p.id, type: p.type }, baseUrl, m.id, m.display_name ?? m.id, images));
      if (p.type !== "anthropic" || !body.has_more || !body.last_id) break;
      after = body.last_id;
    }
    return p.type === "anthropic" ? out : out.sort((a, b) => a.id.localeCompare(b.id));
  };
  const pi = createProvider({
    id: p.id,
    name: label,
    baseUrl,
    // The key is the admin's, never one pi finds elsewhere.
    auth: { apiKey: { name: label, resolve: async () => ({ auth }) } },
    models: written,
    ...(written.length ? {} : { fetchModels }),
    api: {
      [API[p.type]]:
        API[p.type] === "anthropic-messages"
          ? anthropicMessagesApi()
          : API[p.type] === "openai-responses"
            ? openAIResponsesApi()
            : openAICompletionsApi(),
    } as never,
  });
  return { id: p.id, label, type: p.type, api: API[p.type], asksForModels: written.length === 0, ...(route ? { route } : {}), pi };
}

/** The scripted model for tests and for trying OpenBot without a key (`OPENBOT_MOCK_MODEL=1`, "mock/scripted"). */
export function mockEntry(): ProviderEntry {
  const faux = fauxProvider({ provider: "mock", models: [{ id: "scripted", reasoning: false }], tokensPerSecond: 1200 });
  const step = (context: Parameters<typeof mockReply>[0]) => {
    // A reply is computed from the conversation, and the next one waits in the queue.
    faux.appendResponses([step as never]);
    const r = mockReply(context);
    if (r.kind === "fail") return fauxAssistantMessage([], { stopReason: "error", errorMessage: r.text });
    if (r.kind === "tool") return fauxAssistantMessage([fauxToolCall(r.name, r.input as never)], { stopReason: "toolUse" });
    return fauxAssistantMessage([fauxText(r.text)]);
  };
  faux.setResponses([step as never]);
  return { id: "mock", label: "Mock", type: "mock", api: faux.api, asksForModels: false, pi: faux.provider as never };
}

export class Models {
  /** pi's collection of the server's providers. */
  readonly pi: MutableModels = createModels({ identity: IDENTITY });
  private entries = new Map<string, ProviderEntry>();
  private options: ModelOption[] = [];
  /** How each provider's last call went (the server console's overview). */
  readonly health = new Map<string, { ok: boolean; error: string | null; at: number }>();

  constructor(private config: Config) {
    for (const p of config.providers) {
      try {
        this.add(createProviderEntry(p));
      } catch (err) {
        this.health.set(p.id, { ok: false, error: err instanceof Error ? err.message : String(err), at: Date.now() });
      }
    }
    if (config.mockModel) this.add(mockEntry());
  }

  /** Adds or replaces a provider. */
  add(entry: ProviderEntry) {
    this.entries.get(entry.id)?.route?.close();
    this.entries.set(entry.id, entry);
    this.pi.setProvider(entry.pi);
    if (this.made) this.register(this.made, entry);
  }

  /** Removes a provider added in the server console. */
  remove(id: string) {
    this.entries.get(id)?.route?.close();
    this.entries.delete(id);
    this.pi.deleteProvider(id);
    // It stays registered with the runtime, where it now refuses (`register`).
    this.health.delete(id);
  }

  private made: ModelRuntime | null = null;
  private making: Promise<ModelRuntime> | null = null;

  /**
   * pi's model runtime, which a bot's session (`@earendil-works/pi-coding-agent`) reaches models through:
   * every provider of the server, each request going through this registry (the admin's key and headers,
   * the provider's proxy, OpenBot's name). Keys and model lists stay in memory; it reads and writes no file.
   */
  runtime(): Promise<ModelRuntime> {
    this.making ??= ModelRuntime.create({
      credentials: new InMemoryCredentialStore(),
      modelsPath: null,
      modelsStore: new InMemoryModelsStore(),
      refreshOnCreate: false,
      allowModelNetwork: false,
    }).then((made) => {
      for (const e of this.entries.values()) this.register(made, e);
      this.made = made;
      return made;
    });
    return this.making;
  }

  private register(made: ModelRuntime, e: ProviderEntry) {
    made.registerProvider(e.id, {
      name: e.label,
      api: e.api,
      // pi needs a key named here; the request carries the admin's, from this registry's own provider.
      apiKey: "openbot",
      streamSimple: (model, context, options) => {
        const entry = this.entries.get(e.id);
        // Removed in the meantime: refused, so no provider of pi's own by that name takes its place.
        if (!entry) throw new ProviderError(`The model provider "${e.id}" is no longer on this server.`);
        // The runtime's key, headers and environment are its own (the placeholder above): left out.
        const { apiKey: _key, headers: _headers, env: _env, ...rest } = options ?? {};
        return this.pi.streamSimple(model, context as never, {
          ...rest,
          identity: IDENTITY,
          ...(entry.route ? { fetch: entry.route.fetch } : {}),
        });
      },
    });
  }

  /** The server stops: what the providers hold open may go. */
  close() {
    for (const e of this.entries.values()) e.route?.close();
  }

  get(id: string): ProviderEntry | undefined {
    return this.entries.get(id);
  }

  get providerIds(): string[] {
    return [...this.entries.keys()];
  }

  get providerList(): { id: string; label: string }[] {
    return [...this.entries.values()].map((e) => ({ id: e.id, label: e.label }));
  }

  /** Records how a call to a provider went: null for success, else what failed. */
  note(providerId: string, error: string | null) {
    this.health.set(providerId, { ok: error === null, error, at: Date.now() });
  }

  /** Asks every provider for its models; one that cannot be asked offers none and says why. */
  async refresh(): Promise<void> {
    const result = await this.pi.refresh();
    for (const e of this.entries.values()) {
      const error = result.errors.get(e.id);
      if (error) this.note(e.id, error.message);
      else if (e.asksForModels && e.type !== "mock") this.note(e.id, null);
    }
    const seen = new Set<string>();
    const all: ModelOption[] = [];
    const push = (o: ModelOption) => {
      if (seen.has(o.id)) return;
      seen.add(o.id);
      all.push(o);
    };
    for (const e of this.entries.values()) {
      // A provider that refuses offers none: pi keeps the list it had before, which is not real now.
      if (result.errors.has(e.id)) continue;
      for (const m of this.pi.getModels(e.id)) {
        push({ id: `${e.id}/${m.id}`, label: m.name === m.id ? `${e.label} ${m.id}` : m.name, provider: e.label, name: m.name });
      }
    }
    // A model an admin names by hand ("<provider>/<model>").
    for (const id of this.config.extraModels) {
      const slash = id.indexOf("/");
      const owner = slash > 0 ? id.slice(0, slash) : id;
      push({ id, label: id, provider: this.entries.get(owner)?.label ?? owner, name: id.slice(slash + 1) });
    }
    this.options = all;
  }

  list(): ModelOption[] {
    return this.options;
  }

  /** A bot's model ("<provider>/<model>") as pi needs it, with the provider's proxy. */
  resolve(modelId: string): Resolved {
    if (this.entries.size === 0) {
      throw new ProviderError("This server has no model provider yet. An admin adds one in the server console, under Models.");
    }
    const slash = modelId.indexOf("/");
    let provider = slash > 0 ? this.entries.get(modelId.slice(0, slash)) : undefined;
    if (!provider && slash > 0) {
      throw new ProviderError(
        `The model "${modelId}" is not on this server: it has no provider "${modelId.slice(0, slash)}". Pick another model in the bot's settings.`,
      );
    }
    if (!provider) {
      // A bare model name: its provider guessed from the usual prefixes.
      const guess = modelId.startsWith("claude")
        ? "anthropic"
        : modelId.startsWith("grok")
          ? "xai"
          : /^(gpt|o\d)/.test(modelId)
            ? "openai"
            : null;
      if (!guess)
        throw new ProviderError(`Unknown model "${modelId}". Use "<provider>/<model>" with one of: ${this.providerIds.join(", ")}.`);
      provider = this.entries.get(guess);
      if (!provider) throw new ProviderError(`The model provider "${guess}" is not configured on this server (set its API key).`);
    }
    const id = modelId.slice(slash + 1);
    // A model the list does not have (yet) is still asked for by name, as the provider calls it.
    const model =
      this.pi.getModel(provider.id, id) ??
      (provider.type === "mock"
        ? undefined
        : (piModel({ id: provider.id, type: provider.type }, provider.pi.baseUrl ?? "", id, id, true) as Model<Api>));
    if (!model) throw new ProviderError(`The model "${modelId}" is not on this server.`);
    return { provider, model, ...(provider.route ? { fetch: provider.route.fetch } : {}) };
  }
}
