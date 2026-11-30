// JSON API for the web UI and the computer agent's enrollment.

import { z } from "zod";
import type { ConfigDTO } from "../shared/api.ts";
import { VERSION } from "../shared/version.ts";
import type { App } from "./app.ts";
import {
  checkPassword,
  clearedSessionCookie,
  hashPassword,
  readCookie,
  SESSION_COOKIE,
  SESSION_TTL_MS,
  sameOrigin,
  sessionCookie,
  sessionUser,
  validateCredentials,
} from "./auth.ts";
import { type BotRow, newSecret, type Permission, sha256, type UserRow } from "./db.ts";
import { approvalDTO, botDTO, computerDTO, inboxDTO, memoryDTO, messageDTO, userDTO } from "./dto.ts";
import { RoutineError } from "./routines.ts";

const PAIRING_TTL_MS = 15 * 60 * 1000;
const BOT_COLORS = ["#2563eb", "#16a34a", "#db2777", "#ea580c", "#7c3aed", "#0891b2", "#ca8a04", "#dc2626"];

interface Ctx {
  app: App;
  req: Request;
  url: URL;
  ip: string;
  params: Record<string, string>;
  user: UserRow; // set for routes that need a session
}

type Handler = (ctx: Ctx) => Response | Promise<Response>;

interface Route {
  method: string;
  pattern: RegExp;
  keys: string[];
  handler: Handler;
  auth: boolean;
}

const routes: Route[] = [];

function route(method: string, path: string, handler: Handler, opts: { auth?: boolean } = {}) {
  const keys: string[] = [];
  const pattern = new RegExp(
    `^${path.replace(/:(\w+)/g, (_m, k) => {
      keys.push(k);
      return "([^/]+)";
    })}$`,
  );
  routes.push({ method, pattern, keys, handler, auth: opts.auth ?? true });
}

export async function handleHttp(app: App, req: Request, url: URL, ip: string): Promise<Response> {
  for (const r of routes) {
    if (r.method !== req.method) continue;
    const m = r.pattern.exec(url.pathname);
    if (!m) continue;
    const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
    const mutating = req.method !== "GET" && req.method !== "HEAD";
    const isApi = url.pathname.startsWith("/api/");
    if (isApi && mutating) {
      // Cross-site forms cannot send JSON, and browsers send Origin on cross-site requests.
      if (!sameOrigin(req)) return fail(403, "Cross-site request refused.");
      if (!(req.headers.get("content-type") ?? "").includes("application/json")) return fail(415, "Send JSON.");
    }
    let user: UserRow | null = null;
    if (r.auth) {
      user = sessionUser(app.store, req);
      if (!user) return fail(401, "Sign in first.");
    }
    try {
      return await r.handler({ app, req, url, ip, params, user: user as UserRow });
    } catch (err) {
      if (err instanceof HttpError) return fail(err.status, err.message);
      if (err instanceof RoutineError) return fail(400, err.message);
      console.error(`[http] ${req.method} ${url.pathname}:`, err);
      return fail(500, "Internal error.");
    }
  }
  if (url.pathname.startsWith("/api/")) return fail(404, "Not found.");
  return new Response("Not found", { status: 404 });
}

// ---------- helpers ----------

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", ...headers } });
}

function fail(status: number, error: string): Response {
  return json({ error }, status);
}

async function body<T extends z.ZodType>(req: Request, schema: T): Promise<z.infer<T>> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    throw new HttpError(400, "The request body is not valid JSON.");
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new HttpError(400, z.prettifyError(parsed.error));
  return parsed.data;
}

function baseUrl(ctx: { app: App; req: Request; url: URL }): string {
  if (ctx.app.config.publicUrl) return ctx.app.config.publicUrl;
  const proto = ctx.req.headers.get("x-forwarded-proto") ?? ctx.url.protocol.replace(":", "");
  const host = ctx.req.headers.get("x-forwarded-host") ?? ctx.req.headers.get("host") ?? ctx.url.host;
  return `${proto}://${host}`;
}

