// A bot sends its user files from its working folder (send_files; the canvas's "A bot sends you a picture or a
// file"). On the computer (src/computer/tools.ts): only files in that folder, also through links, each at most
// 20 MB, each by its own upload. On the server: an upload belongs to a call of send_files running on that
// computer; the result names only its own call's files; the owner fetches them; clearing the chat removes them.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runTool, type ToolRun } from "../src/computer/tools.ts";
import type { MessageDTO } from "../src/shared/api.ts";
import { type FakeComputer, fakeComputer, waitFor } from "./fixtures/fake-computer.ts";
import { noisePng } from "./png.ts";

describe("on the computer", () => {
  let dir: string;
  let workspace: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "openbot-send-"));
    workspace = join(dir, "bot");
    mkdirSync(workspace);
    writeFileSync(join(workspace, "rates.png"), noisePng(12, 8));
    writeFileSync(join(workspace, "notes.txt"), "seven lines");
    writeFileSync(join(workspace, "empty.txt"), "");
    writeFileSync(join(dir, "secret.txt"), "not the bot's");
    symlinkSync(join(dir, "secret.txt"), join(workspace, "link-out.txt"));
    symlinkSync(join(workspace, "notes.txt"), join(workspace, "link-in.txt"));
    writeFileSync(join(workspace, "huge.bin"), "");
    truncateSync(join(workspace, "huge.bin"), 20 * 1024 * 1024 + 1);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const send = async (paths: unknown[], upload?: ToolRun["upload"]) => {
    const went: { name: string; bytes: number }[] = [];
    const r = await runTool({
      tool: "send_files",
      input: { paths },
      context: { botId: "b1", botName: "Expenses", workspace },
      timeoutSeconds: 60,
      signal: new AbortController().signal,
      onOutput: () => {},
      upload:
        upload ??
        (async (file) => {
          went.push({ name: file.name, bytes: file.bytes.length });
          return `bf_${went.length}`;
        }),
    });
    return { r, went, text: r.content.map((c) => (c.type === "text" ? c.text : "")).join("") };
  };

  test("files in its folder go, each by its own upload, and the result names them", async () => {
    const { r, went, text } = await send(["rates.png", join(workspace, "notes.txt"), "link-in.txt"]);
    expect(r.isError).toBe(false);
    expect(went.map((w) => w.name)).toEqual(["rates.png", "notes.txt", "link-in.txt"]);
    expect(r.meta?.files).toEqual([
      { id: "bf_1", name: "rates.png" },
      { id: "bf_2", name: "notes.txt" },
      { id: "bf_3", name: "link-in.txt" },
    ]);
    expect(text).toStartWith("Sent your user rates.png (");
  });

  test("nothing goes when one is outside the folder, through a link too, empty, too big, missing or not a file", async () => {
    for (const [path, says] of [
      [join(dir, "secret.txt"), "is not in your working folder"],
      ["../secret.txt", "is not in your working folder"],
      ["link-out.txt", "is not in your working folder"],
      ["empty.txt", "is empty"],
      ["huge.bin", "a file sent is at most 20 MB"],
      ["gone.png", "there is no such file"],
      [".", "is not in your working folder"],
    ] as const) {
      const { r, went, text } = await send(["rates.png", path]);
      expect([path, r.isError, went.length]).toEqual([path, true, 0]);
      expect(text).toContain(says);
    }
    expect((await send(Array.from({ length: 11 }, () => "rates.png"))).text).toBe("At most 10 files go with one answer.");
  });

  test("a file swapped after its check is not sent: a link, another file or a pipe in its place", async () => {
    const swaps: [string, (at: string) => void][] = [
      ["a link", (at) => symlinkSync(join(dir, "secret.txt"), at)],
      ["another file", (at) => writeFileSync(at, "not the checked one")],
    ];
    if (process.platform !== "win32") swaps.push(["a pipe", (at) => void Bun.spawnSync(["mkfifo", at])]);
    for (const [what, swap] of swaps) {
      writeFileSync(join(workspace, "later.txt"), "checked");
      const uploaded: string[] = [];
      const { r, text } = await send(["rates.png", "later.txt"], async (file) => {
        uploaded.push(file.name);
        // While the first file goes, the second is replaced.
        if (file.name === "rates.png") {
          rmSync(join(workspace, "later.txt"));
          swap(join(workspace, "later.txt"));
        }
        return `bf_${uploaded.length}`;
      });
      expect([what, r.isError, text]).toEqual([
        what,
        true,
        expect.stringMatching(/^later\.txt could not be sent: it changed since it was checked\./),
      ]);
      expect(uploaded).toEqual(["rates.png"]);
      rmSync(join(workspace, "later.txt"), { force: true });
    }
  }, 20_000);

  test("an upload that fails says which, and names those that went before it", async () => {
    let n = 0;
    const { r, text } = await send(["rates.png", "notes.txt"], async () => {
      if (++n === 2) throw new Error("A file is at most 20 MB.");
      return "bf_first";
    });
    expect(r.isError).toBe(true);
    expect(text).toStartWith("notes.txt could not be sent: A file is at most 20 MB. These went before it: rates.png (");
    expect(r.meta?.files).toEqual([{ id: "bf_first", name: "rates.png" }]);
  });
});

