// The three parts of a computer (desktop, browser, agents) and the switch its owner has for each.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { ApprovalDTO, MessageDTO } from "../src/shared/api.ts";
import { type FakeComputer, fakeComputer, waitFor } from "./fixtures/fake-computer.ts";

let f: FakeComputer;
beforeAll(async () => {
  f = await fakeComputer();
});
afterAll(() => f.stop());

const computer = async () => (await f.api("GET", "/api/computers")).body[0];
const parts = (p: object) => f.api("PATCH", `/api/computers/${f.computerId}`, { parts: p });
const lastResult = (botId: string) =>
  waitFor(async () => {
    const all = ((await f.api("GET", `/api/bots/${botId}/messages`)).body.messages as MessageDTO[])
      .flatMap((m) => m.content)
      .filter((b: any) => b.type === "tool_result");
    return all.at(-1) as any;
  });

describe("turning a part off", () => {
  test("no bot gets it, and the rest stays", async () => {
    expect(await computer()).toMatchObject({ off: [], capabilities: { browser: { engine: "chrome" } } });
    const r = await parts({ browser: false, agents: false });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ off: ["browser", "agents"], capabilities: { browser: null, acp: [], desktop: { driver: "xdotool" } } });
    const b = await f.bot("Off");
    await f.api("POST", `/api/bots/${b.id}/inbox`, { text: '/browse navigate {"url":"https://example.com"}' });
    const result = await lastResult(b.id);
    expect(result.is_error).toBe(true);
    expect(result.content[0].text).toContain("turned this off");
    expect(f.got.some((m) => m.t === "tool.call")).toBe(false);

    // Naming one leaves the others as they are.
    expect((await parts({ browser: true })).body.off).toEqual(["agents"]);
    expect((await parts({ agents: true })).body.off).toEqual([]);
    expect((await parts({ kitchen: true })).body.off).toEqual([]);
    expect((await parts({ browser: "no" })).status).toBe(400);
  });

  test("without the desktop nobody sees the screen, not even in a screenshot", async () => {
    const r = await parts({ desktop: false });
    expect(r.body.capabilities).toMatchObject({ desktop: null, tools: ["shell"] });
    await parts({ desktop: true });
  });

  test("whoever watches it stops, and a computer that comes back keeps the switch", async () => {
    const b = await f.bot("Watched");
    const heard: any[] = [];
    const open = () => {
      const ws = new WebSocket(`${f.app.url.replace("http", "ws")}/api/bots/${b.id}/view?source=browser`, {
        headers: { cookie: f.cookie(), origin: f.app.url },
      } as any);
      ws.onmessage = (ev) => heard.push(JSON.parse(String(ev.data)));
    };
    open();
    await waitFor(() => f.got.some((m) => m.t === "view.start" && m.botId === b.id));
    await parts({ browser: false });
    await waitFor(() => heard.some((m) => m.type === "end"));
    expect(heard.at(-1)).toMatchObject({ type: "end", reason: "The browser of this computer was turned off.", again: false });
    await f.disconnect();
    await f.connect();
    expect((await computer()).off).toEqual(["browser"]);
    heard.length = 0;
    open();
    await waitFor(() => heard.some((m) => m.type === "end"));
    await parts({ browser: true });
  });

  test("a part turned off while a card was open is not used after it", async () => {
    const b = await f.bot("Card");
    await f.api("POST", `/api/bots/${b.id}/inbox`, { text: '/desktop left_click {"coordinate":[10,10]}' });
    const card = await waitFor(async () => ((await f.api("GET", "/api/approvals")).body as ApprovalDTO[]).find((a) => a.botId === b.id));
    await parts({ desktop: false });
    f.got.length = 0;
    await f.api("PATCH", `/api/approvals/${card.id}`, { decision: "allow" });
    expect((await lastResult(b.id)).is_error).toBe(true);
    expect(f.got.some((m) => m.t === "tool.call")).toBe(false);
    await parts({ desktop: true });
  });

  test("another person's computer cannot be switched", async () => {
    const res = await fetch(`${f.app.url}/api/computers/${f.computerId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ parts: { browser: false } }),
    });
    expect(res.status).toBe(401);
    expect((await computer()).off).toEqual([]);
  });
});
