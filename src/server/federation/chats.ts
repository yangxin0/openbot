// Chats across OpenBot servers.
//
// A chat lives on its home server, which keeps the transcript, decides who is
// in it and which bots are addressed. People and bots from other servers are
// members there (`chat_remote_members`). Each guest server keeps a copy of the
// chat (a `chats` row with `home_url`) for its own people and bots, and talks
// to the home server over the one socket it dialed (`link.ts`):
//
// - guest → home requests: preview and join an invitation, post, a bot's reply
//   or failure, add or remove a bot, leave, sync (catch up after a reconnect);
// - home → guest messages: each new message (with the bots there that should
//   answer), the chat's member list after a change, deletion, bot states.
//
// Bots stay on their own server: a guest runs its bots and only their replies
// travel. Who may make a bot act is decided on the bot's server (the shared
// chat rules: `directedBy`, `others_may_direct`). Everything from another
// server is checked and treated as data.

import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import type { RunState } from "../../shared/api.ts";
import { type ChatFederation, type ChatView, GroupError, type Groups, MAX_MEMBERS, MAX_PEOPLE } from "../agent/groups.ts";
import type { Runner } from "../agent/runner.ts";
import { USERNAME_RE } from "../auth.ts";
import type { BotRow, ChatMessageRow, ChatRemoteInvitationRow, ChatRow, IncomingInvitationRow, Store } from "../db.ts";
import type { Events } from "../events.ts";
import { addressOf, hostOf, parseAddress, serverUrl } from "./identity.ts";
import type { FederationHub, FederationLinks, FedMessage } from "./link.ts";
import { FederationError, type Peers } from "./peers.ts";

/** Recent history a guest gets when it joins or catches up. */
const JOIN_HISTORY = 50;
const SYNC_HISTORY = 200;
const MAX_TEXT = 100_000;

const username = z.string().regex(USERNAME_RE);
const serverAddr = z
  .string()
  .max(300)
  .transform((s, ctx) => {
    const url = serverUrl(s);
    if (!url) ctx.addIssue({ code: "custom", message: "not a server address" });
    return url ?? "";
  });
const botRef = z.string().min(1).max(64);
const RUN_STATES = ["idle", "running", "waiting_approval"] as const satisfies readonly RunState[];

const wirePerson = z.object({ server: serverAddr, username, role: z.enum(["owner", "member"]) });
const wireBot = z.object({
  server: serverAddr,
  id: botRef,
  name: z.string().min(1).max(64),
  color: z.string().max(32),
  owner: username,
  lead: z.boolean(),
});
const wireChat = z.object({
  id: z.string().min(1).max(64),
  home: serverAddr,
  title: z.string().max(100),
  people: z.array(wirePerson).max(MAX_PEOPLE),
  bots: z.array(wireBot).max(MAX_MEMBERS),
});
const wireMessage = z.object({
  id: z.number().int().positive(),
  prev: z.number().int().min(0),
  kind: z.enum(["user", "bot", "notice"]),
  server: serverAddr.nullable(),
  ref: z.string().max(64).nullable(),
  name: z.string().max(100),
  owner: z.string().max(64).nullable(),
  text: z.string().max(MAX_TEXT),
  mentions: z.array(z.string().max(400)).max(MAX_MEMBERS),
  createdAt: z.number(),
});

export type WireChat = z.infer<typeof wireChat>;
export type WireMessage = z.infer<typeof wireMessage>;

const chatAndHistory = z.object({ chat: wireChat, messages: z.array(wireMessage).max(SYNC_HISTORY) });

/** Parses input from another server; anything malformed is refused. */
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value);
  if (!r.success) throw new FederationError("The other server sent something this server does not understand.", 400);
  return r.data;
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export interface FederatedChatsDeps {
  store: Store;
  groups: Groups;
  runner: Runner;
  events: Events;
  peers: Peers;
  hub: FederationHub;
  links: FederationLinks;
  /** Allow http addresses (tests only). */
  insecure: boolean;
  log?: (line: string) => void;
}

export class FederatedChats implements ChatFederation {
  /** Work on one chat copy happens in order (messages, syncs, member lists). */
  private queues = new Map<string, Promise<unknown>>();
  /** What bots on other servers are doing, per chat: `${chatId}|${botKey}`. */
  private remoteStates = new Map<string, { state: RunState; waitingFor: string | null }>();

  constructor(private d: FederatedChatsDeps) {
    d.groups.fed = this;
    this.homeHandlers();
    this.guestHandlers();
    d.links.onConnect((home) => this.catchUp(home));
  }

  get self(): string {
    return this.d.peers.wellKnown().url;
  }

  address(user: string, server: string): string {
    return serverUrl(server) ? addressOf(user, server) : user;
  }

