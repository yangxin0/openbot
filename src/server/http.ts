// RESTful JSON API for the web UI and for computer enrollment.
//
// Resources are nouns, verbs are HTTP methods: POST creates (201 + Location,
// or 202 when the work happens later), PATCH updates, DELETE removes (204).
// Errors are { "error": "<message>" } with a matching status code.

import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type {
  AdminComputerDTO,
  AdminDataDTO,
  AdminModelsDTO,
  AdminProviderDTO,
  AdminPushDTO,
  AdminUserDTO,
  ChannelDTO,
  ConfigDTO,
  InviteDTO,
  ProviderProxyDTO,
  ProviderTestDTO,
  ServerOverviewDTO,
  TemplateContent,
  ThreadDTO,
  VaultItemDTO,
  VaultUseDTO,
} from "../shared/api.ts";
import { fileBlocks, fileText, MAX_FILE_BYTES, MAX_FILES, textBytes } from "../shared/message-files.ts";
import { imageBlocks, pictureSize } from "../shared/message-pictures.ts";
import {
  PICTURE_COLORS,
  PICTURE_MAX_BYTES,
  PICTURE_STYLES,
  PICTURE_TYPES,
  pictureTypeOf,
  resultPictureTypeOf,
  shapeFits,
} from "../shared/pictures.ts";
import { PARTS, PICTURE_UPLOAD_MAX_BYTES, SENT_FILE_MAX_BYTES, SENT_FILES_MAX } from "../shared/protocol.ts";
import { PROXY_HOST, PROXY_KINDS } from "../shared/proxy.ts";
import { fileTypeOf, sentFileName } from "../shared/sent-files.ts";
import { VERSION } from "../shared/version.ts";
import type { App } from "./app.ts";
import {
  bearerToken,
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
import { ChannelError } from "./channels/manager.ts";
import { addEnvProvider, addStoredProvider, applyPush, defaultModel, hiddenModels, sealSetting } from "./console.ts";
import {
  type BotRow,
  type ChannelRow,
  type InviteRow,
  MAIN_THREAD,
  newId,
  newSecret,
  type Permission,
  type ProviderRow,
  type ProxyRow,
  type PushSubscriptionRow,
  partsOff,
  sha256,
  type TemplateRow,
  type TemplateShareRow,
  type UserRow,
  type VaultItemRow,
} from "./db.ts";
import {
  approvalDTO,
  botDTO,
  inboxDTO,
  memoryDTO,
  messageDTO,
  pictureOf,
  sectionDTO,
  templateContentOf,
  templateDTO,
  userDTO,
  vaultRequestDTO,
} from "./dto.ts";
import { fullBot, listBots, listComputers, listSections } from "./live-state.ts";
import { allowedEndpoint, nativeEndpoint } from "./push.ts";
import { RoutineError } from "./routines.ts";
import {
  checkContent,
  folderName,
  fromBot,
  MAX_TEMPLATES_PER_USER,
  parseFile,
  TEMPLATE_FORMAT,
  TemplateError,
  type templateContent,
  toFile,
} from "./templates.ts";
import { loadVaultKeys, rotateKey, VaultError } from "./vault.ts";

const PAIRING_TTL_MS = 15 * 60 * 1000;
/** A new bot's colour: the next one of the picker's twelve. */
const nextColor = (count: number) => PICTURE_COLORS[(count * 5) % PICTURE_COLORS.length].hex;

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
  /** The body is not JSON (an uploaded picture); the handler checks its type. */
  raw: boolean;
}

const routes: Route[] = [];

function route(method: string, path: string, handler: Handler, opts: { auth?: boolean; raw?: boolean } = {}) {
  const keys: string[] = [];
  const pattern = new RegExp(
    `^${path.replace(/:(\w+)/g, (_m, k) => {
      keys.push(k);
      return "([^/]+)";
    })}$`,
  );
  routes.push({ method, pattern, keys, handler, auth: opts.auth ?? true, raw: opts.raw ?? false });
}

/** JSON answers from this size on are sent compressed to whoever takes that. */
const COMPRESS_FROM = 1024;

/**
 * An answer as it goes out: JSON and plain text (a file of a message) are compressed: a page
 * of messages in words shrinks to about a fifth, which is seconds on a slow link. Pictures and
 * the app's own files are compressed already.
 */
async function compressed(req: Request, res: Response): Promise<Response> {
  const type = res.headers.get("content-type") ?? "";
  if (res.headers.has("content-encoding") || !(type.startsWith("application/json") || type.startsWith("text/plain"))) return res;
  const body = new Uint8Array(await res.arrayBuffer());
  const headers = new Headers(res.headers);
  headers.set("vary", "accept-encoding");
  if (body.length < COMPRESS_FROM || !/\bgzip\b/.test(req.headers.get("accept-encoding") ?? ""))
    return new Response(body, { status: res.status, headers });
  headers.set("content-encoding", "gzip");
  return new Response(Bun.gzipSync(body), { status: res.status, headers });
}

export async function handleHttp(app: App, req: Request, url: URL, ip: string): Promise<Response> {
  return compressed(req, await answer(app, req, url, ip));
}

