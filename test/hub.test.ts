// The hub's books when a computer connects anew while its old connection still stands in
// them: the agent has dropped everything it was doing (it does when its connection breaks),
// and the server hears of the old socket's end only later, or never as "this one".

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ServerWebSocket } from "bun";
import { Store } from "../src/server/db.ts";
import { Events } from "../src/server/events.ts";
import { type ComputerSocketData, Hub } from "../src/server/hub.ts";
import { saysComputerOff } from "../src/shared/computer-off.ts";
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

test("the running calls of one tool on a computer can be ended at once, the computer told; others go on", async () => {
  const s = socket();
  hub.open(s.ws);
  hub.message(s.ws, JSON.stringify(hello));
  const call = (tool: "desktop" | "shell") =>
    hub.call({ computerId, tool, input: {}, context: { botId: "b", workspace: "~" } as never, timeoutSeconds: 60 });
  const desktop = call("desktop");
  const shell = call("shell");
  const ids = s.sent.filter((m) => m.t === "tool.call").map((m) => m as unknown as { id: string; tool: string });
  hub.stopCalls(computerId, "desktop", "Stopped: taken over.");
  expect(await desktop).toMatchObject({ isError: true, content: [{ type: "text", text: "Stopped: taken over." }] });
  const cancels = s.sent.filter((m) => m.t === "tool.cancel") as unknown as { id: string }[];
  expect(cancels.map((c) => c.id)).toEqual(ids.filter((m) => m.tool === "desktop").map((m) => m.id));
  // The command still runs.
  const shellId = ids.find((m) => m.tool === "shell")!.id;
  hub.message(s.ws, JSON.stringify({ t: "tool.result", id: shellId, isError: false, content: [{ type: "text", text: "ok" }] }));
  expect((await shell).isError).toBe(false);
});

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

// A bot used its computer one second after the connection broke and was told the agent had to be started;
// it passed that on and stopped, while the agent was connecting again by itself (PLAN 158a).
describe("what a bot is told of a computer that is not connected", () => {
  const callShell = () =>
    hub.call({ computerId, tool: "shell", input: {}, context: { botId: "b", botName: "Bot", workspace: "~" }, timeoutSeconds: 60 });
  const told = async () => ((await callShell()).content[0] as { text: string }).text;
  const connectThenClose = (code?: number) => {
    const s = socket();
    hub.open(s.ws);
    hub.message(s.ws, JSON.stringify(hello));
    hub.close(s.ws, code);
  };

  test("its connection broke a moment ago: it comes back by itself, so the bot tries once more", async () => {
    // 4003: the server heard no heartbeat; 1006: the network.
    for (const code of [4003, 1006]) {
      connectThenClose(code);
      const text = await told();
      expect(text).toMatch(/^The computer "laptop" is offline \(its connection broke [01] s ago\)\. /);
      expect(text).toContain("Its OpenBot agent connects again by itself, usually within seconds: try once more shortly.");
      expect(text).not.toContain("start the OpenBot computer agent");
      // The chat still knows by these words that the bot needed its computer.
      expect(saysComputerOff(text)).toBe(true);
    }
  });

  test("its agent said goodbye, or it broke long ago: the user has to start it", async () => {
    connectThenClose(1000);
    expect(await told()).toContain("they need to start the OpenBot computer agent on it");
    connectThenClose(1006);
    (hub as unknown as { broke: Map<string, number> }).broke.set(computerId, Date.now() - 61_000);
    expect(await told()).toContain("they need to start the OpenBot computer agent on it");
  });
});