  /** Keeps the links to every server this one has chat copies from (after a restart). */
  start() {
    if (this.d.peers.mode === "off") return;
    for (const home of new Set(this.d.store.mirrorChats().map((c) => c.home_url as string))) {
      this.d.links.ensure(home).catch((err) => this.log(`could not connect to ${home}: ${err.message}`));
    }
  }

  // =====================================================================
  // Home side: chats that live here.
  // =====================================================================

  /** The owner invites a person on another server; they open the link on their own server. */
  invite(chat: ChatRow, byUserId: string, rawAddress: string): { invitation: ChatRemoteInvitationRow; joinUrl: string } {
    if (this.d.peers.mode === "off") throw new GroupError("This server does not take part in chats across servers.", 403);
    if (!this.d.groups.isOwner(chat, byUserId)) throw new GroupError("Only the chat's owner can invite people.", 403);
    const addr = parseAddress(rawAddress, this.d.insecure);
    if (!addr || !USERNAME_RE.test(addr.username)) throw new GroupError(`"${rawAddress}" is not an address like name@server.`);
    const address = this.address(addr.username, addr.server);
    const view = this.d.groups.view(chat);
    if (view.people.some((p) => p.server === addr.server && p.username === addr.username)) {
      throw new GroupError(`${address} is in this chat already.`, 409);
    }
    if (this.d.store.pendingRemoteChatInvitations(chat.id).some((i) => i.server === addr.server && i.username === addr.username)) {
      throw new GroupError(`${address} is invited already.`, 409);
    }
    if (this.d.store.federatedServer(addr.server)?.status === "blocked")
      throw new GroupError(`${hostOf(addr.server)} is blocked here.`, 403);
    if (this.d.groups.peopleCount(chat) >= MAX_PEOPLE) throw new GroupError(`A group chat has at most ${MAX_PEOPLE} people.`);
    this.d.groups.checkName(chat, addr.username);
    const token = randomBytes(24).toString("base64url");
    const invitation = this.d.store.createRemoteChatInvitation({
      chat_id: chat.id,
      server: addr.server,
      username: addr.username,
      token_hash: sha256(token),
      invited_by: byUserId,
    });
    this.d.groups.changed(chat);
    const joinUrl = `${addr.server}/#/join?home=${encodeURIComponent(this.self)}&token=${token}`;
    return { invitation, joinUrl };
  }

  cancelInvitation(inv: ChatRemoteInvitationRow, byUserId: string) {
    const chat = this.d.store.chat(inv.chat_id);
    if (!chat || !this.d.groups.isOwner(chat, byUserId)) throw new GroupError("No such invitation.", 404);
    this.d.store.deleteRemoteChatInvitation(inv.id);
    this.d.groups.changed(chat);
  }

  /** The chat as other servers see it. */
  wire(chat: ChatRow): WireChat {
    const { people, bots } = this.d.groups.view(chat);
    return {
      id: chat.id,
      home: this.self,
      title: chat.title,
      people: people.map((p) => ({ server: p.server ?? this.self, username: p.username, role: p.role })),
      bots: bots.map((b) => ({
        server: b.server ?? this.self,
        id: b.ref,
        name: b.name,
        color: b.color,
        owner: b.ownerUsername,
        lead: b.lead,
      })),
    };
  }

  wireMessage(chat: ChatRow, m: ChatMessageRow): WireMessage {
    const mentions = (JSON.parse(m.mentions_json) as string[]).map((k) => (k.includes("#") ? k : `${this.self}#${k}`));
    const base = {
      id: m.id,
      prev: this.d.store.previousMessageId(chat.id, m.id),
      kind: m.author_kind,
      text: m.text,
      mentions,
      createdAt: m.created_at,
    };
    if (m.author_kind === "user" && m.author_user_id) {
      const name = this.d.store.userById(m.author_user_id)?.username ?? "";
      return { ...base, server: this.self, ref: name, name, owner: null };
    }
    if (m.author_kind === "bot" && m.author_bot_id) {
      const bot = this.d.store.bot(m.author_bot_id);
      return {
        ...base,
        server: this.self,
        ref: m.author_bot_id,
        name: bot?.name ?? "(deleted bot)",
        owner: bot ? (this.d.store.userById(bot.user_id)?.username ?? null) : null,
      };
    }
    if (m.author_server)
      return { ...base, server: m.author_server, ref: m.author_ref ?? null, name: m.author_name ?? "", owner: m.author_owner ?? null };
    return { ...base, server: null, ref: null, name: "", owner: null };
  }

