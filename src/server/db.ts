import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import type { PictureStyle } from "../shared/pictures.ts";
import {
  BASIC_CAPABILITIES,
  type BotFile,
  type ComputerCapabilities,
  type ComputerInfo,
  type Part,
  withoutParts,
} from "../shared/protocol.ts";
import type { ProxyKind } from "../shared/proxy.ts";

export type Permission = "ask" | "allow";
export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface UserRow {
  id: string;
  username: string;
  password_hash: string;
  is_admin: number;
  /** 1: an admin turned the account off; it cannot sign in and its routines do not run. */
  disabled: number;
  timezone: string | null;
  /** The bot shown as the desktop app's menu bar icon (null: the drop). */
  tray_bot_id: string | null;
  created_at: number;
}

export interface InviteRow {
  id: string;
  created_by: string;
  created_at: number;
  expires_at: number;
  used_at: number | null;
  used_by: string | null;
}

export interface ComputerRow {
  id: string;
  user_id: string;
  name: string;
  token_hash: string;
  hostname: string | null;
  platform: string | null;
  arch: string | null;
  release: string | null;
  username: string | null;
  homedir: string | null;
  shell: string | null;
  agent_version: string | null;
  capabilities_json: string | null;
  /** The parts its owner turned off, as JSON. */
  parts_off: string;
  created_at: number;
  last_seen_at: number | null;
}

/** The parts of a computer its owner turned off. */
export const partsOff = (c: Pick<ComputerRow, "parts_off">): Part[] => JSON.parse(c.parts_off) as Part[];

/** What bots get of a computer: what it reports, without the parts that are off. */
export const capabilitiesOfRow = (c: Pick<ComputerRow, "parts_off" | "capabilities_json">): ComputerCapabilities =>
  withoutParts(c.capabilities_json ? (JSON.parse(c.capabilities_json) as ComputerCapabilities) : BASIC_CAPABILITIES, partsOff(c));

/** A section a person made in their list of bots. */
export interface SectionRow {
  id: string;
  user_id: string;
  name: string;
  /** Its place among its owner's sections, from 0. */
  position: number;
  created_at: number;
}

export interface BotRow {
  id: string;
  user_id: string;
  name: string;
  color: string;
  /** The picture: "soft", "antenna" or "image" (shared/pictures.ts). */
  picture_style: PictureStyle;
  /** The drawn picture's shape; "" or an unknown value means one picked from the id. */
  shape: string;
  instructions: string;
  model: string;
  effort: Effort;
  computer_id: string | null;
  workspace: string;
  perm_shell: Permission;
  perm_write: Permission;
  perm_browser: Permission;
  perm_desktop: Permission;
  /** Provenance: the template the bot was made from (the id may point to a deleted one). */
  template_id: string | null;
  template_name: string | null;
  /** When the owner last read the bot's chat, in server time (newest reply seen); null: never. */
  read_at: number | null;
  /** When its owner pinned it to the top of their list; null: not pinned. */
  pinned_at: number | null;
  /** 1: its owner marked it as unread, until they open its chat. */
  unread_mark: number;
  /** The section of its owner's list it is in; null: none. */
  section_id: string | null;
  /** 1: its owner hid it from their list. */
  hidden: number;
  created_at: number;
  updated_at: number;
}

export interface TemplateRow {
  id: string;
  user_id: string;
  name: string;
  /** TemplateContent as JSON. */
  content_json: string;
  /** Listed in this server's gallery for every account. */
  in_gallery: number;
  created_at: number;
  updated_at: number;
}

export type VaultKind = "login" | "secret" | "note";

/** A vault item. Only url and username are readable; the rest is in ciphertext. */
export interface VaultItemRow {
  id: string;
  user_id: string;
  /** Used in placeholders: {{vault:<name>}}. */
  name: string;
  kind: VaultKind;
  url: string | null;
  username: string | null;
  /** "ask": every use needs the owner's approval; "allow": allowed bots use it freely. */
  policy: "ask" | "allow";
  ciphertext: Uint8Array;
  nonce: Uint8Array;
  key_id: string;
  created_at: number;
  updated_at: number;
}

/** A bot asking its owner to put a missing secret into the vault. */
export interface VaultRequestRow {
  id: string;
  user_id: string;
  bot_id: string;
  thread_id: string;
  tool_use_id: string;
  name: string;
  kind: VaultKind;
  url: string | null;
  username: string | null;
  reason: string;
  status: "pending" | "fulfilled" | "declined" | "expired";
  created_at: number;
  expires_at: number;
}

export interface VaultUseRow {
  id: number;
  item_id: string;
  bot_id: string | null;
  bot_name: string;
  thread_id: string | null;
  tool: string;
  /** "allowed" (by policy), "approved", "denied". */
  outcome: string;
  created_at: number;
}

/** A browser or installed app that receives Web Push notifications. */
export interface PushSubscriptionRow {
  id: string;
  user_id: string;
  /** The session it belongs to; signing out removes it. */
  session_hash: string | null;
  endpoint: string;
  p256dh: string;
  auth: string;
  label: string;
  /** Which kinds this device wants: { approvals, vaultRequests, replies }. */
  prefs_json: string;
  created_at: number;
  last_used_at: number | null;
}

/** A bot's connection to an outside service (Telegram, Slack, email). */
export interface ChannelRow {
  id: string;
  bot_id: string;
  kind: string;
  name: string;
  /** Credentials (JSON), encrypted with the vault key; the channel id is bound in. */
  ciphertext: Uint8Array;
  nonce: Uint8Array;
  key_id: string;
  settings_json: string;
  enabled: number;
  status: string;
  status_detail: string | null;
  created_at: number;
  updated_at: number;
}

export interface ChannelSenderRow {
  channel_id: string;
  external_id: string;
  label: string;
  /** 1: the bot's owner (their messages count like the main chat). */
  is_owner: number;
  created_at: number;
}

export interface ChannelConversationRow {
  id: string;
  channel_id: string;
  external_id: string;
  title: string;
  reply_json: string;
  created_at: number;
  updated_at: number;
}

/** A revocable link to a read-only preview of a template. */
export interface TemplateShareRow {
  id: string;
  template_id: string;
  token: string;
  created_at: number;
}

export interface MemoryRow {
  id: string;
  bot_id: string;
  text: string;
  created_at: number;
}

/** "notice" rows are shown in the chat but never sent to the model. */
/** pi's message roles (the stored conversation is pi's messages as they are), and OpenBot's notices. */
/**
 * What a stored row is: "notice" (OpenBot's own words to the owner, never a model's), or one of pi's session
 * entries: a message's role ("user", "assistant", "toolResult", "system"; "assistantFailed" for a reply that
 * failed or was stopped) or the entry's type ("compaction", "model_change", ...).
 */
export type MessageRole = string;

/** The rows the apps are given: messages, notices and where pi summarized; pi's other entries are its own. */
export const SHOWN_ROLES: ReadonlySet<string> = new Set(["user", "assistant", "toolResult", "notice", "compaction"]);
const SHOWN = "role IN ('user', 'assistant', 'toolResult', 'notice', 'compaction')";

/**
 * A bot has several conversations ("threads"): "main" is the 1:1 chat with its
 * user, "call:<botId>" requests from another bot, "channel:..." outside chats.
 */
export const MAIN_THREAD = "main";

export interface MessageRow {
  id: number;
  bot_id: string;
  thread_id: string;
  role: MessageRole;
  content_json: string;
  meta_json: string | null;
  created_at: number;
}

export interface InboxRow {
  id: number;
  bot_id: string;
  thread_id: string;
  text: string;
  meta_json: string | null;
  created_at: number;
}

export interface RoutineRow {
  id: string;
  bot_id: string;
  name: string;
  kind: "schedule" | "webhook";
  cron: string | null;
  timezone: string | null;
  prompt: string;
  webhook_token: string | null;
  enabled: number;
  last_run_at: number | null;
  created_at: number;
}

/** What an approval is about: commands, file changes, browser actions, desktop control, vault use. */
export type PermissionGroup = "shell" | "write" | "browser" | "desktop" | "vault" | "others" | "handoff";

export interface ApprovalRow {
  id: string;
  bot_id: string;
  thread_id: string;
  perm_group: PermissionGroup;
  /** Set when the computer asked (for example a coding agent's permission request). */
  title: string | null;
  /** The site of a browser action. */
  site: string | null;
  tool_use_id: string;
  tool: string;
  input_json: string;
  status: "pending" | "approved" | "denied" | "expired";
  created_at: number;
  expires_at: number;
  resolved_at: number | null;
}

