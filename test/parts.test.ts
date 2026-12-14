// The three parts of a computer (desktop, browser, agents) and the switch its owner has for each.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { AgentRuns, taskTitle } from "../src/server/agent-runs.ts";
import { Store } from "../src/server/db.ts";
import type { AgentRunDTO, ApprovalDTO, BotDTO, MessageDTO } from "../src/shared/api.ts";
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
    const all = ((await f.api("GET", `/api/bots/${botId}/messages`)).body.messages as MessageDTO[]).filter((m) => m.role === "toolResult");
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

    two.send({ type: "offer", sdp: "v=0" });
    const video = (
      await waitFor(() => f.got.find((m) => m.t === "stream.offer" && m.view === starts(b.id).find((x) => x.tab === "tab-2").id))
    ).id;
    two.send({ type: "tab", tab: "tab-1" });
    await waitFor(() => two.last("started").tab === "tab-1");
    await waitFor(() => two.last("control")?.you === true);
    // Their video goes along, and the computer is told: what they held down on the tab before is let go there.
    const there = starts(b.id).find((m) => m.tab === "tab-1").id;
    await waitFor(() => f.got.some((m) => m.t === "stream.view" && m.id === video && m.view === there));
    expect(two.last("started").video).toBeUndefined();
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

describe("allowed on a site", () => {
  const tabs = [
    { id: "tab-1", title: "Notes", url: "https://docs.example/notes", active: true },
    { id: "tab-2", title: "Bank", url: "https://bank.example/pay" },
  ];
  const card = (botId: string) =>
    waitFor(async () => ((await f.api("GET", "/api/approvals")).body as ApprovalDTO[]).find((a) => a.botId === botId));
  const calls = () => f.got.filter((m) => m.t === "tool.call");
  let b: BotDTO;
  const ask = async (text: string) => {
    f.got.length = 0;
    await f.api("POST", `/api/bots/${b.id}/inbox`, { text });
  };

  // A script's actions as the computer is asked for them, without the read of the page after.
  // (Nor the look at what a card is about, which the computer answers with the element a ref is.)
  const acts = () => calls().filter((c) => c.input?.member !== "read_page" && c.input?.member !== "describe");
  // As a real computer, it names the element a ref is when asked (else no card is asked, and nothing is done).
  const named = { browser: { target: { role: "button", name: "Go" } } };
  const at = (url: string) => (call: any) =>
    call.input?.member === "describe" ? { text: "", meta: { url, ...named } } : { text: call.input?.member ?? call.tool, meta: { url } };

  test("each action of a script is about the site of the tab it acts on, asked right before it", async () => {
    b = await f.bot("Sites");
    f.onCall = at("https://docs.example/notes");
    f.send({ t: "browser.tabs", botId: b.id, tabs });
    await waitFor(() => f.app.tabs.of(b.id));
    f.app.store.addSiteGrant(b.id, "docs.example");
    await ask('/browse await navigate("https://docs.example/notes")');
    await lastResult(b.id);

    // Its own tab: allowed without a word, and for that site only.
    await ask("/browse await click(1)");
    expect(await waitFor(() => acts()[0])).toMatchObject({ site: "docs.example", input: { member: "left_click" } });
    await f.app.runner.idle(b.id);

    // Another tab, on another site: switching is a look; the click there is asked about that site.
    f.onCall = (call) =>
      at(
        call.input?.member === "switch_tab" || calls().some((c) => c.input?.member === "switch_tab")
          ? "https://bank.example/pay"
          : "https://docs.example/notes",
      )(call);
    await ask('/browse await switchTab("tab-2"); await click(1)');
    const asked = await card(b.id);
    expect(asked).toMatchObject({ group: "browser", site: "bank.example", input: { step: { do: "click", target: { ref: "ref_1" } } } });
    expect(asked.input.script).toBe('await switchTab("tab-2"); await click(1)');
    expect(acts().map((c) => c.input.member)).toEqual(["switch_tab"]);
    await f.api("PATCH", `/api/approvals/${asked.id}`, { decision: "allow" });
    expect(await waitFor(() => acts()[1])).toMatchObject({ site: "bank.example", input: { member: "left_click" } });
    await f.app.runner.idle(b.id);
    // Once is once.
    expect(f.app.store.siteGrants(b.id)).toEqual(["docs.example"]);
  }, 20_000);

  test("a page whose site is not known: the owner is asked, and a no ends the script", async () => {
    const fresh = await f.bot("Unknown");
    f.onCall = (call) =>
      call.input?.member === "describe" ? { text: "", meta: named as never } : { text: String(call.input?.member ?? call.tool) };
    f.got.length = 0;
    await f.api("POST", `/api/bots/${fresh.id}/inbox`, { text: "/browse await click(1); await click(2)" });
    const asked = await card(fresh.id);
    expect(asked).toMatchObject({ group: "browser", site: null });
    await f.api("PATCH", `/api/approvals/${asked.id}`, { decision: "deny" });
    await f.app.runner.idle(fresh.id);
    expect(acts()).toHaveLength(0);
    const result = await lastResult(fresh.id);
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("Stopped at action 1, click(1)");
    expect(result.browser.steps).toEqual([
      expect.objectContaining({ do: "click", error: expect.stringContaining("The user denied this action") }),
    ]);
  }, 20_000);

  test("what is allowed everywhere, or only looks, is not tied to a site", async () => {
    f.onCall = at("https://bank.example/pay");
    await ask("/browse await screenshot()");
    expect((await waitFor(() => acts()[0])).site).toBeUndefined();
    await f.app.runner.idle(b.id);
    await f.api("PATCH", `/api/bots/${b.id}`, { permissions: { browser: "allow" } });
    await ask("/browse await click(1)");
    expect((await waitFor(() => acts()[0])).site).toBeUndefined();
    await f.app.runner.idle(b.id);
    f.onCall = (call) => ({ text: `${call.tool} done` });
  }, 20_000);
});