  relay(chat: ChatRow, msg: ChatMessageRow, targets: string[]) {
    const servers = this.d.store.chatRemoteServers(chat.id);
    if (servers.length === 0) return;
    const message = this.wireMessage(chat, msg);
    for (const s of servers) {
      const mine = targets.filter((k) => k.startsWith(`${s}#`)).map((k) => k.slice(s.length + 1));
      this.d.hub.send(s, { t: "chat.message", chatId: chat.id, message, targets: mine });
    }
  }

  changed(chat: ChatRow, alsoTo: string[] = []) {
    const servers = new Set([...this.d.store.chatRemoteServers(chat.id), ...alsoTo]);
    if (servers.size === 0) return;
    const fresh = this.d.store.chat(chat.id) ?? chat;
    const snapshot = this.wire(fresh);
    for (const s of servers) this.d.hub.send(s, { t: "chat.update", chat: snapshot });
  }

  deleted(chat: ChatRow) {
    for (const s of this.d.store.chatRemoteServers(chat.id)) this.d.hub.send(s, { t: "chat.deleted", chatId: chat.id });
  }

  state(chat: ChatRow, bot: BotRow, state: RunState, waitingFor: string | null) {
    if (chat.home_url) {
      this.d.links.send(chat.home_url, { t: "chat.state", chatId: chat.home_chat_id, botId: bot.id, state, waitingFor });
      return;
    }
    if (this.d.store.chatRemoteServers(chat.id).length === 0) return;
    const who = waitingFor ? this.address(waitingFor, this.self) : null;
    this.relayState(chat, `${this.self}#${bot.id}`, state, who);
  }

  private relayState(chat: ChatRow, key: string, state: RunState, waitingFor: string | null, except?: string) {
    for (const s of this.d.store.chatRemoteServers(chat.id)) {
      if (s !== except) this.d.hub.send(s, { t: "chat.botState", chatId: chat.id, bot: key, state, waitingFor });
    }
  }

  /** What a bot on another server is doing in a chat (for the chat's member list). */
  remoteState(chatId: string, key: string): { state: RunState; waitingFor: string | null } {
    return this.remoteStates.get(`${chatId}|${key}`) ?? { state: "idle", waitingFor: null };
  }

  /** The admin blocked a server: its people and bots leave our chats, and our copies of its chats end. */
  serverBlocked(server: string) {
    for (const chat of this.d.store.chatsWithServer(server)) {
      for (const p of this.d.store.chatRemoteMembers(chat.id, "person").filter((r) => r.server === server)) {
        this.d.groups.dropRemotePerson(chat, server, p.ref, false);
      }
      for (const b of this.d.store.chatRemoteMembers(chat.id, "bot").filter((r) => r.server === server)) {
        this.d.store.removeChatRemoteMember(chat.id, server, "bot", b.ref);
      }
    }
    for (const chat of this.d.store.mirrorChats(server)) this.deleteCopy(chat, `${hostOf(server)} was blocked on this server.`);
  }

  /** A chat here that a server's person is in; others get "not in that chat". */
  private chatFor(peer: string, chatId: unknown, user?: unknown): { chat: ChatRow; username: string | null } {
    const chat = typeof chatId === "string" ? this.d.store.chat(chatId) : null;
    if (!chat || chat.home_url) throw new FederationError("No such chat.", 404);
    if (user !== undefined) {
      const name = parse(username, user);
      if (!this.d.store.chatRemoteMember(chat.id, peer, "person", name)) throw new FederationError("You are not in that chat.", 403);
      return { chat, username: name };
    }
    if (!this.d.store.chatRemoteServers(chat.id).includes(peer)) throw new FederationError("You are not in that chat.", 403);
    return { chat, username: null };
  }

  private remoteBot(chat: ChatRow, peer: string, botId: unknown) {
    const ref = parse(botRef, botId);
    const member = this.d.store.chatRemoteMember(chat.id, peer, "bot", ref);
    if (!member) throw new FederationError("That bot is not in the chat.", 403);
    return member;
  }

  private invitationFor(peer: string, token: unknown): ChatRemoteInvitationRow {
    const t = parse(z.string().min(20).max(100), token);
    const inv = this.d.store.remoteChatInvitation({ tokenHash: sha256(t) });
    if (inv?.status !== "pending" || inv.server !== peer) throw new FederationError("This invitation is not valid (any more).", 404);
    return inv;
  }

  private history(chat: ChatRow, after: number, limit: number): WireMessage[] {
    return this.d.store.chatMessages(chat.id, { afterId: after, limit }).map((m) => this.wireMessage(chat, m));
  }

