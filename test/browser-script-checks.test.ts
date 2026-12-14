// What still checks each action of a bot's browser script (src/server/agent/runner.ts, `onComputer`): a card
// names the element the computer says a ref is, and the action is done only on that one; someone else's request
// asks for each action, as each call did; a vault value is filled in on the computer after its yes and shown
// nowhere else. A computer the test plays answers.

import { afterAll, beforeAll, expect, test } from "bun:test";
import type { ApprovalDTO, MessageDTO } from "../src/shared/api.ts";
import type { ToolCallMessage } from "../src/shared/protocol.ts";
import { type FakeComputer, fakeComputer, waitFor } from "./fixtures/fake-computer.ts";

let f: FakeComputer;
beforeAll(async () => {
  f = await fakeComputer();
});
afterAll(() => f.stop());

const url = "https://shop.example/order";
const cards = async (botId: string) => ((await f.api("GET", "/api/approvals")).body as ApprovalDTO[]).filter((a) => a.botId === botId);
const card = (botId: string) => waitFor(async () => (await cards(botId))[0], 10_000);
const decide = (a: ApprovalDTO, decision: string) => f.api("PATCH", `/api/approvals/${a.id}`, { decision });
const calls = () => f.got.filter((m): m is ToolCallMessage => m.t === "tool.call");
const asked = (member: string) => calls().find((c) => c.input?.member === member);
const idle = (botId: string) => waitFor(async () => (await f.api("GET", `/api/bots/${botId}`)).body.state === "idle", 10_000);
const lastResult = async (botId: string) =>
  ((await f.api("GET", `/api/bots/${botId}/messages`)).body.messages as MessageDTO[]).filter((m) => m.role === "toolResult").at(-1);

/** The page has a "Keep plan" button as ref_12 when read; asked about it now, the computer says it is "Delete account". */
function answers(call: ToolCallMessage) {
  const member = String(call.input?.member);
  const meta = (browser?: object) => ({ url, ...(browser ? { browser } : {}) }) as { url: string };
  if (member === "read_page") return { text: '- button "Keep plan" [ref_12]\n- textbox "PIN" [ref_4]', meta: meta() };
  if (member === "describe") {
    const ref = (call.input?.input as { target?: { ref?: string } })?.target?.ref;
    return {
      text: "",
      meta: meta({ target: ref === "ref_4" ? { role: "textbox", name: "PIN" } : { role: "button", name: "Delete account" } }),
    };
  }
  return { text: member, meta: meta() };
}

test("a card names what the computer says the ref is now, and the action is done only on that element", async () => {
  const b = await f.bot("Namer");
  f.onCall = answers;
  f.got.length = 0;
  await f.api("POST", `/api/bots/${b.id}/inbox`, { text: "/browse await snapshot(); await click(12)" });
  const first = await card(b.id);
  expect(first).toMatchObject({ group: "browser", site: "shop.example" });
  // Not the label the bot read before: what the ref is on the page now.
  expect((first.input.step as { target?: unknown }).target).toEqual({ ref: "ref_12", role: "button", name: "Delete account" });
  expect(asked("left_click")).toBeUndefined();
  await decide(first, "allow");
  await idle(b.id);
  expect(asked("left_click")?.input).toMatchObject({
    member: "left_click",
    input: { target: { type: "ref", ref: "ref_12" }, expect: { role: "button", name: "Delete account" } },
  });
  expect(asked("left_click")?.site).toBe("shop.example");
  // Allowed everywhere: no card, so no look first, and no element to hold the action to.
  await f.api("PATCH", `/api/bots/${b.id}`, { permissions: { browser: "allow" } });
  f.got.length = 0;
  await f.api("POST", `/api/bots/${b.id}/inbox`, { text: "/browse await click(12)" });
  await idle(b.id);
  expect(asked("describe")).toBeUndefined();
  expect(asked("left_click")?.input).not.toHaveProperty("input.expect");
}, 30_000);

test("an element that changed or went since the read is not asked about: the action stops at once, saying why", async () => {
  const b = await f.bot("Changed");
  f.onCall = (call) => {
    const member = String(call.input?.member);
    if (member === "describe")
      return {
        text: "Error: ref_12 is not on the page now: it changed or went since the page was read. Read the page again.",
        isError: true,
        meta: { url, browser: { why: "gone" } } as { url: string },
      };
    return answers(call);
  };
  f.got.length = 0;
  await f.api("POST", `/api/bots/${b.id}/inbox`, { text: "/browse await snapshot(); await click(12)" });
  await idle(b.id);
  expect(await cards(b.id)).toEqual([]);
  expect(asked("left_click")).toBeUndefined();
  const result = await lastResult(b.id);
  expect(result?.content.map((c: { text?: string }) => c.text).join("\n")).toContain("ref_12 is not on the page now");
}, 30_000);

