// A bot hands a step only a person may do to its owner: a card, the bot waits,
// and the owner's answer ("done" or "cannot") goes back to it.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import type { ApprovalDTO, BotDTO, MessageDTO, ServerEvent } from "../src/shared/api.ts";
import { PROTOCOL_VERSION } from "../src/shared/protocol.ts";

let app: App;
let cookie = "";
let computerId = "";
let token = "";
let computer: WebSocket;
const events: ServerEvent[] = [];

async function api(method: string, path: string, body?: unknown) {
  const res = await fetch(app.url + path, {
    method,
    headers: { "content-type": "application/json", cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const sc = res.headers.get("set-cookie");
  if (sc) cookie = sc.split(";")[0];
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function waitFor<T>(fn: () => Promise<T | undefined | null | false> | T | undefined | null | false, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await Bun.sleep(20);
  }
  throw new Error("timed out");
}

async function connect(caps: object) {
  computer = new WebSocket(`${app.url.replace("http", "ws")}/api/computer/ws`, { headers: { authorization: `Bearer ${token}` } } as any);
  await new Promise((r) => (computer.onopen = r));
  computer.send(
    JSON.stringify({
      t: "hello",
      protocol: PROTOCOL_VERSION,
      info: {
        hostname: "box",
        platform: "linux",
        arch: "x64",
        release: "6",
        username: "u",
        homedir: "/home/u",
        shell: "/bin/sh",
        agentVersion: "t",
      },
      capabilities: { tools: ["shell"], acp: [], browser: { engine: "chrome", executable: "/x" }, desktop: null, view: true, ...caps },
    }),
  );
  await waitFor(async () => (await api("GET", "/api/computers")).body[0]?.online);
}

const card = (botId: string) =>
  waitFor(async () => ((await api("GET", "/api/approvals")).body as ApprovalDTO[]).find((a) => a.botId === botId));
const result = (botId: string) =>
  waitFor(async () =>
    ((await api("GET", `/api/bots/${botId}/messages`)).body.messages as MessageDTO[])
      .flatMap((m) => m.content)
      .find((b: any) => b.type === "tool_result"),
  );

beforeAll(async () => {
  app = await startApp({
    ...loadConfig({}),
    port: 0,
    host: "127.0.0.1",
    dbPath: ":memory:",
    mockModel: true,
    defaultModel: "mock/scripted",
  });
  app.events.listen((_user, e) => events.push(e));
  await api("POST", "/api/users", { username: "owner", password: "password123" });
  const { body: pair } = await api("POST", "/api/pairing-codes", {});
  const enrolled = (await api("POST", "/api/computers", { code: pair.code })).body;
  token = enrolled.token;
  computerId = enrolled.computerId;
  await connect({});
});

afterAll(async () => {
  computer.close();
  await app.stop();
});

async function bot(name: string): Promise<BotDTO> {
  return (await api("POST", "/api/bots", { name, computerId })).body;
}

describe("handing a step to the owner", () => {
  test("the bot waits on a card; done lets it carry on", async () => {
    const b = await bot("Pal");
    await api("POST", `/api/bots/${b.id}/inbox`, { text: "/handover Solve the puzzle to sign in" });
    const a = await card(b.id);
    expect(a).toMatchObject({ group: "handoff", tool: "hand_over", title: "Solve the puzzle to sign in", input: { screen: "browser" } });
    expect((await api("GET", `/api/bots/${b.id}`)).body.state).toBe("waiting_approval");
    // There is nothing to allow: only done or not, and no grant comes of it.
    for (const decision of ["run", "always", "site"]) {
      expect((await api("PATCH", `/api/approvals/${a.id}`, { decision })).status).toBe(400);
    }
    expect((await api("PATCH", `/api/approvals/${a.id}`, { decision: "allow" })).status).toBe(200);
    const r: any = await result(b.id);
    expect(r.is_error).toBeUndefined();
    expect(r.content[0].text).toContain("gave the browser back");
    expect((await api("GET", `/api/bots/${b.id}`)).body.permissions).toMatchObject({ browser: "ask", desktop: "ask" });
  });

  test("the notification says what to do and has nothing to allow", () => {
    const n: any = events.find((e) => e.type === "notification");
    expect(n).toMatchObject({ kind: "approvals", title: "Pal needs you", body: "Solve the puzzle to sign in" });
  });

  test("an owner who cannot do it says so, and the bot is told not to ask again", async () => {
    const b = await bot("Pal2");
    await api("POST", `/api/bots/${b.id}/inbox`, { text: "/handover Pay the invoice" });
    const a = await card(b.id);
    await api("PATCH", `/api/approvals/${a.id}`, { decision: "deny" });
    const r: any = await result(b.id);
    expect(r.is_error).toBe(true);
    expect(r.content[0].text).toContain("Do not ask for the same thing again");
  });

  test("a channel cannot answer it with a button", async () => {
    const b = await bot("Pal3");
    await api("POST", `/api/bots/${b.id}/inbox`, { text: "/handover Solve it" });
    const a = await card(b.id);
    expect(app.channels.answer("nope", a.id, "allow", { externalId: "x", label: "x" } as any)).toBe(false);
    await api("DELETE", `/api/bots/${b.id}/run`);
    await waitFor(async () => ((await api("GET", "/api/approvals")).body as ApprovalDTO[]).length === 0);
  });

  test("a computer whose screen cannot be taken over does not offer it", async () => {
    computer.close();
    await waitFor(async () => !(await api("GET", "/api/computers")).body[0]?.online);
    // Offline: an answer at once, no card.
    const b = await bot("Pal4");
    await api("POST", `/api/bots/${b.id}/inbox`, { text: "/handover Solve it" });
    expect(((await result(b.id)) as any).content[0].text).toContain("offline");
    await connect({ view: false });
    const c = await bot("Pal5");
    await api("POST", `/api/bots/${c.id}/inbox`, { text: "/handover Solve it" });
    expect(((await result(c.id)) as any).content[0].text).toContain("cannot run hand_over");
    expect((await api("GET", "/api/approvals")).body).toEqual([]);
  });
});