  private homeHandlers() {
    const hub = this.d.hub;
    const groupError = <T>(fn: () => T): T => {
      try {
        return fn();
      } catch (err) {
        if (err instanceof GroupError) throw new FederationError(err.message, err.status);
        throw err;
      }
    };

    hub.on("chat.preview", (peer, m) => {
      const inv = this.invitationFor(peer, m.token);
      const chat = this.d.store.chat(inv.chat_id)!;
      const owner = this.d.store.userById(inv.invited_by)?.username ?? "someone";
      return { title: chat.title, invitedBy: this.address(owner, this.self), username: inv.username };
    });

    hub.on("chat.join", (peer, m) => {
      const inv = this.invitationFor(peer, m.token);
      const name = parse(username, m.username);
      if (name !== inv.username) throw new FederationError(`This invitation is for ${this.address(inv.username, peer)}.`, 403);
      const chat = this.d.store.chat(inv.chat_id)!;
      groupError(() => {
        if (this.d.groups.view(chat).people.length >= MAX_PEOPLE) throw new GroupError(`A group chat has at most ${MAX_PEOPLE} people.`);
        this.d.groups.checkName(chat, name);
      });
      this.d.store.addChatRemoteMember({ chat_id: chat.id, server: peer, kind: "person", ref: name, name, color: "", owner_ref: null });
      this.d.store.setRemoteChatInvitationStatus(inv.id, "accepted");
      this.d.groups.notice(chat, `${this.address(name, peer)} joined.`);
      this.d.groups.changed(chat);
      const fresh = this.d.store.chat(chat.id)!;
      return { chat: this.wire(fresh), messages: this.history(fresh, 0, JOIN_HISTORY) };
    });

    hub.on("chat.decline", (peer, m) => {
      const inv = this.invitationFor(peer, m.token);
      this.d.store.setRemoteChatInvitationStatus(inv.id, "declined");
      const chat = this.d.store.chat(inv.chat_id);
      if (chat) this.d.groups.changed(chat);
      return null;
    });

    hub.on("chat.post", (peer, m) => {
      const { chat, username: name } = this.chatFor(peer, m.chatId, m.username);
      const text = parse(z.string().trim().min(1).max(MAX_TEXT), m.text);
      const msg = this.d.groups.postAs(chat, { server: peer, ref: name as string, name: name as string }, text);
      return this.wireMessage(chat, msg);
    });

    hub.on("chat.reply", (peer, m) => {
      const { chat } = this.chatFor(peer, m.chatId);
      const bot = this.remoteBot(chat, peer, m.botId);
      const text = parse(z.string().trim().min(1).max(MAX_TEXT), m.text);
      const fresh = this.d.store.chat(chat.id)!;
      this.d.groups.replyAs(fresh, { server: peer, ref: bot.ref, name: bot.name, owner: bot.owner_ref }, `${peer}#${bot.ref}`, text);
      return null;
    });

    hub.on("chat.failed", (peer, m) => {
      const { chat } = this.chatFor(peer, m.chatId);
      const bot = this.remoteBot(chat, peer, m.botId);
      const reason = parse(z.string().max(300), m.reason);
      this.d.groups.notice(
        chat,
        reason === "the user stopped the bot" ? `${bot.name} stopped.` : `${bot.name} could not answer: ${reason}.`,
      );
      return null;
    });

    hub.on("chat.state", (peer, m) => {
      const { chat } = this.chatFor(peer, m.chatId);
      const bot = this.remoteBot(chat, peer, m.botId);
      const state = parse(z.enum(RUN_STATES), m.state);
      const waiting = m.waitingFor ? this.address(parse(username, m.waitingFor), peer) : null;
      const key = `${peer}#${bot.ref}`;
      this.remoteStates.set(`${chat.id}|${key}`, { state, waitingFor: waiting });
      this.d.groups.toPeople(chat, { type: "chat.bot", chatId: chat.id, botId: key, state, waitingFor: waiting });
      this.relayState(chat, key, state, waiting, peer);
      return null;
    });

    hub.on("chat.addBot", (peer, m) => {
      const { chat, username: owner } = this.chatFor(peer, m.chatId, m.username);
      const bot = parse(z.object({ id: botRef, name: z.string().trim().min(1).max(64), color: z.string().max(32) }), m.bot);
      groupError(() => {
        const view = this.d.groups.view(chat);
        if (view.bots.some((b) => b.key === `${peer}#${bot.id}`)) throw new GroupError(`${bot.name} is in this chat already.`, 409);
        if (view.bots.length >= MAX_MEMBERS) throw new GroupError(`A group chat has at most ${MAX_MEMBERS} bots.`);
        this.d.groups.checkName(chat, bot.name);
      });
      this.d.store.addChatRemoteMember({
        chat_id: chat.id,
        server: peer,
        kind: "bot",
        ref: bot.id,
        name: bot.name,
        color: bot.color,
        owner_ref: owner,
      });
      this.d.groups.changed(chat);
      return null;
    });

    hub.on("chat.removeBot", (peer, m) => {
      const { chat, username: owner } = this.chatFor(peer, m.chatId, m.username);
      const bot = this.remoteBot(chat, peer, m.botId);
      if (bot.owner_ref !== owner) throw new FederationError("Only the bot's owner can take it out.", 403);
      // A deleted bot leaves even when that leaves fewer bots than a chat needs (as bots deleted here do).
      if (m.deleted === true) {
        this.d.store.removeChatRemoteMember(chat.id, peer, "bot", bot.ref);
        this.d.groups.changed(chat);
      } else groupError(() => this.d.groups.dropRemoteBot(chat, peer, bot.ref));
      return null;
    });

    hub.on("chat.leave", (peer, m) => {
      const { chat, username: name } = this.chatFor(peer, m.chatId, m.username);
      this.d.groups.dropRemotePerson(chat, peer, name as string, true);
      return null;
    });

    hub.on("chat.sync", (peer, m) => {
      const { chat } = this.chatFor(peer, m.chatId);
      const after = parse(z.number().int().min(0), m.after);
      return { chat: this.wire(chat), messages: this.history(chat, after, SYNC_HISTORY) };
    });
  }

