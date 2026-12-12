// What the apps say about a vault item and what saving one sends (src/client/vault.ts), the same in the web
// app and on the phone.

import { expect, test } from "bun:test";
import { loginWords, mayUseWords, vaultFields } from "../src/client/vault.ts";
import type { BotDTO } from "../src/shared/api.ts";

const bots = [
  { id: "b1", name: "Writer" },
  { id: "b2", name: "Ops" },
  { id: "b3", name: "Notes" },
] as BotDTO[];
const empty = { name: "bank", url: "", username: "", secret: "", policy: "ask" as const, botIds: [] };

test("a login's line and who may use an item", () => {
  expect(loginWords({ username: "alex", url: "https://bank.example.com" })).toBe("alex at https://bank.example.com");
  expect(loginWords({ username: null, url: null })).toBe("no username");
  expect(mayUseWords({ botIds: [] }, bots)).toBe("No bot may use it yet.");
  expect(mayUseWords({ botIds: ["b1"] }, bots)).toBe("Writer may use it");
  expect(mayUseWords({ botIds: ["b1", "b2", "b3"] }, bots)).toBe("Writer, Ops and Notes may use it");
});

test("saving sends a login's website and username, and the secret only when one was typed", () => {
  expect(vaultFields("login", { ...empty, url: " ", username: "alex", botIds: ["b1"] })).toEqual({
    name: "bank",
    policy: "ask",
    botIds: ["b1"],
    url: null,
    username: "alex",
  });
  expect(vaultFields("secret", { ...empty, name: "token", url: "x", secret: "s3cret", policy: "allow" })).toEqual({
    name: "token",
    policy: "allow",
    botIds: [],
    value: "s3cret",
  });
  expect(vaultFields("note", { ...empty, secret: "line" })).toMatchObject({ text: "line" });
  expect(vaultFields("login", { ...empty, secret: "pw" })).toMatchObject({ password: "pw" });
});