function ownBot(ctx: Ctx): BotRow {
  const bot = ctx.app.store.bot(ctx.params.id);
  if (!bot || bot.user_id !== ctx.user.id) throw new HttpError(404, "No such bot.");
  return bot;
}

function ownComputer(ctx: Ctx, id: string) {
  const c = ctx.app.store.computer(id);
  if (!c || c.user_id !== ctx.user.id) throw new HttpError(404, "No such computer.");
  return c;
}

/** At most `limit` attempts per key per minute (sign-in and enrollment). */
const attempts = new Map<string, { count: number; reset: number }>();
function limit(key: string, max = 10) {
  const now = Date.now();
  const entry = attempts.get(key);
  if (!entry || entry.reset < now) {
    attempts.set(key, { count: 1, reset: now + 60_000 });
    if (attempts.size > 10_000) attempts.clear();
    return;
  }
  if (++entry.count > max) throw new HttpError(429, "Too many attempts. Wait a minute and try again.");
}

function slug(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "bot"
  );
}

function signupOpen(app: App): boolean {
  return app.config.signup === "open" || app.store.countUsers() === 0;
}

// ---------- session ----------

const credentials = z.object({ username: z.string(), password: z.string() });

route(
  "GET",
  "/api/session",
  (ctx) => {
    const user = sessionUser(ctx.app.store, ctx.req);
    return json({ user: user ? userDTO(user) : null, signupOpen: signupOpen(ctx.app) });
  },
  { auth: false },
);

route(
  "POST",
  "/api/signup",
  async (ctx) => {
    limit(`signup:${ctx.ip}`);
    const { username, password } = await body(ctx.req, credentials);
    if (!signupOpen(ctx.app)) throw new HttpError(403, "Sign-up is closed. Ask the server admin to create an account for you.");
    const problem = validateCredentials(username, password);
    if (problem) throw new HttpError(400, problem);
    if (ctx.app.store.userByName(username)) throw new HttpError(409, "That username is taken.");
    const user = ctx.app.store.createUser(username, await hashPassword(password), ctx.app.store.countUsers() === 0);
    const token = ctx.app.store.createSession(user.id, SESSION_TTL_MS);
    return json({ user: userDTO(user) }, 201, { "set-cookie": sessionCookie(token, baseUrl(ctx).startsWith("https:")) });
  },
  { auth: false },
);

route(
  "POST",
  "/api/login",
  async (ctx) => {
    limit(`login:${ctx.ip}`);
    const { username, password } = await body(ctx.req, credentials);
    const user = await checkPassword(ctx.app.store, username, password);
    if (!user) throw new HttpError(401, "Wrong username or password.");
    const token = ctx.app.store.createSession(user.id, SESSION_TTL_MS);
    return json({ user: userDTO(user) }, 200, { "set-cookie": sessionCookie(token, baseUrl(ctx).startsWith("https:")) });
  },
  { auth: false },
);

route(
  "POST",
  "/api/logout",
  (ctx) => {
    const token = readCookie(ctx.req, SESSION_COOKIE);
    if (token) ctx.app.store.deleteSession(token);
    return json({ ok: true }, 200, { "set-cookie": clearedSessionCookie() });
  },
  { auth: false },
);

route("POST", "/api/password", async (ctx) => {
  const { current, next } = await body(ctx.req, z.object({ current: z.string(), next: z.string() }));
  if (!(await checkPassword(ctx.app.store, ctx.user.username, current))) throw new HttpError(403, "The current password is wrong.");
  const problem = validateCredentials(ctx.user.username, next);
  if (problem) throw new HttpError(400, problem);
  ctx.app.store.setPassword(ctx.user.id, await hashPassword(next));
  return json({ ok: true });
});

route("GET", "/api/config", (ctx) => {
  const cfg: ConfigDTO = {
    models: ctx.app.models.list(),
    defaultModel: ctx.app.config.defaultModel,
    providers: ctx.app.models.providerIds,
    publicUrl: baseUrl(ctx),
    version: VERSION,
  };
  return json(cfg);
});

// ---------- computers ----------