  // =====================================================================
  // Guest side: copies of chats that live on other servers.
  // =====================================================================

  /** Everyone in a copy of a chat, from the home server's latest list. */
  mirrorView(chat: ChatRow): ChatView {
    const wire = JSON.parse(chat.home_json ?? "null") as WireChat | null;
    if (!wire) return { people: [], bots: [] };
    const self = this.self;
    const people = wire.people.map((p) => {
      const local = p.server === self ? this.d.store.userByName(p.username) : null;
      return local
        ? { key: local.id, userId: local.id, name: local.username, username: local.username, role: p.role, server: null }
        : {
            key: this.address(p.username, p.server),
            userId: null,
            name: this.address(p.username, p.server),
            username: p.username,
            role: p.role,
            server: p.server,
          };
    });
    const bots = wire.bots.map((b) => {
      const local = b.server === self ? this.d.store.bot(b.id) : null;
      if (local) {
        return {
          key: local.id,
          bot: local,
          ref: local.id,
          name: local.name,
          color: local.color,
          ownerName: b.owner,
          ownerUsername: b.owner,
          ownerUserId: local.user_id,
          server: null,
          lead: b.lead,
        };
      }
      return {
        key: `${b.server}#${b.id}`,
        bot: null,
        ref: b.id,
        name: b.name,
        color: b.color,
        ownerName: this.address(b.owner, b.server),
        ownerUsername: b.owner,
        ownerUserId: null,
        server: b.server,
        lead: b.lead,
      };
    });
    return { people, bots };
  }

  /** A person here opened an invitation link: the invitation is checked with the home server and kept for them to answer. */
  async openInvitation(userId: string, link: string): Promise<IncomingInvitationRow> {
    if (this.d.peers.mode === "off") throw new GroupError("This server does not take part in chats across servers.", 403);
    const { home, token } = parseJoinLink(link);
    if (home === this.self) throw new GroupError("That invitation is for a chat on this server.");
    const user = this.d.store.userById(userId)!;
    const known = this.d.store.incomingInvitations(userId).find((i) => i.token === token);
    if (known) return known;
    await this.connect(home);
    const preview = parse(
      z.object({ title: z.string().max(100), invitedBy: z.string().max(200), username }),
      await this.d.links.request(home, { t: "chat.preview", token }),
    );
    if (preview.username !== user.username) {
      throw new GroupError(`This invitation is for ${this.address(preview.username, this.self)}, not for you.`, 403);
    }
    const inv = this.d.store.createIncomingInvitation({
      user_id: userId,
      home_url: home,
      token,
      chat_title: preview.title,
      invited_by: preview.invitedBy,
    });
    this.d.events.toUser(userId, { type: "invitations.changed" });
    return inv;
  }

  /** Joins the chat on its home server and keeps a copy here. */
  async acceptInvitation(inv: IncomingInvitationRow): Promise<ChatRow> {
    const user = this.d.store.userById(inv.user_id)!;
    await this.connect(inv.home_url);
    const res = parse(
      chatAndHistory,
      await this.d.links.request(inv.home_url, { t: "chat.join", token: inv.token, username: user.username }),
    );
    let chat = this.d.store.mirrorChat(inv.home_url, res.chat.id);
    if (!chat) chat = this.d.store.createMirrorChat(user.id, inv.home_url, res.chat.id, res.chat.title, JSON.stringify(res.chat));
    this.d.store.addChatPerson(chat.id, user.id, "member");
    const copy = chat;
    await this.enqueue(copy.id, async () => {
      this.applySnapshot(copy, res.chat);
      for (const m of res.messages) this.store(copy, m);
    });
    this.d.store.deleteIncomingInvitation(inv.id);
    this.d.events.toUser(user.id, { type: "invitations.changed" });
    this.d.events.toUser(user.id, { type: "chats.changed" });
    return this.d.store.chat(copy.id)!;
  }

