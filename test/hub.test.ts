// The hub's books when a computer connects anew while its old connection still stands in
// them: the agent has dropped everything it was doing (it does when its connection breaks),
// and the server hears of the old socket's end only later, or never as "this one".

import { afterEach, beforeEach, expect, test } from "bun:test";
import type { ServerWebSocket } from "bun";
import { Store } from "../src/server/db.ts";
import { Events } from "../src/server/events.ts";
import { type ComputerSocketData, Hub } from "../src/server/hub.ts";
import { PROTOCOL_VERSION } from "../src/shared/protocol.ts";

let store: Store;
let hub: Hub;
let computerId: string;
let userId: string;

/** A computer's socket as the hub sees one: what was sent to it, and whether the hub closed it. */
function socket() {
  const sent: { t: string }[] = [];
  const state = { closed: false };
  const ws = {
    data: { computerId, userId },
    send: (text: string) => void sent.push(JSON.parse(text)),
    close: () => {
      state.closed = true;
    },
  } as unknown as ServerWebSocket<ComputerSocketData>;
  return { ws, sent, state };
}
const hello = { t: "hello", protocol: PROTOCOL_VERSION, info: {}, capabilities: {} };

beforeEach(() => {
  store = new Store(":memory:");
  hub = new Hub(store, new Events());
  userId = store.createUser("owner", "x", true).id;
  computerId = store.createComputer(userId, "laptop", "t").id;
});
afterEach(() => hub.stop());

test("a computer that connects anew ends what its old connection was doing: its views, and the tools that waited for it", async () => {
  const gone: string[] = [];
  hub.views = { computerGone: (id: string) => gone.push(`views ${id}`) } as unknown as Hub["views"];
  hub.tabs = { computerGone: (id: string) => gone.push(`tabs ${id}`) } as unknown as Hub["tabs"];
  hub.ways = { computerGone: (id: string) => gone.push(`ways ${id}`) } as unknown as Hub["ways"];
  const old = socket();
  hub.open(old.ws);
  hub.message(old.ws, JSON.stringify(hello));
  const waiting = hub.call({
    computerId,
    tool: "shell",
    input: { command: "sleep 60" },
    context: { botId: "b", workspace: "~" } as never,
    timeoutSeconds: 60,
  });
  // The same computer again, its old connection still standing here.
  const next = socket();
  hub.open(next.ws);
  expect(old.state.closed).toBe(true);
  // Its views, tabs and way checks ended with the old connection, once; the tool that waited is answered, not left waiting.
  expect(gone).toEqual([`views ${computerId}`, `tabs ${computerId}`, `ways ${computerId}`]);
  const result = await Promise.race([waiting, Bun.sleep(300).then(() => null)]);
  expect(JSON.stringify(result)).toContain("The computer disconnected before the tool finished");
  // The new connection is the computer's from here on, also when the old socket's end is heard later.
  hub.message(next.ws, JSON.stringify(hello));
  hub.close(old.ws);
  expect(gone.length).toBe(3);
  expect(hub.isOnline(computerId)).toBe(true);
});
