import type { ModelOption } from "../../../shared/api.ts";
import type { Config, ProviderConfig } from "../../config.ts";
import { ProxyRoute } from "../../proxy.ts";
import { AnthropicProvider } from "./anthropic.ts";
import { MockProvider } from "./mock.ts";
import { OpenAIChatProvider } from "./openai-chat.ts";
import { OpenAIResponsesProvider } from "./openai-responses.ts";
import { type ListedModel, type ModelProvider, ProviderError } from "./types.ts";

/**
 * A listed model, with whose it is and its own name: the chat's top row says the one, the picker's menu the other.
 * A provider that lists its models by id writes "<its name> <model>"; one that names them itself (Anthropic:
 * "Claude Opus 5.5") is taken at its word.
 */
function named(m: ListedModel, provider: string): ModelOption {
  const model = m.id.slice(m.id.indexOf("/") + 1);
  return { ...m, provider, name: m.label === `${provider} ${model}` ? model : m.label };
}

export function createProvider(p: ProviderConfig): ModelProvider {
  const label = p.label ?? p.id;
  const route = p.proxy ? new ProxyRoute(p.proxy) : undefined;
  switch (p.type) {
    case "anthropic":
      return new AnthropicProvider({
        id: p.id,
        label,
        apiKey: p.apiKey,
        authToken: p.authToken,
        profile: p.profile,
        baseURL: p.baseUrl,
        env: p.env,
        models: p.models,
        route,
      });
    case "openai-responses":
    case "openai-chat": {
      const opts = {
        id: p.id,
        label,
        baseUrl: p.baseUrl!,
        apiKey: p.apiKey,
        models: p.models,
        headers: p.headers,
        apiKeyHeader: p.apiKeyHeader,
        images: p.images,
        route,
      };
      return p.type === "openai-chat" ? new OpenAIChatProvider(opts) : new OpenAIResponsesProvider(opts);
    }
  }
}

/** All configured model providers. Model ids look like "<provider>/<model>". */
export class Models {
  private providers = new Map<string, ModelProvider>();
  private options: ModelOption[] = [];
  /** How each provider's last call went (the server console's overview). */
  readonly health = new Map<string, { ok: boolean; error: string | null; at: number }>();

  constructor(private config: Config) {
    for (const p of config.providers) this.add(createProvider(p));
    if (config.mockModel) this.add(new MockProvider());
  }

  /** Adds or replaces a provider (tests use this to inject fakes). */
  add(provider: ModelProvider) {
    this.providers.get(provider.id)?.close?.();
    this.providers.set(provider.id, provider);
  }

  /** Removes a provider added in the server console. */
  remove(id: string) {
    this.providers.get(id)?.close?.();
    this.providers.delete(id);
    this.health.delete(id);
  }

  /** The server stops: what the providers hold open may go. */
  close() {
    for (const p of this.providers.values()) p.close?.();
  }

  get(id: string): ModelProvider | undefined {
    return this.providers.get(id);
  }

  get providerIds(): string[] {
    return [...this.providers.keys()];
  }

  /** Providers with their labels. */
  get providerList(): { id: string; label: string }[] {
    return [...this.providers.values()].map((p) => ({ id: p.id, label: p.label }));
  }

  /** Records how a call to a provider went: null for success, else what failed. */
  note(providerId: string, error: string | null) {
    this.health.set(providerId, { ok: error === null, error, at: Date.now() });
  }

  /**
   * Asks every provider for its models. One that cannot be asked offers none and is
   * marked as failing with what it said; one that answered is marked as working.
   */
  async refresh(): Promise<void> {
    const lists = await Promise.all(
      [...this.providers.values()].map(async (p) => {
        try {
          const models = (await p.listModels()).map((m) => named(m, p.label));
          if (p.asksForModels) this.note(p.id, null);
          return models;
        } catch (err) {
          this.note(p.id, err instanceof Error ? err.message : String(err));
          return [];
        }
      }),
    );
    const seen = new Set<string>();
    const all: ModelOption[] = [];
    // A model an admin names by hand ("<provider>/<model>"): its provider is the one its id names, where the server has
    // it, and its own name is what follows the slash.
    const extra = this.config.extraModels.map((id): ModelOption => {
      const slash = id.indexOf("/");
      const owner = slash > 0 ? id.slice(0, slash) : id;
      return { id, label: id, provider: this.providers.get(owner)?.label ?? owner, name: id.slice(slash + 1) };
    });
    for (const opt of [...lists.flat(), ...extra]) {
      if (!seen.has(opt.id)) {
        seen.add(opt.id);
        all.push(opt);
      }
    }
    this.options = all;
  }

  list(): ModelOption[] {
    return this.options;
  }

  resolve(modelId: string): { provider: ModelProvider; model: string } {
    const slash = modelId.indexOf("/");
    if (slash > 0 && this.providers.has(modelId.slice(0, slash))) {
      return { provider: this.providers.get(modelId.slice(0, slash))!, model: modelId.slice(slash + 1) };
    }
    // A bare model name: guess the provider from the usual prefixes.
    const guess = modelId.startsWith("claude")
      ? "anthropic"
      : modelId.startsWith("grok")
        ? "xai"
        : /^(gpt|o\d)/.test(modelId)
          ? "openai"
          : null;
    if (this.providers.size === 0) {
      throw new ProviderError("This server has no model provider yet. An admin adds one in the server console, under Models.");
    }
    if (slash > 0) {
      throw new ProviderError(
        `The model "${modelId}" is not on this server: it has no provider "${modelId.slice(0, slash)}". Pick another model in the bot's settings.`,
      );
    }
    if (!guess)
      throw new ProviderError(`Unknown model "${modelId}". Use "<provider>/<model>" with one of: ${this.providerIds.join(", ")}.`);
    const provider = this.providers.get(guess);
    if (!provider) throw new ProviderError(`The model provider "${guess}" is not configured on this server (set its API key).`);
    return { provider, model: modelId };
  }
}