describe("what a coding agent does", () => {
  const runs = async () => (await f.api("GET", `/api/computers/${f.computerId}/agent-runs`)).body as AgentRunDTO[];
  const call = () => waitFor(() => f.got.find((m) => m.t === "tool.call" && m.tool === "code_agent"));
  const begin = async (name: string) => {
    const b = await f.bot(name);
    f.got.length = 0;
    f.onCall = () => undefined;
    await f.api("POST", `/api/bots/${b.id}/inbox`, { text: "/code codex The login test fails. Find out why." });
    return { b, c: await call() };
  };
  const step = { id: "1", title: "bun test", kind: "execute", status: "running" };

  test("its owner follows the task to its end", async () => {
    const { b, c } = await begin("Follow");
    expect((await runs())[0]).toMatchObject({
      botId: b.id,
      agent: "codex",
      agentName: "Codex",
      title: "The login test fails. Find out why.",
      task: "The login test fails. Find out why.",
      folder: b.workspace,
      status: "working",
      steps: [],
      endedAt: null,
    });
    f.send({
      t: "agent.steps",
      id: c.id,
      reply: "Looking.",
      steps: [
        { ...step, status: "done" },
        { id: "2", title: "Edit", kind: "edit", status: "done", files: [{ path: "src/login.ts", added: 12, removed: -4 }] },
        { ...step, id: "3", status: "magic" },
        { nonsense: true },
      ],
    });
    const seen = await waitFor(async () => (await runs()).find((r) => r.botId === b.id && r.steps.length > 0));
    expect(seen.steps).toEqual([
      { id: "1", title: "bun test", kind: "execute", status: "done" },
      { id: "2", title: "Edit", kind: "edit", status: "done", files: [{ path: "src/login.ts", added: 12, removed: 0 }] },
      { id: "3", title: "bun test", kind: "execute", status: "running" },
    ]);
    f.send({ t: "agent.steps", id: c.id, reply: "Fixed.", steps: [{ ...step, status: "done" }] });
    f.send({ t: "tool.result", id: c.id, isError: false, content: [{ type: "text", text: "Fixed.\n\nActions: ..." }] });
    await waitFor(async () => (await runs())[0].status === "done");
    expect((await runs())[0]).toMatchObject({ status: "done", reply: "Fixed.", steps: [{ id: "1", status: "done" }] });
    const told = f.events.flatMap((e) => (e.type === "agent.run" && e.run.botId === b.id ? [e.run.status] : []));
    expect(told.at(0)).toBe("working");
    expect(told.at(-1)).toBe("done");
    // Only the newest task of a bot with an agent is listed.
    expect((await runs()).filter((r) => r.botId === b.id)).toHaveLength(1);
  });

  test("a task is called by its name, else by its first line", () => {
    expect(taskTitle("Fix the login test", "Long story")).toBe("Fix the login test");
    expect(taskTitle(undefined, "The test fails.\nFind out why.")).toBe("The test fails.");
    expect(taskTitle("", "x".repeat(80))).toBe(`${"x".repeat(59)}…`);
  });

  test("stopping it: the agent is told, its question closes, the bot hears why", async () => {
    const { b, c } = await begin("Stop");
    f.send({ t: "approval.request", id: "apr1", callId: c.id, group: "shell", title: "git push" });
    const card = await waitFor(async () => ((await f.api("GET", "/api/approvals")).body as ApprovalDTO[]).find((a) => a.botId === b.id));
    const run = (await runs())[0];
    // The question belongs to the task.
    expect(card).toMatchObject({ title: "git push", toolUseId: run.toolUseId });
    f.send({ t: "agent.steps", id: c.id, reply: "", steps: [step] });
    await waitFor(async () => (await runs())[0].steps.length);
    expect((await f.api("DELETE", `/api/agent-runs/${run.id}/work`)).status).toBe(204);
    await waitFor(() => f.got.some((m) => m.t === "tool.cancel" && m.id === c.id));
    expect((await f.api("GET", "/api/approvals")).body.some((a: ApprovalDTO) => a.botId === b.id)).toBe(false);
    const result = await lastResult(b.id);
    expect(result.content[0].text).toContain("Your user stopped the coding agent");
    expect((await runs())[0]).toMatchObject({ status: "stopped", reply: "Stopped by you.", steps: [{ status: "failed" }] });
    expect((await f.api("DELETE", `/api/agent-runs/${run.id}/work`)).status).toBe(409);
    expect((await f.api("DELETE", "/api/agent-runs/nope/work")).status).toBe(404);
  });

  test("turning agents off stops them, and a failure says why", async () => {
    const off = await begin("AgentsOff");
    await parts({ agents: false });
    await waitFor(() => f.got.some((m) => m.t === "tool.cancel" && m.id === off.c.id));
    await waitFor(async () => (await runs())[0].status === "stopped");
    await parts({ agents: true });

    const bad = await begin("Fails");
    f.send({ t: "tool.result", id: bad.c.id, isError: true, content: [{ type: "text", text: "The codex agent stopped unexpectedly." }] });
    await waitFor(async () => (await runs())[0].status === "failed");
    expect((await runs())[0].reply).toBe("The codex agent stopped unexpectedly.");

    const lost = await begin("Lost");
    await f.disconnect();
    await waitFor(async () => (await runs()).find((r) => r.botId === lost.b.id)?.status === "failed");
    await f.connect();
    f.onCall = (c) => ({ text: `${c.tool} done` });
  });

  test("a server that starts again knows that nothing is running any more", () => {
    const store = new Store(":memory:");
    const user = store.createUser("u", "x", true);
    const computer = store.createComputer(user.id, "c", "t");
    const b = store.createBot({
      user_id: user.id,
      computer_id: computer.id,
      name: "B",
      color: "#000",
      instructions: "",
      model: "m",
      effort: "high",
      workspace: "~",
      perm_shell: "ask",
      perm_write: "ask",
    });
    const row = store.createAgentRun({
      bot_id: b.id,
      computer_id: computer.id,
      agent: "codex",
      agent_name: "Codex",
      thread_id: "main",
      tool_use_id: "t",
      title: "x",
      task: "x",
      folder: "~/x",
    });
    new AgentRuns(store, f.app.events);
    expect(store.agentRun(row.id)).toMatchObject({ status: "failed", reply: "The server stopped while it worked." });
    store.close();
  });
});