function listComputers(app: App, userId: string) {
  const bots = app.store.botsOf(userId);
  return app.store.computersOf(userId).map((c) =>
    computerDTO(
      c,
      app.hub.isOnline(c.id),
      app.hub.lastSeen(c.id),
      bots.filter((b) => b.computer_id === c.id).map((b) => b.id),
    ),
  );
}

route("GET", "/api/computers", (ctx) => json(listComputers(ctx.app, ctx.user.id)));

route("POST", "/api/computers/pair", async (ctx) => {
  const { name } = await body(ctx.req, z.object({ name: z.string().max(64).optional() }));
  const code = ctx.app.store.createPairingCode(ctx.user.id, name?.trim() || null, PAIRING_TTL_MS);
  return json({ code, expiresAt: Date.now() + PAIRING_TTL_MS, serverUrl: baseUrl(ctx) }, 201);
});

route(
  "POST",
  "/api/computers/enroll",
  async (ctx) => {
    limit(`enroll:${ctx.ip}`);
    const { code, name } = await body(ctx.req, z.object({ code: z.string().min(4).max(32), name: z.string().max(64).optional() }));
    const pairing = ctx.app.store.takePairingCode(code);
    if (!pairing) throw new HttpError(403, "The pairing code is wrong or expired. Create a new one in the web app.");
    const token = newSecret(32);
    const finalName = pairing.name || name?.trim() || "Computer";
    const computer = ctx.app.store.createComputer(pairing.user_id, finalName, sha256(token));
    ctx.app.events.toUser(pairing.user_id, { type: "computers.changed" });
    return json({ computerId: computer.id, name: computer.name, token }, 201);
  },
  { auth: false },
);

route("PATCH", "/api/computers/:id", async (ctx) => {
  const c = ownComputer(ctx, ctx.params.id);
  const { name } = await body(ctx.req, z.object({ name: z.string().trim().min(1).max(64) }));
  ctx.app.store.renameComputer(c.id, name);
  ctx.app.events.toUser(ctx.user.id, { type: "computers.changed" });
  return json({ ok: true });
});

route("DELETE", "/api/computers/:id", (ctx) => {
  const c = ownComputer(ctx, ctx.params.id);
  ctx.app.hub.kick(c.id, "This computer was removed from OpenBot.");
  ctx.app.store.deleteComputer(c.id); // bound bots become unbound
  ctx.app.events.toUser(ctx.user.id, { type: "computers.changed" });
  ctx.app.events.toUser(ctx.user.id, { type: "bots.changed" });
  return json({ ok: true });
});

// ---------- bots ----------

const permission = z.enum(["ask", "allow"]);
const botFields = z.object({
  name: z.string().trim().min(1).max(64),
  instructions: z.string().max(20_000),
  model: z.string().min(1).max(200),
  effort: z.enum(["low", "medium", "high", "xhigh", "max"]),
  computerId: z.string().nullable(),
  workspace: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .refine((s) => !/[\n\r\0]/.test(s), "The working folder must be one line."),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  permissions: z.object({ shell: permission, write: permission }).partial(),
});

function checkBinding(ctx: Ctx, computerId: string | null | undefined) {
  if (computerId) ownComputer(ctx, computerId);
}

function checkModel(app: App, model: string | undefined) {
  if (model === undefined) return;
  try {
    app.models.resolve(model);
  } catch (err) {
    throw new HttpError(400, err instanceof Error ? err.message : String(err));
  }
}

route("GET", "/api/bots", (ctx) => json(ctx.app.store.botsOf(ctx.user.id).map((b) => botDTO(b, ctx.app.runner.state(b.id)))));

route("POST", "/api/bots", async (ctx) => {
  const input = await body(ctx.req, botFields.partial().required({ name: true }));
  checkBinding(ctx, input.computerId);
  const model = input.model ?? ctx.app.config.defaultModel;
  checkModel(ctx.app, model);
  const count = ctx.app.store.botsOf(ctx.user.id).length;
  if (count >= 50) throw new HttpError(400, "You can have at most 50 bots.");
  const bot = ctx.app.store.createBot({
    user_id: ctx.user.id,
    name: input.name,
    color: input.color ?? BOT_COLORS[count % BOT_COLORS.length],
    instructions: input.instructions ?? "",
    model,
    effort: input.effort ?? "high",
    computer_id: input.computerId ?? null,
    workspace: input.workspace ?? `~/OpenBot/${slug(input.name)}`,
    perm_shell: (input.permissions?.shell ?? "ask") as Permission,
    perm_write: (input.permissions?.write ?? "ask") as Permission,
  });
  ctx.app.events.toUser(ctx.user.id, { type: "bots.changed" });
  ctx.app.events.toUser(ctx.user.id, { type: "computers.changed" });
  return json(botDTO(bot, "idle"), 201);
});

