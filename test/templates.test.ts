// Templates: save a bot as a template, export and import the file, write one
// directly, and create bots from it (always "Ask", routines paused).

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import type { BotDTO, MemoryDTO, RoutineDTO, TemplateDTO, TemplateFile } from "../src/shared/api.ts";

let app: App;
let cookie = "";

async function api(method: string, path: string, data?: unknown) {
  const res = await fetch(app.url + path, {
    method,
    headers: { "content-type": "application/json", cookie },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const setCookie = res.headers.get("set-cookie");
  if (setCookie) cookie = setCookie.split(";")[0];
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
}

async function asUser<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const saved = cookie;
  const user = app.store.userByName(name) ?? app.store.createUser(name, "x", false);
  cookie = `openbot_session=${app.store.createSession(user.id, 60_000)}`;
  try {
    return await fn();
  } finally {
    cookie = saved;
  }
}

let source: BotDTO;
let keptMemory: MemoryDTO;
let routines: RoutineDTO[];

beforeAll(async () => {
  app = await startApp({
    ...loadConfig({}),
    port: 0,
    host: "127.0.0.1",
    dbPath: ":memory:",
    mockModel: true,
    defaultModel: "mock/scripted",
  });
  await api("POST", "/api/users", { username: "owner", password: "password123" });
  source = (
    await api("POST", "/api/bots", {
      name: "Release Notes",
      instructions: "Write release notes from the merged pull requests.",
      effort: "medium",
      permissions: { shell: "allow", write: "allow", browser: "allow", desktop: "allow" },
    })
  ).body;
  keptMemory = (await api("POST", `/api/bots/${source.id}/memories`, { text: "Group changes by area." })).body;
  await api("POST", `/api/bots/${source.id}/memories`, { text: "The owner's phone number is private." });
  routines = [
    (
      await api("POST", `/api/bots/${source.id}/routines`, {
        name: "Weekly",
        kind: "schedule",
        cron: "0 9 * * 1",
        timezone: "Europe/Berlin",
        prompt: "Draft this week's notes.",
      })
    ).body,
    (await api("POST", `/api/bots/${source.id}/routines`, { name: "On release", kind: "webhook", prompt: "A release was tagged." })).body,
  ];
});

afterAll(async () => {
  await app.stop();
});

describe("templates", () => {
  let template: TemplateDTO;

  test("a bot becomes a template with only the memories and routines you pick", async () => {
    const res = await api("POST", "/api/templates", {
      fromBot: { botId: source.id, memoryIds: [keptMemory.id], routineIds: routines.map((r) => r.id) },
      description: "Weekly release notes",
    });
    expect(res.status).toBe(201);
    template = res.body;
    expect(res.headers.get("location")).toBe(`/api/templates/${template.id}`);
    expect(template).toMatchObject({
      name: "Release Notes",
      description: "Weekly release notes",
      instructions: "Write release notes from the merged pull requests.",
      model: "mock/scripted",
      effort: "medium",
      workspace: "release-notes",
      memories: ["Group changes by area."],
      routines: [
        { name: "Weekly", kind: "schedule", cron: "0 9 * * 1", timezone: "Europe/Berlin", prompt: "Draft this week's notes." },
        { name: "On release", kind: "webhook", cron: null, timezone: null, prompt: "A release was tagged." },
      ],
    });
    // No conversation, binding, permissions or webhook secrets.
    const text = JSON.stringify(template);
    expect(text).not.toContain(routines[1].webhookUrl!.split("/").at(-1)!);
    expect(text).not.toContain("phone");
    expect(text).not.toContain("permissions");
    expect((await api("GET", "/api/templates")).body.map((t: TemplateDTO) => t.id)).toEqual([template.id]);
  });

  test("picking another bot's memory is refused", async () => {
    const other = (await api("POST", "/api/bots", { name: "Other" })).body as BotDTO;
    const res = await api("POST", "/api/templates", { fromBot: { botId: other.id, memoryIds: [keptMemory.id] } });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain("has no memory");
  });

  test("the file round-trips and works on another server", async () => {
    const res = await api("GET", `/api/templates/${template.id}/file`);
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="release-notes.openbot-template.json"');
    const file = res.body as TemplateFile;
    expect(file.format).toBe("openbot-template");
    expect(file.version).toBe(1);
    expect(Object.keys(file)).not.toContain("id");

    const imported = await api("POST", "/api/templates", { ...file, name: "Imported notes" });
    expect(imported.status).toBe(201);
    const { id: _a, createdAt: _b, updatedAt: _c, ...content } = imported.body as TemplateDTO;
    expect(content).toEqual({ ...file, format: undefined, version: undefined, name: "Imported notes" } as any);
    expect((await api("DELETE", `/api/templates/${imported.body.id}`)).status).toBe(204);
  });

  test("bad files and bad content are refused", async () => {
    const bad = async (data: unknown) => (await api("POST", "/api/templates", data)).body.error as string;
    expect(await bad({ format: "something-else", version: 1, name: "X" })).toContain("not an OpenBot template file");
    expect(await bad({ format: "openbot-template", version: 2, name: "X" })).toContain("needs a newer OpenBot");
    expect(await bad({ name: "X", workspace: "../etc" })).toContain("plain folder name");
    expect(await bad({ name: "X", workspace: "a/b" })).toContain("plain folder name");
    expect(await bad({ name: "X", routines: [{ name: "R", kind: "schedule", cron: "every day", prompt: "p" }] })).toContain("cron");
    expect(await bad({ name: "" })).toBeTruthy();
  });

  test("a template written directly gets defaults, and edits are checked", async () => {
    const res = await api("POST", "/api/templates", { name: "Inbox Triage", instructions: "Sort my mail." });
    expect(res.body).toMatchObject({
      name: "Inbox Triage",
      workspace: "inbox-triage",
      effort: "high",
      model: null,
      memories: [],
      routines: [],
    });
    const patched = await api("PATCH", `/api/templates/${res.body.id}`, { description: "Mail", memories: ["Newsletters go to Later."] });
    expect(patched.body).toMatchObject({ name: "Inbox Triage", description: "Mail", memories: ["Newsletters go to Later."] });
    expect((await api("PATCH", `/api/templates/${res.body.id}`, { effort: "extreme" })).status).toBe(400);
    expect((await api("DELETE", `/api/templates/${res.body.id}`)).status).toBe(204);
    expect((await api("GET", `/api/templates/${res.body.id}`)).status).toBe(404);
  });

  test("a bot from a template starts on Ask with paused routines and records its template", async () => {
    const res = await api("POST", "/api/bots", { templateId: template.id, name: "Notes for app" });
    expect(res.status).toBe(201);
    const bot = res.body as BotDTO;
    expect(bot).toMatchObject({
      name: "Notes for app",
      instructions: "Write release notes from the merged pull requests.",
      effort: "medium",
      model: "mock/scripted",
      workspace: "~/OpenBot/release-notes",
      computerId: null,
      permissions: { shell: "ask", write: "ask", browser: "ask", desktop: "ask" },
      template: { id: template.id, name: "Release Notes" },
    });
    expect((await api("GET", `/api/bots/${bot.id}/memories`)).body.map((m: MemoryDTO) => m.text)).toEqual(["Group changes by area."]);
    const made = (await api("GET", `/api/bots/${bot.id}/routines`)).body as RoutineDTO[];
    expect(made.map((r) => [r.name, r.enabled])).toEqual([
      ["Weekly", false],
      ["On release", false],
    ]);
    // A fresh webhook secret, not the source bot's.
    expect(made[1].webhookUrl).toBeTruthy();
    expect(made[1].webhookUrl).not.toBe(routines[1].webhookUrl);
  });

  test("permissions cannot be raised when creating from a template", async () => {
    const res = await api("POST", "/api/bots", { templateId: template.id, permissions: { shell: "allow" } });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain("Ask");
  });

  test("a suggested model this server lacks falls back to the default", async () => {
    const t = (await api("POST", "/api/templates", { name: "Elsewhere", model: "nowhere/model-x" })).body as TemplateDTO;
    const bot = (await api("POST", "/api/bots", { templateId: t.id })).body as BotDTO;
    expect(bot).toMatchObject({ name: "Elsewhere", model: "mock/scripted", workspace: "~/OpenBot/elsewhere" });
    await api("DELETE", `/api/templates/${t.id}`);
    expect((await api("GET", `/api/bots/${bot.id}`)).body.template).toEqual({ id: null, name: "Elsewhere" });
  });

  test("other people cannot see or use your templates", async () => {
    await asUser("mallory", async () => {
      expect((await api("GET", "/api/templates")).body).toEqual([]);
      expect((await api("GET", `/api/templates/${template.id}`)).status).toBe(404);
      expect((await api("GET", `/api/templates/${template.id}/file`)).status).toBe(404);
      expect((await api("POST", "/api/bots", { templateId: template.id })).status).toBe(404);
      expect((await api("POST", "/api/templates", { fromBot: { botId: source.id } })).status).toBe(404);
    });
  });
});
