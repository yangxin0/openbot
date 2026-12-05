// What a person sends carries its own id and is counted once: a message, Stop, and the answer
// to a card (the canvas's "A message on its way" and "Stop and Allow on their way" boards).
// An app sends each again until the server has it; here the server's side of that.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BotDTO, ServerEvent } from "../src/shared/api.ts";
import { type FakeComputer, fakeComputer, waitFor } from "./fixtures/fake-computer.ts";

let f: FakeComputer;
const seen: ServerEvent[] = [];

beforeAll(async () => {
  f = await fakeComputer();
  await f.connect();
  f.app.events.listen((_user, e) => seen.push(e));
});

afterAll(() => f.stop());

const texts = async (bot: BotDTO) =>
  ((await f.api("GET", `/api/bots/${bot.id}/messages?limit=50`)).body.messages as { role: string; content: any[]; meta: any }[]).map(
    (m) => ({
      role: m.role,
      text: m.content.find((b) => b.type === "text" && !b.text.startsWith("<openbot-context>"))?.text,
      inputs: m.meta?.inputs,
    }),
  );

describe("what you send is stored once", () => {
  test("a message sent twice with its id is one message, and says its id", async () => {
    const bot = await f.bot("Once");
    const id = "msg_0123456789abcdef";
    const first = await f.api("POST", `/api/bots/${bot.id}/inbox`, { id, text: "only once" });
    expect(first.status).toBe(202);
    expect(first.body.meta.clientId).toBe(id);
    // The answer was lost on the way: the app sends it again, at once and much later.
    const again = await f.api("POST", `/api/bots/${bot.id}/inbox`, { id, text: "only once" });
    expect(again.status).toBe(202);
    expect(again.body).toEqual({ duplicate: true });
    await f.app.runner.idle(bot.id);
    expect((await f.api("POST", `/api/bots/${bot.id}/inbox`, { id, text: "only once" })).body).toEqual({ duplicate: true });
    await f.app.runner.idle(bot.id);

    const all = await texts(bot);
    expect(all.map((m) => m.text)).toEqual(["only once", "Echo: only once"]);
    // The stored message names it, so the device that sent it knows its own.
    expect(all[0].inputs[0].clientId).toBe(id);
    // The same words with another id are another message; so are words without an id.
    await f.api("POST", `/api/bots/${bot.id}/inbox`, { id: "msg_another_one_0001", text: "only once" });
    await f.app.runner.idle(bot.id);
    await f.api("POST", `/api/bots/${bot.id}/inbox`, { text: "only once" });
    await f.app.runner.idle(bot.id);
    expect((await texts(bot)).filter((m) => m.role === "user").length).toBe(3);
    // An id is a short name, nothing else.
    expect((await f.api("POST", `/api/bots/${bot.id}/inbox`, { id: "no", text: "x" })).status).toBe(400);
    expect((await f.api("POST", `/api/bots/${bot.id}/inbox`, { id: "has spaces in it", text: "x" })).status).toBe(400);
  });

  test("a waiting message says its id, so the app shows its own in its place", async () => {
    const bot = await f.bot("Queue");
    // The bot is busy with a long answer; the next message waits.
    await f.api("POST", `/api/bots/${bot.id}/inbox`, { text: `/say ${"word ".repeat(400)}` });
    await waitFor(() => f.app.runner.state(bot.id) === "running");
    await f.api("POST", `/api/bots/${bot.id}/inbox`, { id: "msg_waiting_00000001", text: "next, please" });
    const waiting = (await f.api("GET", `/api/bots/${bot.id}/inbox`)).body;
    expect(waiting.map((i: any) => i.meta.clientId)).toEqual(["msg_waiting_00000001"]);
    const told = seen.findLast((e) => e.type === "inbox" && e.botId === bot.id) as Extract<ServerEvent, { type: "inbox" }>;
    expect(told.inbox[0].meta?.clientId).toBe("msg_waiting_00000001");
    f.app.runner.stop(bot.id);
    await f.app.runner.idle(bot.id);
  });

  test("Stop names the run it means: late or twice, it never stops what came after", async () => {
    const bot = await f.bot("Stopper");
    const long = `/say ${"word ".repeat(600)}`;
    seen.length = 0;
    await f.api("POST", `/api/bots/${bot.id}/inbox`, { text: long });
    const started = (await waitFor(() =>
      seen.find((e) => e.type === "bot.state" && e.botId === bot.id && e.state === "running"),
    )) as Extract<ServerEvent, { type: "bot.state" }>;
    expect(started.run).toMatch(/^[\w-]{6,}$/);
    // The bot as apps get it says the run too.
    expect((await f.api("GET", `/api/bots/${bot.id}`)).body.run).toBe(started.run);

    expect((await f.api("DELETE", `/api/bots/${bot.id}/run?run=${started.run}`)).status).toBe(204);
    await f.app.runner.idle(bot.id);
    expect((await texts(bot)).at(-1)?.text).toBe("Stopped.");
    expect((await f.api("GET", `/api/bots/${bot.id}`)).body.run).toBeNull();
    const idle = seen.findLast((e) => e.type === "bot.state" && e.botId === bot.id) as Extract<ServerEvent, { type: "bot.state" }>;
    expect(idle).toMatchObject({ state: "idle", run: null });

    // The same Stop arrives again while the bot works on something new: nothing is stopped.
    await f.api("POST", `/api/bots/${bot.id}/inbox`, { text: long });
    await waitFor(() => f.app.runner.state(bot.id) === "running");
    expect(f.app.runner.runId(bot.id)).not.toBe(started.run);
    expect((await f.api("DELETE", `/api/bots/${bot.id}/run?run=${started.run}`)).status).toBe(204);
    await Bun.sleep(100);
    expect(f.app.runner.state(bot.id)).toBe("running");
    // And after the bot is done, a Stop for that run is answered the same, and says nothing.
    const second = f.app.runner.runId(bot.id);
    await f.app.runner.idle(bot.id);
    expect((await f.api("DELETE", `/api/bots/${bot.id}/run?run=${second}`)).status).toBe(204);
    expect((await texts(bot)).filter((m) => m.text === "Stopped.").length).toBe(1);
    // Without a run named, it is as before: there must be something to stop.
    expect((await f.api("DELETE", `/api/bots/${bot.id}/run`)).status).toBe(404);
  }, 30_000);

  test("an answer to a card counts once: the first one stands, also from another device", async () => {
    const bot = await f.bot("Asker");
    await f.api("POST", `/api/bots/${bot.id}/inbox`, { text: "/sh ls" });
    const card = await waitFor(async () => (await f.api("GET", "/api/approvals")).body.find((a: any) => a.botId === bot.id));
    const first = await f.api("PATCH", `/api/approvals/${card.id}`, { decision: "deny" });
    expect(first.status).toBe(200);
    expect(first.body.status).toBe("denied");
    // The same answer again (its reply was lost), and another answer from a second device.
    const again = await f.api("PATCH", `/api/approvals/${card.id}`, { decision: "deny" });
    expect([again.status, again.body.status]).toEqual([200, "denied"]);
    const other = await f.api("PATCH", `/api/approvals/${card.id}`, { decision: "allow" });
    expect([other.status, other.body.status]).toEqual([200, "denied"]);
    await f.app.runner.idle(bot.id);
    expect(f.got.filter((m) => m.t === "tool.call").length).toBe(0);
    // A question that is gone says so in words.
    const gone = await f.api("PATCH", "/api/approvals/apr_nothing", { decision: "allow" });
    expect(gone.status).toBe(409);
    expect(gone.body.error).toBe("This approval is no longer waiting.");
  });
});
