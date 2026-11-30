import { resolve } from "node:path";

export { VERSION } from "../shared/version.ts";

export interface Config {
  host: string;
  port: number;
  dataDir: string;
  dbPath: string;
  /** Public base URL (https://bots.example.com). Empty: derive from each request. */
  publicUrl: string;
  /** "first": only the first account may sign up; "open": anyone may. */
  signup: "first" | "open";
  tlsCert: string | null;
  tlsKey: string | null;
  defaultModel: string;
  anthropicApiKey: string | undefined;
  anthropicBaseUrl: string | undefined;
  xaiApiKey: string | undefined;
  xaiBaseUrl: string;
  openaiApiKey: string | undefined;
  openaiBaseUrl: string | undefined;
  openaiLabel: string;
  extraModels: string[];
  mockModel: boolean;
  /** Folder with built computer-agent binaries, served at /download. */
  distDir: string;
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const dataDir = resolve(env.OPENBOT_DATA ?? "./data");
  const signup = env.OPENBOT_SIGNUP === "open" ? "open" : "first";
  return {
    host: env.OPENBOT_HOST ?? "0.0.0.0",
    port: Number(env.OPENBOT_PORT ?? env.PORT ?? 8080),
    dataDir,
    dbPath: env.OPENBOT_DB ?? resolve(dataDir, "openbot.db"),
    publicUrl: (env.OPENBOT_PUBLIC_URL ?? "").replace(/\/+$/, ""),
    signup,
    tlsCert: env.OPENBOT_TLS_CERT ?? null,
    tlsKey: env.OPENBOT_TLS_KEY ?? null,
    defaultModel: env.OPENBOT_DEFAULT_MODEL ?? "anthropic/claude-opus-5-5",
    anthropicApiKey: env.ANTHROPIC_API_KEY || undefined,
    anthropicBaseUrl: env.ANTHROPIC_BASE_URL || undefined,
    xaiApiKey: env.XAI_API_KEY || undefined,
    xaiBaseUrl: env.XAI_BASE_URL ?? "https://api.x.ai/v1",
    openaiApiKey: env.OPENAI_API_KEY || undefined,
    openaiBaseUrl: env.OPENAI_BASE_URL || undefined,
    openaiLabel: env.OPENAI_LABEL ?? "OpenAI",
    extraModels: (env.OPENBOT_MODELS ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    mockModel: env.OPENBOT_MOCK_MODEL === "1",
    distDir: resolve(env.OPENBOT_DIST ?? "./dist"),
  };
}
