// Leaving a server for another, and signing out (the client's store, as the phone app keeps several
// servers, each with its own copy): leaving saves what waits for the copy and keeps it; signing out
// deletes it. Both forget what is in memory, so the next account starts as at the app's start.

import { expect, test } from "bun:test";
import type { CopyWrite } from "../src/client/history.ts";
import { setPlatform } from "../src/client/platform.ts";
import type { BotDTO, UserDTO } from "../src/shared/api.ts";

const writes: CopyWrite[] = [];
const asked: string[] = [];
let cleared = 0;
setPlatform({
  fetch: async (path, init) => {
    asked.push(`${init?.method ?? "GET"} ${path}`);
    return new Response(null, { status: 204 });
  },
  socket: () => ({ url: "ws://127.0.0.1:9/none" }),
  copy: {
    get: async () => undefined,
    keys: async () => [],
    all: async () => new Map(),
    messages: async () => ({ messages: [], more: false }),
    write: async (w) => {
      writes.push(w);
      return true;
    },
    clear: async () => {
      cleared++;
    },
  },
  pictures: { get: async () => undefined, put: async () => {}, deleteBefore: async () => {}, keys: async () => [], delete: async () => {} },
  setting: () => null,
  setSetting: () => {},
  looked: () => true,
  onBack: () => {},
  onNetwork: () => {},
  random: (n) => new Uint8Array(n),
  show: async () => "",
  unshow: () => {},
});
const store = await import("../src/client/store.ts");

const user = { id: "u1", username: "alex", isAdmin: false } as UserDTO;
const writer = { id: "b1", name: "Writer" } as BotDTO;

test("leaving a server saves what waits for its copy, keeps the copy, and forgets the rest", () => {
  // A change the copy is to get a moment later.
  store.setState({ user, bots: [writer], memories: { b1: [] } });
  store.leaveServer();
  const session = writes.flatMap((w) => w.lists ?? []).find(([key]) => key === "session");
  expect(session?.[1]).toMatchObject({ user: { id: "u1" }, bots: [{ id: "b1" }] });
  expect(cleared).toBe(0);
  expect(store.getState()).toMatchObject({ user: undefined, bots: [], memories: {}, config: null, live: false });
});

test("signing out tells the server, deletes the copy and forgets the account", async () => {
  store.setState({ user, bots: [writer] });
  await store.signOut();
  expect(asked).toContain("DELETE /api/session");
  expect(cleared).toBe(1);
  expect(store.getState()).toMatchObject({ user: null, bots: [] });
});
