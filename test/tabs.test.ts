// A bot's tabs on the computer, with a real Chrome: told as they change, any of them watched and
// used by the owner without moving the bot, and the bot told what its owner changed.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BrowserManager } from "../src/computer/browser.ts";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { ViewManager } from "../src/computer/view.ts";
import type { BrowserTab, ComputerToServer } from "../src/shared/protocol.ts";
import { waitFor } from "./fixtures/fake-computer.ts";

const chrome = detectBrowser(null, realEnv());

describe.skipIf(!chrome)("a bot's tabs", () => {
  let dir: string;
  let bm: BrowserManager;
  const told = new Map<string, (BrowserTab[] | null)[]>();
  const now = (bot: string) => told.get(bot)?.at(-1) ?? null;
  const titles = (bot: string) => now(bot)?.map((t) => `${t.title}${t.active ? " *" : ""}${t.needs ? ` ${t.needs}` : ""}`);
  const site = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (req) => {
      const path = new URL(req.url).pathname;
      const extra =
        path === "/ask"
          ? `<script>setTimeout(() => confirm("Sure?"), 300)</script>`
          : `<button style="position:absolute;left:0;top:60px;width:200px;height:60px" onclick="document.title='clicked ${path}'">b</button>
             <a style="position:absolute;left:0;top:200px;width:200px;height:60px;display:block" target="_blank" href="/popup">open</a>`;
      return new Response(`<!doctype html><title>${path}</title><body>${extra}`, { headers: { "content-type": "text/html" } });
    },
  });
  const at = (path: string) => `http://127.0.0.1:${site.port}${path}`;
  /** What the bot is told of an action: its text, and what else happened (a script says these after it). */
  const text = (r: { content: any[]; meta?: { browser?: { asks?: string; notes?: string[] } } }) =>
    [
      ...r.content.filter((c) => c.type === "text").map((c) => c.text),
      ...(r.meta?.browser?.asks ? [r.meta.browser.asks] : []),
      ...(r.meta?.browser?.notes ?? []),
    ].join("\n");

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "openbot-tabs-"));
    bm = new BrowserManager(chrome, dir, { headless: true });
    bm.onTabs = (botId, tabs) => told.set(botId, [...(told.get(botId) ?? []), tabs]);
  });
  afterAll(async () => {
    await bm.closeAll();
    site.stop(true);
    rmSync(dir, { recursive: true, force: true });
  }, 15_000);

  async function three(bot: string) {
    await bm.exec(bot, "navigate", { url: at("/a") });
    for (const path of ["/b", "/c"]) {
      await bm.exec(bot, "new_tab", {});
      await bm.exec(bot, "navigate", { url: at(path) });
    }
    await waitFor(() => titles(bot)?.join() === "/a,/b,/c *").catch(() => {
      throw new Error(`Told instead: ${JSON.stringify(told.get(bot))}`);
    });
  }

  test("they are told as they change, and that the browser closed", async () => {
    await three("t1");
    await bm.exec("t1", "switch_tab", { tab_id: "tab-1" });
    await waitFor(() => titles("t1")?.join() === "/a *,/b,/c");
    // A title that changes by itself, in a tab the bot is not on.
    await bm.pageOf("t1", "tab-2")!.evaluate(() => {
      document.title = "Inbox (3)";
    });
    await waitFor(() => titles("t1")?.[1] === "Inbox (3)");
    await bm.exec("t1", "close_tab", { tab_id: "tab-3" });
    await waitFor(() => titles("t1")?.length === 2);
    expect(bm.allTabs().find((x) => x.botId === "t1")?.tabs).toEqual(now("t1")!);
    await bm.exec("t1", "restart", {});
    await waitFor(() => titles("t1")?.length === 1 && !now("t1")![0].url.includes("/b"));
  }, 60_000);

  test("a tab in the background that asks something says so", async () => {
    await three("t2");
    await bm.exec("t2", "switch_tab", { tab_id: "tab-1" });
    void bm.pageOf("t2", "tab-2")!.goto(at("/ask"));
    await waitFor(() => titles("t2")?.[1] === "/ask dialog");
    expect(bm.dialogOf("t2", "tab-2")?.message).toBe("Sure?");
    expect(bm.dialogOf("t2")).toBeNull();
    await bm.answerDialog("t2", true, undefined, "tab-2");
    await waitFor(() => titles("t2")?.[1] === "/ask");
  }, 60_000);

  test("looking at and using a tab leaves the bot on its own", async () => {
    await three("t3");
    const sent: ComputerToServer[] = [];
    const views = new ViewManager(
      (m) => sent.push(m),
      () => bm,
      () => undefined,
    );
    views.start({ t: "view.start", id: "v", botId: "t3", tab: "tab-1" });
    await waitFor(() => sent.find((m) => m.t === "view.state" && m.state === "live"));
    bm.control("t3", true);
    await views.input("v", { kind: "down", x: 20, y: 80 });
    await views.input("v", { kind: "up", x: 20, y: 80 });
    await waitFor(() => titles("t3")?.join() === "clicked /a,/b,/c *");

    // A link that opens a tab, a tab of one's own, an address, and a tab closed.
    await views.input("v", { kind: "down", x: 20, y: 210 });
    await views.input("v", { kind: "up", x: 20, y: 210 });
    await waitFor(() => titles("t3")?.includes("/popup"));
    await views.tab({ t: "view.tab", id: "v", action: "go", url: at("/elsewhere") });
    await waitFor(() => titles("t3")?.[0] === "/elsewhere");
    await views.tab({ t: "view.tab", id: "v", action: "new" });
    await waitFor(() => now("t3")?.length === 5);
    await views.tab({ t: "view.tab", id: "v", action: "close", tab: "tab-2" });
    await waitFor(() => now("t3")?.length === 4);
    expect(now("t3")!.find((t) => t.active)?.id).toBe("tab-3");
    // Not an address one may open.
    await views.tab({ t: "view.tab", id: "v", action: "go", url: "file:///etc/passwd" });
    bm.control("t3", false);
    views.stopAll();
    expect(now("t3")!.some((t) => t.url.startsWith("file:"))).toBe(false);

    const next = text(await bm.exec("t3", "wait", { duration: 0 }));
    expect(next).toContain("Your user used your browser:");
    expect(next).toContain(`tab-1 now shows ${at("/elsewhere")}`);
    expect(next).toContain("they closed tab-2 (/b)");
    expect(next).toContain("they opened tab-4");
    expect(next).not.toContain("the tab you were on is gone");
    expect(text(await bm.exec("t3", "wait", { duration: 0 }))).not.toContain("Your user used your browser");
  }, 60_000);

  test("what was allowed on one site is not done on another", async () => {
    await three("t5");
    const here = `127.0.0.1:${site.port}`;
    const click = { target: { type: "coordinate", x: 20, y: 80 } };
    const act = (args: object, allowed: string) => bm.exec("t5", "left_click", args, undefined, undefined, allowed);
    const refused = await act(click, "bank.example");
    expect(refused.isError).toBe(true);
    expect(text(refused)).toContain(`allowed on bank.example, but tab-3 is on ${here} now`);
    // Where the bot really is: the next decision is about that. An error holds nothing but text.
    expect(refused.meta?.url).toBe(at("/c"));
    expect(refused.content.map((c) => c.type)).toEqual(["text"]);
    expect((await act({ ...click, tab_id: "tab-1" }, "bank.example")).isError).toBe(true);
    await Bun.sleep(300);
    expect(await bm.pageOf("t5")!.title()).toBe("/c");
    expect(await bm.pageOf("t5", "tab-1")!.title()).toBe("/a");
    // On its site it is done.
    expect((await act({ ...click, tab_id: "tab-1" }, here)).isError).toBe(false);
    expect(await bm.pageOf("t5", "tab-1")!.title()).toBe("clicked /a");

    // An answer to a page is about the page that asks, not the one the bot is on.
    void bm.pageOf("t5", "tab-2")!.goto(at("/ask"));
    await waitFor(() => bm.dialogOf("t5", "tab-2"));
    const answer = (allowed: string) => bm.exec("t5", "dialog", { accept: true }, undefined, undefined, allowed);
    expect((await answer("bank.example")).isError).toBe(true);
    expect(bm.dialogOf("t5", "tab-2")).not.toBeNull();
    expect((await answer(here)).isError).toBe(false);
  }, 60_000);

  test("closing the bot's own tab tells it so, and the last tab leaves an empty one", async () => {
    await bm.exec("t4", "navigate", { url: at("/a") });
    bm.control("t4", true);
    await bm.ownerTab("t4", "close", { tab: "tab-1" });
    await waitFor(() => now("t4")?.length === 1 && now("t4")![0].id === "tab-2");
    bm.control("t4", false);
    expect(text(await bm.exec("t4", "wait", { duration: 0 }))).toContain("the tab you were on is gone, you are on tab-2 now");
    // Having control and changing nothing is no news.
    bm.control("t4", true);
    bm.control("t4", false);
    expect(text(await bm.exec("t4", "wait", { duration: 0 }))).not.toContain("Your user");
  }, 60_000);
});