  /** Declines: the home server is told when it can be reached; the invitation goes away here either way. */
  async declineInvitation(inv: IncomingInvitationRow) {
    if (this.d.links.connected(inv.home_url))
      await this.d.links.request(inv.home_url, { t: "chat.decline", token: inv.token }).catch(() => {});
    this.d.store.deleteIncomingInvitation(inv.id);
    this.d.events.toUser(inv.user_id, { type: "invitations.changed" });
  }

  /** A person here writes in a copy: the home server posts it and sends it back. */
  async post(chat: ChatRow, userId: string, text: string): Promise<ChatMessageRow> {
    const user = this.d.store.userById(userId)!;
    const home = chat.home_url as string;
    const msg = parse(wireMessage, await this.request(home, { t: "chat.post", chatId: chat.home_chat_id, username: user.username, text }));
    return this.receive(chat, msg, []);
  }

  reply(chat: ChatRow, bot: BotRow, text: string) {
    this.request(chat.home_url as string, {
      t: "chat.reply",
      chatId: chat.home_chat_id,
      botId: bot.id,
      text: text.slice(0, MAX_TEXT),
    }).catch((err) => this.localNotice(chat, `${bot.name}'s reply did not reach ${hostOf(chat.home_url as string)}: ${err.message}`));
  }

  failed(chat: ChatRow, bot: BotRow, reason: string) {
    this.request(chat.home_url as string, {
      t: "chat.failed",
      chatId: chat.home_chat_id,
      botId: bot.id,
      reason: reason.slice(0, 300),
    }).catch(() =>
      this.localNotice(chat, reason === "the user stopped the bot" ? `${bot.name} stopped.` : `${bot.name} could not answer: ${reason}.`),
    );
  }

  /** A person here adds one of their bots to a chat on another server. */
  async addBot(chat: ChatRow, userId: string, botId: string) {
    const bot = this.d.store.bot(botId);
    if (!bot || bot.user_id !== userId) throw new GroupError("No such bot.", 404);
    const user = this.d.store.userById(userId)!;
    await this.request(chat.home_url as string, {
      t: "chat.addBot",
      chatId: chat.home_chat_id,
      username: user.username,
      bot: { id: bot.id, name: bot.name, color: bot.color },
    });
    this.d.store.addChatMember(chat.id, bot.id);
    this.d.groups.toPeople(chat, { type: "chats.changed" });
  }

  async removeBot(chat: ChatRow, userId: string, botId: string) {
    const bot = this.d.groups.members(chat).find((b) => b.id === botId);
    if (!bot) throw new GroupError("That bot is not in this chat.", 404);
    if (bot.user_id !== userId) throw new GroupError("Only the bot's owner or the chat's owner can remove it.", 403);
    const user = this.d.store.userById(userId)!;
    await this.request(chat.home_url as string, { t: "chat.removeBot", chatId: chat.home_chat_id, username: user.username, botId });
    this.d.groups.dropBot(chat, bot, this.d.groups.members(chat));
    this.d.groups.toPeople(chat, { type: "chats.changed" });
  }

  /** A bot here is being deleted: the home servers of its chats hear of it (when they can be reached). */
  botDeleted(bot: BotRow) {
    const owner = this.d.store.userById(bot.user_id)?.username;
    for (const chat of this.d.store.chatsWithBot(bot.id)) {
      if (!chat.home_url || !owner) continue;
      this.d.links
        .request(chat.home_url, { t: "chat.removeBot", chatId: chat.home_chat_id, username: owner, botId: bot.id, deleted: true })
        .catch(() => {});
    }
  }

  /** A person here leaves a chat on another server (also when that server cannot be reached). */
  async leave(chat: ChatRow, userId: string) {
    const user = this.d.store.userById(userId)!;
    if (this.d.links.connected(chat.home_url as string)) {
      await this.d.links
        .request(chat.home_url as string, { t: "chat.leave", chatId: chat.home_chat_id, username: user.username })
        .catch(() => {});
    }
    this.removeLocalPerson(chat, userId);
  }

  private async connect(home: string) {
    try {
      await this.d.links.ensure(home);
      await this.d.links.connectedSoon(home);
    } catch (err) {
      throw new GroupError(err instanceof Error ? err.message : String(err), 403);
    }
  }