/** Version 1: the first release's schema. */
const SCHEMA_V1 = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0,
  timezone TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS computers (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  hostname TEXT, platform TEXT, arch TEXT, release TEXT,
  username TEXT, homedir TEXT, shell TEXT, agent_version TEXT,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER
);
CREATE TABLE IF NOT EXISTS pairing_codes (
  code_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS bots (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  color TEXT NOT NULL,
  instructions TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL,
  effort TEXT NOT NULL DEFAULT 'high',
  computer_id TEXT REFERENCES computers(id) ON DELETE SET NULL,
  workspace TEXT NOT NULL,
  perm_shell TEXT NOT NULL DEFAULT 'ask',
  perm_write TEXT NOT NULL DEFAULT 'ask',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS memories (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  content_json TEXT NOT NULL,
  meta_json TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_bot ON messages(bot_id, id);
CREATE TABLE IF NOT EXISTS inbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  meta_json TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS routines (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  cron TEXT,
  timezone TEXT,
  prompt TEXT NOT NULL,
  webhook_token TEXT UNIQUE,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_run_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  tool_use_id TEXT NOT NULL,
  tool TEXT NOT NULL,
  input_json TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  resolved_at INTEGER
);
`;

/**
 * Ordered schema changes. Each runs once, in a transaction, and bumps
 * PRAGMA user_version. Never edit a released migration; add a new one.
 */
export const MIGRATIONS: { version: number; sql: string }[] = [
  // CREATE TABLE IF NOT EXISTS: also safe on databases made before versioning.
  { version: 1, sql: SCHEMA_V1 },
  {
    version: 2,
    sql: `
      ALTER TABLE messages ADD COLUMN thread_id TEXT NOT NULL DEFAULT 'main';
      ALTER TABLE inbox ADD COLUMN thread_id TEXT NOT NULL DEFAULT 'main';
      ALTER TABLE approvals ADD COLUMN thread_id TEXT NOT NULL DEFAULT 'main';
      DROP INDEX IF EXISTS messages_bot;
      CREATE INDEX messages_thread ON messages(bot_id, thread_id, id);
    `,
  },
  {
    version: 3,
    sql: `
      CREATE TABLE bot_calls (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        caller_bot_id TEXT NOT NULL,
        callee_bot_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        request TEXT NOT NULL,
        reply TEXT,
        status TEXT NOT NULL,
        error TEXT,
        depth INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        finished_at INTEGER
      );
      CREATE INDEX bot_calls_caller ON bot_calls(caller_bot_id, created_at);
      CREATE INDEX bot_calls_callee ON bot_calls(callee_bot_id, created_at);
    `,
  },
  {
    version: 4,
    sql: `
      CREATE TABLE chats (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        lead_bot_id TEXT,
        round_id INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE chat_members (
        chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
        bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
        added_at INTEGER NOT NULL,
        last_seen_id INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (chat_id, bot_id)
      );
      CREATE TABLE chat_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
        author_kind TEXT NOT NULL,
        author_bot_id TEXT,
        text TEXT NOT NULL,
        mentions_json TEXT NOT NULL DEFAULT '[]',
        round_id INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX chat_messages_chat ON chat_messages(chat_id, id);
    `,
  },
  {
    version: 5,
    sql: `ALTER TABLE computers ADD COLUMN capabilities_json TEXT;`,
  },
  {
    version: 6,
    sql: `
      ALTER TABLE bots ADD COLUMN perm_browser TEXT NOT NULL DEFAULT 'ask';
      ALTER TABLE bots ADD COLUMN perm_desktop TEXT NOT NULL DEFAULT 'ask';
      ALTER TABLE approvals ADD COLUMN perm_group TEXT NOT NULL DEFAULT 'shell';
      ALTER TABLE approvals ADD COLUMN title TEXT;
      ALTER TABLE approvals ADD COLUMN site TEXT;
      CREATE TABLE bot_site_grants (
        bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
        site TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (bot_id, site)
      );
    `,
  },
  {
    version: 7,
    sql: `
      CREATE TABLE templates (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        content_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX templates_user ON templates(user_id);
      ALTER TABLE bots ADD COLUMN template_id TEXT;
      ALTER TABLE bots ADD COLUMN template_name TEXT;
    `,
  },
  {
    version: 8,
    sql: `
      ALTER TABLE templates ADD COLUMN in_gallery INTEGER NOT NULL DEFAULT 0;
      CREATE TABLE template_shares (
        id TEXT PRIMARY KEY,
        template_id TEXT NOT NULL REFERENCES templates(id) ON DELETE CASCADE,
        token TEXT NOT NULL UNIQUE,
        created_at INTEGER NOT NULL
      );
    `,
  },
  {
    version: 9,
    sql: `
      CREATE TABLE vault_items (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        url TEXT,
        username TEXT,
        policy TEXT NOT NULL DEFAULT 'ask',
        ciphertext BLOB NOT NULL,
        nonce BLOB NOT NULL,
        key_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE (user_id, name)
      );
      CREATE TABLE vault_access (
        item_id TEXT NOT NULL REFERENCES vault_items(id) ON DELETE CASCADE,
        bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
        PRIMARY KEY (item_id, bot_id)
      );
      CREATE TABLE vault_uses (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        item_id TEXT NOT NULL REFERENCES vault_items(id) ON DELETE CASCADE,
        bot_id TEXT REFERENCES bots(id) ON DELETE SET NULL,
        bot_name TEXT NOT NULL,
        thread_id TEXT,
        tool TEXT NOT NULL,
        outcome TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX vault_uses_item ON vault_uses(item_id, id);
    `,
  },
  {
    version: 10,
    sql: `
      CREATE TABLE vault_requests (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
        thread_id TEXT NOT NULL,
        tool_use_id TEXT NOT NULL,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        url TEXT,
        username TEXT,
        reason TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
    `,
  },
  {
    version: 11,
    sql: `
      CREATE TABLE chat_people (
        chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        role TEXT NOT NULL DEFAULT 'member',
        last_read_id INTEGER NOT NULL DEFAULT 0,
        joined_at INTEGER NOT NULL,
        PRIMARY KEY (chat_id, user_id)
      );
      INSERT INTO chat_people (chat_id, user_id, role, joined_at) SELECT id, user_id, 'owner', created_at FROM chats;
      CREATE INDEX chat_people_user ON chat_people(user_id);
      CREATE TABLE chat_invitations (
        id TEXT PRIMARY KEY,
        chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        invited_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at INTEGER NOT NULL
      );
      ALTER TABLE chat_messages ADD COLUMN author_user_id TEXT;
      UPDATE chat_messages SET author_user_id = (SELECT user_id FROM chats WHERE chats.id = chat_messages.chat_id) WHERE author_kind = 'user';
      ALTER TABLE chat_members ADD COLUMN others_may_direct INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    version: 12,
    sql: `
      CREATE TABLE channels (
        id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        name TEXT NOT NULL,
        ciphertext BLOB NOT NULL,
        nonce BLOB NOT NULL,
        key_id TEXT NOT NULL,
        settings_json TEXT NOT NULL DEFAULT '{}',
        enabled INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'starting',
        status_detail TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE channel_senders (
        channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
        external_id TEXT NOT NULL,
        label TEXT NOT NULL,
        is_owner INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (channel_id, external_id)
      );
      CREATE TABLE channel_conversations (
        id TEXT PRIMARY KEY,
        channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
        external_id TEXT NOT NULL,
        title TEXT NOT NULL,
        reply_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE (channel_id, external_id)
      );
      CREATE TABLE channel_link_codes (
        code_hash TEXT PRIMARY KEY,
        channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );
    `,
  },
  {
    version: 13,
    sql: `
      CREATE TABLE push_subscriptions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        session_hash TEXT REFERENCES sessions(token_hash) ON DELETE CASCADE,
        endpoint TEXT NOT NULL UNIQUE,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL,
        label TEXT NOT NULL,
        prefs_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        last_used_at INTEGER
      );
    `,
  },
  {
    version: 14,
    sql: `
      ALTER TABLE sessions ADD COLUMN id TEXT;
      ALTER TABLE sessions ADD COLUMN label TEXT NOT NULL DEFAULT 'A browser';
      ALTER TABLE sessions ADD COLUMN last_seen_at INTEGER;
      UPDATE sessions SET id = 'ses_' || lower(hex(randomblob(8))), last_seen_at = created_at;
      CREATE UNIQUE INDEX sessions_id ON sessions(id);
    `,
  },
  {
    version: 15,
    sql: `
      CREATE TABLE federated_servers (
        url TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        public_key TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        first_seen_at INTEGER NOT NULL,
        last_seen_at INTEGER
      );
    `,
  },
  {
    version: 16,
    sql: `
      ALTER TABLE chats ADD COLUMN home_url TEXT;
      ALTER TABLE chats ADD COLUMN home_chat_id TEXT;
      ALTER TABLE chats ADD COLUMN home_json TEXT;
      CREATE UNIQUE INDEX chats_home ON chats(home_url, home_chat_id);
      ALTER TABLE chat_messages ADD COLUMN author_server TEXT;
      ALTER TABLE chat_messages ADD COLUMN author_ref TEXT;
      ALTER TABLE chat_messages ADD COLUMN author_name TEXT;
      ALTER TABLE chat_messages ADD COLUMN author_owner TEXT;
      ALTER TABLE chat_messages ADD COLUMN remote_id INTEGER;
      CREATE UNIQUE INDEX chat_messages_remote ON chat_messages(chat_id, remote_id);
      CREATE TABLE chat_remote_members (
        chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
        server TEXT NOT NULL,
        kind TEXT NOT NULL,
        ref TEXT NOT NULL,
        name TEXT NOT NULL,
        color TEXT NOT NULL DEFAULT '',
        owner_ref TEXT,
        joined_at INTEGER NOT NULL,
        PRIMARY KEY (chat_id, server, kind, ref)
      );
      CREATE INDEX chat_remote_members_server ON chat_remote_members(server);
      CREATE TABLE chat_remote_invitations (
        id TEXT PRIMARY KEY,
        chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
        server TEXT NOT NULL,
        username TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        invited_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at INTEGER NOT NULL
      );
      CREATE TABLE incoming_invitations (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        home_url TEXT NOT NULL,
        token TEXT NOT NULL,
        chat_title TEXT NOT NULL,
        invited_by TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
    `,
  },
  {
    version: 17,
    sql: `ALTER TABLE bots ADD COLUMN shape TEXT NOT NULL DEFAULT 'circle';`,
  },
  {
    // Pictures in two drawn styles, or an uploaded image. Shapes from older
    // designs fall back to one picked from the bot's id (shared/pictures.ts).
    version: 18,
    sql: `
      ALTER TABLE bots ADD COLUMN picture_style TEXT NOT NULL DEFAULT 'soft';
      CREATE TABLE bot_pictures (
        bot_id TEXT PRIMARY KEY REFERENCES bots(id) ON DELETE CASCADE,
        mime TEXT NOT NULL,
        data BLOB NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `,
  },
  {
    // The server console: settings changed in the app (environment variables still
    // win), invitation links, and accounts an admin turned off.
    version: 19,
    sql: `
      CREATE TABLE settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      ALTER TABLE users ADD COLUMN disabled INTEGER NOT NULL DEFAULT 0;
      CREATE TABLE invites (
        id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        used_at INTEGER,
        used_by TEXT REFERENCES users(id) ON DELETE SET NULL
      );
    `,
  },
  {
    // The server console, part 2: tokens used per person, model and day; model
    // providers added in the app (their keys sealed with the vault key); recent problems.
    version: 20,
    sql: `
      CREATE TABLE usage (
        day TEXT NOT NULL,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        model TEXT NOT NULL,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (day, user_id, model)
      );
      CREATE TABLE providers (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        label TEXT NOT NULL,
        base_url TEXT,
        models_json TEXT,
        images INTEGER NOT NULL DEFAULT 1,
        ciphertext BLOB,
        nonce BLOB,
        key_id TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE problems (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at INTEGER NOT NULL,
        source TEXT NOT NULL,
        text TEXT NOT NULL
      );
    `,
  },
  {
    // Group chats and chats across servers are gone (they cost many tokens): their
    // tables, the threads bots had in them, the console's setting and the push choice.
    version: 21,
    sql: `
      DROP TABLE chat_remote_invitations;
      DROP TABLE chat_remote_members;
      DROP TABLE chat_invitations;
      DROP TABLE chat_people;
      DROP TABLE chat_messages;
      DROP TABLE chat_members;
      DROP TABLE chats;
      DROP TABLE incoming_invitations;
      DROP TABLE federated_servers;
      DELETE FROM messages WHERE thread_id LIKE 'chat:%';
      DELETE FROM inbox WHERE thread_id LIKE 'chat:%';
      DELETE FROM approvals WHERE thread_id LIKE 'chat:%';
      DELETE FROM vault_requests WHERE thread_id LIKE 'chat:%';
      DELETE FROM settings WHERE key = 'federation';
      UPDATE push_subscriptions SET prefs_json = json_remove(prefs_json, '$.invitations');
    `,
  },
  {
    // What you have read lives on the server, so every device and every reload agrees.
    // Chats from before count as read.
    version: 22,
    sql: `
      ALTER TABLE bots ADD COLUMN read_at INTEGER;
      UPDATE bots SET read_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000;
    `,
  },
  {
    // The parts of a computer its owner turned off (a JSON list: desktop, browser, agents).
    version: 23,
    sql: "ALTER TABLE computers ADD COLUMN parts_off TEXT NOT NULL DEFAULT '[]';",
  },
  {
    // Tasks bots gave to coding agents, for their owner to see.
    version: 24,
    sql: `
      CREATE TABLE agent_runs (
        id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
        computer_id TEXT NOT NULL REFERENCES computers(id) ON DELETE CASCADE,
        agent TEXT NOT NULL,
        agent_name TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        tool_use_id TEXT NOT NULL,
        title TEXT NOT NULL,
        task TEXT NOT NULL,
        folder TEXT NOT NULL,
        status TEXT NOT NULL,
        steps_json TEXT NOT NULL DEFAULT '[]',
        reply TEXT NOT NULL DEFAULT '',
        started_at INTEGER NOT NULL,
        ended_at INTEGER
      );
      CREATE INDEX agent_runs_bot ON agent_runs(bot_id, agent, started_at);
      CREATE INDEX agent_runs_computer ON agent_runs(computer_id);
    `,
  },
  {
    // The proxy a model provider is reached through (no row: directly), also for providers
    // from the environment. The password is sealed with the vault key.
    version: 25,
    sql: `
      CREATE TABLE provider_proxies (
        provider_id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        host TEXT NOT NULL,
        port INTEGER NOT NULL,
        username TEXT NOT NULL DEFAULT '',
        ciphertext BLOB,
        nonce BLOB,
        key_id TEXT
      );
    `,
  },
  {
    // The bot you chose as the desktop app's menu bar icon; the drop when none.
    version: 26,
    sql: `ALTER TABLE users ADD COLUMN tray_bot_id TEXT REFERENCES bots(id) ON DELETE SET NULL;`,
  },
  {
    // What a person sends carries its own id from their device, so sending it again (the
    // answer was lost on the way) never makes a second message.
    version: 27,
    sql: `
      CREATE TABLE sends (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, id)
      ) WITHOUT ROWID;
    `,
  },
  {
    // What a bot's menu in the list keeps for its owner, on every device: pinned to the top,
    // and marked as unread until its chat is opened.
    version: 28,
    sql: `
      ALTER TABLE bots ADD COLUMN pinned_at INTEGER;
      ALTER TABLE bots ADD COLUMN unread_mark INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    // Sections a person makes in their list of bots, in their order, and bots hidden from it.
    version: 29,
    sql: `
      CREATE TABLE sections (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        position INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX sections_user ON sections(user_id, position);
      ALTER TABLE bots ADD COLUMN section_id TEXT REFERENCES sections(id) ON DELETE SET NULL;
      ALTER TABLE bots ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    version: 30,
    // The agent is pi now and the stored conversation is pi's messages (PLAN 157): the old chats, in
    // Anthropic's format, go, with what waits to be sent and what was being said.
    sql: `DELETE FROM messages; DELETE FROM inbox; DELETE FROM sends;`,
  },
  {
    version: 31,
    // Files a bot sends its user with its answer (send_files): its computer uploads each during the call,
    // the result names them, and the thread they were sent in keeps them (none yet: not named in time).
    sql: `
      CREATE TABLE bot_files (
        id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
        computer_id TEXT NOT NULL,
        call_id TEXT NOT NULL,
        thread_id TEXT,
        name TEXT NOT NULL,
        media_type TEXT NOT NULL,
        size INTEGER NOT NULL,
        width INTEGER,
        height INTEGER,
        data BLOB NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX bot_files_thread ON bot_files (bot_id, thread_id);
      CREATE INDEX bot_files_call ON bot_files (call_id);
    `,
  },
];

export interface BotFileRow {
  id: string;
  bot_id: string;
  computer_id: string;
  call_id: string;
  thread_id: string | null;
  name: string;
  media_type: string;
  size: number;
  width: number | null;
  height: number | null;
  created_at: number;
}

/** A sent file as a result and the apps name it. */
export const botFileOf = (f: BotFileRow): BotFile => ({
  id: f.id,
  name: f.name,
  mediaType: f.media_type,
  bytes: f.size,
  ...(f.width && f.height ? { width: f.width, height: f.height } : {}),
});

export interface ProxyRow {
  provider_id: string;
  kind: ProxyKind;
  host: string;
  port: number;
  username: string;
  /** The password, sealed with the vault key (null: none). */
  ciphertext: Uint8Array | null;
  nonce: Uint8Array | null;
  key_id: string | null;
}

export interface ProviderRow {
  id: string;
  type: "anthropic" | "openai-responses" | "openai-chat";
  label: string;
  base_url: string | null;
  models_json: string | null;
  images: number;
  /** The API key, sealed with the vault key (null: none). */
  ciphertext: Uint8Array | null;
  nonce: Uint8Array | null;
  key_id: string | null;
  created_at: number;
}

export interface AgentRunRow {
  id: string;
  bot_id: string;
  computer_id: string;
  agent: string;
  agent_name: string;
  thread_id: string;
  tool_use_id: string;
  title: string;
  task: string;
  folder: string;
  status: "working" | "done" | "failed" | "stopped";
  steps_json: string;
  reply: string;
  started_at: number;
  ended_at: number | null;
}

export interface BotCallRow {
  id: string;
  user_id: string;
  caller_bot_id: string;
  callee_bot_id: string;
  thread_id: string;
  request: string;
  reply: string | null;
  status: "running" | "done" | "failed";
  error: string | null;
  depth: number;
  created_at: number;
  finished_at: number | null;
}

export const SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1].version;

export function migrate(db: Database) {
  const current = (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
  if (current > SCHEMA_VERSION) {
    throw new Error(`The database has schema version ${current}, newer than this OpenBot (${SCHEMA_VERSION}). Update OpenBot.`);
  }
  for (const m of MIGRATIONS) {
    if (m.version <= current) continue;
    db.transaction(() => {
      db.exec(m.sql);
      db.exec(`PRAGMA user_version = ${m.version}`);
    })();
  }
}

const ID_ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789";

export function newId(prefix: string, length = 14): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  let out = "";
  for (const b of bytes) out += ID_ALPHABET[b % ID_ALPHABET.length];
  return `${prefix}_${out}`;
}

export function newSecret(bytes = 32): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString("base64url");
}

export function sha256(text: string): string {
  return new Bun.CryptoHasher("sha256").update(text).digest("hex");
}

export const now = () => Date.now();

export class Store {
  readonly db: Database;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path, { create: true, strict: true });
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    migrate(this.db);
  }

  close() {
    this.db.close();
  }

  // ---------- users & sessions ----------

  countUsers(): number {
    return (this.db.query("SELECT COUNT(*) AS n FROM users").get() as { n: number }).n;
  }

  createUser(username: string, passwordHash: string, isAdmin: boolean): UserRow {
    const row: UserRow = {
      id: newId("usr"),
      username,
      password_hash: passwordHash,
      is_admin: isAdmin ? 1 : 0,
      disabled: 0,
      timezone: null,
      tray_bot_id: null,
      created_at: now(),
    };
    this.db
      .query(
        "INSERT INTO users (id, username, password_hash, is_admin, timezone, created_at) VALUES ($id, $username, $password_hash, $is_admin, $timezone, $created_at)",
      )
      .run({ ...row });
    return row;
  }

  userByName(username: string): UserRow | null {
    return this.db.query("SELECT * FROM users WHERE username = ?").get(username) as UserRow | null;
  }

  userById(id: string): UserRow | null {
    return this.db.query("SELECT * FROM users WHERE id = ?").get(id) as UserRow | null;
  }

  setUserTimezone(userId: string, timezone: string) {
    this.db.query("UPDATE users SET timezone = ? WHERE id = ? AND (timezone IS NULL OR timezone != ?)").run(timezone, userId, timezone);
  }

  setTrayBot(userId: string, botId: string | null) {
    this.db.query("UPDATE users SET tray_bot_id = ? WHERE id = ?").run(botId, userId);
  }

  setPassword(userId: string, passwordHash: string) {
    this.db.query("UPDATE users SET password_hash = ? WHERE id = ?").run(passwordHash, userId);
  }

  allUsers(): UserRow[] {
    return this.db.query("SELECT * FROM users ORDER BY created_at").all() as UserRow[];
  }

  countAdmins(): number {
    return (this.db.query("SELECT COUNT(*) AS n FROM users WHERE is_admin = 1 AND disabled = 0").get() as { n: number }).n;
  }

  setUserAdmin(userId: string, admin: boolean) {
    this.db.query("UPDATE users SET is_admin = ? WHERE id = ?").run(admin ? 1 : 0, userId);
  }

  setUserDisabled(userId: string, disabled: boolean) {
    this.db.query("UPDATE users SET disabled = ? WHERE id = ?").run(disabled ? 1 : 0, userId);
  }

  deleteUser(userId: string) {
    this.db.query("DELETE FROM users WHERE id = ?").run(userId);
  }

  /** Signs out every device of a user. */
  deleteSessionsOf(userId: string): number {
    return this.db.query("DELETE FROM sessions WHERE user_id = ?").run(userId).changes;
  }

  /** When each user last used the app (any device). */
  lastActiveTimes(): Map<string, number> {
    const rows = this.db.query("SELECT user_id, MAX(last_seen_at) AS at FROM sessions GROUP BY user_id").all() as {
      user_id: string;
      at: number | null;
    }[];
    return new Map(rows.filter((r) => r.at !== null).map((r) => [r.user_id, r.at as number]));
  }

  // ---------- settings (the server console) ----------

  setting(key: string): string | null {
    return (this.db.query("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | null)?.value ?? null;
  }

  setSetting(key: string, value: string | null) {
    if (value === null) this.db.query("DELETE FROM settings WHERE key = ?").run(key);
    else
      this.db
        .query(
          "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        )
        .run(key, value, now());
  }

  // ---------- invites ----------

  /** A one-time sign-up link; the token is returned once and only its hash is kept. */
  createInvite(createdBy: string, ttlMs: number): { invite: InviteRow; token: string } {
    const token = newSecret(24);
    const invite: InviteRow = {
      id: newId("inv"),
      created_by: createdBy,
      created_at: now(),
      expires_at: now() + ttlMs,
      used_at: null,
      used_by: null,
    };
    this.db
      .query("INSERT INTO invites (id, token_hash, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?)")
      .run(invite.id, sha256(token), createdBy, invite.created_at, invite.expires_at);
    return { invite, token };
  }

  /** Invites that can still be used. */
  openInvites(): InviteRow[] {
    return this.db
      .query(
        "SELECT id, created_by, created_at, expires_at, used_at, used_by FROM invites WHERE used_at IS NULL AND expires_at > ? ORDER BY created_at",
      )
      .all(now()) as InviteRow[];
  }

  /** The invite a token belongs to, while it can still be used. */
  inviteByToken(token: string): InviteRow | null {
    return this.db
      .query(
        "SELECT id, created_by, created_at, expires_at, used_at, used_by FROM invites WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?",
      )
      .get(sha256(token), now()) as InviteRow | null;
  }

  spendInvite(id: string, userId: string): boolean {
    return this.db.query("UPDATE invites SET used_at = ?, used_by = ? WHERE id = ? AND used_at IS NULL").run(now(), userId, id).changes > 0;
  }

  deleteInvite(id: string): boolean {
    return this.db.query("DELETE FROM invites WHERE id = ?").run(id).changes > 0;
  }

  /** A signed-in device. `label` names it in the list of devices ("Safari on iPhone"). */
  createSession(userId: string, ttlMs: number, label = "A browser"): string {
    const token = newSecret();
    this.db
      .query("INSERT INTO sessions (token_hash, id, user_id, label, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(sha256(token), newId("ses"), userId, label, now(), now(), now() + ttlMs);
    return token;
  }

  /** The signed-in devices of a user. */
  sessionsOf(userId: string): { id: string; token_hash: string; label: string; created_at: number; last_seen_at: number | null }[] {
    return this.db
      .query(
        "SELECT id, token_hash, label, created_at, last_seen_at FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY last_seen_at DESC",
      )
      .all(userId, now()) as { id: string; token_hash: string; label: string; created_at: number; last_seen_at: number | null }[];
  }

  deleteSessionById(userId: string, id: string): boolean {
    return this.db.query("DELETE FROM sessions WHERE user_id = ? AND id = ?").run(userId, id).changes > 0;
  }

  /** Signs out every other device of the user. */
  deleteOtherSessions(userId: string, keepToken: string): number {
    return this.db.query("DELETE FROM sessions WHERE user_id = ? AND token_hash != ?").run(userId, sha256(keepToken)).changes;
  }

  userBySession(token: string): UserRow | null {
    const hash = sha256(token);
    const user = this.db
      .query("SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ? AND u.disabled = 0")
      .get(hash, now()) as UserRow | null;
    // When it was last used, at most once a minute.
    if (user)
      this.db
        .query("UPDATE sessions SET last_seen_at = ? WHERE token_hash = ? AND (last_seen_at IS NULL OR last_seen_at < ?)")
        .run(now(), hash, now() - 60_000);
    return user;
  }

  deleteSession(token: string) {
    this.db.query("DELETE FROM sessions WHERE token_hash = ?").run(sha256(token));
  }

  // ---------- computers ----------

  createPairingCode(userId: string, name: string | null, ttlMs: number): string {
    // Short, typeable, and unambiguous: 4-4 groups from ID_ALPHABET.
    const raw = newId("x", 8).slice(2).toUpperCase();
    const code = `${raw.slice(0, 4)}-${raw.slice(4)}`;
    this.db.query("DELETE FROM pairing_codes WHERE expires_at < ?").run(now());
    this.db
      .query("INSERT INTO pairing_codes (code_hash, user_id, name, expires_at) VALUES (?, ?, ?, ?)")
      .run(sha256(normalizeCode(code)), userId, name, now() + ttlMs);
    return code;
  }

  /** Consumes a pairing code. Returns null when it is unknown or expired. */
  takePairingCode(code: string): { user_id: string; name: string | null } | null {
    const hash = sha256(normalizeCode(code));
    const row = this.db.query("SELECT user_id, name FROM pairing_codes WHERE code_hash = ? AND expires_at > ?").get(hash, now()) as {
      user_id: string;
      name: string | null;
    } | null;
    this.db.query("DELETE FROM pairing_codes WHERE code_hash = ?").run(hash);
    return row;
  }

  createComputer(userId: string, name: string, tokenHash: string): ComputerRow {
    const id = newId("cmp");
    this.db
      .query("INSERT INTO computers (id, user_id, name, token_hash, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(id, userId, name, tokenHash, now());
    return this.computer(id)!;
  }

  computer(id: string): ComputerRow | null {
    return this.db.query("SELECT * FROM computers WHERE id = ?").get(id) as ComputerRow | null;
  }

  allComputers(): ComputerRow[] {
    return this.db.query("SELECT * FROM computers ORDER BY created_at").all() as ComputerRow[];
  }

  computerByToken(token: string): ComputerRow | null {
    return this.db.query("SELECT * FROM computers WHERE token_hash = ?").get(sha256(token)) as ComputerRow | null;
  }

  computersOf(userId: string): ComputerRow[] {
    return this.db.query("SELECT * FROM computers WHERE user_id = ? ORDER BY created_at").all(userId) as ComputerRow[];
  }

  updateComputerInfo(id: string, info: ComputerInfo) {
    this.db
      .query(
        `UPDATE computers SET hostname = ?, platform = ?, arch = ?, release = ?, username = ?, homedir = ?,
         shell = ?, agent_version = ?, last_seen_at = ? WHERE id = ?`,
      )
      .run(info.hostname, info.platform, info.arch, info.release, info.username, info.homedir, info.shell, info.agentVersion, now(), id);
  }

  setComputerCapabilities(id: string, capabilities: ComputerCapabilities) {
    this.db.query("UPDATE computers SET capabilities_json = ? WHERE id = ?").run(JSON.stringify(capabilities), id);
  }

  /** What bots get of this computer: what it last said (protocol 1: the basic tools), without the parts that are off. */
  capabilitiesOf(computerId: string): ComputerCapabilities {
    const row = this.computer(computerId);
    return row ? capabilitiesOfRow(row) : BASIC_CAPABILITIES;
  }

  setPartsOff(id: string, off: Part[]) {
    this.db.query("UPDATE computers SET parts_off = ? WHERE id = ?").run(JSON.stringify(off), id);
  }

  touchComputer(id: string, at: number) {
    this.db.query("UPDATE computers SET last_seen_at = ? WHERE id = ?").run(at, id);
  }

  renameComputer(id: string, name: string) {
    this.db.query("UPDATE computers SET name = ? WHERE id = ?").run(name, id);
  }

  deleteComputer(id: string) {
    this.db.query("DELETE FROM computers WHERE id = ?").run(id);
  }

  // ---------- bots ----------

  createBot(
    fields: Omit<
      BotRow,
      | "id"
      | "created_at"
      | "updated_at"
      | "perm_browser"
      | "perm_desktop"
      | "template_id"
      | "template_name"
      | "shape"
      | "picture_style"
      | "read_at"
      | "pinned_at"
      | "unread_mark"
      | "section_id"
      | "hidden"
    > &
      Partial<Pick<BotRow, "perm_browser" | "perm_desktop" | "template_id" | "template_name" | "shape" | "picture_style">>,
  ): BotRow {
    const row: BotRow = {
      shape: "",
      picture_style: "soft",
      perm_browser: "ask",
      perm_desktop: "ask",
      template_id: null,
      template_name: null,
      read_at: null,
      pinned_at: null,
      unread_mark: 0,
      section_id: null,
      hidden: 0,
      ...fields,
      id: newId("bot"),
      created_at: now(),
      updated_at: now(),
    };
    this.db
      .query(
        `INSERT INTO bots (id, user_id, name, color, shape, picture_style, instructions, model, effort, computer_id, workspace,
           perm_shell, perm_write, perm_browser, perm_desktop, template_id, template_name, created_at, updated_at)
         VALUES ($id, $user_id, $name, $color, $shape, $picture_style, $instructions, $model, $effort, $computer_id, $workspace,
           $perm_shell, $perm_write, $perm_browser, $perm_desktop, $template_id, $template_name, $created_at, $updated_at)`,
      )
      .run({ ...row });
    return row;
  }

  siteGrants(botId: string): string[] {
    return (this.db.query("SELECT site FROM bot_site_grants WHERE bot_id = ? ORDER BY site").all(botId) as { site: string }[]).map(
      (r) => r.site,
    );
  }

  addSiteGrant(botId: string, site: string) {
    this.db.query("INSERT OR IGNORE INTO bot_site_grants (bot_id, site, created_at) VALUES (?, ?, ?)").run(botId, site, now());
  }

  removeSiteGrant(botId: string, site: string): boolean {
    return this.db.query("DELETE FROM bot_site_grants WHERE bot_id = ? AND site = ?").run(botId, site).changes > 0;
  }

  bot(id: string): BotRow | null {
    return this.db.query("SELECT * FROM bots WHERE id = ?").get(id) as BotRow | null;
  }

  botsOf(userId: string): BotRow[] {
    return this.db.query("SELECT * FROM bots WHERE user_id = ? ORDER BY created_at").all(userId) as BotRow[];
  }

  allBots(): BotRow[] {
    return this.db.query("SELECT * FROM bots").all() as BotRow[];
  }

  /** A bot's uploaded picture, if it has one. */
  botPicture(botId: string): { mime: string; data: Uint8Array; updated_at: number } | null {
    return this.db.query("SELECT mime, data, updated_at FROM bot_pictures WHERE bot_id = ?").get(botId) as {
      mime: string;
      data: Uint8Array;
      updated_at: number;
    } | null;
  }

  /** When each of these bots' pictures last changed (bots without one are left out). */
  botPictureTimes(botIds: string[]): Map<string, number> {
    if (botIds.length === 0) return new Map();
    const rows = this.db
      .query(`SELECT bot_id, updated_at FROM bot_pictures WHERE bot_id IN (${botIds.map(() => "?").join(", ")})`)
      .all(...botIds) as { bot_id: string; updated_at: number }[];
    return new Map(rows.map((r) => [r.bot_id, r.updated_at]));
  }

  setBotPicture(botId: string, mime: string, data: Uint8Array) {
    this.db
      .query(
        `INSERT INTO bot_pictures (bot_id, mime, data, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(bot_id) DO UPDATE SET mime = excluded.mime, data = excluded.data, updated_at = excluded.updated_at`,
      )
      .run(botId, mime, data, now());
  }

  deleteBotPicture(botId: string): boolean {
    return this.db.query("DELETE FROM bot_pictures WHERE bot_id = ?").run(botId).changes > 0;
  }

  updateBot(id: string, patch: Partial<Omit<BotRow, "id" | "user_id" | "created_at">>) {
    const keys = Object.keys(patch).filter((k) => (patch as Record<string, unknown>)[k] !== undefined);
    if (keys.length === 0) return;
    const sets = keys.map((k) => `${k} = $${k}`).join(", ");
    this.db.query(`UPDATE bots SET ${sets}, updated_at = $updated_at WHERE id = $id`).run({
      ...(patch as Record<string, string | number | null>),
      updated_at: now(),
      id,
    });
  }

  /** The owner has read the bot's chat up to `at` (server time). Never goes back; true when it moved. */
  markBotRead(id: string, at: number): boolean {
    return this.db.query("UPDATE bots SET read_at = ? WHERE id = ? AND (read_at IS NULL OR read_at < ?)").run(at, id, at).changes > 0;
  }

  deleteBot(id: string) {
    this.db.query("DELETE FROM bots WHERE id = ?").run(id);
  }

  // ---------- sections of a person's list of bots ----------

  sectionsOf(userId: string): SectionRow[] {
    return this.db.query("SELECT * FROM sections WHERE user_id = ? ORDER BY position, created_at, id").all(userId) as SectionRow[];
  }

  section(id: string): SectionRow | null {
    return this.db.query("SELECT * FROM sections WHERE id = ?").get(id) as SectionRow | null;
  }

  /** A new section, after the others. */
  createSection(userId: string, name: string): SectionRow {
    const last = this.db.query("SELECT COALESCE(MAX(position), -1) AS last FROM sections WHERE user_id = ?").get(userId) as {
      last: number;
    };
    const row: SectionRow = { id: newId("sec"), user_id: userId, name, position: last.last + 1, created_at: now() };
    this.db
      .query("INSERT INTO sections (id, user_id, name, position, created_at) VALUES ($id, $user_id, $name, $position, $created_at)")
      .run({ ...row });
    return row;
  }

  renameSection(id: string, name: string) {
    this.db.query("UPDATE sections SET name = ? WHERE id = ?").run(name, id);
  }

  /** Puts a section at a place in its owner's order (0: first); the others close up around it. */
  placeSection(userId: string, id: string, position: number) {
    const ids = this.sectionsOf(userId)
      .map((s) => s.id)
      .filter((other) => other !== id);
    ids.splice(Math.max(0, Math.min(position, ids.length)), 0, id);
    const place = this.db.query("UPDATE sections SET position = ? WHERE id = ?");
    this.db.transaction(() => {
      for (const [n, sectionId] of ids.entries()) place.run(n, sectionId);
    })();
  }

  /** Deletes a section. Its bots stay, in no section: their ids are returned. */
  deleteSection(id: string): string[] {
    return this.db.transaction(() => {
      const bots = (this.db.query("SELECT id FROM bots WHERE section_id = ?").all(id) as { id: string }[]).map((b) => b.id);
      this.db.query("UPDATE bots SET section_id = NULL WHERE section_id = ?").run(id);
      this.db.query("DELETE FROM sections WHERE id = ?").run(id);
      return bots;
    })();
  }

  // ---------- templates ----------

  templatesOf(userId: string): TemplateRow[] {
    return this.db.query("SELECT * FROM templates WHERE user_id = ? ORDER BY name COLLATE NOCASE, created_at").all(userId) as TemplateRow[];
  }

  template(id: string): TemplateRow | null {
    return (this.db.query("SELECT * FROM templates WHERE id = ?").get(id) as TemplateRow | null) ?? null;
  }

  /** Gallery templates of other accounts. */
  galleryTemplates(exceptUserId: string): TemplateRow[] {
    return this.db
      .query("SELECT * FROM templates WHERE in_gallery = 1 AND user_id != ? ORDER BY name COLLATE NOCASE, created_at")
      .all(exceptUserId) as TemplateRow[];
  }

  setTemplateGallery(id: string, inGallery: boolean) {
    this.db.query("UPDATE templates SET in_gallery = ?, updated_at = ? WHERE id = ?").run(inGallery ? 1 : 0, now(), id);
  }

  templateShares(templateId: string): TemplateShareRow[] {
    return this.db.query("SELECT * FROM template_shares WHERE template_id = ? ORDER BY created_at").all(templateId) as TemplateShareRow[];
  }

  createTemplateShare(templateId: string): TemplateShareRow {
    const row: TemplateShareRow = { id: newId("shr"), template_id: templateId, token: newSecret(18), created_at: now() };
    this.db.query("INSERT INTO template_shares (id, template_id, token, created_at) VALUES ($id, $template_id, $token, $created_at)").run({
      ...row,
    });
    return row;
  }

  templateShareByToken(token: string): TemplateShareRow | null {
    return (this.db.query("SELECT * FROM template_shares WHERE token = ?").get(token) as TemplateShareRow | null) ?? null;
  }

  deleteTemplateShare(templateId: string, id: string): boolean {
    return this.db.query("DELETE FROM template_shares WHERE template_id = ? AND id = ?").run(templateId, id).changes > 0;
  }

  createTemplate(userId: string, name: string, contentJson: string): TemplateRow {
    const row: TemplateRow = {
      id: newId("tpl"),
      user_id: userId,
      name,
      content_json: contentJson,
      in_gallery: 0,
      created_at: now(),
      updated_at: now(),
    };
    this.db
      .query(
        "INSERT INTO templates (id, user_id, name, content_json, created_at, updated_at) VALUES ($id, $user_id, $name, $content_json, $created_at, $updated_at)",
      )
      .run({ ...row });
    return row;
  }

  updateTemplate(id: string, name: string, contentJson: string) {
    this.db.query("UPDATE templates SET name = $name, content_json = $content_json, updated_at = $updated_at WHERE id = $id").run({
      id,
      name,
      content_json: contentJson,
      updated_at: now(),
    });
  }

  /** Bots made from the template keep its name but lose the link. */
  deleteTemplate(id: string) {
    this.db.transaction(() => {
      this.db.query("UPDATE bots SET template_id = NULL WHERE template_id = ?").run(id);
      this.db.query("DELETE FROM templates WHERE id = ?").run(id);
    })();
  }

  // ---------- push subscriptions ----------

  pushSubscriptions(userId: string): PushSubscriptionRow[] {
    return this.db.query("SELECT * FROM push_subscriptions WHERE user_id = ? ORDER BY created_at").all(userId) as PushSubscriptionRow[];
  }

  pushSubscription(id: string): PushSubscriptionRow | null {
    return (this.db.query("SELECT * FROM push_subscriptions WHERE id = ?").get(id) as PushSubscriptionRow | null) ?? null;
  }

  /** Adds a device, or takes over an endpoint the browser already had (it may change hands on sign-in). */
  savePushSubscription(row: Omit<PushSubscriptionRow, "id" | "created_at" | "last_used_at">): PushSubscriptionRow {
    const existing = this.db.query("SELECT * FROM push_subscriptions WHERE endpoint = ?").get(row.endpoint) as PushSubscriptionRow | null;
    if (existing) {
      this.db
        .query("UPDATE push_subscriptions SET user_id = ?, session_hash = ?, p256dh = ?, auth = ?, label = ? WHERE id = ?")
        .run(row.user_id, row.session_hash, row.p256dh, row.auth, row.label, existing.id);
      return this.pushSubscription(existing.id)!;
    }
    const full: PushSubscriptionRow = { ...row, id: newId("psh"), created_at: now(), last_used_at: null };
    this.db
      .query(
        `INSERT INTO push_subscriptions (id, user_id, session_hash, endpoint, p256dh, auth, label, prefs_json, created_at, last_used_at)
         VALUES ($id, $user_id, $session_hash, $endpoint, $p256dh, $auth, $label, $prefs_json, $created_at, $last_used_at)`,
      )
      .run({ ...full });
    return full;
  }

  setPushPrefs(id: string, prefsJson: string) {
    this.db.query("UPDATE push_subscriptions SET prefs_json = ? WHERE id = ?").run(prefsJson, id);
  }

  touchPushSubscription(id: string) {
    this.db.query("UPDATE push_subscriptions SET last_used_at = ? WHERE id = ?").run(now(), id);
  }

  deletePushSubscription(id: string) {
    this.db.query("DELETE FROM push_subscriptions WHERE id = ?").run(id);
  }

  // ---------- channels ----------

  channelsOf(botId: string): ChannelRow[] {
    return this.db.query("SELECT * FROM channels WHERE bot_id = ? ORDER BY created_at").all(botId) as ChannelRow[];
  }

  allChannels(): ChannelRow[] {
    return this.db.query("SELECT * FROM channels ORDER BY created_at").all() as ChannelRow[];
  }

  channel(id: string): ChannelRow | null {
    return (this.db.query("SELECT * FROM channels WHERE id = ?").get(id) as ChannelRow | null) ?? null;
  }

  createChannel(row: Omit<ChannelRow, "created_at" | "updated_at" | "status" | "status_detail">): ChannelRow {
    const full: ChannelRow = { ...row, status: "starting", status_detail: null, created_at: now(), updated_at: now() };
    this.db
      .query(
        `INSERT INTO channels (id, bot_id, kind, name, ciphertext, nonce, key_id, settings_json, enabled, status, status_detail, created_at, updated_at)
         VALUES ($id, $bot_id, $kind, $name, $ciphertext, $nonce, $key_id, $settings_json, $enabled, $status, $status_detail, $created_at, $updated_at)`,
      )
      .run({ ...full } as Record<string, string | number | null | Uint8Array>);
    return full;
  }

  updateChannel(
    id: string,
    patch: Partial<Pick<ChannelRow, "name" | "settings_json" | "enabled" | "status" | "status_detail" | "ciphertext" | "nonce" | "key_id">>,
  ) {
    const keys = Object.keys(patch).filter((k) => (patch as Record<string, unknown>)[k] !== undefined);
    if (keys.length === 0) return;
    const sets = keys.map((k) => `${k} = $${k}`).join(", ");
    this.db
      .query(`UPDATE channels SET ${sets}, updated_at = $updated_at WHERE id = $id`)
      .run({ ...(patch as Record<string, string | number | null | Uint8Array>), updated_at: now(), id });
  }

  /** A new ciphertext under another key (key rotation); leaves updated_at alone. */
  resealChannel(id: string, sealed: Pick<ChannelRow, "ciphertext" | "nonce" | "key_id">) {
    this.db.query("UPDATE channels SET ciphertext = $ciphertext, nonce = $nonce, key_id = $key_id WHERE id = $id").run({ ...sealed, id });
  }

  deleteChannel(id: string) {
    this.db.query("DELETE FROM channels WHERE id = ?").run(id);
  }

  channelSenders(channelId: string): ChannelSenderRow[] {
    return this.db
      .query("SELECT * FROM channel_senders WHERE channel_id = ? ORDER BY is_owner DESC, created_at")
      .all(channelId) as ChannelSenderRow[];
  }

  channelSender(channelId: string, externalId: string): ChannelSenderRow | null {
    return (
      (this.db
        .query("SELECT * FROM channel_senders WHERE channel_id = ? AND external_id = ?")
        .get(channelId, externalId) as ChannelSenderRow | null) ?? null
    );
  }

  addChannelSender(channelId: string, externalId: string, label: string, isOwner: boolean) {
    this.db
      .query(
        `INSERT INTO channel_senders (channel_id, external_id, label, is_owner, created_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (channel_id, external_id) DO UPDATE SET label = excluded.label, is_owner = MAX(is_owner, excluded.is_owner)`,
      )
      .run(channelId, externalId, label, isOwner ? 1 : 0, now());
  }

  removeChannelSender(channelId: string, externalId: string): boolean {
    return this.db.query("DELETE FROM channel_senders WHERE channel_id = ? AND external_id = ?").run(channelId, externalId).changes > 0;
  }

  /** The conversation for an outside chat or thread, made on first use. */
  channelConversation(channelId: string, externalId: string, title: string, replyJson: string): ChannelConversationRow {
    const existing = this.db
      .query("SELECT * FROM channel_conversations WHERE channel_id = ? AND external_id = ?")
      .get(channelId, externalId) as ChannelConversationRow | null;
    if (existing) {
      this.db
        .query("UPDATE channel_conversations SET reply_json = ?, title = ?, updated_at = ? WHERE id = ?")
        .run(replyJson, title, now(), existing.id);
      return { ...existing, reply_json: replyJson, title };
    }
    const row: ChannelConversationRow = {
      id: newId("cnv"),
      channel_id: channelId,
      external_id: externalId,
      title,
      reply_json: replyJson,
      created_at: now(),
      updated_at: now(),
    };
    this.db
      .query(
        `INSERT INTO channel_conversations (id, channel_id, external_id, title, reply_json, created_at, updated_at)
         VALUES ($id, $channel_id, $external_id, $title, $reply_json, $created_at, $updated_at)`,
      )
      .run({ ...row });
    return row;
  }

  channelConversationById(id: string): ChannelConversationRow | null {
    return (this.db.query("SELECT * FROM channel_conversations WHERE id = ?").get(id) as ChannelConversationRow | null) ?? null;
  }

  addLinkCode(channelId: string, codeHash: string, role: "owner" | "guest", expiresAt: number) {
    this.db
      .query("INSERT INTO channel_link_codes (code_hash, channel_id, role, expires_at) VALUES (?, ?, ?, ?)")
      .run(codeHash, channelId, role, expiresAt);
  }

  /** Uses a link code once; null when unknown, expired or for another channel. */
  takeLinkCode(channelId: string, codeHash: string): { role: "owner" | "guest" } | null {
    const row = this.db.query("SELECT * FROM channel_link_codes WHERE code_hash = ? AND channel_id = ?").get(codeHash, channelId) as {
      role: "owner" | "guest";
      expires_at: number;
    } | null;
    this.db.query("DELETE FROM channel_link_codes WHERE code_hash = ? OR expires_at < ?").run(codeHash, now());
    return row && row.expires_at >= now() ? { role: row.role } : null;
  }

  // ---------- vault ----------

  vaultItems(userId: string): VaultItemRow[] {
    return this.db.query("SELECT * FROM vault_items WHERE user_id = ? ORDER BY name").all(userId) as VaultItemRow[];
  }

  allVaultItems(): VaultItemRow[] {
    return this.db.query("SELECT * FROM vault_items").all() as VaultItemRow[];
  }

  vaultItem(id: string): VaultItemRow | null {
    return (this.db.query("SELECT * FROM vault_items WHERE id = ?").get(id) as VaultItemRow | null) ?? null;
  }

  vaultItemByName(userId: string, name: string): VaultItemRow | null {
    return (this.db.query("SELECT * FROM vault_items WHERE user_id = ? AND name = ?").get(userId, name) as VaultItemRow | null) ?? null;
  }

  /** The id is chosen by the caller, because it is bound into the ciphertext. */
  createVaultItem(row: Omit<VaultItemRow, "created_at" | "updated_at">): VaultItemRow {
    const full: VaultItemRow = { ...row, created_at: now(), updated_at: now() };
    this.db
      .query(
        `INSERT INTO vault_items (id, user_id, name, kind, url, username, policy, ciphertext, nonce, key_id, created_at, updated_at)
         VALUES ($id, $user_id, $name, $kind, $url, $username, $policy, $ciphertext, $nonce, $key_id, $created_at, $updated_at)`,
      )
      .run({ ...full } as Record<string, string | number | null | Uint8Array>);
    return full;
  }

  updateVaultItem(
    id: string,
    patch: Partial<Pick<VaultItemRow, "name" | "url" | "username" | "policy" | "ciphertext" | "nonce" | "key_id">>,
  ) {
    const keys = Object.keys(patch).filter((k) => (patch as Record<string, unknown>)[k] !== undefined);
    if (keys.length === 0) return;
    const sets = keys.map((k) => `${k} = $${k}`).join(", ");
    this.db
      .query(`UPDATE vault_items SET ${sets}, updated_at = $updated_at WHERE id = $id`)
      .run({ ...(patch as Record<string, string | null | Uint8Array>), updated_at: now(), id });
  }

  /** A new ciphertext under another key; leaves updated_at alone. */
  resealVaultItem(id: string, sealed: Pick<VaultItemRow, "ciphertext" | "nonce" | "key_id">) {
    this.db
      .query("UPDATE vault_items SET ciphertext = $ciphertext, nonce = $nonce, key_id = $key_id WHERE id = $id")
      .run({ ...sealed, id });
  }

  deleteVaultItem(id: string) {
    this.db.query("DELETE FROM vault_items WHERE id = ?").run(id);
  }

  vaultAccess(itemId: string): string[] {
    return (this.db.query("SELECT bot_id FROM vault_access WHERE item_id = ? ORDER BY bot_id").all(itemId) as { bot_id: string }[]).map(
      (r) => r.bot_id,
    );
  }

  setVaultAccess(itemId: string, botIds: string[]) {
    this.db.transaction(() => {
      this.db.query("DELETE FROM vault_access WHERE item_id = ?").run(itemId);
      for (const botId of new Set(botIds)) this.db.query("INSERT INTO vault_access (item_id, bot_id) VALUES (?, ?)").run(itemId, botId);
    })();
  }

  addVaultUse(row: Omit<VaultUseRow, "id" | "created_at">): VaultUseRow {
    const created_at = now();
    const r = this.db
      .query(
        `INSERT INTO vault_uses (item_id, bot_id, bot_name, thread_id, tool, outcome, created_at)
         VALUES ($item_id, $bot_id, $bot_name, $thread_id, $tool, $outcome, $created_at)`,
      )
      .run({ ...row, created_at });
    return { ...row, id: Number(r.lastInsertRowid), created_at };
  }

  vaultUses(itemId: string, limit = 100): VaultUseRow[] {
    return this.db.query("SELECT * FROM vault_uses WHERE item_id = ? ORDER BY id DESC LIMIT ?").all(itemId, limit) as VaultUseRow[];
  }

  createVaultRequest(row: Omit<VaultRequestRow, "id" | "status" | "created_at">): VaultRequestRow {
    const full: VaultRequestRow = { ...row, id: newId("vrq"), status: "pending", created_at: now() };
    this.db
      .query(
        `INSERT INTO vault_requests (id, user_id, bot_id, thread_id, tool_use_id, name, kind, url, username, reason, status, created_at, expires_at)
         VALUES ($id, $user_id, $bot_id, $thread_id, $tool_use_id, $name, $kind, $url, $username, $reason, $status, $created_at, $expires_at)`,
      )
      .run({ ...full });
    return full;
  }

  vaultRequest(id: string): VaultRequestRow | null {
    return (this.db.query("SELECT * FROM vault_requests WHERE id = ?").get(id) as VaultRequestRow | null) ?? null;
  }

  pendingVaultRequests(userId: string): VaultRequestRow[] {
    return this.db
      .query("SELECT * FROM vault_requests WHERE user_id = ? AND status = 'pending' ORDER BY created_at")
      .all(userId) as VaultRequestRow[];
  }

  resolveVaultRequest(id: string, status: Exclude<VaultRequestRow["status"], "pending">) {
    this.db.query("UPDATE vault_requests SET status = ? WHERE id = ? AND status = 'pending'").run(status, id);
  }

  /** At startup nothing waits for an answer any more. */
  expireStaleVaultRequests() {
    this.db.query("UPDATE vault_requests SET status = 'expired' WHERE status = 'pending'").run();
  }

  lastVaultUse(itemId: string): number | null {
    return (this.db.query("SELECT MAX(created_at) AS t FROM vault_uses WHERE item_id = ?").get(itemId) as { t: number | null }).t;
  }

  // ---------- memories ----------

  memories(botId: string): MemoryRow[] {
    return this.db.query("SELECT * FROM memories WHERE bot_id = ? ORDER BY created_at").all(botId) as MemoryRow[];
  }

  addMemory(botId: string, text: string): MemoryRow {
    const row: MemoryRow = { id: newId("mem", 8), bot_id: botId, text, created_at: now() };
    this.db.query("INSERT INTO memories (id, bot_id, text, created_at) VALUES ($id, $bot_id, $text, $created_at)").run({ ...row });
    return row;
  }

  deleteMemory(botId: string, id: string): boolean {
    return this.db.query("DELETE FROM memories WHERE bot_id = ? AND id = ?").run(botId, id).changes > 0;
  }

  // ---------- messages ----------

  /** Stores one of pi's session entries as pi made it, or a notice's own parts (a notice never reaches a model). */
  addMessage(
    botId: string,
    role: "notice",
    content: { type: "text"; text: string }[],
    meta?: Record<string, unknown>,
    threadId?: string,
  ): MessageRow;
  addMessage(botId: string, role: string, content: SessionEntry, meta?: Record<string, unknown>, threadId?: string): MessageRow;
  addMessage(
    botId: string,
    role: MessageRole,
    content: unknown,
    meta?: Record<string, unknown>,
    threadId: string = MAIN_THREAD,
  ): MessageRow {
    const created_at = now();
    const content_json = JSON.stringify(content);
    const meta_json = meta ? JSON.stringify(meta) : null;
    const res = this.db
      .query("INSERT INTO messages (bot_id, thread_id, role, content_json, meta_json, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(botId, threadId, role, content_json, meta_json, created_at);
    return { id: Number(res.lastInsertRowid), bot_id: botId, thread_id: threadId, role, content_json, meta_json, created_at };
  }

  message(id: number): MessageRow | null {
    return (this.db.query("SELECT * FROM messages WHERE id = ?").get(id) as MessageRow | null) ?? null;
  }

  messages(botId: string, opts: { afterId?: number; limit?: number; threadId?: string } = {}): MessageRow[] {
    const thread = opts.threadId ?? MAIN_THREAD;
    if (opts.limit) {
      const rows = this.db
        .query(`SELECT * FROM messages WHERE bot_id = ? AND thread_id = ? AND id > ? AND ${SHOWN} ORDER BY id DESC LIMIT ?`)
        .all(botId, thread, opts.afterId ?? 0, opts.limit) as MessageRow[];
      return rows.reverse();
    }
    return this.db
      .query(`SELECT * FROM messages WHERE bot_id = ? AND thread_id = ? AND id > ? AND ${SHOWN} ORDER BY id`)
      .all(botId, thread, opts.afterId ?? 0) as MessageRow[];
  }

  messagesBefore(botId: string, beforeId: number, limit: number, threadId: string = MAIN_THREAD): MessageRow[] {
    const rows = this.db
      .query(`SELECT * FROM messages WHERE bot_id = ? AND thread_id = ? AND id < ? AND ${SHOWN} ORDER BY id DESC LIMIT ?`)
      .all(botId, threadId, beforeId, limit) as MessageRow[];
    return rows.reverse();
  }

  /**
   * The newest messages of a thread that people and the bot wrote (for the
   * sidebar's preview). Large rows (screenshots in tool results) are skipped:
   * they carry no words worth showing, and parsing them would be slow.
   */
  // ---------- usage, providers and problems (the server console) ----------

  /** Adds a turn's tokens to today's total for a person and a model. */
  addUsage(userId: string, model: string, input: number, output: number) {
    const day = new Date().toISOString().slice(0, 10);
    this.db
      .query(
        `INSERT INTO usage (day, user_id, model, input_tokens, output_tokens) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(day, user_id, model) DO UPDATE SET input_tokens = input_tokens + excluded.input_tokens,
           output_tokens = output_tokens + excluded.output_tokens`,
      )
      .run(day, userId, model, input, output);
  }

  /** Tokens since a day ("2026-12-01"), per person and model. */
  usageSince(day: string): { user_id: string; model: string; tokens: number }[] {
    return this.db
      .query(
        "SELECT user_id, model, SUM(input_tokens + output_tokens) AS tokens FROM usage WHERE day >= ? GROUP BY user_id, model ORDER BY tokens DESC",
      )
      .all(day) as { user_id: string; model: string; tokens: number }[];
  }

  storedProviders(): ProviderRow[] {
    return this.db.query("SELECT * FROM providers ORDER BY created_at").all() as ProviderRow[];
  }

  storedProvider(id: string): ProviderRow | null {
    return this.db.query("SELECT * FROM providers WHERE id = ?").get(id) as ProviderRow | null;
  }

  saveProvider(row: Omit<ProviderRow, "created_at">) {
    this.db
      .query(
        `INSERT INTO providers (id, type, label, base_url, models_json, images, ciphertext, nonce, key_id, created_at)
         VALUES ($id, $type, $label, $base_url, $models_json, $images, $ciphertext, $nonce, $key_id, $created_at)
         ON CONFLICT(id) DO UPDATE SET type = excluded.type, label = excluded.label, base_url = excluded.base_url,
           models_json = excluded.models_json, images = excluded.images, ciphertext = excluded.ciphertext,
           nonce = excluded.nonce, key_id = excluded.key_id`,
      )
      .run({ ...row, created_at: now() });
  }

  resealProvider(id: string, sealed: { ciphertext: Uint8Array; nonce: Uint8Array; key_id: string }) {
    this.db
      .query("UPDATE providers SET ciphertext = ?, nonce = ?, key_id = ? WHERE id = ?")
      .run(sealed.ciphertext, sealed.nonce, sealed.key_id, id);
  }

  storedProxies(): ProxyRow[] {
    return this.db.query("SELECT * FROM provider_proxies").all() as ProxyRow[];
  }

  storedProxy(providerId: string): ProxyRow | null {
    return this.db.query("SELECT * FROM provider_proxies WHERE provider_id = ?").get(providerId) as ProxyRow | null;
  }

  saveProxy(row: ProxyRow) {
    this.db
      .query(
        `INSERT OR REPLACE INTO provider_proxies (provider_id, kind, host, port, username, ciphertext, nonce, key_id)
         VALUES ($provider_id, $kind, $host, $port, $username, $ciphertext, $nonce, $key_id)`,
      )
      .run({ ...row });
  }

  deleteProxy(providerId: string) {
    this.db.query("DELETE FROM provider_proxies WHERE provider_id = ?").run(providerId);
  }

  deleteProvider(id: string): boolean {
    this.deleteProxy(id);
    return this.db.query("DELETE FROM providers WHERE id = ?").run(id).changes > 0;
  }

  /** Records something that went wrong, for the console; keeps the last 200. */
  addProblem(source: string, text: string) {
    this.db.query("INSERT INTO problems (at, source, text) VALUES (?, ?, ?)").run(now(), source, text.slice(0, 500));
    this.db.query("DELETE FROM problems WHERE id <= (SELECT MAX(id) - 200 FROM problems)").run();
  }

  problems(limit = 50): { id: number; at: number; source: string; text: string }[] {
    return this.db.query("SELECT * FROM problems ORDER BY id DESC LIMIT ?").all(limit) as {
      id: number;
      at: number;
      source: string;
      text: string;
    }[];
  }

  countSessions(): number {
    return (this.db.query("SELECT COUNT(*) AS n FROM sessions WHERE expires_at > ?").get(now()) as { n: number }).n;
  }

  countPushSubscriptions(): number {
    return (
      this.db
        .query("SELECT COUNT(*) AS n FROM push_subscriptions WHERE endpoint NOT LIKE 'apns:%' AND endpoint NOT LIKE 'fcm:%'")
        .get() as { n: number }
    ).n;
  }

  deleteAllSessions(): number {
    return this.db.query("DELETE FROM sessions").run().changes;
  }

  /** Messages of every bot since a time (the console's "messages today"). */
  countMessagesSince(at: number): number {
    return (
      this.db.query("SELECT COUNT(*) AS n FROM messages WHERE created_at >= ? AND role IN ('user', 'assistant')").get(at) as { n: number }
    ).n;
  }

  /** When a bot's newest replies with text in your chat came (up to 9, newest first). */
  recentReplies(botId: string): number[] {
    return (
      this.db
        .query(
          `SELECT created_at FROM messages WHERE bot_id = ? AND thread_id = 'main' AND role = 'assistant' AND content_json LIKE '%"type":"text"%'
           ORDER BY id DESC LIMIT 9`,
        )
        .all(botId) as { created_at: number }[]
    ).map((r) => r.created_at);
  }

  /** The newest message of a thread, notices included. */
  lastMessage(botId: string, threadId: string = MAIN_THREAD): MessageRow | null {
    return this.db
      .query(`SELECT * FROM messages WHERE bot_id = ? AND thread_id = ? AND ${SHOWN} ORDER BY id DESC LIMIT 1`)
      .get(botId, threadId) as MessageRow | null;
  }

  lastSaid(botId: string, threadId: string = MAIN_THREAD): MessageRow[] {
    return this.db
      .query(
        `SELECT * FROM messages WHERE bot_id = ? AND thread_id = ? AND role IN ('user', 'assistant') AND length(content_json) < 65536
         ORDER BY id DESC LIMIT 20`,
      )
      .all(botId, threadId) as MessageRow[];
  }

  /** Messages newer than `afterId`, oldest first: what a device that keeps the history is missing. */
  messagesAfter(botId: string, afterId: number, limit: number, threadId: string = MAIN_THREAD): MessageRow[] {
    return this.db
      .query(`SELECT * FROM messages WHERE bot_id = ? AND thread_id = ? AND id > ? AND ${SHOWN} ORDER BY id LIMIT ?`)
      .all(botId, threadId, afterId, limit) as MessageRow[];
  }

  /** The oldest message a thread still has (null when empty); a device drops what it keeps from before it. */
  oldestMessageId(botId: string, threadId: string = MAIN_THREAD): number | null {
    const row = this.db
      .query(`SELECT MIN(id) AS id FROM messages WHERE bot_id = ? AND thread_id = ? AND ${SHOWN}`)
      .get(botId, threadId) as {
      id: number | null;
    };
    return row.id ?? null;
  }

  /** A thread's pi session entries, in order: what its chat is made of for pi (notices left out). */
  conversation(botId: string, threadId: string = MAIN_THREAD): MessageRow[] {
    return this.db
      .query("SELECT * FROM messages WHERE bot_id = ? AND thread_id = ? AND role != 'notice' ORDER BY id")
      .all(botId, threadId) as MessageRow[];
  }

  /** Threads that have messages, with counts; "main" first. */
  threadStats(botId: string): { thread_id: string; n: number; last: number | null }[] {
    return this.db
      .query(
        `SELECT thread_id, COUNT(*) AS n, MAX(created_at) AS last FROM messages WHERE bot_id = ? AND ${SHOWN}
         GROUP BY thread_id ORDER BY thread_id = 'main' DESC, last DESC`,
      )
      .all(botId) as { thread_id: string; n: number; last: number | null }[];
  }

  threadsOf(botId: string): string[] {
    return this.threadStats(botId).map((t) => t.thread_id);
  }

  /** The newest message of each of a bot's threads. */
  newestMessages(botId: string): { thread_id: string; id: number }[] {
    return this.db.query(`SELECT thread_id, MAX(id) AS id FROM messages WHERE bot_id = ? AND ${SHOWN} GROUP BY thread_id`).all(botId) as {
      thread_id: string;
      id: number;
    }[];
  }

  clearMessages(botId: string, threadId: string = MAIN_THREAD) {
    this.db.query("DELETE FROM messages WHERE bot_id = ? AND thread_id = ?").run(botId, threadId);
    // The files the bot sent there go with their messages.
    this.db.query("DELETE FROM bot_files WHERE bot_id = ? AND thread_id = ?").run(botId, threadId);
  }

  // ---------- files bots send ----------

  /** A file a computer uploaded for a call of a bot's `send_files`; its thread is set when the result names it. */
  addBotFile(f: Omit<BotFileRow, "id" | "thread_id" | "created_at">, data: Uint8Array): BotFileRow {
    const row: BotFileRow = { ...f, id: newId("bf", 16), thread_id: null, created_at: now() };
    this.db
      .query(
        `INSERT INTO bot_files (id, bot_id, computer_id, call_id, thread_id, name, media_type, size, width, height, data, created_at)
         VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        row.bot_id,
        row.computer_id,
        row.call_id,
        row.name,
        row.media_type,
        row.size,
        row.width,
        row.height,
        data,
        row.created_at,
      );
    return row;
  }

  /** How many files a call has uploaded so far. */
  botFilesOfCall(callId: string): BotFileRow[] {
    return this.db
      .query(
        `SELECT id, bot_id, computer_id, call_id, thread_id, name, media_type, size, width, height, created_at FROM bot_files WHERE call_id = ? ORDER BY created_at, id`,
      )
      .all(callId) as BotFileRow[];
  }

  /** The files a result named (the hub took only its own call's), now kept in the thread the bot sent them in. */
  claimBotFiles(botId: string, ids: string[], threadId: string) {
    const set = this.db.query("UPDATE bot_files SET thread_id = ? WHERE bot_id = ? AND id = ? AND thread_id IS NULL");
    for (const id of ids) set.run(threadId, botId, id);
  }

  /** A file a bot sent, with its bytes; only one a result named. */
  botFile(botId: string, id: string): (BotFileRow & { data: Uint8Array }) | null {
    return (
      (this.db.query("SELECT * FROM bot_files WHERE bot_id = ? AND id = ? AND thread_id IS NOT NULL").get(botId, id) as
        | (BotFileRow & { data: Uint8Array })
        | null) ?? null
    );
  }

  /** Files no result named in time (a call that failed or was stopped): they go, but not those of the calls `running`. */
  forgetUnsentBotFiles(before: number, running: string[] = []) {
    this.db
      .query("DELETE FROM bot_files WHERE thread_id IS NULL AND created_at < ? AND call_id NOT IN (SELECT value FROM json_each(?))")
      .run(before, JSON.stringify(running));
  }

  // ---------- inbox (inputs waiting for the bot) ----------

  addInbox(botId: string, text: string, meta: Record<string, unknown>, threadId: string = MAIN_THREAD): InboxRow {
    const created_at = now();
    const meta_json = JSON.stringify(meta);
    const res = this.db
      .query("INSERT INTO inbox (bot_id, thread_id, text, meta_json, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(botId, threadId, text, meta_json, created_at);
    return { id: Number(res.lastInsertRowid), bot_id: botId, thread_id: threadId, text, meta_json, created_at };
  }

  /**
   * Queued input that carries its sender's own id: stored once. Null when that id was stored
   * before (it is sent again because its answer was lost), in the same step as the input, so
   * an id is never known without its message.
   */
  addInboxOnce(
    userId: string,
    sendId: string,
    botId: string,
    text: string,
    meta: Record<string, unknown>,
    threadId: string,
  ): InboxRow | null {
    let row: InboxRow | null = null;
    this.db.transaction(() => {
      const first = this.db.query("INSERT OR IGNORE INTO sends (user_id, id, created_at) VALUES (?, ?, ?)").run(userId, sendId, now());
      if (first.changes > 0) row = this.addInbox(botId, text, meta, threadId);
    })();
    return row;
  }

  /** Ids of what was sent long ago are forgotten: nothing is sent again after weeks. */
  forgetSends(before: number) {
    this.db.query("DELETE FROM sends WHERE created_at < ?").run(before);
  }

  /** Queued input of one thread, or of all the bot's threads when none is given. */
  inbox(botId: string, threadId?: string): InboxRow[] {
    if (threadId === undefined) return this.db.query("SELECT * FROM inbox WHERE bot_id = ? ORDER BY id").all(botId) as InboxRow[];
    return this.db.query("SELECT * FROM inbox WHERE bot_id = ? AND thread_id = ? ORDER BY id").all(botId, threadId) as InboxRow[];
  }

  botsWithInbox(): string[] {
    return (this.db.query("SELECT DISTINCT bot_id FROM inbox").all() as { bot_id: string }[]).map((r) => r.bot_id);
  }

  deleteInbox(ids: number[]) {
    const q = this.db.query("DELETE FROM inbox WHERE id = ?");
    this.db.transaction(() => {
      for (const id of ids) q.run(id);
    })();
  }

  // ---------- routines ----------

  createRoutine(fields: Omit<RoutineRow, "id" | "created_at" | "last_run_at">): RoutineRow {
    const row: RoutineRow = { ...fields, id: newId("rtn", 10), created_at: now(), last_run_at: null };
    this.db
      .query(
        `INSERT INTO routines (id, bot_id, name, kind, cron, timezone, prompt, webhook_token, enabled, last_run_at, created_at)
         VALUES ($id, $bot_id, $name, $kind, $cron, $timezone, $prompt, $webhook_token, $enabled, $last_run_at, $created_at)`,
      )
      .run({ ...row });
    return row;
  }

  routine(id: string): RoutineRow | null {
    return this.db.query("SELECT * FROM routines WHERE id = ?").get(id) as RoutineRow | null;
  }

  routineByWebhook(token: string): RoutineRow | null {
    return this.db.query("SELECT * FROM routines WHERE webhook_token = ?").get(token) as RoutineRow | null;
  }

  routinesOf(botId: string): RoutineRow[] {
    return this.db.query("SELECT * FROM routines WHERE bot_id = ? ORDER BY created_at").all(botId) as RoutineRow[];
  }

  allRoutines(): RoutineRow[] {
    return this.db.query("SELECT * FROM routines").all() as RoutineRow[];
  }

  updateRoutine(id: string, patch: Partial<Pick<RoutineRow, "name" | "cron" | "timezone" | "prompt" | "enabled" | "last_run_at">>) {
    const keys = Object.keys(patch).filter((k) => (patch as Record<string, unknown>)[k] !== undefined);
    if (keys.length === 0) return;
    const sets = keys.map((k) => `${k} = $${k}`).join(", ");
    this.db.query(`UPDATE routines SET ${sets} WHERE id = $id`).run({ ...(patch as Record<string, string | number | null>), id });
  }

  deleteRoutine(id: string) {
    this.db.query("DELETE FROM routines WHERE id = ?").run(id);
  }

  // ---------- calls between bots ----------

  createAgentRun(
    fields: Pick<
      AgentRunRow,
      "bot_id" | "computer_id" | "agent" | "agent_name" | "thread_id" | "tool_use_id" | "title" | "task" | "folder"
    >,
  ): AgentRunRow {
    const row: AgentRunRow = {
      ...fields,
      id: newId("arun", 12),
      status: "working",
      steps_json: "[]",
      reply: "",
      started_at: now(),
      ended_at: null,
    };
    this.db
      .query(
        `INSERT INTO agent_runs (id, bot_id, computer_id, agent, agent_name, thread_id, tool_use_id, title, task, folder, status, started_at)
         VALUES ($id, $bot_id, $computer_id, $agent, $agent_name, $thread_id, $tool_use_id, $title, $task, $folder, 'working', $started_at)`,
      )
      .run({ ...fields, id: row.id, started_at: row.started_at });
    // Enough to look back at; the conversation itself keeps everything.
    this.db
      .query(
        `DELETE FROM agent_runs WHERE bot_id = $bot AND agent = $agent AND id NOT IN
         (SELECT id FROM agent_runs WHERE bot_id = $bot AND agent = $agent ORDER BY started_at DESC, rowid DESC LIMIT 20)`,
      )
      .run({ bot: fields.bot_id, agent: fields.agent });
    return row;
  }

  endAgentRun(id: string, status: AgentRunRow["status"], steps: string, reply: string) {
    this.db
      .query("UPDATE agent_runs SET status = ?, steps_json = ?, reply = ?, ended_at = ? WHERE id = ?")
      .run(status, steps, reply, now(), id);
  }

  /** The server started: what was running then is not any more. */
  endLostAgentRuns(reply: string) {
    this.db.query("UPDATE agent_runs SET status = 'failed', reply = ?, ended_at = ? WHERE status = 'working'").run(reply, now());
  }

  agentRun(id: string): AgentRunRow | null {
    return this.db.query("SELECT * FROM agent_runs WHERE id = ?").get(id) as AgentRunRow | null;
  }

  /** The newest task of each bot with each agent on a computer, newest first. */
  latestAgentRuns(computerId: string): AgentRunRow[] {
    return this.db
      .query(
        `SELECT r.* FROM agent_runs r WHERE r.computer_id = $c AND r.rowid =
         (SELECT n.rowid FROM agent_runs n WHERE n.computer_id = $c AND n.bot_id = r.bot_id AND n.agent = r.agent
          ORDER BY n.started_at DESC, n.rowid DESC LIMIT 1)
         ORDER BY r.started_at DESC, r.rowid DESC`,
      )
      .all({ c: computerId }) as AgentRunRow[];
  }

  createCall(fields: Omit<BotCallRow, "id" | "created_at" | "finished_at" | "reply" | "error" | "status">): BotCallRow {
    const row: BotCallRow = {
      ...fields,
      id: newId("call", 12),
      status: "running",
      reply: null,
      error: null,
      created_at: now(),
      finished_at: null,
    };
    this.db
      .query(
        `INSERT INTO bot_calls (id, user_id, caller_bot_id, callee_bot_id, thread_id, request, reply, status, error, depth, created_at, finished_at)
         VALUES ($id, $user_id, $caller_bot_id, $callee_bot_id, $thread_id, $request, $reply, $status, $error, $depth, $created_at, $finished_at)`,
      )
      .run({ ...row });
    return row;
  }

  finishCall(id: string, status: "done" | "failed", reply: string | null, error: string | null) {
    this.db
      .query("UPDATE bot_calls SET status = ?, reply = ?, error = ?, finished_at = ? WHERE id = ? AND status = 'running'")
      .run(status, reply, error, now(), id);
  }

  call(id: string): BotCallRow | null {
    return this.db.query("SELECT * FROM bot_calls WHERE id = ?").get(id) as BotCallRow | null;
  }

  callsOf(botId: string, limit = 50): BotCallRow[] {
    return this.db
      .query("SELECT * FROM bot_calls WHERE caller_bot_id = ? OR callee_bot_id = ? ORDER BY created_at DESC LIMIT ?")
      .all(botId, botId, limit) as BotCallRow[];
  }

  /** Calls left running by a previous server process can never be answered. */
  failStaleCalls() {
    this.db
      .query("UPDATE bot_calls SET status = 'failed', error = 'the server restarted', finished_at = ? WHERE status = 'running'")
      .run(now());
  }

  // ---------- approvals ----------

  createApproval(fields: Omit<ApprovalRow, "id" | "created_at" | "status" | "resolved_at">): ApprovalRow {
    const row: ApprovalRow = { ...fields, id: newId("apr", 10), status: "pending", created_at: now(), resolved_at: null };
    this.db
      .query(
        `INSERT INTO approvals (id, bot_id, thread_id, perm_group, title, site, tool_use_id, tool, input_json, status, created_at, expires_at, resolved_at)
         VALUES ($id, $bot_id, $thread_id, $perm_group, $title, $site, $tool_use_id, $tool, $input_json, $status, $created_at, $expires_at, $resolved_at)`,
      )
      .run({ ...row });
    return row;
  }

  approval(id: string): ApprovalRow | null {
    return this.db.query("SELECT * FROM approvals WHERE id = ?").get(id) as ApprovalRow | null;
  }

  pendingApprovals(botIds: string[]): ApprovalRow[] {
    if (botIds.length === 0) return [];
    const marks = botIds.map(() => "?").join(",");
    return this.db
      .query(`SELECT * FROM approvals WHERE status = 'pending' AND bot_id IN (${marks}) ORDER BY created_at`)
      .all(...botIds) as ApprovalRow[];
  }

  resolveApproval(id: string, status: ApprovalRow["status"]) {
    this.db.query("UPDATE approvals SET status = ?, resolved_at = ? WHERE id = ? AND status = 'pending'").run(status, now(), id);
  }

  /** Approvals left pending by a previous server process can never be answered. */
  expireStaleApprovals() {
    this.db.query("UPDATE approvals SET status = 'expired', resolved_at = ? WHERE status = 'pending'").run(now());
  }
}

export function normalizeCode(code: string): string {
  return code.replace(/[^a-z0-9]/gi, "").toUpperCase();
}
