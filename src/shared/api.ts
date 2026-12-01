// Shapes the server sends to the web UI (REST responses and live events).

import type { PictureStyle } from "./pictures.ts";
import type { ComputerCapabilities } from "./protocol.ts";

export type Permission = "ask" | "allow";
export type Effort = "low" | "medium" | "high" | "xhigh" | "max";
export type RunState = "idle" | "running" | "waiting_approval";

export interface UserDTO {
  id: string;
  username: string;
  isAdmin: boolean;
}

export interface ComputerDTO {
  id: string;
  name: string;
  online: boolean;
  lastSeen: number | null;
  hostname: string | null;
  platform: string | null;
  arch: string | null;
  release: string | null;
  username: string | null;
  homedir: string | null;
  agentVersion: string | null;
  capabilities: ComputerCapabilities;
  createdAt: number;
  botIds: string[];
}

/** The last thing said in a conversation, for the sidebar. */
export interface PreviewDTO {
  text: string;
  at: number;
  /** For a bot: you wrote it. For a group chat: who wrote it. */
  author: string | null;
}

export interface BotDTO {
  id: string;
  name: string;
  color: string;
  /** The picture: a drawn style with a shape (see shared/pictures.ts), or an uploaded image. */
  pictureStyle: PictureStyle;
  shape: string;
  /** The uploaded picture's address (with a version), when pictureStyle is "image". */
  pictureUrl: string | null;
  /** The last message in its chat with you, or null. */
  preview: PreviewDTO | null;
  /** When its newest replies in your chat came (up to 9, newest first): newer than when you last looked is unread. */
  recentReplies: number[];
  instructions: string;
  model: string;
  effort: Effort;
  computerId: string | null;
  workspace: string;
  permissions: { shell: Permission; write: Permission; browser: Permission; desktop: Permission };
  /** Sites where browser actions are always allowed. */
  allowedSites: string[];
  state: RunState;
  /** The thread the bot works on now ("main", "chat:<id>", "call:<bot>"), or null. */
  activeThread: string | null;
  /** Why its last run in your chat failed, while that is the newest thing there; else null. */
  failure: string | null;
  /** When its next routine runs, or null. */
  nextRoutineAt: number | null;
  /** The template the bot was made from (the id is null when that template is gone). */
  template: { id: string | null; name: string } | null;
  createdAt: number;
}

/** A routine as a template carries it: no webhook URL, no state. */
export interface TemplateRoutine {
  name: string;
  kind: "schedule" | "webhook";
  cron?: string | null;
  timezone?: string | null;
  prompt: string;
}

/** What a template holds: a bot blueprint, never its conversation, computer or secrets. */
export interface TemplateContent {
  name: string;
  description: string;
  instructions: string;
  /** A suggested model ("provider/model"); the server default is used when it is not available. */
  model: string | null;
  effort: Effort;
  /** A folder name; the bot works in ~/OpenBot/<workspace>. */
  workspace: string;
  color: string | null;
  memories: string[];
  routines: TemplateRoutine[];
}

/** The portable file: works on any OpenBot server. */
export interface TemplateFile extends TemplateContent {
  format: "openbot-template";
  version: 1;
}

export interface TemplateDTO extends TemplateContent {
  id: string;
  /** Yours to edit, share and delete; otherwise it is in the gallery. */
  mine: boolean;
  /** The username of the account that made it. */
  author: string;
  inGallery: boolean;
  createdAt: number;
  updatedAt: number;
}

export type VaultKind = "login" | "secret" | "note";

