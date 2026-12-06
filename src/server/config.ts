import { resolve } from "node:path";
import type { ProxySettings } from "./proxy.ts";

export { VERSION } from "../shared/version.ts";

export type ProviderType = "anthropic" | "openai-responses" | "openai-chat";

/** One model provider. Model ids are "<id>/<model>". */
export interface ProviderConfig {
  id: string;
  type: ProviderType;
  label?: string;
  baseUrl?: string;
  apiKey?: string;
  /** Anthropic only: a bearer token (ANTHROPIC_AUTH_TOKEN) or an `ant auth login` profile (ANTHROPIC_PROFILE). */
  authToken?: string;
  profile?: string;
  /** The environment variable that put this provider on the server (shown in the console). */
  env?: string;
  /** Read the key from this environment variable instead of writing it into OPENBOT_PROVIDERS. */
  apiKeyEnv?: string;
  /** Models to offer when the endpoint cannot list them. */
  models?: string[];
  /** OpenAI-compatible endpoints: extra request headers (for example OpenRouter's HTTP-Referer). */
  headers?: Record<string, string>;
  /** Send the key in this header instead of "Authorization: Bearer" (Azure: "api-key"). */
  apiKeyHeader?: string;
  /** false for models without vision: images become a short text note. */
  images?: boolean;
  /** Go there through this proxy (set in the server console). */
  proxy?: ProxySettings;
}

export interface Config {
  host: string;
  port: number;
  dataDir: string;
  dbPath: string;
  /** Public base URL (https://bots.example.com). Empty: derive from each request. */
  publicUrl: string;
  /** "first": only the first account may sign up; "open": anyone may. */
  signup: "first" | "open";
  /** OPENBOT_SIGNUP is set: the console shows the sign-up policy as fixed by the server. */
  signupFromEnv: boolean;
  tlsCert: string | null;
  tlsKey: string | null;
  /**
   * The UDP port of the relay, for live views whose two sides find no direct way
   * (OPENBOT_RELAY_PORT). null: the same number as `port`; "off": no relay.
   */
  relayPort: number | "off" | null;
  /**
   * The relay's TCP port, for a side on a network that lets no UDP through
   * (OPENBOT_RELAY_TCP_PORT). null: the number after `port`; "off": none.
   */
  relayTcpPort: number | "off" | null;
  defaultModel: string;
  /** OPENBOT_DEFAULT_MODEL is set: the console cannot change the default. */
  defaultModelFromEnv: boolean;
  providers: ProviderConfig[];
  extraModels: string[];
  mockModel: boolean;
  /** Folder with built computer-agent binaries, served at /download. */
  distDir: string;
  /** The Telegram Bot API (or a self-hosted Bot API server). */
  telegramApiBase: string;
  /** The Slack Web API. */
  slackApiBase: string;
  /** The contact in Web Push requests (mailto: or https:), so push services can reach the operator. */
  pushContact: string;
  /** Accept push endpoints on any host (tests); normally only the browsers' push services. */
  pushAnyEndpoint: boolean;
  /** Push to the iOS app: the .p8 key from Apple, its id, the team id and the app's bundle id. */
  apns: { keyFile: string; keyId: string; teamId: string; topic: string; host: string } | null;
  /** Push to the Android app: a Firebase service account file. */
  fcm: { serviceAccountFile: string; api: string } | null;
}

const PROVIDER_TYPES: ProviderType[] = ["anthropic", "openai-responses", "openai-chat"];

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const dataDir = resolve(env.OPENBOT_DATA ?? "./data");
  return {
    host: env.OPENBOT_HOST ?? "0.0.0.0",
    port: Number(env.OPENBOT_PORT ?? env.PORT ?? 8080),
    dataDir,
    dbPath: env.OPENBOT_DB ?? resolve(dataDir, "openbot.db"),
    publicUrl: (env.OPENBOT_PUBLIC_URL ?? "").replace(/\/+$/, ""),
    signup: env.OPENBOT_SIGNUP === "open" ? "open" : "first",
    signupFromEnv: env.OPENBOT_SIGNUP !== undefined && env.OPENBOT_SIGNUP !== "",
    tlsCert: env.OPENBOT_TLS_CERT ?? null,
    tlsKey: env.OPENBOT_TLS_KEY ?? null,
    relayPort: env.OPENBOT_RELAY_PORT === "off" ? "off" : env.OPENBOT_RELAY_PORT ? Number(env.OPENBOT_RELAY_PORT) : null,
    relayTcpPort: env.OPENBOT_RELAY_TCP_PORT === "off" ? "off" : env.OPENBOT_RELAY_TCP_PORT ? Number(env.OPENBOT_RELAY_TCP_PORT) : null,
    defaultModel: env.OPENBOT_DEFAULT_MODEL ?? "anthropic/claude-opus-5-5",
    defaultModelFromEnv: !!env.OPENBOT_DEFAULT_MODEL,
    providers: loadProviders(env),
    extraModels: (env.OPENBOT_MODELS ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    mockModel: env.OPENBOT_MOCK_MODEL === "1",
    distDir: resolve(env.OPENBOT_DIST ?? "./dist"),
    telegramApiBase: env.OPENBOT_TELEGRAM_API ?? "https://api.telegram.org",
    slackApiBase: env.OPENBOT_SLACK_API ?? "https://slack.com/api",
    pushContact:
      env.OPENBOT_PUSH_CONTACT ?? (env.OPENBOT_PUBLIC_URL?.startsWith("https://") ? env.OPENBOT_PUBLIC_URL : "mailto:openbot@localhost"),
    pushAnyEndpoint: env.OPENBOT_PUSH_ANY_ENDPOINT === "1",
    apns:
      env.OPENBOT_APNS_KEY_FILE && env.OPENBOT_APNS_KEY_ID && env.OPENBOT_APNS_TEAM_ID && env.OPENBOT_APNS_TOPIC
        ? {
            keyFile: env.OPENBOT_APNS_KEY_FILE,
            keyId: env.OPENBOT_APNS_KEY_ID,
            teamId: env.OPENBOT_APNS_TEAM_ID,
            topic: env.OPENBOT_APNS_TOPIC,
            host:
              env.OPENBOT_APNS_HOST ??
              (env.OPENBOT_APNS_SANDBOX === "1" ? "https://api.sandbox.push.apple.com" : "https://api.push.apple.com"),
          }
        : null,
    fcm: env.OPENBOT_FCM_SERVICE_ACCOUNT
      ? { serviceAccountFile: env.OPENBOT_FCM_SERVICE_ACCOUNT, api: env.OPENBOT_FCM_API ?? "https://fcm.googleapis.com" }
      : null,
  };
}

