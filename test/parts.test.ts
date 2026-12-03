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

/** A watcher of a bot's browser, and what it was told. */
async function watch(botId: string, tab = "") {
  const got: any[] = [];
  const ws = new WebSocket(`${f.app.url.replace("http", "ws")}/api/bots/${botId}/view?source=browser${tab ? `&tab=${tab}` : ""}`, {
    headers: { cookie: f.cookie(), origin: f.app.url },
  } as any);
  ws.onmessage = (ev) => got.push(JSON.parse(String(ev.data)));
  await waitFor(() => got.some((m) => m.type === "started"));
  return {
    ws,
    got,
    send: (m: object) => ws.send(JSON.stringify(m)),
    last: (type: string) => got.findLast((m) => m.type === type),
    close: () => ws.close(),
  };
}
const starts = (botId: string) => f.got.filter((m) => m.t === "view.start" && m.botId === botId);

describe("a bot's tabs", () => {
  const tabs = [
    { id: "tab-1", title: "Notes", url: "https://docs.example/notes", active: true },
    { id: "tab-2", title: "Inbox", url: "https://mail.example/", needs: "dialog" },
  ];

  test("its owner sees them, cleaned, and hears when they change", async () => {
    const b = await f.bot("Tabs");
    const read = async () => (await f.api("GET", `/api/bots/${b.id}/browser`)).body.tabs;
    expect(await read()).toBeNull();
    f.send({ t: "browser.tabs", botId: b.id, tabs: [...tabs, { id: "../x", title: "no" }, { id: "tab-3", title: 5, needs: "money" }] });
    await waitFor(read);
    expect(await read()).toEqual([...tabs, { id: "tab-3", title: "", url: "" }]);
    const heard = () => f.events.filter((e) => e.type === "browser.tabs" && e.botId === b.id);
    expect(heard()).toHaveLength(1);
    // The same again is no news; a closed browser is.
    f.send({ t: "browser.tabs", botId: b.id, tabs: [...tabs, { id: "tab-3", title: "", url: "" }] });
    f.send({ t: "browser.tabs", botId: b.id, tabs: null });
    await waitFor(() => heard().length === 2);
    expect(await read()).toBeNull();
  });

  test("values from the vault are hidden in titles and addresses", async () => {
    await f.api("POST", "/api/vault", { name: "shop-code", kind: "secret", value: "hunter2hunter2" });
    const b = await f.bot("Vault");
    f.send({
      t: "browser.tabs",
      botId: b.id,
      tabs: [{ id: "tab-1", title: "hunter2hunter2", url: "https://x.example/?t=hunter2hunter2" }],
    });
    const seen = await waitFor(async () => (await f.api("GET", `/api/bots/${b.id}/browser`)).body.tabs);
    expect(JSON.stringify(seen)).not.toContain("hunter2");
    expect(seen[0].title).toContain("vault:shop-code");
  });

  test("a computer that goes takes its tabs along", async () => {
    const b = await f.bot("Gone");
    f.send({ t: "browser.tabs", botId: b.id, tabs });
    await waitFor(async () => (await f.api("GET", `/api/bots/${b.id}/browser`)).body.tabs);
    await f.disconnect();
    expect((await f.api("GET", `/api/bots/${b.id}/browser`)).body.tabs).toBeNull();
    await f.connect();
  });

  test("looking at a tab does not move the bot or who else watches", async () => {
    const b = await f.bot("Look");
    f.send({ t: "browser.tabs", botId: b.id, tabs });
    await waitFor(() => f.app.tabs.of(b.id));
    const one = await watch(b.id);
    const two = await watch(b.id);
    expect(starts(b.id)).toHaveLength(1);
    two.send({ type: "tab", tab: "tab-2" });
    await waitFor(() => starts(b.id).length === 2);
    expect(starts(b.id)[1]).toMatchObject({ tab: "tab-2" });
    expect(two.last("started")).toMatchObject({ tab: "tab-2" });
    expect(one.last("started")).toMatchObject({ tab: null });
    // A tab that is not there, or is no tab, is not looked at.
    two.send({ type: "tab", tab: "tab-9" });
    // The tab closes: whoever looked at it follows the bot again.
    f.send({ t: "browser.tabs", botId: b.id, tabs: [tabs[0]] });
    await waitFor(() => two.last("started").tab === null);
    const stopped = f.got.filter((m) => m.t === "view.stop").map((m) => m.id);
    expect(stopped).toContain(starts(b.id)[1].id);
    expect(starts(b.id)).toHaveLength(2);
    one.close();
    two.close();
  });

  test("in control: one person for all tabs, who takes control along and uses the tabs", async () => {
    const b = await f.bot("Control");
    f.send({ t: "browser.tabs", botId: b.id, tabs });
    await waitFor(() => f.app.tabs.of(b.id));
    const one = await watch(b.id);
    const two = await watch(b.id, "tab-2");
    const control = () => f.got.filter((m) => m.t === "browser.control" && m.botId === b.id).map((m) => m.on);

    // Not without control.
    two.send({ type: "tab.close", tab: "tab-1" });
    two.send({ type: "control", take: true });
    await waitFor(() => two.last("control")?.you === true);
    expect(one.last("control")).toMatchObject({ you: false, held: true });
    one.send({ type: "control", take: true });
    expect(f.app.views.controlled(b.id, "browser")).toBe(true);

    two.send({ type: "input", input: { kind: "down", x: 1, y: 2 } });
    two.send({ type: "tab", tab: "tab-1" });
    await waitFor(() => two.last("started").tab === "tab-1");
    await waitFor(() => two.last("control")?.you === true);
    // The button held on the tab before was let go there.
    const before = starts(b.id).find((m) => m.tab === "tab-2").id;
    await waitFor(() => f.got.some((m) => m.t === "view.input" && m.id === before && m.input.kind === "up"));
    expect(f.app.views.controlled(b.id, "browser")).toBe(true);

    two.send({ type: "tab.go", url: "https://example.com/" });
    two.send({ type: "tab.new" });
    two.send({ type: "tab.close", tab: "tab-2" });
    two.send({ type: "tab.close", tab: "no" });
    const here = starts(b.id).find((m) => m.tab === "tab-1").id;
    await waitFor(() => f.got.filter((m) => m.t === "view.tab").length === 3);
    expect(f.got.filter((m) => m.t === "view.tab")).toEqual([
      { t: "view.tab", id: here, action: "go", url: "https://example.com/" },
      { t: "view.tab", id: here, action: "new" },
      { t: "view.tab", id: here, action: "close", tab: "tab-2" },
    ]);
    // The tab they opened is the one they look at.
    f.send({ t: "browser.tabs", botId: b.id, tabs: [...tabs, { id: "tab-7", title: "", url: "about:blank" }] });
    await waitFor(() => two.last("started").tab === "tab-7");
    await waitFor(() => two.last("control")?.you === true);
    // The computer heard of it once: it tells the bot what changed only at the end.
    expect(control()).toEqual([true]);
    two.send({ type: "control", take: false });
    await waitFor(() => control().length === 2);
    expect(control()).toEqual([true, false]);
    expect(one.last("control")).toMatchObject({ held: false });
    one.close();
    two.close();
  });

  test("opening the browser from the card", async () => {
    const b = await f.bot("Opens");
    f.got.length = 0;
    const r = await f.api("POST", `/api/bots/${b.id}/browser`);
    expect(r.status).toBe(201);
    expect(f.got.find((m) => m.t === "tool.call")).toMatchObject({ tool: "browser", input: { member: "list_tabs" } });
    f.onCall = () => ({ text: "Could not start the browser: no display", isError: true });
    expect(await f.api("POST", `/api/bots/${b.id}/browser`)).toEqual({
      status: 502,
      body: { error: "Could not start the browser: no display" },
    });
    f.onCall = (call) => ({ text: `${call.tool} done` });
    await parts({ browser: false });
    expect((await f.api("POST", `/api/bots/${b.id}/browser`)).status).toBe(409);
    await parts({ browser: true });
  });
});

describe("turning a part off", () => {
  test("no bot gets it, and the rest stays", async () => {
    expect(await computer()).toMatchObject({ off: [], capabilities: { browser: { engine: "chrome" } } });
    const r = await parts({ browser: false, agents: false });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ off: ["browser", "agents"], capabilities: { browser: null, acp: [], desktop: { driver: "xdotool" } } });
    const b = await f.bot("Off");
    f.got.length = 0;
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
