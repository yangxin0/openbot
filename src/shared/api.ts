// Shapes the server sends to the web UI (REST responses and live events).

import type { BrowserChange, BrowserNote } from "./browser-steps.ts";
import type { DesktopNote } from "./desktop.ts";
import type { PictureStyle } from "./pictures.ts";
import type { AgentStep, BotFile, BrowserTab, ComputerCapabilities, Part } from "./protocol.ts";
import type { ProxyKind } from "./proxy.ts";

export type Permission = "ask" | "allow";
export type Effort = "low" | "medium" | "high" | "xhigh" | "max";
export type RunState = "idle" | "running" | "waiting_approval";

export interface UserDTO {
  id: string;
  username: string;
  isAdmin: boolean;
  /** The bot shown as the desktop app's menu bar icon; null for the drop. */
  trayBot: string | null;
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
  /** What its bots get: without the parts that are off. */
  capabilities: ComputerCapabilities;
  /** The parts its owner turned off. */
  off: Part[];
  createdAt: number;
  botIds: string[];
}

/** The last thing said in a conversation, for the sidebar. */
export interface PreviewDTO {
  text: string;
  at: number;
  /** You wrote it (else the bot did). */
  author: string | null;
}

/** A section you made in your list of bots. Your sections come in your order. */
export interface SectionDTO {
  id: string;
  name: string;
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
  /** Up to when you have read its chat with you (server time; null: never). Newer replies are unread. */
  readAt: number | null;
  /** You pinned it: it stands under "Pinned" in your list, on every device. */
  pinned: boolean;
  /** You marked it as unread: it shows a dot until you open its chat. */
  markedUnread: boolean;
  /** The section of your list it is in; null: none. */
  sectionId: string | null;
  /** You hid it from your list: it stands under "Hidden bots", folded at the list's end. */
  hidden: boolean;
  instructions: string;
  model: string;
  effort: Effort;
  computerId: string | null;
  workspace: string;
  permissions: { shell: Permission; write: Permission; browser: Permission; desktop: Permission };
  /** Sites where browser actions are always allowed. */
  allowedSites: string[];
  state: RunState;
  /** The thread the bot works on now ("main", "call:<bot>", a channel thread), or null. */
  activeThread: string | null;
  /** The id of its run while it works: Stop names the run it means. */
  run: string | null;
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
  prefs: { approvals: boolean; vaultRequests: boolean; replies: boolean };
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
  /**
   * "notice" messages are status lines (errors, "Stopped.") that the model never sees; "compaction" is where
   * pi summarized the earlier chat to keep it within the model's memory.
   */
  role: "user" | "assistant" | "toolResult" | "notice" | "compaction";
  /** pi's message parts: text, images (as links), thinking and tool calls; files as links (`document`). */
  content: any[];
  /** A tool result: which call it answers, the tool's name, whether it failed, and the input that ran. */
  toolCallId?: string;
  toolName?: string;
  isError?: boolean;
  input?: Record<string, unknown>;
  /** A desktop call's result: the app and the controls it was about (for the chat's words). */
  desktop?: DesktopNote;
  /** A browser script's result: its actions, where, and the page after (for the chat's words). */
  browser?: BrowserNote;
  /** A send_files result: the files the bot sent its user, each with where to fetch it. */
  files?: (BotFile & { url: string })[];
  meta: Record<string, unknown> | null;
  createdAt: number;
}

export interface InboxDTO {
  id: number;
  threadId: string;
  text: string;
  /** How many pictures came with it. */
  pictures: number;
  /** How many text files came with it. */
  files: number;
  meta: Record<string, unknown> | null;
  createdAt: number;
}

/**
 * "others": someone other than the bot's owner asked it to act (a channel sender).
 * "handoff": nothing to allow; the bot hands a step only a person may do to its owner, who
 * answers with "allow" (done) or "deny" (cannot do it).
 */
export type PermissionGroup = "shell" | "write" | "browser" | "desktop" | "vault" | "others" | "handoff";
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

/**
 * A task a bot gave a coding agent on its computer. What the agent asks of its owner is an
 * approval with the same toolUseId.
 */