async function answer(app: App, req: Request, url: URL, ip: string): Promise<Response> {
  const allowed: string[] = [];
  for (const r of routes) {
    const m = r.pattern.exec(url.pathname);
    if (!m) continue;
    if (r.method !== req.method) {
      allowed.push(r.method);
      continue;
    }
    const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
    const isApi = url.pathname.startsWith("/api/");
    if (isApi && req.method !== "GET" && req.method !== "HEAD") {
      // Browsers send Origin on cross-site requests; cross-site forms cannot send JSON,
      // and cross-site PATCH/DELETE need a CORS preflight we never grant.
      if (!sameOrigin(req)) return fail(403, "Cross-site request refused.");
      const hasBody = req.method === "POST" || req.method === "PUT" || req.method === "PATCH";
      if (hasBody && !r.raw && !(req.headers.get("content-type") ?? "").includes("application/json")) return fail(415, "Send JSON.");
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
      if (err instanceof RoutineError || err instanceof TemplateError) return fail(400, err.message);
      if (err instanceof VaultError) return fail(500, err.message);
      if (err instanceof ChannelError) return fail(400, err.message);
      console.error(`[http] ${req.method} ${url.pathname}:`, err);
      return fail(500, "Internal error.");
    }
  }
  if (allowed.length)
    return new Response(JSON.stringify({ error: "Method not allowed." }), {
      status: 405,
      headers: { allow: allowed.join(", "), "content-type": "application/json" },
    });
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

function created(data: unknown, location: string, headers: Record<string, string> = {}): Response {
  return json(data, 201, { location, ...headers });
}

function noContent(headers: Record<string, string> = {}): Response {
  return new Response(null, { status: 204, headers });
}

/** What a JSON body may weigh (the server takes bigger requests only for a file a bot sends). */
const JSON_MAX_BYTES = 4 * 1024 * 1024;

async function body<T extends z.ZodType>(req: Request, schema: T): Promise<z.infer<T>> {
  const text = await req.text();
  if (text.length > JSON_MAX_BYTES) throw new HttpError(413, "The request is too large.");
  return parseBody(text, schema);
}

/** A JSON body already read as text, checked against a schema. */
function parseBody<T extends z.ZodType>(text: string, schema: T): z.infer<T> {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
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
/** Counters per server, so two servers in one process (tests) do not share them. */
const attemptsByApp = new WeakMap<App, Map<string, { count: number; reset: number }>>();
function limit(app: App, key: string, max = 10) {
  let attempts = attemptsByApp.get(app);
  if (!attempts) {
    attempts = new Map();
    attemptsByApp.set(app, attempts);
  }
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

/** Sign-up: by invite or open to anyone; OPENBOT_SIGNUP wins over the console's setting. */
function signupPolicy(app: App): "invite" | "open" {
  if (app.config.signupFromEnv) return app.config.signup === "open" ? "open" : "invite";
  return app.store.setting("signup") === "open" ? "open" : "invite";
}

function signupOpen(app: App): boolean {
  return signupPolicy(app) === "open" || app.store.countUsers() === 0;
}

// ---------- session (sign in / out) and users (sign up, password) ----------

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

/**
 * An app without a page (the phone app: no Origin) keeps its session itself and sends it as the
 * cookie, so it gets it in the answer too. A page never does: browsers send Origin with every
 * POST, and its cookie is HttpOnly, out of its scripts' reach.
 */
const appSession = (req: Request, token: string) => (req.headers.get("origin") ? {} : { token });

// Sign in.
route(
  "POST",
  "/api/session",
  async (ctx) => {
    limit(ctx.app, `login:${ctx.ip}`);
    const { username, password } = await body(ctx.req, credentials);
    const user = await checkPassword(ctx.app.store, username, password);
    if (!user) throw new HttpError(401, "Wrong username or password.");
    if (user.disabled) throw new HttpError(403, "This account is turned off. Ask the server's admin.");
    const token = ctx.app.store.createSession(user.id, SESSION_TTL_MS, deviceLabel(ctx.req.headers.get("user-agent")));
    return created({ user: userDTO(user), ...appSession(ctx.req, token) }, "/api/session", {
      "set-cookie": sessionCookie(token, baseUrl(ctx).startsWith("https:")),
    });
  },
  { auth: false },
);

// Sign out.
route(
  "DELETE",
  "/api/session",
  (ctx) => {
    const token = readCookie(ctx.req, SESSION_COOKIE);
    const user = token ? ctx.app.store.userBySession(token) : null;
    if (token) ctx.app.store.deleteSession(token);
    // A device that is signed out may not go on watching (or controlling) a bot's screen.
    if (user) ctx.app.views.sessionsChanged(user.id);
    return noContent({ "set-cookie": clearedSessionCookie() });
  },
  { auth: false },
);

// Sign up: the first account (who becomes admin), anyone while sign-up is open, or anyone
// with an invite. An admin who is signed in creates an account with a generated password.
route(
  "POST",
  "/api/users",
  async (ctx) => {
    limit(ctx.app, `signup:${ctx.ip}`);
    const input = await body(
      ctx.req,
      z.object({ username: z.string(), password: z.string().optional(), invite: z.string().max(200).optional() }),
    );
    const me = sessionUser(ctx.app.store, ctx.req);
    if (me?.is_admin === 1 && input.password === undefined) {
      const password = newSecret(12);
      const problem = validateCredentials(input.username, password);
      if (problem) throw new HttpError(400, problem);
      if (ctx.app.store.userByName(input.username)) throw new HttpError(409, "That username is taken.");
      const user = ctx.app.store.createUser(input.username, await hashPassword(password), false);
      return created({ user: adminUserDTO(ctx.app, user), password }, `/api/users/${user.id}`);
    }
    const password = input.password ?? "";
    const invite = input.invite ? ctx.app.store.inviteByToken(input.invite) : null;
    if (input.invite && !invite) throw new HttpError(403, "This invitation was used already or has expired. Ask for a new one.");
    if (!invite && !signupOpen(ctx.app)) throw new HttpError(403, "Sign-up is closed. Ask the server admin for an invitation.");
    const problem = validateCredentials(input.username, password);
    if (problem) throw new HttpError(400, problem);
    if (ctx.app.store.userByName(input.username)) throw new HttpError(409, "That username is taken.");
    const user = ctx.app.store.createUser(input.username, await hashPassword(password), ctx.app.store.countUsers() === 0);
    if (invite) ctx.app.store.spendInvite(invite.id, user.id);
    const token = ctx.app.store.createSession(user.id, SESSION_TTL_MS, deviceLabel(ctx.req.headers.get("user-agent")));
    return created({ user: userDTO(user), ...appSession(ctx.req, token) }, "/api/users/me", {
      "set-cookie": sessionCookie(token, baseUrl(ctx).startsWith("https:")),
    });
  },
  { auth: false },
);

route("GET", "/api/users/me", (ctx) => json(userDTO(ctx.user)));

/** A new password (with the current one), or the bot for the menu bar icon (null: the drop). */
route("PATCH", "/api/users/me", async (ctx) => {
  const { currentPassword, password, trayBot } = await body(
    ctx.req,
    z.object({ currentPassword: z.string().optional(), password: z.string().optional(), trayBot: z.string().nullable().optional() }),
  );
  if (password === undefined && trayBot === undefined) throw new HttpError(400, "Nothing to change.");
  if (password !== undefined) {
    if (!(await checkPassword(ctx.app.store, ctx.user.username, currentPassword ?? "")))
      throw new HttpError(403, "The current password is wrong.");
    const problem = validateCredentials(ctx.user.username, password);
    if (problem) throw new HttpError(400, problem);
  }
  if (trayBot) {
    const bot = ctx.app.store.bot(trayBot);
    if (!bot || bot.user_id !== ctx.user.id) throw new HttpError(404, "No such bot.");
    if (bot.picture_style === "image") throw new HttpError(400, "A bot with an uploaded picture can't be drawn in one colour.");
  }
  if (password !== undefined) ctx.app.store.setPassword(ctx.user.id, await hashPassword(password));
  if (trayBot !== undefined) ctx.app.store.setTrayBot(ctx.user.id, trayBot);
  const user = userDTO(ctx.app.store.userById(ctx.user.id) ?? ctx.user);
  if (trayBot !== undefined) ctx.app.events.toUser(ctx.user.id, { type: "user.changed", user });
  return json(user);
});

route("GET", "/api/config", (ctx) => {
  const cfg: ConfigDTO = {
    models: ctx.app.models.list().filter((m) => !hiddenModels(ctx.app.store).has(m.id)),
    defaultModel: defaultModel(ctx.app),
    providers: ctx.app.models.providerIds,
    publicUrl: baseUrl(ctx),
    version: VERSION,
    installer: agentBinaries(ctx.app.config.distDir).length > 0,
    pushPublicKey: ctx.app.push.keys.publicKey,
    // The phone apps register for push only when the admin set up their push service.
    nativePush: { ios: !!ctx.app.push.native.apns, android: !!ctx.app.push.native.fcm },
  };
  return json(cfg);
});

// ---------- computers ----------

route("GET", "/api/computers", (ctx) => json(listComputers(ctx.app, ctx.user.id)));

// A pairing code lets one new computer join this account within 15 minutes.
route("POST", "/api/pairing-codes", async (ctx) => {
  const { name } = await body(ctx.req, z.object({ name: z.string().max(64).optional() }));
  const code = ctx.app.store.createPairingCode(ctx.user.id, name?.trim() || null, PAIRING_TTL_MS);
  return created({ code, expiresAt: Date.now() + PAIRING_TTL_MS, serverUrl: baseUrl(ctx) }, "/api/pairing-codes");
});

// Enroll a computer. The pairing code is the credential, so no session is needed.
route(
  "POST",
  "/api/computers",
  async (ctx) => {
    limit(ctx.app, `enroll:${ctx.ip}`);
    const { code, name } = await body(ctx.req, z.object({ code: z.string().min(4).max(32), name: z.string().max(64).optional() }));
    const pairing = ctx.app.store.takePairingCode(code);
    if (!pairing) throw new HttpError(403, "The pairing code is wrong or expired. Create a new one in the web app.");
    const token = newSecret(32);
    const finalName = pairing.name || name?.trim() || "Computer";
    const computer = ctx.app.store.createComputer(pairing.user_id, finalName, sha256(token));
    ctx.app.events.computer(pairing.user_id, computer.id);
    return created({ computerId: computer.id, name: computer.name, token }, `/api/computers/${computer.id}`);
  },
  { auth: false },
);

/**
 * A picture a computer sends for the tool result it is about to send, by its own request: inside the
 * computer's socket a big one held the heartbeats behind it, and the server dropped the computer (PLAN
 * 158). The result names it by the id given here.
 */
route(
  "POST",
  "/api/computer/pictures",
  async (ctx) => {
    const token = bearerToken(ctx.req);
    const computer = token ? ctx.app.store.computerByToken(token) : null;
    if (!computer) return fail(401, "Unknown computer token.");
    // Read the whole body before answering: refusing mid-upload leaves some clients waiting.
    const bytes = new Uint8Array(await ctx.req.arrayBuffer());
    if (bytes.length > PICTURE_UPLOAD_MAX_BYTES) return fail(413, "A picture is at most 4 MB.");
    const type = (ctx.req.headers.get("content-type") ?? "").split(";")[0].trim();
    const actual = resultPictureTypeOf(bytes);
    if (!actual || actual !== type) return fail(415, "Send a PNG, JPEG, GIF or WebP picture.");
    // Only a result on its connection can name it.
    if (!ctx.app.hub.isOnline(computer.id)) return fail(409, "This computer is not connected.");
    const id = ctx.app.hub.keepPicture(computer.id, actual, bytes);
    if (!id) return fail(413, "Too many pictures wait for their results.");
    // Only the result that names it can take it: there is nothing to fetch.
    return json({ id }, 201);
  },
  { auth: false, raw: true },
);

/**
 * A file a bot sends its user (send_files): its computer uploads it during the call, by its own request as a
 * picture goes, and the result names it by the id given here. Only a call of `send_files` running on this
 * computer takes one, ten at most.
 */
route(
  "POST",
  "/api/computer/files",
  async (ctx) => {
    const token = bearerToken(ctx.req);
    const computer = token ? ctx.app.store.computerByToken(token) : null;
    if (!computer) return fail(401, "Unknown computer token.");
    const bytes = new Uint8Array(await ctx.req.arrayBuffer());
    const callId = ctx.req.headers.get("x-call-id") ?? "";
    const call = ctx.app.hub.pendingCall(computer.id, callId);
    if (call?.tool !== "send_files") return fail(409, "No call of send_files runs for this file.");
    if (bytes.length === 0) return fail(400, "The file is empty.");
    if (bytes.length > SENT_FILE_MAX_BYTES) return fail(413, "A file is at most 20 MB.");
    const name = sentFileName(ctx.req.headers.get("x-file-name"));
    if (!name) return fail(400, "Name the file (x-file-name).");
    if (ctx.app.store.botFilesOfCall(callId).length >= SENT_FILES_MAX) return fail(413, "At most 10 files go with one answer.");
    const picture = resultPictureTypeOf(bytes);
    const size = picture ? pictureSize(bytes) : null;
    const row = ctx.app.store.addBotFile(
      {
        bot_id: call.botId,
        computer_id: computer.id,
        call_id: callId,
        name,
        media_type: picture ?? fileTypeOf(name),
        size: bytes.length,
        width: size?.width ?? null,
        height: size?.height ?? null,
      },
      bytes,
    );
    return json({ id: row.id }, 201);
  },
  { auth: false, raw: true },
);

// A file a bot sent, to its owner. A picture or plain text shows where it is opened; anything else is saved,
// never run: it is the bot's computer's file.
route("GET", "/api/bots/:id/files/:fileId", (ctx) => {
  const bot = ownBot(ctx);
  const file = ctx.app.store.botFile(bot.id, ctx.params.fileId);
  if (!file) throw new HttpError(404, "No such file.");
  const shown = MESSAGE_PICTURE_TYPES.has(file.media_type) || file.media_type.startsWith("text/");
  return new Response(new Uint8Array(file.data), {
    headers: {
      "content-type": shown
        ? file.media_type.startsWith("text/")
          ? `${file.media_type}; charset=utf-8`
          : file.media_type
        : "application/octet-stream",
      "content-disposition": `${shown ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      // A sent file never changes: the app keeps it, and deletes it on signing out.
      "cache-control": "private, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
    },
  });
});

route("GET", "/api/computers/:id", (ctx) => {
  const c = ownComputer(ctx, ctx.params.id);
  return json(listComputers(ctx.app, ctx.user.id).find((x) => x.id === c.id));
});

route("PATCH", "/api/computers/:id", async (ctx) => {
  const c = ownComputer(ctx, ctx.params.id);
  const { name, parts } = await body(
    ctx.req,
    z.object({
      name: z.string().trim().min(1).max(64).optional(),
      // Turn parts of it off or on again for every bot.
      parts: z.object({ desktop: z.boolean().optional(), browser: z.boolean().optional(), agents: z.boolean().optional() }).optional(),
    }),
  );
  if (name) ctx.app.store.renameComputer(c.id, name);
  if (parts) {
    const before = partsOff(c);
    const off = PARTS.filter((p) => (parts[p] === undefined ? before.includes(p) : !parts[p]));
    ctx.app.store.setPartsOff(c.id, off);
    for (const part of off) if (!before.includes(part)) ctx.app.views.partOff(c.id, part);
    if (off.includes("agents")) ctx.app.agentRuns.stopComputer(c.id);
  }
  ctx.app.events.computer(ctx.user.id, c.id);
  return json(listComputers(ctx.app, ctx.user.id).find((x) => x.id === c.id));
});

// What coding agents do on a computer: the newest task of each bot with each agent.
route("GET", "/api/computers/:id/agent-runs", (ctx) => json(ctx.app.agentRuns.of(ownComputer(ctx, ctx.params.id).id)));

// Deleting a task that runs stops the agent.
route("DELETE", "/api/agent-runs/:id/work", (ctx) => {
  const run = ctx.app.store.agentRun(ctx.params.id);
  if (!run || ctx.app.store.bot(run.bot_id)?.user_id !== ctx.user.id) throw new HttpError(404, "No such task.");
  if (!ctx.app.agentRuns.stop(run.id)) throw new HttpError(409, "The agent is not working on it any more.");
  return noContent();
});

// Ask a computer to look again at what it can do: permissions, its browser, its coding agents.
// Naming an agent checks that one, also when it has to be downloaded first.
// Where the relay is: a device needs it to ask "at which address do you see me?" before it
// looks for a direct way to a computer. No name or password: those are given for one view each.
route("GET", "/api/relay", (ctx) => {
  const relay = ctx.app.relay;
  return json({ port: relay?.port ?? 0, tcpPort: relay?.tcpPort ?? 0 });
});

// Is there a direct way between this device and a computer? The device's offer goes to the
// computer and the computer's answer comes back; what the two then find out is the device's.
route("POST", "/api/computers/:id/way-checks", async (ctx) => {
  const c = ownComputer(ctx, ctx.params.id);
  const { sdp } = await body(ctx.req, z.object({ sdp: z.string().min(1).max(20_000) }));
  // (A computer that is off is not waited for: the question cannot be passed on, and that is said at once.)
  if (ctx.app.hub.isOnline(c.id) && !ctx.app.store.capabilitiesOf(c.id).way)
    throw new HttpError(409, "This computer cannot be asked for its way (an older agent).");
  try {
    return created({ sdp: await ctx.app.ways.check(c.id, sdp) }, `/api/computers/${c.id}/way-checks`);
  } catch (err) {
    throw new HttpError(409, err instanceof Error ? err.message : "The check failed.");
  }
});

route("POST", "/api/computers/:id/checks", async (ctx) => {
  const c = ownComputer(ctx, ctx.params.id);
  const { agent } = await body(
    ctx.req,
    z.object({
      agent: z
        .string()
        .regex(/^[a-z0-9-]{1,32}$/)
        .optional(),
    }),
  );
  if (!ctx.app.hub.sendTo(c.id, { t: "check", ...(agent ? { agent } : {}) })) throw new HttpError(409, "The computer is offline.");
  return json({}, 202);
});

route("DELETE", "/api/computers/:id", (ctx) => {
  const c = ownComputer(ctx, ctx.params.id);
  ctx.app.views.computerRemoved(c.id);
  ctx.app.hub.kick(c.id, "This computer was removed from OpenBot.");
  const bound = ctx.app.store.botsOf(ctx.user.id).filter((b) => b.computer_id === c.id);
  ctx.app.store.deleteComputer(c.id); // bound bots become unbound
  ctx.app.events.computer(ctx.user.id, c.id);
  for (const b of bound) ctx.app.events.bot(ctx.user.id, b.id);
  return noContent();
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
  /** "image" needs an uploaded picture (PUT /api/bots/:id/picture). */
  pictureStyle: z.enum(PICTURE_STYLES),
  /** A shape of the picture's style; "" picks one from the bot's id. */
  shape: z.string().max(20),
  permissions: z.object({ shell: permission, write: permission, browser: permission, desktop: permission }).partial(),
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

route("GET", "/api/bots", (ctx) => json(listBots(ctx.app, ctx.user.id)));

/** A drawn style with a shape that belongs to it (an upload is sent on its own). */
function checkPicture(style: string | undefined, shape: string | undefined) {
  if (style === "image") throw new HttpError(400, "Upload a picture first.");
  if (shape !== undefined && !shapeFits(style === "antenna" ? "antenna" : "soft", shape))
    throw new HttpError(400, "That shape does not belong to this picture style.");
}

route("POST", "/api/bots", async (ctx) => {
  const input = await body(ctx.req, botFields.partial().extend({ templateId: z.string().optional(), shareToken: z.string().optional() }));
  if (input.templateId) return createFromTemplate(ctx, readableTemplate(ctx, input.templateId), input);
  if (input.shareToken) return createFromTemplate(ctx, sharedTemplate(ctx.app, input.shareToken), input);
  if (!input.name) throw new HttpError(400, "The bot needs a name.");
  checkPicture(input.pictureStyle, input.shape);
  checkBinding(ctx, input.computerId);
  // A model someone chose must exist; the default is what the server has (a server without
  // any model yet still makes bots: they say what is missing).
  checkModel(ctx.app, input.model);
  const model = input.model ?? defaultModel(ctx.app);
  const count = ctx.app.store.botsOf(ctx.user.id).length;
  if (count >= 50) throw new HttpError(400, "You can have at most 50 bots.");
  const bot = ctx.app.store.createBot({
    user_id: ctx.user.id,
    name: input.name,
    color: input.color ?? nextColor(count),
    shape: input.shape ?? "",
    picture_style: input.pictureStyle ?? "soft",
    instructions: input.instructions ?? "",
    model,
    effort: input.effort ?? "high",
    computer_id: input.computerId ?? null,
    workspace: input.workspace ?? `~/OpenBot/${slug(input.name)}`,
    perm_shell: (input.permissions?.shell ?? "ask") as Permission,
    perm_write: (input.permissions?.write ?? "ask") as Permission,
    perm_browser: (input.permissions?.browser ?? "ask") as Permission,
    perm_desktop: (input.permissions?.desktop ?? "ask") as Permission,
  });
  botChanged(ctx.app, bot);
  return created(botDTO(bot, "idle"), `/api/bots/${bot.id}`);
});

/**
 * A new bot from a template. A template is instructions someone else may have
 * written, so the bot starts with every permission on "Ask" and its routines
 * paused, whatever the template or the request says.
 */
function createFromTemplate(ctx: Ctx, t: TemplateRow, input: Partial<z.infer<typeof botFields>>) {
  if (input.permissions)
    throw new HttpError(400, "A bot made from a template starts with every permission on Ask. Change them after creating it.");
  const content = templateContentOf(t);
  checkPicture(input.pictureStyle, input.shape);
  checkBinding(ctx, input.computerId);
  let model = input.model;
  if (model === undefined) {
    model = defaultModel(ctx.app);
    try {
      if (content.model) {
        ctx.app.models.resolve(content.model);
        model = content.model;
      }
    } catch {
      // The suggested model is not available on this server; use the default.
    }
  }
  checkModel(ctx.app, model);
  const count = ctx.app.store.botsOf(ctx.user.id).length;
  if (count >= 50) throw new HttpError(400, "You can have at most 50 bots.");
  const name = input.name ?? content.name;
  const bot = ctx.app.store.createBot({
    user_id: ctx.user.id,
    name,
    color: input.color ?? content.color ?? nextColor(count),
    shape: input.shape ?? "",
    picture_style: input.pictureStyle ?? "soft",
    instructions: input.instructions ?? content.instructions,
    model,
    effort: input.effort ?? content.effort,
    computer_id: input.computerId ?? null,
    workspace: input.workspace ?? `~/OpenBot/${content.workspace || folderName(name)}`,
    perm_shell: "ask",
    perm_write: "ask",
    perm_browser: "ask",
    perm_desktop: "ask",
    template_id: t.id,
    template_name: content.name,
  });
  try {
    for (const text of content.memories) ctx.app.store.addMemory(bot.id, text);
    for (const r of content.routines) ctx.app.routines.create(bot, { ...r, enabled: false });
  } catch (err) {
    for (const r of ctx.app.store.routinesOf(bot.id)) ctx.app.routines.delete(r);
    ctx.app.store.deleteBot(bot.id);
    throw err;
  }
  botChanged(ctx.app, bot);
  return created(botDTO(bot, "idle"), `/api/bots/${bot.id}`);
}

route("GET", "/api/bots/:id", (ctx) => {
  return json(fullBot(ctx.app, ownBot(ctx)));
});

// `readAt`: you read the bot's chat up to this time (the newest reply you saw, in server time).
const botPatch = botFields.partial().extend({
  readAt: z.number().int().nonnegative().optional(),
  /** Pinned to the top of your list. */
  pinned: z.boolean().optional(),
  /** true: marked as unread until its chat is opened. false: read, with all it said so far. */
  unread: z.boolean().optional(),
  /** The section of your list it is in; null takes it out of its section. */
  sectionId: z.string().max(64).nullable().optional(),
  /** Hidden from your list. */
  hidden: z.boolean().optional(),
});

route("PATCH", "/api/bots/:id", async (ctx) => {
  const bot = ownBot(ctx);
  const { readAt, pinned, unread, sectionId, hidden, ...input } = await body(ctx.req, botPatch);
  // What you keep about a bot in your list. Read, by looking at its chat or by saying so: a
  // mark set by hand goes.
  const marks: { pinned_at?: number | null; unread_mark?: number; section_id?: string | null; hidden?: number } = {};
  if (pinned !== undefined && pinned !== (bot.pinned_at !== null)) marks.pinned_at = pinned ? Date.now() : null;
  if (sectionId !== undefined && sectionId !== bot.section_id) {
    if (sectionId !== null && ctx.app.store.section(sectionId)?.user_id !== ctx.user.id) throw new HttpError(400, "No such section.");
    marks.section_id = sectionId;
  }
  if (hidden !== undefined && hidden !== (bot.hidden === 1)) marks.hidden = hidden ? 1 : 0;
  if (unread === true && !bot.unread_mark) marks.unread_mark = 1;
  if ((unread === false || readAt !== undefined) && bot.unread_mark) marks.unread_mark = 0;
  const marked = Object.keys(marks).length > 0;
  if (marked) ctx.app.store.updateBot(bot.id, marks);
  const read = unread === false ? Date.now() : readAt;
  if (read !== undefined) {
    // Never ahead of the server's clock and never back; every device of yours hears of it.
    const at = Math.min(read, Date.now());
    if (ctx.app.store.markBotRead(bot.id, at)) ctx.app.events.toUser(ctx.user.id, { type: "bot.read", botId: bot.id, readAt: at });
  }
  if (Object.values(input).every((v) => v === undefined)) {
    if (marked) botChanged(ctx.app, ctx.app.store.bot(bot.id)!, []);
    return json(fullBot(ctx.app, ctx.app.store.bot(bot.id)!));
  }
  if (input.pictureStyle === "image") {
    if (!ctx.app.store.botPicture(bot.id)) throw new HttpError(400, "Upload a picture first.");
    if (input.shape !== undefined) checkPicture("soft", input.shape);
  } else checkPicture(input.pictureStyle ?? (bot.picture_style === "antenna" ? "antenna" : "soft"), input.shape);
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
    shape: input.shape,
    picture_style: input.pictureStyle,
    perm_shell: input.permissions?.shell,
    perm_write: input.permissions?.write,
    perm_browser: input.permissions?.browser,
    perm_desktop: input.permissions?.desktop,
  });
  const now = ctx.app.store.bot(bot.id)!;
  botChanged(ctx.app, now, now.computer_id === bot.computer_id ? [] : [bot.computer_id, now.computer_id]);
  // Someone watching follows the bot to its new computer (the page opens the view again).
  if (input.computerId !== undefined && input.computerId !== bot.computer_id) {
    ctx.app.views.botChanged(bot.id, "The bot moved to another computer.", true);
    ctx.app.tabs.botMoved(bot.id, ctx.user.id);
  }
  return json(fullBot(ctx.app, ctx.app.store.bot(bot.id)!));
});

// ---------- sections of your list of bots ----------

const sectionName = z.string().trim().min(1).max(40);
/** A list has at most this many sections. */
const MAX_SECTIONS = 50;

function ownSection(ctx: Ctx) {
  const section = ctx.app.store.section(ctx.params.id);
  if (!section || section.user_id !== ctx.user.id) throw new HttpError(404, "No such section.");
  return section;
}

/** Your devices get your sections as they are now, in your order. */
const sectionsChanged = (ctx: Ctx) =>
  ctx.app.events.toUser(ctx.user.id, { type: "sections", sections: listSections(ctx.app, ctx.user.id) });

route("GET", "/api/sections", (ctx) => json(listSections(ctx.app, ctx.user.id)));

route("POST", "/api/sections", async (ctx) => {
  const { name } = await body(ctx.req, z.object({ name: sectionName }));
  if (ctx.app.store.sectionsOf(ctx.user.id).length >= MAX_SECTIONS) throw new HttpError(409, "A list has at most 50 sections.");
  const section = ctx.app.store.createSection(ctx.user.id, name);
  sectionsChanged(ctx);
  return created(sectionDTO(section), `/api/sections/${section.id}`);
});

route("PATCH", "/api/sections/:id", async (ctx) => {
  const section = ownSection(ctx);
  // `position`: its place among your sections, from 0.
  const { name, position } = await body(
    ctx.req,
    z.object({ name: sectionName.optional(), position: z.number().int().min(0).max(1000).optional() }),
  );
  if (name !== undefined && name !== section.name) ctx.app.store.renameSection(section.id, name);
  if (position !== undefined) ctx.app.store.placeSection(ctx.user.id, section.id, position);
  sectionsChanged(ctx);
  return json(sectionDTO(ctx.app.store.section(section.id)!));
});

route("DELETE", "/api/sections/:id", (ctx) => {
  const section = ownSection(ctx);
  // Its bots stay, in no section: each is told to your devices as it is now.
  for (const botId of ctx.app.store.deleteSection(section.id)) ctx.app.events.bot(ctx.user.id, botId);
  sectionsChanged(ctx);
  return noContent();
});

route("DELETE", "/api/bots/:id", async (ctx) => {
  const bot = ownBot(ctx);
  ctx.app.runner.stop(bot.id);
  await ctx.app.runner.idle(bot.id);
  for (const r of ctx.app.store.routinesOf(bot.id)) ctx.app.routines.delete(r);
  ctx.app.views.botChanged(bot.id, "This bot was deleted.", false);
  ctx.app.store.deleteBot(bot.id);
  botChanged(ctx.app, bot);
  return noContent();
});

/**
 * A bot was made, changed or deleted: its owner's apps get it as it is now, and the computers
 * whose list of bots changed with it.
 */
function botChanged(app: App, bot: BotRow, computers: (string | null)[] = [bot.computer_id]) {
  app.events.bot(bot.user_id, bot.id);
  for (const id of new Set(computers)) if (id) app.events.computer(bot.user_id, id);
}

/** Tell the owner that the bot's picture changed. */
function pictureChanged(app: App, bot: BotRow) {
  app.events.bot(bot.user_id, bot.id);
}

/**
 * The bot's own picture: PNG, JPEG or WebP, at most 1 MB, sent as the raw body.
 * Storing one makes it the bot's picture; deleting it goes back to soft shapes.
 */
route(
  "PUT",
  "/api/bots/:id/picture",
  async (ctx) => {
    const bot = ownBot(ctx);
    const type = (ctx.req.headers.get("content-type") ?? "").split(";")[0].trim();
    if (!(PICTURE_TYPES as readonly string[]).includes(type)) return fail(415, "Send a PNG, JPEG or WebP picture.");
    // Read the whole body before answering: refusing mid-upload leaves some clients waiting.
    const bytes = new Uint8Array(await ctx.req.arrayBuffer());
    if (bytes.length === 0) throw new HttpError(400, "The picture is empty.");
    if (bytes.length > PICTURE_MAX_BYTES) throw new HttpError(400, "The picture is larger than 1 MB.");
    const actual = pictureTypeOf(bytes);
    if (!actual) throw new HttpError(400, "That file is not a PNG, JPEG or WebP picture.");
    ctx.app.store.setBotPicture(bot.id, actual, bytes);
    ctx.app.store.updateBot(bot.id, { picture_style: "image" });
    pictureChanged(ctx.app, bot);
    return noContent();
  },
  { raw: true },
);

route("GET", "/api/bots/:id/picture", (ctx) => {
  const bot = ctx.app.store.bot(ctx.params.id);
  const visible = bot && (bot.user_id === ctx.user.id || ctx.user.is_admin === 1);
  const picture = visible ? ctx.app.store.botPicture(bot.id) : null;
  if (!picture) throw new HttpError(404, "No such picture.");
  return new Response(new Uint8Array(picture.data), {
    headers: {
      "content-type": picture.mime,
      "cache-control": "private, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'",
    },
  });
});

route("DELETE", "/api/bots/:id/picture", (ctx) => {
  const bot = ownBot(ctx);
  if (!ctx.app.store.deleteBotPicture(bot.id)) throw new HttpError(404, "No such picture.");
  if (bot.picture_style === "image") ctx.app.store.updateBot(bot.id, { picture_style: "soft" });
  pictureChanged(ctx.app, bot);
  return noContent();
});

/**
 * A page of messages: the newest `limit`, those older than `before`, or those
 * newer than `after` (oldest first, for apps that keep the history and only
 * catch up). `hasMore` says more exist in that direction; `oldestId` is the
 * oldest message still kept, so an app drops what it saved from before it.
 */
function messagePage(ctx: Ctx) {
  const q = ctx.url.searchParams;
  return {
    limit: Math.min(Number(q.get("limit") ?? 100) || 100, 500),
    before: Math.max(0, Number(q.get("before") ?? 0) || 0),
    after: Math.max(0, Number(q.get("after") ?? 0) || 0),
  };
}

function botMessages(ctx: Ctx, bot: BotRow, threadId: string) {
  const { limit, before, after } = messagePage(ctx);
  const store = ctx.app.store;
  const rows =
    after > 0
      ? store.messagesAfter(bot.id, after, limit, threadId)
      : before > 0
        ? store.messagesBefore(bot.id, before, limit, threadId)
        : store.messages(bot.id, { limit, threadId });
  return json({ messages: rows.map(messageDTO), hasMore: rows.length === limit, oldestId: store.oldestMessageId(bot.id, threadId) });
}

// The conversation. Messages are written by the bot loop; people add input through the inbox.
route("GET", "/api/bots/:id/messages", (ctx) => botMessages(ctx, ownBot(ctx), MAIN_THREAD));

/** What a picture of a message may say it is; anything else is sent as bytes nobody shows. */
const MESSAGE_PICTURE_TYPES: ReadonlySet<string> = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

// A picture of a message (a screenshot, or one somebody sent), which messages only point to.
// Messages never change, so neither does a picture; the app keeps it and deletes it on signing out.
route("GET", "/api/bots/:id/messages/:messageId/pictures/:n", (ctx) => {
  const bot = ownBot(ctx);
  const id = Number(ctx.params.messageId);
  const n = Number(ctx.params.n);
  const row = Number.isSafeInteger(id) && Number.isSafeInteger(n) && n >= 0 ? ctx.app.store.message(id) : null;
  const picture = row && row.bot_id === bot.id ? imageBlocks(JSON.parse(row.content_json))[n] : null;
  if (!picture) throw new HttpError(404, "No such picture.");
  const type = String(picture.mimeType);
  return new Response(new Uint8Array(Buffer.from(picture.data, "base64")), {
    headers: {
      "content-type": MESSAGE_PICTURE_TYPES.has(type) ? type : "application/octet-stream",
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'",
    },
  });
});

// A text file of a message, which messages only point to: sent as text nobody runs, to its owner.
route("GET", "/api/bots/:id/messages/:messageId/files/:n", (ctx) => {
  const bot = ownBot(ctx);
  const id = Number(ctx.params.messageId);
  const n = Number(ctx.params.n);
  const row = Number.isSafeInteger(id) && Number.isSafeInteger(n) && n >= 0 ? ctx.app.store.message(id) : null;
  const file =
    row && row.bot_id === bot.id ? fileBlocks(JSON.parse(row.content_json), row.meta_json ? JSON.parse(row.meta_json) : null)[n] : null;
  if (!file) throw new HttpError(404, "No such file.");
  return new Response(fileText(file), {
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
    },
  });
});

// Clear the conversation.
route("DELETE", "/api/bots/:id/messages", (ctx) => {
  const bot = ownBot(ctx);
  if (!ctx.app.runner.clear(bot)) throw new HttpError(409, "The bot is working. Stop it first.");
  return noContent();
});

// A bot's threads: "main" (the chat with you) and requests from other bots.
const THREAD_RE = /^(main|call:[\w-]+)$/;

route("GET", "/api/bots/:id/threads", (ctx) => {
  const bot = ownBot(ctx);
  const queued = new Map<string, number>();
  for (const i of ctx.app.store.inbox(bot.id)) queued.set(i.thread_id, (queued.get(i.thread_id) ?? 0) + 1);
  const stats = ctx.app.store.threadStats(bot.id);
  const ids = new Set([MAIN_THREAD, ...stats.map((t) => t.thread_id), ...queued.keys()]);
  const active = ctx.app.runner.activeThread(bot.id);
  const threads: ThreadDTO[] = [...ids].map((id) => {
    const st = stats.find((t) => t.thread_id === id);
    return {
      id,
      kind: id === MAIN_THREAD ? "main" : id.startsWith("ext:") ? "channel" : "call",
      title: ctx.app.runner.threadTitle(bot, id),
      messageCount: st?.n ?? 0,
      lastMessageAt: st?.last ?? null,
      queued: queued.get(id) ?? 0,
      active: active === id,
    };
  });
  return json(threads);
});

route("GET", "/api/bots/:id/threads/:threadId/messages", (ctx) => {
  const bot = ownBot(ctx);
  const threadId = ctx.params.threadId;
  if (!THREAD_RE.test(threadId)) throw new HttpError(404, "No such thread.");
  return botMessages(ctx, bot, threadId);
});

// Calls to and from this bot (ask_bot), newest first.
route("GET", "/api/bots/:id/calls", (ctx) => {
  const bot = ownBot(ctx);
  const name = (id: string) => ctx.app.store.bot(id)?.name ?? "(deleted bot)";
  return json(
    ctx.app.store.callsOf(bot.id).map((c) => ({
      id: c.id,
      caller: { id: c.caller_bot_id, name: name(c.caller_bot_id) },
      callee: { id: c.callee_bot_id, name: name(c.callee_bot_id) },
      threadId: c.thread_id,
      request: c.request,
      reply: c.reply,
      status: c.status,
      error: c.error,
      depth: c.depth,
      createdAt: c.created_at,
      finishedAt: c.finished_at,
    })),
  );
});

// The inbox holds input the bot has not read yet. Posting to it is how you talk to a bot.
route("GET", "/api/bots/:id/inbox", (ctx) => json(ctx.app.store.inbox(ownBot(ctx).id).map(inboxDTO)));
// (All threads; each item names its thread.)

/** Pictures sent with a message (the composer makes them at most 1568 px on the long side). */
const INBOX_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;

route("POST", "/api/bots/:id/inbox", async (ctx) => {
  const bot = ownBot(ctx);
  const { id, text, timezone, images, files } = await body(
    ctx.req,
    z.object({
      // The message's own id from the device that sends it: sent again, it is stored once.
      id: z
        .string()
        .regex(/^[A-Za-z0-9_-]{8,64}$/)
        .optional(),
      text: z.string().trim().max(100_000),
      timezone: z.string().max(64).optional(),
      // Text files, whole: the model reads them. Their size is checked below, in bytes and in words for people.
      files: z
        .array(z.object({ name: z.string().trim().min(1).max(255), text: z.string() }))
        .max(MAX_FILES)
        .optional(),
      images: z
        .array(
          z.object({
            mediaType: z.enum(INBOX_IMAGE_TYPES),
            data: z
              .string()
              .max(1_400_000)
              .regex(/^[A-Za-z0-9+/]+=*$/),
          }),
        )
        .max(4)
        .optional(),
    }),
  );
  if (!text && !images?.length && !files?.length) throw new HttpError(400, "Write something or add a picture.");
  for (const file of files ?? []) {
    if (textBytes(file.text) > MAX_FILE_BYTES) throw new HttpError(400, `${file.name} is too big to add (200 KB at most).`);
  }
  for (const img of images ?? []) {
    if (pictureTypeOf(new Uint8Array(Buffer.from(img.data.slice(0, 64), "base64"))) !== img.mediaType)
      throw new HttpError(400, "A picture is not the kind it says it is.");
  }
  let tz: string | undefined;
  if (timezone) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: timezone });
      tz = timezone;
    } catch {
      tz = undefined;
    }
  }
  const meta = {
    source: "chat" as const,
    timezone: tz,
    ...(images?.length ? { images } : {}),
    ...(files?.length ? { files } : {}),
  };
  const row = id ? ctx.app.runner.submitOnce(bot, id, text, meta) : ctx.app.runner.submit(bot, text, meta);
  // Sent again after its answer was lost: the server has it, and nothing new happens.
  if (!row) return json({ duplicate: true }, 202);
  return json(inboxDTO(row), 202, { location: `/api/bots/${bot.id}/inbox/${row.id}` });
});

route("DELETE", "/api/bots/:id/inbox/:inboxId", (ctx) => {
  const bot = ownBot(ctx);
  if (!ctx.app.runner.unqueue(bot, Number(ctx.params.inboxId))) throw new HttpError(404, "That message was already picked up.");
  return noContent();
});

// The bot's current run. Deleting it stops the bot.
// Stops the bot. With `?run=<id>` it stops that run only: a Stop that arrives late, or twice,
// finds the run gone and does nothing, and never stops what the bot began afterwards.
route("DELETE", "/api/bots/:id/run", (ctx) => {
  const bot = ownBot(ctx);
  const run = ctx.url.searchParams.get("run");
  if (run !== null) ctx.app.runner.stop(bot.id, run);
  else if (!ctx.app.runner.stop(bot.id)) throw new HttpError(404, "The bot is not running.");
  return noContent();
});

// The bot's browser: which tabs it has open (null: it is not open). Opening it changes nothing on any site.
route("GET", "/api/bots/:id/browser", (ctx) => json({ tabs: ctx.app.tabs.of(ownBot(ctx).id) }));

route("POST", "/api/bots/:id/browser", async (ctx) => {
  const bot = ownBot(ctx);
  if (!bot.computer_id) throw new HttpError(409, "This bot has no computer.");
  if (!ctx.app.hub.isOnline(bot.computer_id)) throw new HttpError(409, "The computer is offline.");
  if (!ctx.app.store.capabilitiesOf(bot.computer_id).browser) throw new HttpError(409, "This computer has no browser for bots.");
  const r = await ctx.app.hub.call({
    computerId: bot.computer_id,
    tool: "browser",
    input: { member: "list_tabs", input: {} },
    context: { botId: bot.id, botName: bot.name, workspace: bot.workspace },
    timeoutSeconds: 60,
  });
  if (r.isError) throw new HttpError(502, r.content.map((c) => (c.type === "text" ? c.text : "")).join(" ") || "The browser did not open.");
  return created({ tabs: ctx.app.tabs.of(bot.id) }, `/api/bots/${bot.id}/browser`);
});

// Sites where a bot's browser actions are always allowed.
route("GET", "/api/bots/:id/site-grants", (ctx) => json(ctx.app.store.siteGrants(ownBot(ctx).id)));

route("DELETE", "/api/bots/:id/site-grants/:site", (ctx) => {
  const bot = ownBot(ctx);
  if (!ctx.app.store.removeSiteGrant(bot.id, ctx.params.site)) throw new HttpError(404, "That site is not allowed.");
  ctx.app.events.bot(ctx.user.id, bot.id);
  return noContent();
});

// ---------- memories ----------

route("GET", "/api/bots/:id/memories", (ctx) => json(ctx.app.store.memories(ownBot(ctx).id).map(memoryDTO)));

route("POST", "/api/bots/:id/memories", async (ctx) => {
  const bot = ownBot(ctx);
  const { text } = await body(ctx.req, z.object({ text: z.string().trim().min(1).max(2000) }));
  const m = ctx.app.store.addMemory(bot.id, text);
  ctx.app.events.toUser(ctx.user.id, { type: "memories.changed", botId: bot.id });
  return created(memoryDTO(m), `/api/bots/${bot.id}/memories/${m.id}`);
});

route("DELETE", "/api/bots/:id/memories/:memoryId", (ctx) => {
  const bot = ownBot(ctx);
  if (!ctx.app.store.deleteMemory(bot.id, ctx.params.memoryId)) throw new HttpError(404, "No such memory.");
  ctx.app.events.toUser(ctx.user.id, { type: "memories.changed", botId: bot.id });
  return noContent();
});

// ---------- templates ----------

function ownTemplate(ctx: Ctx, id: string): TemplateRow {
  const t = ctx.app.store.template(id);
  if (!t || t.user_id !== ctx.user.id) throw new HttpError(404, "No such template.");
  return t;
}

/** Yours, or another account's in the gallery. */
function readableTemplate(ctx: Ctx, id: string): TemplateRow {
  const t = ctx.app.store.template(id);
  if (!t || (t.user_id !== ctx.user.id && t.in_gallery !== 1)) throw new HttpError(404, "No such template.");
  return t;
}

function sharedTemplate(app: App, token: string): TemplateRow {
  const share = app.store.templateShareByToken(token);
  const t = share ? app.store.template(share.template_id) : null;
  if (!t) throw new HttpError(404, "This link does not exist or was revoked.");
  return t;
}

function templateOut(ctx: Ctx, t: TemplateRow) {
  return templateDTO(t, ctx.user.id, ctx.app.store.userById(t.user_id)?.username ?? "unknown");
}

const shareDTO = (ctx: Ctx, s: TemplateShareRow) => ({ id: s.id, url: `${baseUrl(ctx)}/t/${s.token}`, createdAt: s.created_at });

const fromBotInput = z.object({
  fromBot: z.object({
    botId: z.string(),
    memoryIds: z.array(z.string()).max(100).optional(),
    routineIds: z.array(z.string()).max(50).optional(),
  }),
  name: z.string().trim().min(1).max(64).optional(),
  description: z.string().trim().max(500).optional(),
});

// Your templates first, then the gallery.
route("GET", "/api/templates", (ctx) =>
  json([...ctx.app.store.templatesOf(ctx.user.id), ...ctx.app.store.galleryTemplates(ctx.user.id)].map((t) => templateOut(ctx, t))),
);

// Ways in: from one of your bots ({ fromBot }), a copy of a gallery template
// ({ copyOf }), a share link ({ shareToken }), a template file
// ({ format: "openbot-template", ... }), or written directly (the fields).
route("POST", "/api/templates", async (ctx) => {
  const raw = await body(ctx.req, z.record(z.string(), z.unknown()));
  if (ctx.app.store.templatesOf(ctx.user.id).length >= MAX_TEMPLATES_PER_USER) {
    throw new HttpError(400, `You can have at most ${MAX_TEMPLATES_PER_USER} templates.`);
  }
  let content: TemplateContent;
  if ("fromBot" in raw) {
    const parsed = fromBotInput.safeParse(raw);
    if (!parsed.success) throw new HttpError(400, z.prettifyError(parsed.error));
    const bot = ctx.app.store.bot(parsed.data.fromBot.botId);
    if (!bot || bot.user_id !== ctx.user.id) throw new HttpError(404, "No such bot.");
    content = fromBot(ctx.app.store, bot, { ...parsed.data.fromBot, name: parsed.data.name, description: parsed.data.description });
  } else if (typeof raw.copyOf === "string") {
    content = templateContentOf(readableTemplate(ctx, raw.copyOf));
  } else if (typeof raw.shareToken === "string") {
    content = templateContentOf(sharedTemplate(ctx.app, raw.shareToken));
  } else if ("format" in raw) {
    content = parseFile(raw);
  } else {
    content = checkContent(raw as z.input<typeof templateContent>);
  }
  const t = ctx.app.store.createTemplate(ctx.user.id, content.name, JSON.stringify(content));
  return created(templateOut(ctx, t), `/api/templates/${t.id}`);
});

route("GET", "/api/templates/:templateId", (ctx) => json(templateOut(ctx, readableTemplate(ctx, ctx.params.templateId))));

// Content fields, and inGallery to list it for every account on this server.
route("PATCH", "/api/templates/:templateId", async (ctx) => {
  const t = ownTemplate(ctx, ctx.params.templateId);
  const { inGallery, ...patch } = await body(ctx.req, z.object({ inGallery: z.boolean().optional() }).catchall(z.unknown()));
  if (Object.keys(patch).length) {
    const content = checkContent({ ...templateContentOf(t), ...patch } as z.input<typeof templateContent>);
    ctx.app.store.updateTemplate(t.id, content.name, JSON.stringify(content));
  }
  if (inGallery !== undefined) ctx.app.store.setTemplateGallery(t.id, inGallery);
  return json(templateOut(ctx, ctx.app.store.template(t.id)!));
});

route("DELETE", "/api/templates/:templateId", (ctx) => {
  ctx.app.store.deleteTemplate(ownTemplate(ctx, ctx.params.templateId).id);
  return noContent();
});

// The portable file, for another OpenBot server or for sharing by hand.
route("GET", "/api/templates/:templateId/file", (ctx) => {
  const content = templateContentOf(readableTemplate(ctx, ctx.params.templateId));
  return json(toFile(content), 200, {
    "content-disposition": `attachment; filename="${folderName(content.name)}.${TEMPLATE_FORMAT}.json"`,
  });
});

route("GET", "/api/templates/:templateId/shares", (ctx) =>
  json(ctx.app.store.templateShares(ownTemplate(ctx, ctx.params.templateId).id).map((s) => shareDTO(ctx, s))),
);

route("POST", "/api/templates/:templateId/shares", (ctx) => {
  const t = ownTemplate(ctx, ctx.params.templateId);
  if (ctx.app.store.templateShares(t.id).length >= 20) throw new HttpError(400, "A template can have at most 20 links.");
  const share = ctx.app.store.createTemplateShare(t.id);
  return created(shareDTO(ctx, share), `/api/templates/${t.id}/shares/${share.id}`);
});

// Revoking a link: anyone who has it gets "not found" from then on.
route("DELETE", "/api/templates/:templateId/shares/:shareId", (ctx) => {
  const t = ownTemplate(ctx, ctx.params.templateId);
  if (!ctx.app.store.deleteTemplateShare(t.id, ctx.params.shareId)) throw new HttpError(404, "No such link.");
  return noContent();
});

// The read-only preview behind a share link; no account needed to look.
route(
  "GET",
  "/api/shared-templates/:token",
  (ctx) => {
    limit(ctx.app, `share:${ctx.ip}`, 60);
    return json(templateContentOf(sharedTemplate(ctx.app, ctx.params.token)));
  },
  { auth: false },
);

// Share links point here; the web app shows the preview.
route(
  "GET",
  "/t/:token",
  (ctx) => new Response(null, { status: 302, headers: { location: `/#/shared/${encodeURIComponent(ctx.params.token)}` } }),
  { auth: false },
);

// ---------- vault ----------

const MAX_VAULT_ITEMS = 200;
/** Which secret field each kind has, and the placeholder that uses it. */
const SECRET_FIELD = { login: "password", secret: "value", note: "text" } as const;

const vaultName = z
  .string()
  .trim()
  .regex(/^[a-z0-9][a-z0-9_-]{0,47}$/, "The name is used in placeholders: lowercase letters, digits, - and _, up to 48 characters.");
const vaultFields = z.object({
  name: vaultName,
  kind: z.enum(["login", "secret", "note"]),
  url: z
    .url({ protocol: /^https?$/ })
    .max(2000)
    .nullable(),
  username: z.string().max(200).nullable(),
  password: z.string().min(1).max(10_000),
  value: z.string().min(1).max(10_000),
  text: z.string().min(1).max(20_000),
  policy: z.enum(["ask", "allow"]),
  botIds: z.array(z.string()).max(100),
});

function ownVaultItem(ctx: Ctx): VaultItemRow {
  const item = ctx.app.store.vaultItem(ctx.params.itemId);
  if (!item || item.user_id !== ctx.user.id) throw new HttpError(404, "No such vault item.");
  return item;
}

function checkVaultBots(ctx: Ctx, botIds: string[] | undefined) {
  for (const id of botIds ?? []) {
    const bot = ctx.app.store.bot(id);
    if (!bot || bot.user_id !== ctx.user.id) throw new HttpError(400, `No such bot: ${id}.`);
  }
}

function vaultItemDTO(app: App, item: VaultItemRow): VaultItemDTO {
  return {
    id: item.id,
    name: item.name,
    kind: item.kind,
    url: item.url,
    username: item.username,
    policy: item.policy,
    botIds: app.store.vaultAccess(item.id),
    placeholder: item.kind === "login" ? `{{vault:${item.name}.password}}` : `{{vault:${item.name}}}`,
    lastUsedAt: app.store.lastVaultUse(item.id),
    createdAt: item.created_at,
    updatedAt: item.updated_at,
  };
}

// Values go in and never come out: no response carries them.
route("GET", "/api/vault", (ctx) => json(ctx.app.store.vaultItems(ctx.user.id).map((i) => vaultItemDTO(ctx.app, i))));

route("POST", "/api/vault", async (ctx) => {
  const input = await body(ctx.req, vaultFields.partial().required({ name: true, kind: true }));
  if (ctx.app.store.vaultItems(ctx.user.id).length >= MAX_VAULT_ITEMS)
    throw new HttpError(400, `The vault holds at most ${MAX_VAULT_ITEMS} items.`);
  if (ctx.app.store.vaultItemByName(ctx.user.id, input.name))
    throw new HttpError(409, `A vault item named "${input.name}" exists already.`);
  const field = SECRET_FIELD[input.kind];
  const secret = input[field];
  if (!secret) throw new HttpError(400, `A ${input.kind} needs a ${field}.`);
  if (input.kind !== "login" && (input.url || input.username)) throw new HttpError(400, "Only logins have a URL and a username.");
  checkVaultBots(ctx, input.botIds);
  const item = saveVaultItem(ctx.app, ctx.user.id, { ...input, secret, botIds: input.botIds ?? [] });
  return created(vaultItemDTO(ctx.app, item), `/api/vault/${item.id}`);
});

function saveVaultItem(
  app: App,
  userId: string,
  f: {
    name: string;
    kind: VaultItemRow["kind"];
    url?: string | null;
    username?: string | null;
    policy?: "ask" | "allow";
    secret: string;
    botIds: string[];
  },
): VaultItemRow {
  const id = newId("vlt");
  const item = app.store.createVaultItem({
    id,
    user_id: userId,
    name: f.name,
    kind: f.kind,
    url: f.url ?? null,
    username: f.username ?? null,
    policy: f.policy ?? "ask",
    ...app.vault.seal(id, { [SECRET_FIELD[f.kind]]: f.secret }),
  });
  app.store.setVaultAccess(id, f.botIds);
  return item;
}

// A bot asked for a missing secret (vault_request); the answer saves it to the
// vault, shared with that bot, without it ever entering the conversation.
route("GET", "/api/vault-requests", (ctx) => json(ctx.app.store.pendingVaultRequests(ctx.user.id).map(vaultRequestDTO)));

route("PATCH", "/api/vault-requests/:requestId", async (ctx) => {
  const r = ctx.app.store.vaultRequest(ctx.params.requestId);
  if (!r || r.user_id !== ctx.user.id) throw new HttpError(404, "No such request.");
  const input = await body(
    ctx.req,
    z.object({
      status: z.enum(["fulfilled", "declined"]),
      value: z.string().min(1).max(20_000).optional(),
      username: z.string().max(200).nullable().optional(),
    }),
  );
  if (r.status !== "pending" || !ctx.app.runner.waitsForVaultRequest(r.id, r.bot_id)) {
    if (r.status === "pending") ctx.app.store.resolveVaultRequest(r.id, "expired");
    throw new HttpError(409, "This request is no longer waiting.");
  }
  if (input.status === "fulfilled") {
    if (!input.value) throw new HttpError(400, "Type the value to save.");
    if (ctx.app.store.vaultItemByName(ctx.user.id, r.name)) throw new HttpError(409, `A vault item named "${r.name}" exists already.`);
    saveVaultItem(ctx.app, ctx.user.id, {
      name: r.name,
      kind: r.kind,
      url: r.url,
      username: r.kind === "login" ? (input.username ?? r.username) : null,
      secret: input.value,
      botIds: [r.bot_id],
    });
  }
  ctx.app.runner.finishVaultRequest(r.id, r.bot_id, input.status);
  return json({ ...vaultRequestDTO(r), status: input.status });
});

route("GET", "/api/vault/:itemId", (ctx) => json(vaultItemDTO(ctx.app, ownVaultItem(ctx))));

// Replace the value (write-only), rename, or change who may use it.
route("PATCH", "/api/vault/:itemId", async (ctx) => {
  const item = ownVaultItem(ctx);
  const input = await body(ctx.req, vaultFields.omit({ kind: true }).partial());
  if (input.name && input.name !== item.name && ctx.app.store.vaultItemByName(ctx.user.id, input.name)) {
    throw new HttpError(409, `A vault item named "${input.name}" exists already.`);
  }
  if (item.kind !== "login" && (input.url || input.username)) throw new HttpError(400, "Only logins have a URL and a username.");
  const field = SECRET_FIELD[item.kind];
  const wrong = (["password", "value", "text"] as const).find((f) => f !== field && input[f] !== undefined);
  if (wrong) throw new HttpError(400, `A ${item.kind} has no ${wrong}; its secret is the ${field}.`);
  checkVaultBots(ctx, input.botIds);
  const secret = input[field];
  ctx.app.store.updateVaultItem(item.id, {
    name: input.name,
    url: input.url,
    username: input.username,
    policy: input.policy,
    ...(secret ? ctx.app.vault.seal(item.id, { [field]: secret }) : {}),
  });
  if (input.botIds) ctx.app.store.setVaultAccess(item.id, input.botIds);
  return json(vaultItemDTO(ctx.app, ctx.app.store.vaultItem(item.id)!));
});

route("DELETE", "/api/vault/:itemId", (ctx) => {
  ctx.app.store.deleteVaultItem(ownVaultItem(ctx).id);
  return noContent();
});

route("GET", "/api/vault/:itemId/uses", (ctx) =>
  json(
    ctx.app.store.vaultUses(ownVaultItem(ctx).id).map(
      (u): VaultUseDTO => ({
        id: u.id,
        botId: u.bot_id,
        botName: u.bot_name,
        threadId: u.thread_id,
        tool: u.tool,
        outcome: u.outcome as VaultUseDTO["outcome"],
        createdAt: u.created_at,
      }),
    ),
  ),
);

// ---------- channels ----------

function ownChannel(ctx: Ctx): ChannelRow {
  const ch = ctx.app.store.channel(ctx.params.channelId);
  const bot = ch ? ctx.app.store.bot(ch.bot_id) : null;
  if (!ch || !bot || bot.user_id !== ctx.user.id) throw new HttpError(404, "No such channel.");
  return ch;
}

function channelDTO(app: App, ch: ChannelRow): ChannelDTO {
  return {
    id: ch.id,
    botId: ch.bot_id,
    kind: ch.kind as ChannelDTO["kind"],
    name: ch.name,
    enabled: ch.enabled === 1,
    status: ch.enabled === 1 ? ch.status : "stopped",
    statusDetail: ch.enabled === 1 ? ch.status_detail : null,
    // Keys starting with "_" are the adapter's own state.
    settings: Object.fromEntries(Object.entries(JSON.parse(ch.settings_json)).filter(([k]) => !k.startsWith("_"))),
    senders: app.store.channelSenders(ch.id).map((s) => ({ externalId: s.external_id, label: s.label, isOwner: s.is_owner === 1 })),
    createdAt: ch.created_at,
    updatedAt: ch.updated_at,
  };
}

// The kinds this server offers (Telegram, Slack, email).
route("GET", "/api/channel-kinds", (ctx) => json(ctx.app.channels.kinds()));

route("GET", "/api/bots/:id/channels", (ctx) => json(ctx.app.store.channelsOf(ownBot(ctx).id).map((c) => channelDTO(ctx.app, c))));

// Credentials go in and never come out, like vault values.
route("POST", "/api/bots/:id/channels", async (ctx) => {
  const bot = ownBot(ctx);
  const input = await body(
    ctx.req,
    z.object({
      kind: z.string(),
      name: z.string().trim().min(1).max(64),
      credentials: z.record(z.string(), z.unknown()),
      settings: z.record(z.string(), z.unknown()).default({}),
      enabled: z.boolean().default(true),
    }),
  );
  if (ctx.app.store.channelsOf(bot.id).length >= 10) throw new HttpError(400, "A bot has at most 10 channels.");
  const checked = ctx.app.channels.factory(input.kind).check(input.credentials, input.settings);
  const id = newId("chn");
  const ch = ctx.app.store.createChannel({
    id,
    bot_id: bot.id,
    kind: input.kind,
    name: input.name,
    settings_json: JSON.stringify(checked.settings),
    enabled: input.enabled ? 1 : 0,
    ...ctx.app.vault.seal(id, checked.credentials),
  });
  await ctx.app.channels.start(ch.id);
  return created(channelDTO(ctx.app, ctx.app.store.channel(id)!), `/api/channels/${id}`);
});

route("GET", "/api/channels/:channelId", (ctx) => json(channelDTO(ctx.app, ownChannel(ctx))));

route("PATCH", "/api/channels/:channelId", async (ctx) => {
  const ch = ownChannel(ctx);
  const input = await body(
    ctx.req,
    z.object({
      name: z.string().trim().min(1).max(64).optional(),
      enabled: z.boolean().optional(),
      credentials: z.record(z.string(), z.unknown()).optional(),
      settings: z.record(z.string(), z.unknown()).optional(),
    }),
  );
  const f = ctx.app.channels.factory(ch.kind);
  const current = ctx.app.vault.open(ch);
  // New credentials replace the old ones; settings merge.
  const checked =
    input.credentials || input.settings
      ? f.check(input.credentials ?? current, { ...JSON.parse(ch.settings_json), ...(input.settings ?? {}) })
      : null;
  ctx.app.store.updateChannel(ch.id, {
    name: input.name,
    enabled: input.enabled === undefined ? undefined : input.enabled ? 1 : 0,
    settings_json: checked ? JSON.stringify(checked.settings) : undefined,
    ...(checked && input.credentials ? ctx.app.vault.seal(ch.id, checked.credentials) : {}),
  });
  if (checked || input.enabled !== undefined) {
    const fresh = ctx.app.store.channel(ch.id)!;
    if (fresh.enabled) await ctx.app.channels.start(ch.id);
    else await ctx.app.channels.stop(ch.id);
  }
  return json(channelDTO(ctx.app, ctx.app.store.channel(ch.id)!));
});

route("DELETE", "/api/channels/:channelId", async (ctx) => {
  const ch = ownChannel(ctx);
  await ctx.app.channels.stop(ch.id);
  ctx.app.store.deleteChannel(ch.id);
  return noContent();
});

route("GET", "/api/channels/:channelId/senders", (ctx) => json(channelDTO(ctx.app, ownChannel(ctx)).senders));

// Allow someone by their id on the service (a link code is easier: see link-codes).
route("POST", "/api/channels/:channelId/senders", async (ctx) => {
  const ch = ownChannel(ctx);
  const input = await body(ctx.req, z.object({ externalId: z.string().trim().min(1).max(200), label: z.string().trim().min(1).max(100) }));
  const externalId = ch.kind === "email" ? input.externalId.toLowerCase() : input.externalId;
  ctx.app.store.addChannelSender(ch.id, externalId, input.label, false);
  return created(
    channelDTO(ctx.app, ch).senders.find((s) => s.externalId === externalId),
    `/api/channels/${ch.id}/senders/${encodeURIComponent(externalId)}`,
  );
});

route("DELETE", "/api/channels/:channelId/senders/:externalId", (ctx) => {
  const ch = ownChannel(ctx);
  if (!ctx.app.store.removeChannelSender(ch.id, decodeURIComponent(ctx.params.externalId))) throw new HttpError(404, "No such sender.");
  return noContent();
});

// A one-time code to send from the service: "owner" links your own account, "guest" someone you trust.
route("POST", "/api/channels/:channelId/link-codes", async (ctx) => {
  const ch = ownChannel(ctx);
  const { role } = await body(ctx.req, z.object({ role: z.enum(["owner", "guest"]).default("owner") }));
  const link = ctx.app.channels.linkCode(ch, role);
  return json({ ...link, role }, 201);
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
  return created(ctx.app.routines.dto(row, baseUrl(ctx)), `/api/routines/${row.id}`);
});

route("GET", "/api/routines/:routineId", (ctx) => json(ctx.app.routines.dto(ownRoutine(ctx), baseUrl(ctx))));

route("PATCH", "/api/routines/:routineId", async (ctx) => {
  const r = ownRoutine(ctx);
  const input = await body(ctx.req, routineFields.omit({ kind: true }).partial());
  const row = ctx.app.routines.update(r, input);
  return json(ctx.app.routines.dto(row, baseUrl(ctx)));
});

route("DELETE", "/api/routines/:routineId", (ctx) => {
  ctx.app.routines.delete(ownRoutine(ctx));
  return noContent();
});

// Start a run now (a manual test). The bot does the work later, so 202.
route("POST", "/api/routines/:routineId/runs", (ctx) => {
  const r = ownRoutine(ctx);
  ctx.app.routines.fire(r, r.kind === "webhook" ? "(manual test run from the web app)" : undefined);
  return json({ routineId: r.id }, 202);
});

route(
  "POST",
  "/hooks/:token",
  async (ctx) => {
    const r = ctx.app.store.routineByWebhook(ctx.params.token);
    if (!r) return fail(404, "Unknown webhook.");
    if (!r.enabled) return fail(409, "This webhook is paused.");
    limit(ctx.app, `hook:${r.id}`, 60);
    const payload = (await ctx.req.text()).slice(0, 100_000);
    ctx.app.routines.fire(r, payload);
    return json({ queued: true }, 202);
  },
  { auth: false },
);

// ---------- approvals ----------

// Pending approval cards of all the user's bots.
route("GET", "/api/approvals", (ctx) => {
  const botIds = ctx.app.store.botsOf(ctx.user.id).map((b) => b.id);
  return json(ctx.app.store.pendingApprovals(botIds).map(approvalDTO));
});

// Answer a card: allow once, allow always (sets the bot's permission), or deny.
route("PATCH", "/api/approvals/:approvalId", async (ctx) => {
  const { decision } = await body(ctx.req, z.object({ decision: z.enum(["allow", "run", "site", "always", "deny"]) }));
  // A vault item that should not ask is set to "allow" on the Vault page instead.
  const card = ctx.app.store.approval(ctx.params.approvalId);
  const group = card?.perm_group;
  if (group === "vault" && (decision === "always" || decision === "site")) {
    throw new HttpError(400, "Vault use can be allowed once or for this task.");
  }
  if (group === "handoff" && decision !== "allow" && decision !== "deny") {
    throw new HttpError(400, "A step handed to you is either done (allow) or not (deny).");
  }
  // Only a browser card that names its site offers "always on this site".
  if (card && decision === "site" && !(group === "browser" && card.site)) throw new HttpError(400, "That decision does not apply here.");
  // Answered already, here or on another device: that answer stands, and this one counts for
  // nothing (it may be the same answer, sent again because its reply was lost).
  const before = ctx.app.store.approval(ctx.params.approvalId);
  const owner = before ? ctx.app.store.bot(before.bot_id)?.user_id : undefined;
  if (before && owner === ctx.user.id && (before.status === "approved" || before.status === "denied")) {
    return json({ ...approvalDTO(before), status: before.status });
  }
  if (!ctx.app.runner.resolveApproval(ctx.user.id, ctx.params.approvalId, decision)) {
    throw new HttpError(409, "This approval is no longer waiting.");
  }
  const row = ctx.app.store.approval(ctx.params.approvalId)!;
  return json({ ...approvalDTO(row), status: row.status });
});

// ---------- devices (signed-in sessions) ----------

/** "Safari on iPhone", from a User-Agent header. */
function deviceLabel(ua: string | null): string {
  if (!ua) return "A browser";
  const os = /iPhone|iPad/.test(ua)
    ? "iPhone or iPad"
    : /Android/.test(ua)
      ? "Android"
      : /Mac OS X|Macintosh/.test(ua)
        ? "Mac"
        : /Windows/.test(ua)
          ? "Windows"
          : /Linux/.test(ua)
            ? "Linux"
            : "";
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /Firefox\//.test(ua)
      ? "Firefox"
      : /Chrome\//.test(ua)
        ? "Chrome"
        : /Safari\//.test(ua)
          ? "Safari"
          : /OpenBot/.test(ua)
            ? "OpenBot app"
            : "A browser";
  return os ? `${browser} on ${os}` : browser;
}

route("GET", "/api/sessions", (ctx) => {
  const token = readCookie(ctx.req, SESSION_COOKIE);
  const current = token ? sha256(token) : "";
  return json(
    ctx.app.store.sessionsOf(ctx.user.id).map((s) => ({
      id: s.id,
      label: s.label,
      thisDevice: s.token_hash === current,
      createdAt: s.created_at,
      lastSeenAt: s.last_seen_at,
    })),
  );
});

// Sign out every other device.
route("DELETE", "/api/sessions", (ctx) => {
  const token = readCookie(ctx.req, SESSION_COOKIE);
  if (!token) throw new HttpError(401, "Sign in first.");
  ctx.app.store.deleteOtherSessions(ctx.user.id, token);
  ctx.app.views.sessionsChanged(ctx.user.id);
  return noContent();
});

// Sign out one device (signing out this one also clears its cookie).
route("DELETE", "/api/sessions/:sessionId", (ctx) => {
  const token = readCookie(ctx.req, SESSION_COOKIE);
  const mine = ctx.app.store.sessionsOf(ctx.user.id).find((s) => s.id === ctx.params.sessionId);
  if (!mine || !ctx.app.store.deleteSessionById(ctx.user.id, mine.id)) throw new HttpError(404, "No such device.");
  ctx.app.views.sessionsChanged(ctx.user.id);
  return noContent(token && mine.token_hash === sha256(token) ? { "set-cookie": clearedSessionCookie() } : {});
});

// ---------- a page the phone app opens (page tickets) ----------
//
// The phone app shows the live view (PLAN 160g2) in a web view of its own. A ticket takes the app's session there:
// good once, for a minute, it becomes that web view's session cookie (HttpOnly, gone when the view closes), so no
// script ever holds the session. Only an app without a page may ask for one (a page's scripts, any that got in,
// could otherwise carry the session elsewhere), and only the app can use it: the ticket travels in a header of the
// web view's first request, which no link or other site can send (a link could otherwise sign someone's browser in
// as the person who made it). The tickets' keys are hashes; each holds its session in memory for that minute.

const TICKET_MS = 60_000;
const TICKET_HEADER = "x-openbot-page-ticket";
/** Tickets one person may hold at once. */
const TICKETS_EACH = 5;
/** The only page a ticket opens: the live view alone, for one bot (src/web/alone.ts). */
const WATCH_PAGE = /^\/\?window=watch(?:&[\w-]+=[\w%.:-]*)*#\/bots\/[\w-]+$/;
const ticketsByApp = new WeakMap<App, Map<string, { token: string; userId: string; to: string; until: number }>>();

/** This server's tickets, those that ran out gone. */
function pageTickets(app: App) {
  let all = ticketsByApp.get(app);
  if (!all) {
    all = new Map();
    ticketsByApp.set(app, all);
  }
  const now = Date.now();
  for (const [key, t] of all) if (t.until <= now) all.delete(key);
  return all;
}

route("POST", "/api/page-tickets", async (ctx) => {
  if (ctx.req.headers.get("origin")) throw new HttpError(403, "Only the phone app opens pages this way.");
  const token = readCookie(ctx.req, SESSION_COOKIE);
  if (!token) throw new HttpError(401, "Sign in first.");
  const { to } = await body(ctx.req, z.object({ to: z.string().max(500) }));
  if (!WATCH_PAGE.test(to)) throw new HttpError(400, "That is not a page the app opens.");
  const all = pageTickets(ctx.app);
  if ([...all.values()].filter((t) => t.userId === ctx.user.id).length >= TICKETS_EACH)
    throw new HttpError(429, "Too many pages are being opened. Wait a minute and try again.");
  const ticket = newSecret();
  all.set(sha256(ticket), { token, userId: ctx.user.id, to, until: Date.now() + TICKET_MS });
  return created({ url: "/page-tickets", ticket }, "/page-tickets");
});

// The web view opens it: its ticket in the header, once, within the minute, for a session still signed in, and
// not over another person's session already there.
route(
  "GET",
  "/page-tickets",
  (ctx) => {
    const ticket = ctx.req.headers.get(TICKET_HEADER);
    const all = pageTickets(ctx.app);
    const key = ticket ? sha256(ticket) : "";
    const t = all.get(key);
    all.delete(key);
    const kept = { "cache-control": "no-store", "referrer-policy": "no-referrer" };
    const there = readCookie(ctx.req, SESSION_COOKIE);
    const other = there && there !== t?.token ? ctx.app.store.userBySession(there) : null;
    if (!t || !ctx.app.store.userBySession(t.token) || (other && other.id !== t.userId))
      return new Response("This page opens from the OpenBot app. Open it again there.", {
        status: 410,
        headers: { ...kept, "content-type": "text/plain; charset=utf-8" },
      });
    // Secure only when this request came over https: a phone that reaches the server by plain http keeps it.
    const secure = (ctx.req.headers.get("x-forwarded-proto") ?? ctx.url.protocol.replace(":", "")) === "https";
    const cookie = [`${SESSION_COOKIE}=${t.token}`, "Path=/", "HttpOnly", "SameSite=Lax", ...(secure ? ["Secure"] : [])].join("; ");
    return new Response(null, { status: 303, headers: { ...kept, location: t.to, "set-cookie": cookie } });
  },
  { auth: false },
);

// ---------- the server console (admins) ----------

function admin(ctx: Ctx) {
  if (ctx.user.is_admin !== 1) throw new HttpError(403, "Only the server's admin can do that.");
}

const STARTED_AT = Date.now();
const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** An account for the console: its bots (names, pictures, states) and counts, never its chats. */
function adminUserDTO(app: App, u: UserRow, lastActive = app.store.lastActiveTimes(), usage = usageByPerson(app)): AdminUserDTO {
  const bots = app.store.botsOf(u.id);
  const times = app.store.botPictureTimes(bots.map((b) => b.id));
  return {
    id: u.id,
    username: u.username,
    isAdmin: u.is_admin === 1,
    disabled: u.disabled === 1,
    createdAt: u.created_at,
    lastActiveAt: lastActive.get(u.id) ?? null,
    bots: bots.map((b) => ({
      id: b.id,
      name: b.name,
      color: b.color,
      ...pictureOf(b, times.get(b.id) ?? null),
      state: app.runner.state(b.id),
    })),
    computers: app.store.computersOf(u.id).length,
    tokensThisMonth: usage.get(u.id) ?? 0,
  };
}

function someUser(ctx: Ctx): UserRow {
  const u = ctx.app.store.userById(ctx.params.id);
  if (!u) throw new HttpError(404, "No such account.");
  return u;
}

/** Everything an account runs stops: its bots, routines and computers' connections. */
async function stopAccount(app: App, u: UserRow) {
  for (const bot of app.store.botsOf(u.id)) {
    app.runner.stop(bot.id);
    await app.runner.idle(bot.id);
  }
  for (const c of app.store.computersOf(u.id)) app.hub.kick(c.id, "the account was turned off");
}

route("GET", "/api/users", (ctx) => {
  admin(ctx);
  const lastActive = ctx.app.store.lastActiveTimes();
  return json(ctx.app.store.allUsers().map((u) => adminUserDTO(ctx.app, u, lastActive)));
});

route("PATCH", "/api/users/:id", async (ctx) => {
  admin(ctx);
  const u = someUser(ctx);
  const input = await body(ctx.req, z.object({ isAdmin: z.boolean().optional(), disabled: z.boolean().optional() }));
  const losesAdmin = (input.isAdmin === false || input.disabled === true) && u.is_admin === 1 && u.disabled === 0;
  if (losesAdmin && ctx.app.store.countAdmins() <= 1) throw new HttpError(409, "The server needs at least one admin.");
  if (input.disabled === true && u.id === ctx.user.id) throw new HttpError(409, "You cannot turn off your own account.");
  if (input.isAdmin !== undefined) ctx.app.store.setUserAdmin(u.id, input.isAdmin);
  if (input.disabled !== undefined) {
    ctx.app.store.setUserDisabled(u.id, input.disabled);
    if (input.disabled) {
      ctx.app.store.deleteSessionsOf(u.id);
      ctx.app.views.sessionsChanged(u.id);
      await stopAccount(ctx.app, u);
    }
  }
  return json(adminUserDTO(ctx.app, ctx.app.store.userById(u.id)!));
});

route("DELETE", "/api/users/:id", async (ctx) => {
  admin(ctx);
  const u = someUser(ctx);
  if (u.id === ctx.user.id) throw new HttpError(409, "You cannot remove your own account.");
  if (u.is_admin === 1 && u.disabled === 0 && ctx.app.store.countAdmins() <= 1)
    throw new HttpError(409, "The server needs at least one admin.");
  await stopAccount(ctx.app, u);
  for (const bot of ctx.app.store.botsOf(u.id)) {
    for (const r of ctx.app.store.routinesOf(bot.id)) ctx.app.routines.delete(r);
    ctx.app.store.deleteBot(bot.id);
  }
  ctx.app.store.deleteUser(u.id);
  ctx.app.views.sessionsChanged(u.id);
  return noContent();
});

// A new password, shown once; the account's devices are signed out.
route("POST", "/api/users/:id/password-resets", async (ctx) => {
  admin(ctx);
  const u = someUser(ctx);
  const password = newSecret(12);
  ctx.app.store.setPassword(u.id, await hashPassword(password));
  ctx.app.store.deleteSessionsOf(u.id);
  ctx.app.views.sessionsChanged(u.id);
  return created({ password }, `/api/users/${u.id}`);
});

const inviteDTO = (app: App, i: InviteRow): InviteDTO => ({
  id: i.id,
  createdBy: app.store.userById(i.created_by)?.username ?? "",
  createdAt: i.created_at,
  expiresAt: i.expires_at,
});

route("GET", "/api/invites", (ctx) => {
  admin(ctx);
  return json(ctx.app.store.openInvites().map((i) => inviteDTO(ctx.app, i)));
});

route("POST", "/api/invites", (ctx) => {
  admin(ctx);
  const { invite, token } = ctx.app.store.createInvite(ctx.user.id, INVITE_TTL_MS);
  return created({ ...inviteDTO(ctx.app, invite), url: `${baseUrl(ctx)}/#/invite/${token}` }, `/api/invites/${invite.id}`);
});

route("DELETE", "/api/invites/:id", (ctx) => {
  admin(ctx);
  if (!ctx.app.store.deleteInvite(ctx.params.id)) throw new HttpError(404, "No such invite.");
  return noContent();
});

// Whether an invitation link can still be used (the sign-up page asks before showing its form).
route(
  "GET",
  "/api/invite-links/:token",
  (ctx) => {
    limit(ctx.app, `invite:${ctx.ip}`, 30);
    const invite = ctx.app.store.inviteByToken(ctx.params.token);
    if (!invite) throw new HttpError(404, "This invitation was used already or has expired.");
    return json({ expiresAt: invite.expires_at });
  },
  { auth: false },
);

/** What needs the admin: providers failing, old computer agents, phones without push. */
function attentionOf(app: App): ServerOverviewDTO["attention"] {
  const items: ServerOverviewDTO["attention"] = [];
  if (app.models.providerList.length === 0) {
    items.push({ kind: "provider", text: "No model provider yet: bots cannot think without one.", section: "models" });
  }
  for (const [id, h] of app.models.health)
    if (!h.ok)
      items.push({
        kind: "provider",
        text: `${app.models.providerList.find((p) => p.id === id)?.label ?? id}: ${h.error}`,
        section: "models",
      });
  const old = app.store
    .allComputers()
    .filter((c) => c.agent_version && c.agent_version !== "test" && olderVersion(c.agent_version, VERSION));
  if (old.length)
    items.push({
      kind: "agents",
      text: `${old.length === 1 ? `${old[0].name} runs` : `${old.length} computers run`} an older computer agent.`,
      section: "computers",
    });
  if (!app.push.native.apns && !app.push.native.fcm)
    items.push({ kind: "push", text: "Phones get notifications only while the app is open.", section: "push" });
  return items;
}

/** Whether version a is older than b ("0.8.4" < "0.9.2"). */
function olderVersion(a: string, b: string): boolean {
  const pa = a.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) < (pb[i] ?? 0);
  return false;
}

route("GET", "/api/server", (ctx) => {
  admin(ctx);
  const app = ctx.app;
  const bots = app.store.allBots();
  const computers = app.store.allComputers();
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  const url = baseUrl(ctx);
  const overview: ServerOverviewDTO = {
    name: new URL(url).host,
    url,
    version: VERSION,
    startedAt: STARTED_AT,
    https: url.startsWith("https:"),
    counts: {
      people: app.store.countUsers(),
      invites: app.store.openInvites().length,
      bots: bots.length,
      botsWorking: bots.filter((b) => app.runner.state(b.id) !== "idle").length,
      computers: computers.length,
      computersOnline: computers.filter((c) => app.hub.isOnline(c.id)).length,
      messagesToday: app.store.countMessagesSince(midnight.getTime()),
    },
    working: consoleBots(app, bots.filter((b) => app.runner.state(b.id) !== "idle").slice(0, 3)),
    providers: app.models.providerList.map((p) => {
      const h = app.models.health.get(p.id);
      return { id: p.id, label: p.label, status: h ? (h.ok ? "ok" : "error") : "unknown", error: h?.error ?? null, at: h?.at ?? null };
    }),
    attention: attentionOf(app),
    settings: {
      signup: { value: signupPolicy(app), env: app.config.signupFromEnv ? "OPENBOT_SIGNUP" : null },
    },
    usage: [...usageByModel(app)].map(([model, tokens]) => ({ model, tokens })).sort((a, b) => b.tokens - a.tokens),
  };
  return json(overview);
});

/** The first day of this month ("2026-12-01"), for usage totals. */
const monthStart = () => `${new Date().toISOString().slice(0, 7)}-01`;

function usageByModel(app: App): Map<string, number> {
  const m = new Map<string, number>();
  for (const u of app.store.usageSince(monthStart())) m.set(u.model, (m.get(u.model) ?? 0) + u.tokens);
  return m;
}

function usageByPerson(app: App): Map<string, number> {
  const m = new Map<string, number>();
  for (const u of app.store.usageSince(monthStart())) m.set(u.user_id, (m.get(u.user_id) ?? 0) + u.tokens);
  return m;
}

/** A bot's picture and state for the console's lists. */
function consoleBots(app: App, bots: BotRow[]): AdminUserDTO["bots"] {
  const times = app.store.botPictureTimes(bots.map((b) => b.id));
  return bots.map((b) => ({
    id: b.id,
    name: b.name,
    color: b.color,
    ...pictureOf(b, times.get(b.id) ?? null),
    state: app.runner.state(b.id),
  }));
}

route("GET", "/api/server/computers", (ctx) => {
  admin(ctx);
  const app = ctx.app;
  const bots = app.store.allBots();
  const out: AdminComputerDTO[] = app.store.allComputers().map((c) => ({
    id: c.id,
    name: c.name,
    owner: app.store.userById(c.user_id)?.username ?? "",
    platform: c.platform,
    release: c.release,
    online: app.hub.isOnline(c.id),
    lastSeen: app.hub.lastSeen(c.id),
    agentVersion: c.agent_version,
    old: !!c.agent_version && c.agent_version !== "test" && olderVersion(c.agent_version, VERSION),
    bots: consoleBots(
      app,
      bots.filter((b) => b.computer_id === c.id),
    ),
  }));
  return json(out);
});

// Disconnect a computer: its owner can pair it again.
route("DELETE", "/api/server/computers/:id/connection", (ctx) => {
  admin(ctx);
  const c = ctx.app.store.computer(ctx.params.id);
  if (!c) throw new HttpError(404, "No such computer.");
  if (!ctx.app.hub.isOnline(c.id)) throw new HttpError(409, "That computer is not connected.");
  ctx.app.hub.kick(c.id, "disconnected by the server's admin");
  return noContent();
});

function proxyDTO(row: ProxyRow | null): ProviderProxyDTO | null {
  return row && { kind: row.kind, host: row.host, port: row.port, username: row.username, hasPassword: !!row.ciphertext };
}

function modelsDTO(app: App): AdminModelsDTO {
  const stored = new Map(app.store.storedProviders().map((p) => [p.id, p]));
  const hidden = hiddenModels(app.store);
  const all = app.models.list();
  const providers: AdminProviderDTO[] = app.models.providerList
    .filter((p) => p.id !== "mock" || app.config.mockModel)
    .map((p) => {
      const row = stored.get(p.id);
      const env = app.config.providers.find((c) => c.id === p.id);
      const h = app.models.health.get(p.id);
      return {
        id: p.id,
        label: p.label,
        type: (row?.type ?? env?.type ?? "anthropic") as AdminProviderDTO["type"],
        baseUrl: row?.base_url ?? env?.baseUrl ?? null,
        source: row ? "console" : "env",
        // The variable that really put it here (only set ones make a provider).
        env: row ? null : (env?.env ?? null),
        hasKey: row ? !!row.ciphertext : !!(env?.apiKey || env?.authToken || env?.profile),
        status: h ? (h.ok ? "ok" : "error") : "unknown",
        error: h?.error ?? null,
        models: all.filter((m) => m.id.startsWith(`${p.id}/`)).map((m) => m.id),
        listed: app.models.get(p.id)?.asksForModels === true,
        proxy: proxyDTO(app.store.storedProxy(p.id)),
      };
    });
  return {
    providers,
    models: all.map((m) => ({ ...m, hidden: hidden.has(m.id) })),
    defaultModel: { value: defaultModel(app), env: app.config.defaultModelFromEnv ? "OPENBOT_DEFAULT_MODEL" : null },
  };
}

route("GET", "/api/server/models", (ctx) => {
  admin(ctx);
  return json(modelsDTO(ctx.app));
});

route("PATCH", "/api/server/models", async (ctx) => {
  admin(ctx);
  const input = await body(
    ctx.req,
    z.object({ defaultModel: z.string().min(1).max(200).optional(), hidden: z.array(z.string().max(200)).max(500).optional() }),
  );
  if (input.defaultModel !== undefined) {
    if (ctx.app.config.defaultModelFromEnv) throw new HttpError(409, "OPENBOT_DEFAULT_MODEL sets this on the server; change it there.");
    checkModel(ctx.app, input.defaultModel);
    ctx.app.store.setSetting("models.default", input.defaultModel);
  }
  if (input.hidden !== undefined) ctx.app.store.setSetting("models.hidden", JSON.stringify([...new Set(input.hidden)]));
  return json(modelsDTO(ctx.app));
});

/** No line breaks or other control characters: these go into the proxy's own language. */
const proxyWord = z
  .string()
  .max(255)
  .refine((s) => Buffer.byteLength(s) <= 255 && ![...s].some((c) => c < " " || c === "\x7f"), "That cannot be a user name or password.");
const proxyFields = z.object({
  kind: z.enum(PROXY_KINDS),
  host: z.string().max(253).regex(PROXY_HOST, "That is not a proxy's address."),
  port: z.number().int().min(1).max(65535),
  username: proxyWord.optional(),
  /** Left out: the one it has is kept. */
  password: proxyWord.optional(),
});

const providerFields = z.object({
  id: z
    .string()
    .regex(/^[a-z0-9][a-z0-9_-]{0,30}$/, "The id is lowercase letters, digits, - and _.")
    .optional(),
  label: z.string().trim().min(1).max(64),
  type: z.enum(["anthropic", "openai-responses", "openai-chat"]),
  baseUrl: z.string().url().max(500).nullable().optional(),
  apiKey: z.string().max(2000).optional(),
  models: z.array(z.string().max(200)).max(200).optional(),
  images: z.boolean().optional(),
  /** Null: none, it is reached directly. */
  proxy: proxyFields.nullable().optional(),
});

/** Stores a provider's proxy (its password sealed), or that it has none. */
function saveProxy(app: App, id: string, input: z.infer<typeof proxyFields> | null) {
  if (!input) return app.store.deleteProxy(id);
  const username = input.username ?? "";
  if (input.kind !== "socks5" && username.includes(":")) throw new HttpError(400, "A user name for this kind of proxy has no colon.");
  if (!username && input.password) throw new HttpError(400, "A password needs a user name.");
  const old = app.store.storedProxy(id);
  // The password it has goes only to the proxy it was typed for.
  const same = old && old.host === input.host && old.port === input.port && old.username === username ? old : null;
  const sealed = input.password ? app.vault.seal(`proxy:${id}`, { password: input.password }) : null;
  const kept = input.password === undefined ? same : null;
  app.store.saveProxy({
    provider_id: id,
    kind: input.kind,
    host: input.host,
    port: input.port,
    username,
    ciphertext: sealed ? (sealed.ciphertext as Uint8Array) : (kept?.ciphertext ?? null),
    nonce: sealed ? (sealed.nonce as Uint8Array) : (kept?.nonce ?? null),
    key_id: sealed ? sealed.key_id : (kept?.key_id ?? null),
  });
}

/** Stores a provider (its key sealed) and puts it into the running server. */
async function saveProvider(app: App, id: string, input: Partial<z.infer<typeof providerFields>>, old: ProviderRow | null) {
  const type = input.type ?? old?.type ?? "openai-chat";
  const baseUrl = input.baseUrl !== undefined ? input.baseUrl : (old?.base_url ?? null);
  if (type !== "anthropic" && !baseUrl) throw new HttpError(400, "An OpenAI-compatible provider needs its address.");
  if (input.proxy !== undefined) saveProxy(app, id, input.proxy);
  const sealed = input.apiKey ? app.vault.seal(`provider:${id}`, { key: input.apiKey }) : null;
  const row: Omit<ProviderRow, "created_at"> = {
    id,
    type,
    label: input.label ?? old?.label ?? id,
    base_url: baseUrl,
    models_json: input.models ? JSON.stringify(input.models) : (old?.models_json ?? null),
    images: input.images === undefined ? (old?.images ?? 1) : input.images ? 1 : 0,
    ciphertext: sealed ? (sealed.ciphertext as Uint8Array) : (old?.ciphertext ?? null),
    nonce: sealed ? (sealed.nonce as Uint8Array) : (old?.nonce ?? null),
    key_id: sealed ? sealed.key_id : (old?.key_id ?? null),
  };
  app.store.saveProvider(row);
  addStoredProvider(app, { ...row, created_at: Date.now() });
  await app.models.refresh();
}

route("POST", "/api/server/providers", async (ctx) => {
  admin(ctx);
  const input = await body(ctx.req, providerFields);
  const id =
    input.id ??
    slug(input.label)
      .replace(/[^a-z0-9_-]/g, "")
      .slice(0, 30);
  if (!id) throw new HttpError(400, "Give the provider an id.");
  if (ctx.app.models.get(id)) throw new HttpError(409, "A provider with that name is already there. Give this one another name.");
  // Without one, the SDK looks for a key of the server's own.
  if (input.type === "anthropic" && !input.apiKey) throw new HttpError(400, "Anthropic needs a key.");
  await saveProvider(ctx.app, id, input, null);
  return created(
    modelsDTO(ctx.app).providers.find((p) => p.id === id),
    `/api/server/providers/${id}`,
  );
});

route("PATCH", "/api/server/providers/:id", async (ctx) => {
  admin(ctx);
  const old = ctx.app.store.storedProvider(ctx.params.id);
  const input = await body(ctx.req, providerFields.partial());
  if (!old) {
    const env = ctx.app.config.providers.find((p) => p.id === ctx.params.id);
    if (!env || !ctx.app.models.get(env.id)) throw new HttpError(404, "No such provider.");
    // Its key and address are set on the server; its proxy is set here.
    const { proxy, ...rest } = input;
    if (proxy === undefined || Object.values(rest).some((v) => v !== undefined))
      throw new HttpError(409, "This provider comes from the server's environment; change it there.");
    saveProxy(ctx.app, env.id, proxy);
    addEnvProvider(ctx.app, env);
    await ctx.app.models.refresh();
    return json(modelsDTO(ctx.app).providers.find((p) => p.id === env.id));
  }
  await saveProvider(ctx.app, old.id, input, old);
  return json(modelsDTO(ctx.app).providers.find((p) => p.id === old.id));
});

route("DELETE", "/api/server/providers/:id", async (ctx) => {
  admin(ctx);
  if (!ctx.app.store.deleteProvider(ctx.params.id)) throw new HttpError(404, "No such provider.");
  ctx.app.models.remove(ctx.params.id);
  await ctx.app.models.refresh();
  return noContent();
});

// Try a provider for real: one of its models is asked to answer, the way a bot asks.
// Listing models only shows that a key is accepted; an answer shows that bots can work
// (credits, the server's region, the model itself). It costs a few tokens.
route("POST", "/api/server/providers/:id/tests", async (ctx) => {
  admin(ctx);
  const provider = ctx.app.models.get(ctx.params.id);
  if (!provider) throw new HttpError(404, "No such provider.");
  const started = Date.now();
  const proxied = !!ctx.app.store.storedProxy(provider.id);
  const done = (result: Omit<ProviderTestDTO, "ms" | "proxied">) =>
    created({ ...result, proxied, ms: Date.now() - started } satisfies ProviderTestDTO, `/api/server/providers/${provider.id}`);
  try {
    // Its own list, asked anew; then one of its models answers, as a bot's would.
    await ctx.app.models.refresh();
    const offered = ctx.app.models.list().filter((m) => m.id.startsWith(`${provider.id}/`));
    if (offered.length === 0) {
      throw new Error(ctx.app.models.health.get(provider.id)?.error ?? `${provider.label} lists no models: check its address and key.`);
    }
    const preferred = defaultModel(ctx.app);
    const model = offered.find((m) => m.id === preferred) ?? offered[0];
    const target = ctx.app.models.resolve(model.id);
    const answer = await ctx.app.models.pi.completeSimple(
      target.model,
      {
        systemPrompt: "This is a connection test from the OpenBot server.",
        messages: [{ role: "user", content: "Reply with the one word OK.", timestamp: Date.now() }],
      },
      { ...(target.fetch ? { fetch: target.fetch } : {}), signal: AbortSignal.timeout(60_000) },
    );
    if (answer.stopReason === "error" || answer.stopReason === "aborted")
      throw new Error(answer.errorMessage || `${provider.label} did not answer.`);
    ctx.app.models.note(provider.id, null);
    // A provider that could not be asked before has its models now.
    await ctx.app.models.refresh();
    return done({ ok: true, model: model.label, error: null });
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    ctx.app.models.note(provider.id, error);
    return done({ ok: false, model: null, error });
  }
});

route("GET", "/api/server/push", (ctx) => {
  admin(ctx);
  const app = ctx.app;
  const out: AdminPushDTO = {
    webDevices: app.store.countPushSubscriptions(),
    ios: { ready: !!app.push.native.apns, env: app.config.apns ? "OPENBOT_APNS_KEY_FILE" : null },
    android: { ready: !!app.push.native.fcm, env: app.config.fcm ? "OPENBOT_FCM_SERVICE_ACCOUNT" : null },
  };
  return json(out);
});

route("PUT", "/api/server/push/ios", async (ctx) => {
  admin(ctx);
  if (ctx.app.config.apns) throw new HttpError(409, "OPENBOT_APNS_KEY_FILE sets this on the server; change it there.");
  const input = await body(
    ctx.req,
    z.object({
      key: z.string().min(1).max(10_000),
      keyId: z.string().min(1).max(64),
      teamId: z.string().min(1).max(64),
      topic: z.string().min(1).max(200),
      sandbox: z.boolean().optional(),
    }),
  );
  sealSetting(ctx.app, "push.apns", {
    key: input.key,
    keyId: input.keyId,
    teamId: input.teamId,
    topic: input.topic,
    sandbox: input.sandbox ? "1" : "0",
  });
  try {
    applyPush(ctx.app);
  } catch (err) {
    sealSetting(ctx.app, "push.apns", null);
    throw new HttpError(400, `That key cannot be used: ${err instanceof Error ? err.message : String(err)}`);
  }
  return noContent();
});

route("DELETE", "/api/server/push/ios", (ctx) => {
  admin(ctx);
  if (ctx.app.config.apns) throw new HttpError(409, "OPENBOT_APNS_KEY_FILE sets this on the server; change it there.");
  sealSetting(ctx.app, "push.apns", null);
  applyPush(ctx.app);
  return noContent();
});

route("PUT", "/api/server/push/android", async (ctx) => {
  admin(ctx);
  if (ctx.app.config.fcm) throw new HttpError(409, "OPENBOT_FCM_SERVICE_ACCOUNT sets this on the server; change it there.");
  const { serviceAccount } = await body(ctx.req, z.object({ serviceAccount: z.string().min(2).max(20_000) }));
  sealSetting(ctx.app, "push.fcm", { serviceAccount });
  try {
    applyPush(ctx.app);
  } catch (err) {
    sealSetting(ctx.app, "push.fcm", null);
    throw new HttpError(400, `That service account cannot be used: ${err instanceof Error ? err.message : String(err)}`);
  }
  return noContent();
});

route("DELETE", "/api/server/push/android", (ctx) => {
  admin(ctx);
  if (ctx.app.config.fcm) throw new HttpError(409, "OPENBOT_FCM_SERVICE_ACCOUNT sets this on the server; change it there.");
  sealSetting(ctx.app, "push.fcm", null);
  applyPush(ctx.app);
  return noContent();
});

route("GET", "/api/server/data", (ctx) => {
  admin(ctx);
  const app = ctx.app;
  let databaseBytes = 0;
  try {
    databaseBytes = app.config.dbPath === ":memory:" ? 0 : statSync(app.config.dbPath).size;
  } catch {
    // Not there yet.
  }
  const out: AdminDataDTO = {
    folder: app.config.dataDir,
    databaseBytes,
    vaultKey: app.vault.keySource,
    sessions: app.store.countSessions(),
    problems: app.store.problems(),
  };
  return json(out);
});

// Re-encrypt the vault, channel credentials and the console's keys under a new key.
route("POST", "/api/server/vault-key-rotations", (ctx) => {
  admin(ctx);
  const app = ctx.app;
  if (app.vault.keySource !== "file") throw new HttpError(409, "OPENBOT_VAULT_KEY sets the vault key on the server; rotate it there.");
  const { count } = rotateKey(app.store, app.vault.currentKeys, {});
  app.vault.reload(loadVaultKeys(app.config, {}));
  return created({ count }, "/api/server/data");
});

// The database and the vault key in one tar file. Anyone with it can read the vault.
route("GET", "/api/server/backup", (ctx) => {
  admin(ctx);
  const app = ctx.app;
  const tmp = join(tmpdir(), `openbot-backup-${crypto.randomUUID()}.db`);
  try {
    app.store.db.query("VACUUM INTO ?").run(tmp);
    const files: { name: string; data: Uint8Array }[] = [{ name: "openbot.db", data: new Uint8Array(readFileSync(tmp)) }];
    const keyFile = join(app.config.dataDir, "vault.key");
    if (app.vault.keySource === "file" && existsSync(keyFile))
      files.push({ name: "vault.key", data: new Uint8Array(readFileSync(keyFile)) });
    const day = new Date().toISOString().slice(0, 10);
    return new Response(tar(files), {
      headers: {
        "content-type": "application/x-tar",
        "content-disposition": `attachment; filename="openbot-backup-${day}.tar"`,
        "cache-control": "no-store",
      },
    });
  } finally {
    rmSync(tmp, { force: true });
  }
});

/** A plain tar archive (ustar) of a few files. */
function tar(files: { name: string; data: Uint8Array }[]): Uint8Array<ArrayBuffer> {
  const blocks: Uint8Array[] = [];
  const enc = new TextEncoder();
  for (const f of files) {
    const head = new Uint8Array(512);
    const put = (text: string, at: number, len: number) => head.set(enc.encode(text).subarray(0, len), at);
    const octal = (n: number, len: number) => `${n.toString(8).padStart(len - 1, "0")}\0`;
    put(f.name, 0, 100);
    put(octal(0o600, 8), 100, 8);
    put(octal(0, 8), 108, 8);
    put(octal(0, 8), 116, 8);
    put(octal(f.data.length, 12), 124, 12);
    put(octal(Math.floor(Date.now() / 1000), 12), 136, 12);
    put("        ", 148, 8);
    put("0", 156, 1);
    put("ustar\0", 257, 6);
    put("00", 263, 2);
    let sum = 0;
    for (const b of head) sum += b;
    put(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8);
    blocks.push(head, f.data, new Uint8Array((512 - (f.data.length % 512)) % 512));
  }
  blocks.push(new Uint8Array(1024));
  const out = new Uint8Array(new ArrayBuffer(blocks.reduce((n, b) => n + b.length, 0)));
  let at = 0;
  for (const b of blocks) {
    out.set(b, at);
    at += b.length;
  }
  return out;
}

// Sign everyone out on this server, the admin too.
route("DELETE", "/api/server/sessions", (ctx) => {
  admin(ctx);
  ctx.app.store.deleteAllSessions();
  return noContent({ "set-cookie": `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax` });
});

route("PATCH", "/api/server", async (ctx) => {
  admin(ctx);
  const input = await body(ctx.req, z.object({ signup: z.enum(["invite", "open"]).optional() }));
  if (input.signup !== undefined) {
    if (ctx.app.config.signupFromEnv) throw new HttpError(409, "OPENBOT_SIGNUP sets this on the server; change it there.");
    ctx.app.store.setSetting("signup", input.signup);
  }
  return noContent();
});

// ---------- push notifications ----------

const pushPrefs = z.object({ approvals: z.boolean(), vaultRequests: z.boolean(), replies: z.boolean() }).partial();

function ownPushSubscription(ctx: Ctx): PushSubscriptionRow {
  const s = ctx.app.store.pushSubscription(ctx.params.subscriptionId);
  if (!s || s.user_id !== ctx.user.id) throw new HttpError(404, "No such device.");
  return s;
}

function pushDTO(ctx: Ctx, s: PushSubscriptionRow) {
  const token = readCookie(ctx.req, SESSION_COOKIE);
  return {
    id: s.id,
    label: s.label,
    prefs: { approvals: true, vaultRequests: true, replies: true, ...JSON.parse(s.prefs_json) },
    thisDevice: !!token && s.session_hash === sha256(token),
    createdAt: s.created_at,
    lastUsedAt: s.last_used_at,
  };
}

route("GET", "/api/push-subscriptions", (ctx) => json(ctx.app.store.pushSubscriptions(ctx.user.id).map((s) => pushDTO(ctx, s))));

// The browser's PushSubscription (endpoint and keys), or the iOS or Android app's device token,
// for this signed-in session.
route("POST", "/api/push-subscriptions", async (ctx) => {
  const raw = await ctx.req.text();
  const isNative = /"platform"\s*:/.test(raw);
  const token = readCookie(ctx.req, SESSION_COOKIE);
  if (isNative) {
    const input = parseBody(
      raw,
      z.object({
        platform: z.enum(["ios", "android"]),
        token: z.string().regex(/^[\w:.-]{20,4096}$/, "That is not a device token."),
        label: z.string().trim().max(100).optional(),
        prefs: pushPrefs.optional(),
      }),
    );
    if (input.platform === "ios" ? !ctx.app.push.native.apns : !ctx.app.push.native.fcm) {
      throw new HttpError(
        400,
        `This server is not set up to notify the ${input.platform === "ios" ? "iOS" : "Android"} app; the admin sets it up (see the README).`,
      );
    }
    if (ctx.app.store.pushSubscriptions(ctx.user.id).length >= 20) throw new HttpError(400, "At most 20 devices can get notifications.");
    const s = ctx.app.store.savePushSubscription({
      user_id: ctx.user.id,
      session_hash: token ? sha256(token) : null,
      endpoint: nativeEndpoint(input.platform, input.token),
      p256dh: "",
      auth: "",
      label: input.label || (input.platform === "ios" ? "iPhone app" : "Android app"),
      prefs_json: JSON.stringify(input.prefs ?? {}),
    });
    return created(pushDTO(ctx, s), `/api/push-subscriptions/${s.id}`);
  }
  const input = parseBody(
    raw,
    z.object({
      endpoint: z.string().max(2000),
      keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }),
      label: z.string().trim().max(100).optional(),
      prefs: pushPrefs.optional(),
    }),
  );
  if (!allowedEndpoint(input.endpoint, ctx.app.config.pushAnyEndpoint))
    throw new HttpError(400, "That is not a known browser push service.");
  if (Buffer.from(input.keys.p256dh, "base64url").length !== 65 || Buffer.from(input.keys.auth, "base64url").length !== 16) {
    throw new HttpError(400, "The subscription keys are not valid.");
  }
  if (ctx.app.store.pushSubscriptions(ctx.user.id).length >= 20) throw new HttpError(400, "At most 20 devices can get notifications.");
  const s = ctx.app.store.savePushSubscription({
    user_id: ctx.user.id,
    session_hash: token ? sha256(token) : null,
    endpoint: input.endpoint,
    p256dh: input.keys.p256dh,
    auth: input.keys.auth,
    label: input.label || "A browser",
    prefs_json: JSON.stringify(input.prefs ?? {}),
  });
  return created(pushDTO(ctx, s), `/api/push-subscriptions/${s.id}`);
});

// Which kinds this device wants.
route("PATCH", "/api/push-subscriptions/:subscriptionId", async (ctx) => {
  const s = ownPushSubscription(ctx);
  const { prefs } = await body(ctx.req, z.object({ prefs: pushPrefs }));
  ctx.app.store.setPushPrefs(s.id, JSON.stringify({ ...JSON.parse(s.prefs_json), ...prefs }));
  return json(pushDTO(ctx, ctx.app.store.pushSubscription(s.id)!));
});

route("DELETE", "/api/push-subscriptions/:subscriptionId", (ctx) => {
  ctx.app.store.deletePushSubscription(ownPushSubscription(ctx).id);
  return noContent();
});

// A test notification to one device.
route("POST", "/api/push-subscriptions/:subscriptionId/test-notifications", async (ctx) => {
  const s = ownPushSubscription(ctx);
  const result = await ctx.app.push.send(s, {
    title: "OpenBot",
    body: "Notifications work on this device.",
    url: "#/settings",
    tag: "test",
  });
  if (result === "gone") throw new HttpError(404, "The browser no longer accepts notifications for this device.");
  if (result === "failed") throw new HttpError(502, "The push service did not take the notification; try again later.");
  return json({ sent: true }, 202);
});

// ---------- installable web app ----------

const ICONS = new Map(
  ["icon-192.png", "icon-512.png", "maskable-512.png", "apple-touch-icon.png", "icon.svg"].map((f) => [
    f,
    Bun.file(new URL(`./assets/icons/${f}`, import.meta.url)),
  ]),
);
// Something shared from another app (the installed web app's share target): the web app's share page.
route(
  "GET",
  "/share",
  (ctx) => {
    const q = new URLSearchParams();
    for (const k of ["title", "text", "url"]) {
      const v = ctx.url.searchParams.get(k);
      if (v) q.set(k, v.slice(0, 10_000));
    }
    return new Response(null, { status: 303, headers: { location: `/#/share?${q}` } });
  },
  { auth: false },
);

const SERVICE_WORKER = await Bun.file(new URL("./assets/sw.js", import.meta.url)).text();

route(
  "GET",
  "/manifest.webmanifest",
  () =>
    json(
      {
        name: "OpenBot",
        short_name: "OpenBot",
        description: "Bots that work on your own computers.",
        start_url: "/",
        scope: "/",
        display: "standalone",
        background_color: "#0e0e0e",
        theme_color: "#121212",
        icons: [
          { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
          { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
        // Installed on a phone, OpenBot appears in the share sheet.
        share_target: { action: "/share", method: "GET", params: { title: "title", text: "text", url: "url" } },
      },
      200,
      { "content-type": "application/manifest+json" },
    ),
  { auth: false },
);

route(
  "GET",
  "/sw.js",
  () =>
    new Response(SERVICE_WORKER, {
      headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache", "service-worker-allowed": "/" },
    }),
  { auth: false },
);

route(
  "GET",
  "/icons/:file",
  (ctx) => {
    const file = ICONS.get(ctx.params.file);
    if (!file) throw new HttpError(404, "No such icon.");
    return new Response(file, { headers: { "cache-control": "public, max-age=86400" } });
  },
  { auth: false },
);

// ---------- computer agent downloads ----------

const BINARY_RE = /^openbot-computer-(linux|darwin|windows)-(x64|arm64)(\.exe)?$/;
const INSTALL_SCRIPT = await Bun.file(new URL("./assets/install.sh", import.meta.url)).text();

/** Agent binaries in the dist folder (built with `bun run build:computer`). */
function agentBinaries(distDir: string): string[] {
  if (!existsSync(distDir)) return [];
  return readdirSync(distDir).filter((f) => BINARY_RE.test(f));
}

route(
  "GET",
  "/install.sh",
  (ctx) => {
    if (agentBinaries(ctx.app.config.distDir).length === 0) {
      return new Response("This server has no agent binaries. Build them with: bun run build:computer\n", { status: 404 });
    }
    // The server URL is quoted inside the script; refuse anything that could break out of the quotes.
    const server = baseUrl(ctx);
    if (!/^https?:\/\/[\w.:[\]-]+(\/[\w./-]*)?$/.test(server)) return new Response("Set OPENBOT_PUBLIC_URL.\n", { status: 500 });
    return new Response(INSTALL_SCRIPT.replaceAll("__SERVER__", server), {
      headers: { "content-type": "text/x-shellscript; charset=utf-8" },
    });
  },
  { auth: false },
);

route(
  "GET",
  "/download/:file",
  (ctx) => {
    const name = ctx.params.file;
    if (!BINARY_RE.test(name)) return new Response("Not found", { status: 404 });
    const path = join(ctx.app.config.distDir, name);
    if (!existsSync(path)) return new Response("Not found", { status: 404 });
    return new Response(Bun.file(path), {
      headers: { "content-type": "application/octet-stream", "content-disposition": `attachment; filename="${name}"` },
    });
  },
  { auth: false },
);

// ---------- health ----------

route("GET", "/healthz", () => json({ ok: true, version: VERSION }), { auth: false });