test("an element the computer could not name is not asked about either: no card shows the bot's old reading", async () => {
  const b = await f.bot("Unread");
  for (const fails of [
    { text: "Error: The page did not answer in time.", isError: true, meta: { url } as { url: string } },
    { text: "", meta: { url } as { url: string } },
  ]) {
    f.onCall = (call) => (String(call.input?.member) === "describe" ? fails : answers(call));
    f.got.length = 0;
    await f.api("POST", `/api/bots/${b.id}/inbox`, { text: "/browse await snapshot(); await click(12)" });
    await idle(b.id);
    expect(await cards(b.id)).toEqual([]);
    expect(asked("left_click")).toBeUndefined();
    const said = (await lastResult(b.id))?.content.map((c: { text?: string }) => c.text).join("\n");
    expect(said).toContain("ref_12 could not be named");
  }
}, 30_000);

test("someone else's script asks its owner for each action, named, and a yes covers that action only", async () => {
  const b = await f.bot("Asked");
  f.onCall = answers;
  f.got.length = 0;
  f.app.runner.submit(f.app.store.bot(b.id)!, "/browse await navigate('https://shop.example/order'); await click(12)", {
    source: "channel",
    directedBy: "alice",
  });
  const go = await card(b.id);
  expect(go).toMatchObject({ group: "others", title: "alice asks Asked: Go to shop.example/order" });
  expect(calls()).toHaveLength(0);
  await decide(go, "allow");
  const press = await waitFor(async () => (await cards(b.id)).find((a) => a.id !== go.id), 10_000);
  expect(press).toMatchObject({ group: "others", title: "alice asks Asked: Press “Delete account” on shop.example" });
  expect(calls().map((c) => c.input?.member)).toEqual(["navigate", "describe"]);
  await decide(press, "allow");
  // Even the page read after the script is asked for: what it shows would go to whoever asked.
  const read = await waitFor(async () => (await cards(b.id)).find((a) => a.id !== press.id && a.id !== go.id), 10_000);
  expect(read.title).toBe("alice asks Asked: Read the page on shop.example");
  await decide(read, "deny");
  await idle(b.id);
  expect(calls().map((c) => c.input?.member)).toEqual(["navigate", "describe", "left_click"]);
  const result = await lastResult(b.id);
  expect(result?.content.map((c: { text?: string }) => c.text).join("\n")).toContain("The page could not be read afterwards");
}, 30_000);

test("a vault value in a script is filled in on the computer after its yes, and shown nowhere else", async () => {
  const b = await f.bot("Vaulted");
  await f.api("PATCH", `/api/bots/${b.id}`, { permissions: { browser: "allow" } });
  const secret = "4711-not-for-models";
  expect((await f.api("POST", "/api/vault", { name: "pin", kind: "secret", value: secret, policy: "ask", botIds: [b.id] })).status).toBe(
    201,
  );
  f.onCall = answers;
  f.got.length = 0;
  const heard = f.events.length;
  await f.api("POST", `/api/bots/${b.id}/inbox`, { text: '/browse await snapshot(); await type(4, "{{vault:pin}}")' });
  const vault = await card(b.id);
  expect(vault).toMatchObject({ group: "vault", input: { step: { do: "type", text: "{{vault:pin}}", target: { name: "PIN" } } } });
  expect(asked("type")).toBeUndefined();
  await decide(vault, "allow");
  await idle(b.id);
  expect(asked("type")?.input).toMatchObject({ member: "type", input: { text: secret } });
  const result = await lastResult(b.id);
  expect(result?.browser?.steps.find((s) => s.do === "type")?.text).toBe("{{vault:pin}}");
  for (const [what, seen] of [
    ["the stored result", JSON.stringify(result)],
    ["what the apps were told", JSON.stringify(f.events.slice(heard))],
    ["the cards", JSON.stringify(await cards(b.id))],
  ])
    expect([what, String(seen).includes(secret)]).toEqual([what, false]);
}, 30_000);