route("PATCH", "/api/bots/:id", async (ctx) => {
  const bot = ownBot(ctx);
  const input = await body(ctx.req, botFields.partial());
  checkBinding(ctx, input.computerId);
  checkModel(ctx.app, input.model);
  ctx.app.store.updateBot(bot.id, {
    name: input.name,
    instructions: input.instructions,
    model: input.model,
    effort: input.effort,
    computer_id: input.computerId,
    workspace: input.workspace,
    color: input.color,
    perm_shell: input.permissions?.shell,
    perm_write: input.permissions?.write,
  });
  ctx.app.events.toUser(ctx.user.id, { type: "bots.changed" });
  if (input.computerId !== undefined) ctx.app.events.toUser(ctx.user.id, { type: "computers.changed" });
  const updated = ctx.app.store.bot(bot.id)!;
  return json(botDTO(updated, ctx.app.runner.state(bot.id)));
});

route("DELETE", "/api/bots/:id", async (ctx) => {
  const bot = ownBot(ctx);
  ctx.app.runner.stop(bot.id);
  await ctx.app.runner.idle(bot.id);
  for (const r of ctx.app.store.routinesOf(bot.id)) ctx.app.routines.delete(r);
  ctx.app.store.deleteBot(bot.id);
  ctx.app.events.toUser(ctx.user.id, { type: "bots.changed" });
  ctx.app.events.toUser(ctx.user.id, { type: "computers.changed" });
  return json({ ok: true });
});

route("GET", "/api/bots/:id/messages", (ctx) => {
  const bot = ownBot(ctx);
  const limitN = Math.min(Number(ctx.url.searchParams.get("limit") ?? 100) || 100, 500);
  const before = Number(ctx.url.searchParams.get("before") ?? 0);
  const rows = before > 0 ? ctx.app.store.messagesBefore(bot.id, before, limitN) : ctx.app.store.messages(bot.id, { limit: limitN });
  return json({
    messages: rows.map(messageDTO),
    hasMore: rows.length === limitN,
    inbox: ctx.app.store.inbox(bot.id).map(inboxDTO),
    state: ctx.app.runner.state(bot.id),
  });
});

route("POST", "/api/bots/:id/messages", async (ctx) => {
  const bot = ownBot(ctx);
  const { text, timezone } = await body(
    ctx.req,
    z.object({ text: z.string().trim().min(1).max(100_000), timezone: z.string().max(64).optional() }),
  );
  let tz: string | undefined;
  if (timezone) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: timezone });
      tz = timezone;
    } catch {
      tz = undefined;
    }
  }
  const row = ctx.app.runner.submit(bot, text, { source: "chat", timezone: tz });
  return json(inboxDTO(row), 202);
});

route("DELETE", "/api/bots/:id/inbox/:inboxId", (ctx) => {
  const bot = ownBot(ctx);
  if (!ctx.app.runner.unqueue(bot, Number(ctx.params.inboxId))) throw new HttpError(404, "That message was already picked up.");
  return json({ ok: true });
});

route("POST", "/api/bots/:id/stop", (ctx) => {
  const bot = ownBot(ctx);
  return json({ stopped: ctx.app.runner.stop(bot.id) });
});

route("POST", "/api/bots/:id/clear", (ctx) => {
  const bot = ownBot(ctx);
  if (!ctx.app.runner.clear(bot)) throw new HttpError(409, "The bot is working. Stop it first.");
  return json({ ok: true });
});

// ---------- memories ----------

route("GET", "/api/bots/:id/memories", (ctx) => json(ctx.app.store.memories(ownBot(ctx).id).map(memoryDTO)));