  /** A request to a home server; its refusals become errors for the person here. */
  private async request(home: string, msg: FedMessage): Promise<unknown> {
    try {
      return await this.d.links.request(home, msg);
    } catch (err) {
      if (err instanceof FederationError && (err.status === 400 || err.status === 403 || err.status === 404 || err.status === 409)) {
        throw new GroupError(err.message, err.status);
      }
      throw err;
    }
  }

  /** Runs work on one chat copy after the work before it. */
  private enqueue<T>(chatId: string, fn: () => Promise<T> | T): Promise<T> {
    const next = (this.queues.get(chatId) ?? Promise.resolve()).catch(() => {}).then(fn);
    this.queues.set(
      chatId,
      next.catch(() => {}),
    );
    return next;
  }

  /**
   * A message from the home server: stored once (by its id there), after a
   * catch-up if one before it is missing; then the bots here it addresses are asked.
   */
  private receive(chat: ChatRow, msg: WireMessage, targets: string[]): Promise<ChatMessageRow> {
    return this.enqueue(chat.id, async () => {
      let row = this.d.store.chatMessageByRemoteId(chat.id, msg.id);
      if (!row && msg.prev > this.d.store.lastRemoteId(chat.id)) {
        await this.sync(chat);
        row = this.d.store.chatMessageByRemoteId(chat.id, msg.id);
      }
      row ??= this.store(chat, msg);
      const fresh = this.d.store.chat(chat.id);
      const mine = new Set(this.d.store.chatMembers(chat.id).map((m) => m.bot_id));
      if (fresh && targets.length)
        this.d.groups.deliver(
          fresh,
          targets.filter((id) => mine.has(id)),
          row,
        );
      return row;
    });
  }

  /** Stores a home server message in a copy, with people and bots of this server as themselves. */
  private store(chat: ChatRow, m: WireMessage): ChatMessageRow {
    const known = this.d.store.chatMessageByRemoteId(chat.id, m.id);
    if (known) return known;
    const self = this.self;
    const localUser = m.kind === "user" && m.server === self && m.ref ? this.d.store.userByName(m.ref) : null;
    const localBot = m.kind === "bot" && m.server === self && m.ref ? this.d.store.bot(m.ref) : null;
    const mentions = m.mentions.map((k) => (k.startsWith(`${self}#`) ? k.slice(self.length + 1) : k));
    const row = this.d.store.addChatMessage({
      chat_id: chat.id,
      author_kind: m.kind,
      author_user_id: localUser?.id ?? null,
      author_bot_id: localBot?.id ?? null,
      ...(localUser || localBot || !m.server
        ? {}
        : { author_server: m.server, author_ref: m.ref, author_name: m.name, author_owner: m.owner }),
      text: m.text,
      mentions_json: JSON.stringify(mentions),
      round_id: 0,
      remote_id: m.id,
      created_at: m.createdAt,
    });
    this.d.groups.emit(chat, row, []);
    return row;
  }

  /** Catches up a copy: the latest member list and recent messages after the last one here. */
  private async sync(chat: ChatRow) {
    let res: z.infer<typeof chatAndHistory>;
    try {
      res = parse(
        chatAndHistory,
        await this.d.links.request(chat.home_url as string, {
          t: "chat.sync",
          chatId: chat.home_chat_id,
          after: this.d.store.lastRemoteId(chat.id),
        }),
      );
    } catch (err) {
      // Removed (or the chat was deleted) while this server was away.
      if (err instanceof FederationError && (err.status === 403 || err.status === 404)) {
        this.deleteCopy(chat, "You are no longer in this chat.");
        return;
      }
      throw err;
    }
    const fresh = this.d.store.chat(chat.id);
    if (!fresh) return;
    this.applySnapshot(fresh, res.chat);
    if (this.d.store.chat(chat.id)) for (const m of res.messages) this.store(fresh, m);
  }

  private catchUp(home: string) {
    for (const chat of this.d.store.mirrorChats(home)) {
      this.enqueue(chat.id, () => this.sync(chat)).catch((err) => this.log(`could not catch up on a chat from ${home}: ${err.message}`));
    }
  }

  /** The home server's member list: people and bots of this server that are no longer in it leave the copy. */
  private applySnapshot(chat: ChatRow, wire: WireChat) {
    this.d.store.setMirrorSnapshot(chat.id, wire.title, JSON.stringify(wire));
    const self = this.self;
    for (const p of this.d.store.chatPeople(chat.id)) {
      if (!wire.people.some((w) => w.server === self && w.username === p.username)) this.removeLocalPerson(chat, p.user_id);
    }
    const fresh = this.d.store.chat(chat.id);
    if (!fresh) return;
    for (const bot of this.d.groups.members(fresh)) {
      if (!wire.bots.some((w) => w.server === self && w.id === bot.id)) this.d.groups.dropBot(fresh, bot, []);
    }
    this.d.groups.toPeople(fresh, { type: "chats.changed" });
  }

