// One client for the web app and the phone app (PLAN 160a): src/client runs outside a browser when it is
// given a platform, as the phone app gives it. Here: no page, no cookie jar and no IndexedDB; the session
// travels in the headers of each request and of the live connection, the copy is kept in memory, and a
// WebSocket takes its headers third, as React Native's does. The client's own code uses no global that only a
// browser has (React Native's Hermes has no crypto, no window).

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { CopyStore, CopyWrite, PictureStore, SavedPicture } from "../src/client/history.ts";
import { chatKeys, KEEP } from "../src/client/history.ts";
import { setPlatform } from "../src/client/platform.ts";
import type { BotDTO } from "../src/shared/api.ts";
import { type FakeComputer, fakeComputer, waitFor } from "./fixtures/fake-computer.ts";

/** A copy kept in memory, with the same rules as the apps' (keys in order; a write is all or nothing). */
function memoryCopy() {
  const lists = new Map<string, unknown>();
  const messages = new Map<string, unknown>();
  const pictures = new Map<string, SavedPicture>();
  const inChat = (key: string, list: string, beforeId?: number) => {
    const { from, to } = chatKeys(list, beforeId);
    return key >= from && key < to;
  };
  const copy: CopyStore = {
    get: async <T>(key: string) => lists.get(key) as T | undefined,
    keys: async () => [...lists.keys()].sort(),
    all: async () => new Map([...lists].sort(([a], [b]) => (a < b ? -1 : 1))),
    async messages<T extends { id: number }>(list: string) {
      const keys = [...messages.keys()].filter((k) => inChat(k, list)).sort();
      return { messages: keys.slice(-KEEP).map((k) => messages.get(k) as T), more: keys.length > KEEP };
    },
    async write(w: CopyWrite) {
      for (const list of w.emptied ?? []) for (const k of [...messages.keys()]) if (inChat(k, list)) messages.delete(k);
      for (const [list, beforeId] of w.trimmed ?? [])
        for (const k of [...messages.keys()]) if (inChat(k, list, beforeId)) messages.delete(k);
      for (const [list, m] of w.messages ?? []) messages.set(`${list}|${String(m.id).padStart(15, "0")}`, m);
      for (const [key, value] of w.lists ?? []) lists.set(key, value);
      for (const key of w.gone ?? []) lists.delete(key);
      return true;
    },
    async clear() {
      lists.clear();
      messages.clear();
      pictures.clear();
    },
  };
  const saved: PictureStore = {
    get: async (key) => pictures.get(key),
    put: async (key, value) => pictures.set(key, value),
    deleteBefore: async (list, messageId) => {
      for (const k of [...pictures.keys()]) if (inChat(k, list, messageId)) pictures.delete(k);
    },
    keys: async () => [...pictures.keys()],
    delete: async (key) => pictures.delete(key),
  };
  return { copy, saved, lists, messages };
}

describe("the client outside a browser", () => {
  let f: FakeComputer;
  let writer: BotDTO;
  const kept = memoryCopy();
  const BunWebSocket = globalThis.WebSocket;
  /** Headers the live connection carried. */
  const socketHeaders: Record<string, string>[] = [];

  beforeAll(async () => {
    f = await fakeComputer();
    writer = await f.bot("Writer");
    const session = { cookie: f.cookie() };
    // React Native's WebSocket: (url, protocols, { headers }).
    class PhoneWebSocket extends BunWebSocket {
      constructor(url: string, _protocols?: undefined, options?: { headers: Record<string, string> }) {
        if (options) socketHeaders.push(options.headers);
        super(url, options as never);
      }
    }
    globalThis.WebSocket = PhoneWebSocket as typeof WebSocket;
    setPlatform({
      fetch: (path, init) => fetch(f.app.url + path, { ...init, headers: { ...(init?.headers as Record<string, string>), ...session } }),
      socket: () => ({ url: `${f.app.url.replace(/^http/, "ws")}/api/ws`, headers: session }),
      copy: kept.copy,
      pictures: kept.saved,
      setting: () => null,
      setSetting: () => {},
      looked: () => true,
      onBack: () => {},
      onNetwork: () => {},
      random: (count) => crypto.getRandomValues(new Uint8Array(count)),
      show: async (bytes, type) => `data:${type};base64,${Buffer.from(bytes).toString("base64")}`,
      unshow: () => {},
    });
  }, 60_000);

  afterAll(async () => {
    const { disconnectLive } = await import("../src/client/store.ts");
    disconnectLive();
    globalThis.WebSocket = BunWebSocket;
    await f?.stop();
  });

  test("signs in by the session in its headers, follows the changes live, sends, and keeps a copy", async () => {
    // The store reads its platform as it loads: imported only now.
    const store = await import("../src/client/store.ts");
    await store.loadSession();
    expect(store.getState().user?.username).toBe("owner");
    await store.loadAll();
    await waitFor(async () => store.getState().live && store.getState().bots.some((b) => b.id === writer.id));
    expect(socketHeaders.at(-1)?.cookie).toBe(f.cookie());

    // A message goes with its id; the bot's reply comes back over the live connection.
    await store.loadThread(writer.id, store.MAIN);
    store.sendMessage(writer.id, { text: "/say Hello from a phone." });
    const chat = () => store.getState().messages[store.tkey(writer.id, store.MAIN)] ?? [];
    await waitFor(async () => JSON.stringify(chat()).includes("Hello from a phone."), 20_000);
    await waitFor(async () => store.getState().outbox.length === 0);

    // The copy holds the chat and the number of the change it stands for.
    const user = store.getState().user?.id;
    await waitFor(async () => [...kept.messages.keys()].some((k) => k.startsWith(`${user}|bot|${writer.id}|${store.MAIN}|`)));
    expect(kept.lists.has("have")).toBe(true);
  }, 60_000);
});

test("the client's own code uses no global that only a browser has: each app gives those (platform.ts)", () => {
  const dir = join(import.meta.dir, "../src/client");
  const browserOnly = /\b(window|document|localStorage|sessionStorage|navigator|location|indexedDB|crypto)\s*\./;
  const found: string[] = [];
  for (const file of readdirSync(dir))
    readFileSync(join(dir, file), "utf8")
      .split("\n")
      .forEach((line, n) => {
        const code = line.replace(/\/\/.*$/, "").replace(/^\s*\*.*$/, "");
        if (browserOnly.test(code)) found.push(`${file}:${n + 1}: ${line.trim()}`);
      });
  expect(found).toEqual([]);
});