describe("on the server", () => {
  let f: FakeComputer;
  beforeAll(async () => {
    f = await fakeComputer();
    // A computer whose agent sends files says so.
    f.send({ t: "capabilities", capabilities: { ...f.caps, tools: ["shell", "screenshot", "send_files"] } });
    await waitFor(() => f.app.store.capabilitiesOf(f.computerId).tools.includes("send_files"));
  });
  afterAll(() => f.stop());

  const upload = (callId: string, name: string, bytes: Uint8Array, token = f.token) =>
    fetch(`${f.app.url}/api/computer/files`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "x-call-id": callId, "x-file-name": encodeURIComponent(name) },
      body: new Uint8Array(bytes),
    });
  const toolResults = async (botId: string) =>
    ((await f.api("GET", `/api/bots/${botId}/messages`)).body.messages as MessageDTO[]).filter((m) => m.role === "toolResult");

  test("what the computer uploaded for the call reaches the chat, named as the server stored it, for its owner only", async () => {
    const b = await f.bot("Expenses");
    const png = noisePng(12, 8);
    f.onCall = (call) => {
      if (call.tool !== "send_files") return { text: "done" };
      void (async () => {
        const ids: string[] = [];
        for (const [name, bytes] of [
          ["rates.png", png],
          ["notes.txt", new TextEncoder().encode("seven lines")],
          ["page.html", new TextEncoder().encode("<script>alert(1)</script>")],
        ] as const)
          ids.push((await (await upload(call.id, name, bytes)).json()).id);
        // A name the computer says differently, and an id of no upload of this call, count for nothing.
        f.send({
          t: "tool.result",
          id: call.id,
          isError: false,
          content: [{ type: "text", text: "Sent." }],
          meta: { files: [...ids.map((id) => ({ id, name: "x" })), { id: "bf_nothing" }] },
        });
      })();
      return undefined;
    };
    await f.api("POST", `/api/bots/${b.id}/inbox`, { text: "/send rates.png notes.txt page.html" });
    const result = await waitFor(async () => (await toolResults(b.id)).find((m) => m.toolName === "send_files"), 10_000);
    expect(result.files?.map(({ name, mediaType, bytes, width, height }) => ({ name, mediaType, bytes, width, height }))).toEqual([
      { name: "rates.png", mediaType: "image/png", bytes: png.length, width: 12, height: 8 },
      { name: "notes.txt", mediaType: "text/plain", bytes: 11, width: undefined, height: undefined },
      { name: "page.html", mediaType: "application/octet-stream", bytes: 25, width: undefined, height: undefined },
    ]);
    const [picture, text, page] = result.files ?? [];
    const got = await fetch(f.app.url + picture!.url, { headers: { cookie: f.cookie() } });
    expect([got.status, got.headers.get("content-type"), (await got.bytes()).length]).toEqual([200, "image/png", png.length]);
    const read = await fetch(f.app.url + text!.url, { headers: { cookie: f.cookie() } });
    expect([read.headers.get("content-type"), await read.text()]).toEqual(["text/plain; charset=utf-8", "seven lines"]);
    // A page is saved, never shown: it would run on the server's own address.
    const saved = await fetch(f.app.url + page!.url, { headers: { cookie: f.cookie() } });
    expect([saved.headers.get("content-type"), saved.headers.get("content-disposition")]).toEqual([
      "application/octet-stream",
      "attachment; filename*=UTF-8''page.html",
    ]);
    // Nobody else's: no cookie, no file.
    expect((await fetch(f.app.url + picture!.url)).status).toBe(401);

    // Clearing the chat takes its files.
    await f.app.runner.idle(b.id);
    expect((await f.api("DELETE", `/api/bots/${b.id}/messages`)).status).toBe(204);
    expect((await fetch(f.app.url + picture!.url, { headers: { cookie: f.cookie() } })).status).toBe(404);
  }, 20_000);

  test("a long call's uploads stay until its result names them; those no result named go", async () => {
    const b = await f.bot("Slow");
    let sendCall = "";
    f.onCall = (call) => {
      sendCall = call.id;
      return undefined;
    };
    await f.api("POST", `/api/bots/${b.id}/inbox`, { text: "/send rates.csv" });
    await waitFor(() => sendCall);
    const kept = (await (await upload(sendCall, "rates.csv", new TextEncoder().encode("a,b"))).json()).id;
    const unnamed = (await (await upload(sendCall, "draft.csv", new TextEncoder().encode("c,d"))).json()).id;
    // Eleven minutes on, the call still running (a call may run ten minutes and more): nothing of it goes.
    const later = Date.now() + 11 * 60_000;
    (f.app.hub as unknown as { forgetUnsentFiles(now: number): void }).forgetUnsentFiles(later);
    expect(
      f.app.store
        .botFilesOfCall(sendCall)
        .map((r) => r.id)
        .sort(),
    ).toEqual([kept, unnamed].sort());
    f.send({ t: "tool.result", id: sendCall, isError: false, content: [{ type: "text", text: "Sent." }], meta: { files: [{ id: kept }] } });
    const result = await waitFor(async () => (await toolResults(b.id)).find((m) => m.toolName === "send_files"), 10_000);
    expect(result.files?.map((x) => x.name)).toEqual(["rates.csv"]);
    // The call is over: what its result did not name goes; what it named stays with the chat.
    (f.app.hub as unknown as { forgetUnsentFiles(now: number): void }).forgetUnsentFiles(later);
    expect(f.app.store.botFilesOfCall(sendCall).map((r) => r.id)).toEqual([kept]);
  }, 20_000);

  test("only a file a bot sends may weigh more than 4 MB", async () => {
    const big = new Uint8Array(5 * 1024 * 1024).fill(32);
    // Refused before it is read, also where a route reads its body as plain text.
    const other = await fetch(`${f.app.url}/api/push-subscriptions`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: f.cookie() },
      body: big,
    });
    expect([other.status, (await other.json()).error]).toEqual([413, "The request is too large."]);
    // Nor without a length (sent in chunks), or with one said twice.
    const chunked = await fetch(`${f.app.url}/api/push-subscriptions`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: f.cookie() },
      body: new ReadableStream({
        start(c) {
          c.enqueue(big);
          c.close();
        },
      }),
    });
    expect(chunked.status).toBe(411);
    const { port, hostname } = new URL(f.app.url);
    const twice = await new Promise<string>((done) => {
      let got = "";
      void Bun.connect({
        hostname,
        port: Number(port),
        socket: {
          open: (sock) =>
            void sock.write(
              `POST /api/push-subscriptions HTTP/1.1\r\nHost: ${hostname}\r\nContent-Type: application/json\r\nContent-Length: 2\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}`,
            ),
          data: (_sock, chunk) => {
            got += chunk.toString();
          },
          close: () => done(got),
        },
      });
    });
    expect(twice.split("\r\n")[0]).toMatch(/^HTTP\/1\.1 4\d\d /);
    const b = await f.bot("Big");
    let sendCall = "";
    f.onCall = (call) => {
      sendCall = call.id;
      return undefined;
    };
    await f.api("POST", `/api/bots/${b.id}/inbox`, { text: "/send big.bin" });
    await waitFor(() => sendCall);
    expect((await upload(sendCall, "big.bin", big)).status).toBe(201);
    await f.api("DELETE", `/api/bots/${b.id}/run`);
  }, 20_000);

  test("an upload needs a call of send_files running on that computer, and ten is the most", async () => {
    const b = await f.bot("Shell", { permissions: { shell: "allow" } });
    expect((await upload("call_none", "a.txt", new Uint8Array([1]))).status).toBe(409);
    expect((await upload("call_none", "a.txt", new Uint8Array([1]), "wrong-token")).status).toBe(401);
    let shellCall = "";
    f.onCall = (call) => {
      shellCall = call.id;
      return undefined;
    };
    await f.api("POST", `/api/bots/${b.id}/inbox`, { text: "/sh ls" });
    await waitFor(() => shellCall);
    // A running call of another tool takes no file.
    expect((await upload(shellCall, "a.txt", new Uint8Array([1]))).status).toBe(409);
    await f.api("DELETE", `/api/bots/${b.id}/run`);

    let sendCall = "";
    f.onCall = (call) => {
      sendCall = call.id;
      return undefined;
    };
    await f.api("POST", `/api/bots/${b.id}/inbox`, { text: "/send a.txt" });
    await waitFor(() => sendCall);
    for (let i = 0; i < 10; i++) expect((await upload(sendCall, `f${i}.txt`, new Uint8Array([1]))).status).toBe(201);
    const eleventh = await upload(sendCall, "f10.txt", new Uint8Array([1]));
    expect([eleventh.status, (await eleventh.json()).error]).toEqual([413, "At most 10 files go with one answer."]);
    expect((await upload(sendCall, "", new Uint8Array([1]))).status).toBe(400);
    await f.api("DELETE", `/api/bots/${b.id}/run`);
  }, 20_000);
});