/**
 * Providers from shortcuts (ANTHROPIC_API_KEY, OPENAI_API_KEY, XAI_API_KEY)
 * plus OPENBOT_PROVIDERS, a JSON array of ProviderConfig. An entry in
 * OPENBOT_PROVIDERS replaces a shortcut provider with the same id.
 */
export function loadProviders(env: Record<string, string | undefined>): ProviderConfig[] {
  // A provider is on the server only when something real says so: a key, a token, a login
  // profile or an address. Nothing is listed "in case it works".
  const list: ProviderConfig[] = [];
  const anthropic = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_PROFILE", "ANTHROPIC_BASE_URL"].find((name) => env[name]);
  if (anthropic) {
    list.push({
      id: "anthropic",
      type: "anthropic",
      label: "Anthropic",
      apiKey: env.ANTHROPIC_API_KEY || undefined,
      authToken: env.ANTHROPIC_AUTH_TOKEN || undefined,
      profile: env.ANTHROPIC_PROFILE || undefined,
      baseUrl: env.ANTHROPIC_BASE_URL || undefined,
      env: anthropic,
    });
  }
  if (env.OPENAI_API_KEY || env.OPENAI_BASE_URL) {
    list.push({
      id: "openai",
      type: env.OPENAI_API === "chat" ? "openai-chat" : "openai-responses",
      label: env.OPENAI_LABEL ?? "OpenAI",
      baseUrl: env.OPENAI_BASE_URL || "https://api.openai.com/v1",
      apiKey: env.OPENAI_API_KEY || undefined,
      env: env.OPENAI_API_KEY ? "OPENAI_API_KEY" : "OPENAI_BASE_URL",
    });
  }
  if (env.XAI_API_KEY) {
    list.push({
      id: "xai",
      type: env.XAI_API === "responses" ? "openai-responses" : "openai-chat",
      label: "xAI",
      baseUrl: env.XAI_BASE_URL || "https://api.x.ai/v1",
      apiKey: env.XAI_API_KEY,
      env: "XAI_API_KEY",
    });
  }
  if (env.OPENBOT_PROVIDERS) {
    let extra: unknown;
    try {
      extra = JSON.parse(env.OPENBOT_PROVIDERS);
    } catch {
      throw new Error("OPENBOT_PROVIDERS is not valid JSON.");
    }
    if (!Array.isArray(extra)) throw new Error("OPENBOT_PROVIDERS must be a JSON array.");
    for (const raw of extra as ProviderConfig[]) {
      if (!raw || typeof raw.id !== "string" || !/^[a-z0-9][a-z0-9_-]*$/.test(raw.id)) {
        throw new Error(`OPENBOT_PROVIDERS: "${raw?.id}" is not a valid id (lowercase letters, digits, "-", "_").`);
      }
      if (!PROVIDER_TYPES.includes(raw.type)) {
        throw new Error(`OPENBOT_PROVIDERS: provider "${raw.id}" needs "type": one of ${PROVIDER_TYPES.join(", ")}.`);
      }
      if (raw.type !== "anthropic" && !raw.baseUrl) throw new Error(`OPENBOT_PROVIDERS: provider "${raw.id}" needs "baseUrl".`);
      if (raw.headers !== undefined && (typeof raw.headers !== "object" || Object.values(raw.headers).some((v) => typeof v !== "string"))) {
        throw new Error(`OPENBOT_PROVIDERS: "headers" of provider "${raw.id}" must map header names to strings.`);
      }
      if (raw.apiKeyHeader !== undefined && !/^[A-Za-z0-9-]+$/.test(String(raw.apiKeyHeader))) {
        throw new Error(`OPENBOT_PROVIDERS: "apiKeyHeader" of provider "${raw.id}" must be a header name.`);
      }
      if (raw.images !== undefined && typeof raw.images !== "boolean") {
        throw new Error(`OPENBOT_PROVIDERS: "images" of provider "${raw.id}" must be true or false.`);
      }
      const p: ProviderConfig = {
        ...raw,
        apiKey: raw.apiKey ?? (raw.apiKeyEnv ? env[raw.apiKeyEnv] : undefined),
        env: "OPENBOT_PROVIDERS",
        // Only the server console sets one.
        proxy: undefined,
      };
      const at = list.findIndex((x) => x.id === p.id);
      if (at >= 0) list[at] = p;
      else list.push(p);
    }
  }
  return list;
}