export interface AgentRunDTO {
  id: string;
  botId: string;
  computerId: string;
  /** The agent's id ("codex"), and its name. */
  agent: string;
  agentName: string;
  threadId: string;
  toolUseId: string;
  /** A few words on the task, and the task itself. */
  title: string;
  task: string;
  folder: string;
  status: "working" | "done" | "failed" | "stopped";
  steps: AgentStep[];
  /** Its final message, or why it failed. */
  reply: string;
  startedAt: number;
  endedAt: number | null;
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
  settings: { signup: ServerSetting<"invite" | "open"> };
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
/** The proxy a provider is reached through. Its password is never sent back. */
export interface ProviderProxyDTO {
  kind: ProxyKind;
  host: string;
  port: number;
  username: string;
  hasPassword: boolean;
}

export interface AdminProviderDTO {
  id: string;
  label: string;
  type: "anthropic" | "openai-responses" | "openai-chat";
  baseUrl: string | null;
  source: "env" | "console";
  /** For providers from the environment: the variable that put them on the server. */
  env: string | null;
  hasKey: boolean;
  /** How its last real call went; "unknown" when nothing was tried yet. */
  status: "ok" | "error" | "unknown";
  error: string | null;
  models: string[];
  /** Whether the provider itself listed these models (else an admin wrote the list). */
  listed: boolean;
  /** Null: none (the default), it is reached directly. */
  proxy: ProviderProxyDTO | null;
}

/** A provider tried for real: one of its models was asked to answer. */
export interface ProviderTestDTO {
  ok: boolean;
  /** The model that answered (its label), or null when none could be asked. */
  model: string | null;
  /** Whether it went through the provider's proxy. */
  proxied: boolean;
  ms: number;
  error: string | null;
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

export interface ThreadDTO {
  id: string;
  kind: "main" | "call" | "channel";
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
  /** Who makes it: its provider's name, as the server's console calls it (the chat's top row says this). */
  provider: string;
  /** The model's own name, as its provider calls it (the picker's menu says this). */
  name: string;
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

/**
 * What the server tells a person's apps. Everything that can be seen gets the next number of
 * that person's list of changes (shared/changes.ts says which ones do not: a bot's words while
 * they stream and the like, where losing some does no harm).
 */
export type ServerEvent =
  /** A computer as it is now: new, changed, connected or gone away. */
  | { type: "computer"; computer: ComputerDTO }
  | { type: "computer.removed"; computerId: string }
  /** The tabs of a bot's browser changed (null: it is not open). */
  | { type: "browser.tabs"; botId: string; tabs: BrowserTab[] | null }
  /** A coding agent's task began, went on or ended. */
  | { type: "agent.run"; run: AgentRunDTO }
  /** A bot as it is now: new or changed. */
  | { type: "bot"; bot: BotDTO }
  | { type: "bot.removed"; botId: string }
  /** The sections of your list of bots changed: all of them, as they are now. */
  | { type: "sections"; sections: SectionDTO[] }
  /** `run`: the id of the bot's run while it works (Stop names it). */
  | { type: "bot.state"; botId: string; state: RunState; threadId: string | null; run: string | null }
  | { type: "message"; botId: string; message: MessageDTO }
  | { type: "messages.cleared"; botId: string; threadId: string }
  | { type: "inbox"; botId: string; inbox: InboxDTO[] }
  | { type: "delta"; botId: string; threadId: string; kind: "text" | "thinking"; text: string }
  | { type: "delta.reset"; botId: string; threadId: string }
  | { type: "tool.output"; botId: string; threadId: string; toolUseId: string; chunk: string }
  /** What a browser script has done so far, while it runs. */
  | { type: "tool.progress"; botId: string; threadId: string; toolUseId: string; change: BrowserChange }
  | { type: "approval"; approval: ApprovalDTO }
  | { type: "approval.resolved"; botId: string; approvalId: string; status: string }
  | { type: "vault.request"; request: VaultRequestDTO }
  | { type: "vault.request.resolved"; botId: string; requestId: string; status: string }
  | { type: "memories.changed"; botId: string }
  | { type: "routines.changed"; botId: string }
  | { type: "channels.changed"; botId: string }
  /** You read a bot's chat (on any device). */
  | { type: "bot.read"; botId: string; readAt: number }
  /** Your account changed on another device (the menu bar icon). */
  | { type: "user.changed"; user: UserDTO }
  | { type: "error"; botId: string; message: string }
  /** What a push notification would say; the desktop app shows it natively (browsers ignore it). */
  | { type: "notification"; kind: string; title: string; body: string; url: string; tag: string };

// ---------- the live connection (`/api/ws`) ----------

/** How far an app is: the list of changes it follows, and the number of the last one it has. */
export interface Have {
  /** Which list: a server starts a new one each time it starts. */
  list: string;
  seq: number;
}

/** What a bot is saying right now, so far. */
export interface WordsSoFar {
  botId: string;
  threadId: string;
  text: string;
  thinking: string;
}

/**
 * Everything an app keeps live, whole, and the number it stands for. An app gets it when it
 * has nothing, or cannot go on from its number (too far behind, or the server started again).
 */
export interface FreshCopy {
  type: "fresh";
  list: string;
  seq: number;
  user: UserDTO;
  computers: ComputerDTO[];
  bots: BotDTO[];
  /** The sections of your list of bots, in your order. */
  sections: SectionDTO[];
  approvals: ApprovalDTO[];
  vaultRequests: VaultRequestDTO[];
  /** What waits for each bot (only bots with something waiting). */
  inbox: Record<string, InboxDTO[]>;
  /**
   * The newest message of each chat ("<bot>|<thread>"): an app sees which of the chats it
   * holds are behind, and asks for those only.
   */
  newest: Record<string, number>;
}

/**
 * "Now live": the app has everything up to `seq`; from here each change has the next number.
 * With it comes what is going on right now, which has no number.
 */
export interface NowLive {
  type: "live";
  seq: number;
  /** The bots that work right now; every other bot is idle. */
  working: { botId: string; state: RunState; threadId: string; run: string }[];
  words: WordsSoFar[];
  /** After this long without a word from the server, the connection is dead: connect again. */
  silentMs: number;
}

/** What the server sends on the live connection. A change carries its number. */
export type LiveFrame = (ServerEvent & { seq?: number }) | FreshCopy | NowLive | { type: "alive" };

/** What an app sends: where it is (first), a sign of life, and whether its person is at the computer. */
export type AppFrame = { type: "hello"; have: Have | null } | { type: "alive" } | { type: "presence"; active: boolean };