/** A vault item without its value: values are write-only. */
export interface VaultItemDTO {
  id: string;
  name: string;
  kind: VaultKind;
  url: string | null;
  username: string | null;
  policy: "ask" | "allow";
  /** The bots that may use it. */
  botIds: string[];
  /** What a bot writes to use it, for example {{vault:github-token}} or {{vault:bank.password}}. */
  placeholder: string;
  lastUsedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

/** A bot asks you to put a missing secret into the vault; you answer in a masked card. */
export interface VaultRequestDTO {
  id: string;
  botId: string;
  threadId: string;
  toolUseId: string;
  name: string;
  kind: VaultKind;
  url: string | null;
  username: string | null;
  reason: string;
  createdAt: number;
  expiresAt: number;
}

export interface VaultUseDTO {
  id: number;
  botId: string | null;
  botName: string;
  threadId: string | null;
  tool: string;
  outcome: "allowed" | "approved" | "denied";
  createdAt: number;
}

export type ChannelKind = "telegram" | "slack" | "email" | "fake";

/** A bot's connection to an outside service; credentials are write-only and never returned. */
export interface ChannelDTO {
  id: string;
  botId: string;
  kind: ChannelKind;
  name: string;
  enabled: boolean;
  /** "starting", "connected", "error" or "stopped". */
  status: string;
  statusDetail: string | null;
  settings: Record<string, unknown>;
  /** Who may talk to the bot here; isOwner marks the bot's owner. */
  senders: { externalId: string; label: string; isOwner: boolean }[];
  createdAt: number;
  updatedAt: number;
}

/** A signed-in device (a session). */
export interface SessionDTO {
  id: string;
  label: string;
  thisDevice: boolean;
  createdAt: number;
  lastSeenAt: number | null;
}

/** A device that gets push notifications. */
export interface PushDeviceDTO {
  id: string;
  label: string;
  prefs: { approvals: boolean; vaultRequests: boolean; invitations: boolean; replies: boolean };
  /** The device you are using now. */
  thisDevice: boolean;
  createdAt: number;
  lastUsedAt: number | null;
}

export interface TemplateShareDTO {
  id: string;
  /** The link to the read-only preview. */
  url: string;
  createdAt: number;
}

/** Content blocks are stored in the Anthropic Messages format. */
/**
 * A page of a message list (GET .../messages): the newest, `before=<id>`, or
 * `after=<id>` (oldest first). `hasMore`: more exist in that direction.
 * `oldestId`: the oldest message still kept (null when none), so apps drop
 * saved messages from before it (the chat was cleared).
 */
export interface MessagePage<T> {
  messages: T[];
  hasMore: boolean;
  oldestId: number | null;
}

export interface MessageDTO {
  id: number;
  threadId: string;
  /** "notice" messages are status lines (errors, "Stopped.") that the model never sees. */
  role: "user" | "assistant" | "notice";
  content: any[];
  meta: Record<string, unknown> | null;
  createdAt: number;
}

export interface InboxDTO {
  id: number;
  threadId: string;
  text: string;
  /** How many pictures came with it. */
  pictures: number;
  meta: Record<string, unknown> | null;
  createdAt: number;
}

/** "others": someone other than the bot's owner asked it to act (shared group chats). */
export type PermissionGroup = "shell" | "write" | "browser" | "desktop" | "vault" | "others";
export type Decision = "allow" | "run" | "site" | "always" | "deny";

export interface ApprovalDTO {
  id: string;
  botId: string;
  threadId: string;
  group: PermissionGroup;
  /** Set when the computer asked, for example a coding agent's permission request. */
  title: string | null;
  /** The site of a browser action. */
  site: string | null;
  toolUseId: string;
  tool: string;
  input: Record<string, unknown>;
  createdAt: number;
  expiresAt: number;
}

export interface ChatDTO {
  id: string;
  title: string;
  /** The server this chat lives on, when it is another one (its host); null for chats here. */
  home: string | null;
  leadBotId: string | null;
  memberIds: string[];
  /** The account that made the chat (an address for chats on other servers); it invites people and can remove anyone. */
  ownerId: string;
  myRole: "owner" | "member";
  /** People elsewhere have their address as userId and username, and their server's host in `server`. */
  people: { userId: string; username: string; role: "owner" | "member"; server: string | null }[];
  /** Every bot in the chat, also other people's (whose details stay private). */
  bots: ChatBotDTO[];
  /** The last message, or null. */
  preview: PreviewDTO | null;
  /** Pending invitations; only the owner sees them. People on other servers are shown by address. */
  invitations: { id: string; userId: string; username: string; createdAt: number; server: string | null }[];
  createdAt: number;
  updatedAt: number;
}

export interface ChatBotDTO {
  /** A bot id here, or "<server address>#<bot id>" for a bot on another server. */
  id: string;
  name: string;
  color: string;
  pictureStyle: PictureStyle;
  shape: string;
  pictureUrl: string | null;
  ownerId: string;
  ownerName: string;
  mine: boolean;
  /** People other than its owner (and their bots) may make it act without asking the owner. */
  othersMayDirect: boolean;
  /** What the bot is doing in this chat. */
  state: RunState;
  /** Set while it waits for its owner's approval: the owner's username (an address elsewhere). */
  waitingFor: string | null;
  /** The bot's server (host), when it is on another server. */
  server: string | null;
}

/** An invitation to someone else's group chat. */
export interface InvitationDTO {
  id: string;
  /** Empty for a chat on another server, until you join. */
  chatId: string;
  chatTitle: string;
  invitedBy: string;
  createdAt: number;
  /** The chat's server (host), when it is another one. */
  server: string | null;
}

/** An account as the server console shows it to an admin (never their chats). */
export interface AdminUserDTO {
  id: string;
  username: string;
  isAdmin: boolean;
  disabled: boolean;
  createdAt: number;
  /** When any of their devices last used the app. */
  lastActiveAt: number | null;
  bots: Pick<BotDTO, "id" | "name" | "color" | "pictureStyle" | "shape" | "pictureUrl" | "state">[];
  computers: number;
  tokensThisMonth: number;
}

/** A one-time sign-up link; its address is shown once, when it is made. */
export interface InviteDTO {
  id: string;
  createdBy: string;
  createdAt: number;
  expiresAt: number;
  url?: string;
}

/** A setting of the server console: its value, and whether an environment variable fixes it. */
export interface ServerSetting<T> {
  value: T;
  /** The environment variable that sets it, when one does; then it cannot be changed in the app. */
  env: string | null;
}

/** The server console's overview. */
export interface ServerOverviewDTO {
  name: string;
  url: string;
  version: string;
  startedAt: number;
  https: boolean;
  counts: {
    people: number;
    invites: number;
    bots: number;
    botsWorking: number;
    computers: number;
    computersOnline: number;
    messagesToday: number;
  };
  /** Up to three bots at work now (their pictures). */
  working: AdminUserDTO["bots"];
  providers: { id: string; label: string; status: "ok" | "error" | "unknown"; error: string | null; at: number | null }[];
  /** Things that need the admin, with the console section that fixes them. */
  attention: { kind: string; text: string; section: string }[];
  settings: { signup: ServerSetting<"invite" | "open">; federation: ServerSetting<"off" | "allowlist" | "open"> };
  /** Tokens this month, all people, per model (the overview's chart). */
  usage: { model: string; tokens: number }[];
}

/** A computer as the console shows it: whose, which system, its agent, the bots on it. */
export interface AdminComputerDTO {
  id: string;
  name: string;
  owner: string;
  platform: string | null;
  release: string | null;
  online: boolean;
  lastSeen: number | null;
  agentVersion: string | null;
  /** Its agent is older than this server. */
  old: boolean;
  bots: AdminUserDTO["bots"];
}

/** A model provider: from the server's environment, or added in the console (key sealed). */
export interface AdminProviderDTO {
  id: string;
  label: string;
  type: "anthropic" | "openai-responses" | "openai-chat";
  baseUrl: string | null;
  source: "env" | "console";
  /** For providers from the environment: the variable that sets them. */
  env: string | null;
  hasKey: boolean;
  status: "ok" | "error" | "unknown";
  error: string | null;
  models: string[];
}

export interface AdminModelsDTO {
  providers: AdminProviderDTO[];
  models: { id: string; label: string; hidden: boolean }[];
  defaultModel: ServerSetting<string>;
}

export interface AdminPushDTO {
  webDevices: number;
  ios: { ready: boolean; env: string | null };
  android: { ready: boolean; env: string | null };
}

export interface AdminDataDTO {
  folder: string;
  databaseBytes: number;
  /** Where the vault key lives: the key file (rotatable here), an environment variable, or memory (tests). */
  vaultKey: "file" | "env" | "memory";
  sessions: number;
  problems: { id: number; at: number; source: string; text: string }[];
}

/** Another OpenBot server, as the admin sees it. */
export interface FederatedServerDTO {
  url: string;
  name: string;
  publicKey: string;
  /** "pending": it asked to connect and waits for the admin (allowlist mode). */
  status: "allowed" | "blocked" | "pending";
  firstSeenAt: number;
  lastSeenAt: number | null;
  /** Connected now: as a guest of ours, or we to it. */
  connected: boolean;
  /** Why our last connection to it failed. */
  error: string | null;
}

export interface ServersDTO {
  /** This server's own public document (`/.well-known/openbot`). */
  self: { name: string; url: string; publicKey: string; protocol: number; federation: "off" | "allowlist" | "open" };
  servers: FederatedServerDTO[];
}

/** An invitation to a person on another server: the link they open on their own server. */
export interface RemoteInvitationDTO {
  id: string;
  chatId: string;
  address: string;
  /** Shown once: the token is not kept. */
  joinUrl: string;
  createdAt: number;
}

export interface ChatMessageDTO {
  id: number;
  chatId: string;
  /** kind "user" is a person (userId says who). */
  /** For authors on another server, ids are their address (people) or "<server>#<bot id>" (bots). */
  author: { kind: "user" | "bot" | "notice"; botId: string | null; userId: string | null; name: string; server: string | null };
  text: string;
  /** Ids of the bots the message addresses. */
  mentions: string[];
  createdAt: number;
}

export interface ThreadDTO {
  id: string;
  kind: "main" | "chat" | "call" | "channel";
  title: string;
  messageCount: number;
  lastMessageAt: number | null;
  queued: number;
  active: boolean;
}

export interface MemoryDTO {
  id: string;
  text: string;
  createdAt: number;
}

export interface RoutineDTO {
  id: string;
  botId: string;
  name: string;
  kind: "schedule" | "webhook";
  cron: string | null;
  timezone: string | null;
  prompt: string;
  enabled: boolean;
  webhookUrl: string | null;
  lastRunAt: number | null;
  nextRunAt: number | null;
}

export interface ModelOption {
  id: string; // "<provider>/<model>"
  label: string;
}

export interface ConfigDTO {
  models: ModelOption[];
  defaultModel: string;
  providers: string[];
  publicUrl: string;
  version: string;
  /** The server serves /install.sh and agent binaries. */
  installer: boolean;
  /** This server's Web Push (VAPID) public key, for PushManager.subscribe. */
  pushPublicKey: string;
  /** Whether the admin set up push to the iOS app (APNs) and the Android app (FCM). */
  nativePush: { ios: boolean; android: boolean };
}

export type ServerEvent =
  | { type: "computer.status"; computerId: string; online: boolean; lastSeen: number | null }
  | { type: "computers.changed" }
  | { type: "bots.changed" }
  | { type: "bot.state"; botId: string; state: RunState; threadId: string | null }
  | { type: "message"; botId: string; message: MessageDTO }
  | { type: "messages.cleared"; botId: string; threadId: string }
  | { type: "inbox"; botId: string; inbox: InboxDTO[] }
  | { type: "delta"; botId: string; threadId: string; kind: "text" | "thinking"; text: string }
  | { type: "delta.reset"; botId: string; threadId: string }
  | { type: "tool.output"; botId: string; threadId: string; toolUseId: string; chunk: string }
  | { type: "approval"; approval: ApprovalDTO }
  | { type: "approval.resolved"; botId: string; approvalId: string; status: string }
  | { type: "vault.request"; request: VaultRequestDTO }
  | { type: "vault.request.resolved"; botId: string; requestId: string; status: string }
  | { type: "memories.changed"; botId: string }
  | { type: "routines.changed"; botId: string }
  | { type: "chats.changed" }
  | { type: "invitations.changed" }
  | { type: "channels.changed"; botId: string }
  | { type: "chat.bot"; chatId: string; botId: string; state: RunState; waitingFor: string | null }
  | { type: "chat.message"; chatId: string; message: ChatMessageDTO }
  | { type: "error"; botId: string; message: string }
  /** What a push notification would say; the desktop app shows it natively (browsers ignore it). */
  | { type: "notification"; kind: string; title: string; body: string; url: string; tag: string };
