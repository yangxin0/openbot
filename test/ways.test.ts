// Is there a direct way between a device and a computer? The server's part: it passes the
// device's question to the computer and the answer back, to the computer's owner alone, and
// never waits for a computer that is off or silent.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Hub } from "../src/server/hub.ts";
import { Ways } from "../src/server/ways.ts";
import type { ServerToComputer } from "../src/shared/protocol.ts";
import { type FakeComputer, fakeComputer, waitFor } from "./fixtures/fake-computer.ts";

describe("asking a computer for the way to it", () => {
  let f: FakeComputer;
  /** What the computer does when it is asked: answers, says why not, or says nothing. */
  let onCheck: (m: Extract<ServerToComputer, { t: "way.check" }>) => object | null = (m) => ({
    t: "way.answer",
    id: m.id,
    sdp: "v=0 the computer's answer",
  });
  const asked = () => f.got.filter((m) => m.t === "way.check");
  const able = (way: boolean) => f.send({ t: "capabilities", capabilities: { ...f.caps, way } });
  const path = () => `/api/computers/${f.computerId}/way-checks`;

  beforeAll(async () => {
    f = await fakeComputer();
    f.heard = (m) => {
      if (m.t !== "way.check") return;
      const answer = onCheck(m);
      if (answer) f.send(answer);
    };
    able(true);
    await waitFor(async () => (await f.api("GET", "/api/computers")).body[0]?.capabilities.way === true);
  });
  afterAll(() => f.stop());

  test("where the relay is, for whoever is signed in", async () => {
    expect((await f.api("GET", "/api/relay")).body).toEqual({ port: f.app.relay?.port, tcpPort: f.app.relay?.tcpPort });
    expect(f.app.relay?.port).toBeGreaterThan(0);
    expect((await fetch(`${f.app.url}/api/relay`)).status).toBe(401);
  });

  test("the device's offer goes to the computer, with where to ask how the server sees it; the answer comes back", async () => {
    const res = await fetch(f.app.url + path(), {
      method: "POST",
      headers: { "content-type": "application/json", cookie: f.cookie() },
      body: JSON.stringify({ sdp: "v=0 the device's offer" }),
    });
    expect(res.status).toBe(201);
    expect(res.headers.get("location")).toBe(path());
    expect(await res.json()).toEqual({ sdp: "v=0 the computer's answer" });
    expect(asked().at(-1)).toEqual({
      t: "way.check",
      id: expect.any(String),
      sdp: "v=0 the device's offer",
      seenBy: { port: f.app.relay?.port },
    });
  });

  test("a computer that cannot take part says why, and one that says nothing is not waited for", async () => {
    onCheck = (m) => ({ t: "way.failed", id: m.id, reason: "This computer has no address to be reached at." });
    expect(await f.api("POST", path(), { sdp: "v=0" })).toEqual({
      status: 409,
      body: { error: "This computer has no address to be reached at." },
    });
    // An answer that is none.
    onCheck = (m) => ({ t: "way.answer", id: m.id, sdp: "" });
    expect((await f.api("POST", path(), { sdp: "v=0" })).status).toBe(409);
    onCheck = () => null;
    const started = performance.now();
    expect(await f.api("POST", path(), { sdp: "v=0" })).toEqual({ status: 409, body: { error: "The computer is not answering." } });
    expect(performance.now() - started).toBeLessThan(8000);
    onCheck = (m) => ({ t: "way.answer", id: m.id, sdp: "v=0 the computer's answer" });
  }, 20_000);

  test("only its owner may ask, only with an offer, and only a computer that is on and can answer", async () => {
    const before = asked().length;
    const post = (cookie: string, body: unknown, id = f.computerId) =>
      fetch(`${f.app.url}/api/computers/${id}/way-checks`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify(body),
      });
    expect((await post("", { sdp: "v=0" })).status).toBe(401);
    const mallory = `openbot_session=${f.app.store.createSession(f.app.store.createUser("mallory", "x", false).id, 60_000)}`;
    expect((await post(mallory, { sdp: "v=0" })).status).toBe(404);
    expect((await post(f.cookie(), { sdp: "v=0" }, "computer_none")).status).toBe(404);
    for (const body of [{}, { sdp: "" }, { sdp: 5 }, { sdp: "x".repeat(20_001) }]) expect((await post(f.cookie(), body)).status).toBe(400);

    able(false);
    await waitFor(async () => (await f.api("GET", "/api/computers")).body[0]?.capabilities.way === false);
    expect(await f.api("POST", path(), { sdp: "v=0" })).toEqual({
      status: 409,
      body: { error: "This computer cannot be asked for its way (an older agent)." },
    });
    able(true);
    await f.disconnect();
    expect(await f.api("POST", path(), { sdp: "v=0" })).toEqual({ status: 409, body: { error: "The computer is offline." } });
    expect(asked().length).toBe(before);
    await f.connect({ way: true });
  });
});