describe("turning a part off", () => {
  test("no bot gets it, and the rest stays", async () => {
    expect(await computer()).toMatchObject({ off: [], capabilities: { browser: { engine: "chrome" } } });
    const r = await parts({ browser: false, agents: false });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ off: ["browser", "agents"], capabilities: { browser: null, acp: [], desktop: { driver: "x11" } } });
    const b = await f.bot("Off");
    f.got.length = 0;
    await f.api("POST", `/api/bots/${b.id}/inbox`, { text: '/browse navigate {"url":"https://example.com"}' });
    const result = await lastResult(b.id);
    expect(result.isError).toBe(true);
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
    await f.api("POST", `/api/bots/${b.id}/inbox`, { text: "/desktop save a file" });
    const card = await waitFor(async () => ((await f.api("GET", "/api/approvals")).body as ApprovalDTO[]).find((a) => a.botId === b.id));
    await parts({ desktop: false });
    f.got.length = 0;
    await f.api("PATCH", `/api/approvals/${card.id}`, { decision: "allow" });
    expect((await lastResult(b.id)).isError).toBe(true);
    expect(f.got.some((m) => m.t === "tool.call")).toBe(false);
    await parts({ desktop: true });
  });

  test("apps get a computer without Cua Driver's tool definitions, which are for bots alone", async () => {
    const c = await computer();
    expect(c.capabilities.desktop).toMatchObject({ driver: "x11" });
    expect(c.capabilities.desktop).not.toHaveProperty("tools");
    expect(c.capabilities.desktop).not.toHaveProperty("guide");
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