route("POST", "/api/bots/:id/memories", async (ctx) => {
  const bot = ownBot(ctx);
  const { text } = await body(ctx.req, z.object({ text: z.string().trim().min(1).max(2000) }));
  const m = ctx.app.store.addMemory(bot.id, text);
  ctx.app.events.toUser(ctx.user.id, { type: "memories.changed", botId: bot.id });
  return json(memoryDTO(m), 201);
});

route("DELETE", "/api/bots/:id/memories/:memoryId", (ctx) => {
  const bot = ownBot(ctx);
  if (!ctx.app.store.deleteMemory(bot.id, ctx.params.memoryId)) throw new HttpError(404, "No such memory.");
  ctx.app.events.toUser(ctx.user.id, { type: "memories.changed", botId: bot.id });
  return json({ ok: true });
});

// ---------- routines ----------

const routineFields = z.object({
  name: z.string().max(100),
  kind: z.enum(["schedule", "webhook"]),
  cron: z.string().max(100).nullable(),
  timezone: z.string().max(64).nullable(),
  prompt: z.string().max(10_000),
  enabled: z.boolean(),
});

function ownRoutine(ctx: Ctx) {
  const r = ctx.app.store.routine(ctx.params.routineId);
  const bot = r ? ctx.app.store.bot(r.bot_id) : null;
  if (!r || !bot || bot.user_id !== ctx.user.id) throw new HttpError(404, "No such routine.");
  return r;
}

route("GET", "/api/bots/:id/routines", (ctx) => {
  const bot = ownBot(ctx);
  const base = baseUrl(ctx);
  return json(ctx.app.store.routinesOf(bot.id).map((r) => ctx.app.routines.dto(r, base)));
});

route("POST", "/api/bots/:id/routines", async (ctx) => {
  const bot = ownBot(ctx);
  const input = await body(ctx.req, routineFields.partial().required({ name: true, kind: true, prompt: true }));
  const row = ctx.app.routines.create(bot, input);
  return json(ctx.app.routines.dto(row, baseUrl(ctx)), 201);
});

route("PATCH", "/api/routines/:routineId", async (ctx) => {
  const r = ownRoutine(ctx);
  const input = await body(ctx.req, routineFields.omit({ kind: true }).partial());
  const row = ctx.app.routines.update(r, input);
  return json(ctx.app.routines.dto(row, baseUrl(ctx)));
});

route("DELETE", "/api/routines/:routineId", (ctx) => {
  ctx.app.routines.delete(ownRoutine(ctx));
  return json({ ok: true });
});

route("POST", "/api/routines/:routineId/run", (ctx) => {
  const r = ownRoutine(ctx);
  ctx.app.routines.fire(r, r.kind === "webhook" ? "(manual test run from the web app)" : undefined);
  return json({ ok: true }, 202);
});

route(
  "POST",
  "/hooks/:token",
  async (ctx) => {
    const r = ctx.app.store.routineByWebhook(ctx.params.token);
    if (!r) return fail(404, "Unknown webhook.");
    if (!r.enabled) return fail(409, "This webhook is paused.");
    limit(`hook:${r.id}`, 60);
    const payload = (await ctx.req.text()).slice(0, 100_000);
    ctx.app.routines.fire(r, payload);
    return json({ queued: true }, 202);
  },
  { auth: false },
);

// ---------- approvals ----------

route("GET", "/api/approvals", (ctx) => {
  const botIds = ctx.app.store.botsOf(ctx.user.id).map((b) => b.id);
  return json(ctx.app.store.pendingApprovals(botIds).map(approvalDTO));
});

route("POST", "/api/approvals/:approvalId", async (ctx) => {
  const { decision } = await body(ctx.req, z.object({ decision: z.enum(["allow", "always", "deny"]) }));
  if (!ctx.app.runner.resolveApproval(ctx.user.id, ctx.params.approvalId, decision)) {
    throw new HttpError(409, "This approval is no longer waiting.");
  }
  return json({ ok: true });
});

// ---------- health ----------

route("GET", "/healthz", () => json({ ok: true, version: VERSION }), { auth: false });
