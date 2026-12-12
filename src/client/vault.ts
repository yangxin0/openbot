// The vault in the apps' words: each kind's name and what its secret is called, what a use came to, and what
// saving an item sends. The web app's Vault and the phone's both say these.

import type { BotDTO, VaultItemDTO, VaultKind, VaultUseDTO } from "../shared/api.ts";

export const VAULT_KIND_LABEL: Record<VaultKind, string> = { login: "Login", secret: "Secret", note: "Note" };
export const SECRET_LABEL: Record<VaultKind, string> = { login: "Password", secret: "Value", note: "Note" };
const SECRET_FIELD = { login: "password", secret: "value", note: "text" } as const;

export const VAULT_OUTCOME: Record<VaultUseDTO["outcome"], string> = {
  allowed: "used (allowed without asking)",
  approved: "used after your approval",
  denied: "denied",
};

export const VAULT_POLICIES = [
  { value: "ask", title: "Ask me every time (recommended)" },
  { value: "allow", title: "Allow those bots without asking" },
] as const;

/** A login's line: "alex at https://bank.example.com". */
export const loginWords = (item: Pick<VaultItemDTO, "username" | "url">) =>
  `${item.username ?? "no username"}${item.url ? ` at ${item.url}` : ""}`;

/** "Writer and Ops may use it", or that none may. */
export function mayUseWords(item: Pick<VaultItemDTO, "botIds">, bots: BotDTO[]): string {
  const names = bots.filter((b) => item.botIds.includes(b.id)).map((b) => b.name);
  if (!names.length) return "No bot may use it yet.";
  return `${names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0]} may use it`;
}

/** What saving an item sends: its fields, and its secret only when one was typed (empty keeps it). */
export function vaultFields(
  kind: VaultKind,
  f: { name: string; url: string; username: string; secret: string; policy: "ask" | "allow"; botIds: string[] },
): Record<string, unknown> {
  const fields: Record<string, unknown> = { name: f.name, policy: f.policy, botIds: f.botIds };
  if (kind === "login") Object.assign(fields, { url: f.url.trim() || null, username: f.username.trim() || null });
  if (f.secret) fields[SECRET_FIELD[kind]] = f.secret;
  return fields;
}