describe("the server's part alone", () => {
  /** A hub that only writes down what would go to a computer; `on`: whether the computer is connected. */
  const make = (on = true, answerMs = 5000) => {
    const sent: { to: string; msg: ServerToComputer }[] = [];
    const hub = { ways: null, sendTo: (to: string, msg: ServerToComputer) => (on ? sent.push({ to, msg }) > 0 : false) } as unknown as Hub;
    return { sent, ways: new Ways(hub, () => null, answerMs) };
  };
  const id = (r: ReturnType<typeof make>) => ((r.sent.at(-1) as { msg: ServerToComputer }).msg as { id: string }).id;

  test("only the computer that was asked can answer, and a server without a relay says so to the computer", async () => {
    const r = make();
    const answer = r.ways.check("computer_a", "v=0");
    expect(r.sent[0]).toEqual({ to: "computer_a", msg: { t: "way.check", id: id(r), sdp: "v=0", seenBy: null } });
    r.ways.answered("computer_b", { t: "way.answer", id: id(r), sdp: "v=0 not mine" });
    r.ways.failed("computer_b", { t: "way.failed", id: id(r), reason: "not mine" });
    r.ways.answered("computer_a", { t: "way.answer", id: "way_other", sdp: "v=0 another check" });
    r.ways.answered("computer_a", { t: "way.answer", id: id(r), sdp: "v=0 mine" });
    expect(await answer).toBe("v=0 mine");
    // Said twice: the second changes nothing.
    r.ways.answered("computer_a", { t: "way.answer", id: id(r), sdp: "v=0 again" });
    // Longer than any answer is.
    const long = r.ways.check("computer_a", "v=0");
    r.ways.answered("computer_a", { t: "way.answer", id: id(r), sdp: "x".repeat(20_001) });
    await expect(long).rejects.toThrow("cannot be used");
  });

  test("a computer that is off or goes off is not waited for, nor one that stays silent", async () => {
    await expect(make(false).ways.check("computer_a", "v=0")).rejects.toThrow("offline");
    const r = make();
    const waits = r.ways.check("computer_a", "v=0");
    const other = r.ways.check("computer_b", "v=0");
    r.ways.computerGone("computer_a");
    await expect(waits).rejects.toThrow("offline");
    r.ways.answered("computer_b", { t: "way.answer", id: id(r), sdp: "v=0 b" });
    expect(await other).toBe("v=0 b");
    const started = performance.now();
    await expect(make(true, 80).ways.check("computer_a", "v=0")).rejects.toThrow("not answering");
    expect(performance.now() - started).toBeLessThan(1000);
  });

  test("no more checks wait at once than an app would ask", async () => {
    const r = make();
    const all = Array.from({ length: 32 }, () => r.ways.check("computer_a", "v=0"));
    await expect(r.ways.check("computer_a", "v=0")).rejects.toThrow("Too many");
    r.ways.computerGone("computer_a");
    await Promise.allSettled(all);
    void r.ways.check("computer_a", "v=0").catch(() => {});
    expect(r.sent).toHaveLength(33);
    r.ways.computerGone("computer_a");
  });
});
