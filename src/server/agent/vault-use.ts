// Vault placeholders in tool inputs: {{vault:<name>}} or {{vault:<name>.<field>}}.
// The model writes them; the server swaps in values only in the copy of the
// input it sends to the computer, after approval.

import type { VaultKind } from "../db.ts";

const PLACEHOLDER = /\{\{vault:([a-z0-9][a-z0-9_-]{0,47})(?:\.([a-z]+))?\}\}/g;

/** The fields of each kind; the first is used when a placeholder names none. */
export const VAULT_FIELDS: Record<VaultKind, string[]> = {
  login: ["password", "username", "url"],
  secret: ["value"],
  note: ["text"],
};

/** Fields that are secret (hidden in output); username and url are not. */
export const SECRET_FIELDS = new Set(["password", "value", "text"]);

export interface VaultRef {
  /** The placeholder as written. */
  raw: string;
  name: string;
  field: string | null;
}

/** Every distinct placeholder in the strings of a tool input. */
export function findPlaceholders(input: unknown): VaultRef[] {
  const found = new Map<string, VaultRef>();
  const walk = (v: unknown) => {
    if (typeof v === "string") {
      for (const m of v.matchAll(PLACEHOLDER)) if (!found.has(m[0])) found.set(m[0], { raw: m[0], name: m[1], field: m[2] ?? null });
    } else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(input);
  return [...found.values()];
}

/** A copy of the input with each placeholder replaced by its value. */
export function substitute<T>(input: T, values: Map<string, string>): T {
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return v.replace(PLACEHOLDER, (m) => values.get(m) ?? m);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(input) as T;
}