  /** Someone here is out of a copy; with nobody left here, the copy goes. */
  private removeLocalPerson(chat: ChatRow, userId: string) {
    for (const bot of this.d.groups.members(chat).filter((b) => b.user_id === userId)) this.d.groups.dropBot(chat, bot, []);
    this.d.store.removeChatPerson(chat.id, userId);
    this.d.events.toUser(userId, { type: "chats.changed" });
    if (this.d.store.chatPeople(chat.id).length === 0) this.deleteCopy(chat);
  }

  private deleteCopy(chat: ChatRow, why?: string) {
    const people = this.d.store.chatPeople(chat.id).map((p) => p.user_id);
    for (const bot of this.d.groups.members(chat)) {
      if (this.d.runner.activeThread(bot.id) === this.d.groups.threadOf(chat)) this.d.runner.stop(bot.id);
      this.d.store.clearMessages(bot.id, this.d.groups.threadOf(chat));
    }
    this.d.store.deleteChat(chat.id);
    for (const userId of people) this.d.events.toUser(userId, { type: "chats.changed" });
    if (why) this.log(`chat "${chat.title}" from ${chat.home_url}: ${why}`);
    const home = chat.home_url as string;
    if (this.d.store.mirrorChats(home).length === 0) this.d.links.drop(home);
  }

  /** A line only the people here see (the home server could not be reached). */
  private localNotice(chat: ChatRow, text: string) {
    const fresh = this.d.store.chat(chat.id);
    if (!fresh) return;
    const row = this.d.store.addChatMessage({
      chat_id: chat.id,
      author_kind: "notice",
      author_bot_id: null,
      author_user_id: null,
      text,
      mentions_json: "[]",
      round_id: 0,
    });
    this.d.groups.emit(fresh, row, []);
  }

  private guestHandlers() {
    const links = this.d.links;
    links.on("chat.message", (home, m) => {
      const chat = typeof m.chatId === "string" ? this.d.store.mirrorChat(home, m.chatId) : null;
      if (!chat) return;
      const msg = parse(wireMessage, m.message);
      const targets = parse(z.array(botRef).max(MAX_MEMBERS), m.targets ?? []);
      this.receive(chat, msg, targets).catch((err) => this.log(`could not take a message from ${home}: ${err.message}`));
    });
    links.on("chat.update", (home, m) => {
      const wire = parse(wireChat, m.chat);
      const chat = this.d.store.mirrorChat(home, wire.id);
      if (!chat || wire.home !== home) return;
      this.enqueue(chat.id, () => {
        const fresh = this.d.store.chat(chat.id);
        if (fresh) this.applySnapshot(fresh, wire);
      }).catch(() => {});
    });
    links.on("chat.deleted", (home, m) => {
      const chat = typeof m.chatId === "string" ? this.d.store.mirrorChat(home, m.chatId) : null;
      if (chat) this.enqueue(chat.id, () => this.d.store.chat(chat.id) && this.deleteCopy(chat, "the owner deleted it")).catch(() => {});
    });
    links.on("chat.botState", (home, m) => {
      const chat = typeof m.chatId === "string" ? this.d.store.mirrorChat(home, m.chatId) : null;
      if (!chat) return;
      const key = parse(z.string().max(400), m.bot);
      if (key.startsWith(`${this.self}#`)) return;
      const state = parse(z.enum(RUN_STATES), m.state);
      const waitingFor = m.waitingFor ? parse(z.string().max(200), m.waitingFor) : null;
      this.remoteStates.set(`${chat.id}|${key}`, { state, waitingFor });
      this.d.groups.toPeople(chat, { type: "chat.bot", chatId: chat.id, botId: key, state, waitingFor });
    });
  }

  private log(line: string) {
    (this.d.log ?? console.warn)(`[federation] ${line}`);
  }
}

/** An invitation link: `<server>/#/join?home=<home server>&token=<token>` (or just its query). */
export function parseJoinLink(link: string): { home: string; token: string } {
  const raw = link.trim();
  const query = raw.includes("?") ? raw.slice(raw.indexOf("?") + 1) : raw;
  const params = new URLSearchParams(query);
  const home = serverUrl(params.get("home") ?? "");
  const token = params.get("token") ?? "";
  if (!home || !/^[\w-]{20,100}$/.test(token)) throw new GroupError("That is not an invitation link.");
  return { home, token };
}
