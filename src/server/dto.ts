import type {
  ApprovalDTO,
  BotDTO,
  ComputerDTO,
  InboxDTO,
  MemoryDTO,
  MessageDTO,
  PreviewDTO,
  RunState,
  SectionDTO,
  TemplateContent,
  TemplateDTO,
  UserDTO,
  VaultRequestDTO,
} from "../shared/api.ts";
import { inputParts, linkFiles, markFiles, messageFileUrl } from "../shared/message-files.ts";
import { linkPictures, messagePictureUrl } from "../shared/message-pictures.ts";
import { type PictureStyle, shapeFor } from "../shared/pictures.ts";
import { previewText } from "../shared/preview.ts";
import type { BotFile, ComputerCapabilities } from "../shared/protocol.ts";
import { botFileUrl } from "../shared/sent-files.ts";
import {
  type ApprovalRow,
  type BotRow,
  type ComputerRow,
  capabilitiesOfRow,
  type InboxRow,
  type MemoryRow,
  type MessageRow,
  partsOff,
  type SectionRow,
  type TemplateRow,
  type UserRow,
  type VaultRequestRow,
} from "./db.ts";

const parse = (json: string | null) => (json ? JSON.parse(json) : null);

export const userDTO = (u: UserRow): UserDTO => ({
  id: u.id,
  username: u.username,
  isAdmin: u.is_admin === 1,
  trayBot: u.tray_bot_id,
});

/** The newest message with words in it (rows newest first). */
export function botPreview(rows: MessageRow[]): PreviewDTO | null {
  for (const r of rows) {
    const stored = parse(r.content_json) as any;
    if (r.role !== "user" && r.role !== "assistant" && r.role !== "notice") continue;
    // pi's message (its parts, files marked), or a notice's own parts.
    const meta = parse(r.meta_json) as Record<string, unknown> | null;
    const text = previewText(Array.isArray(stored) ? stored : markFiles(inputParts(stored?.message?.content ?? [], meta), meta));
    if (text) return { text, at: r.created_at, author: r.role === "user" ? "you" : null };
  }
  return null;
}

/** The failure a notice records ("Error: ..."), or null for any other message. */
export function failureOf(m: MessageRow | null): string | null {
  if (m?.role !== "notice") return null;
  const text = (parse(m.content_json) as { type: string; text?: string }[]).find((b) => b.type === "text")?.text ?? "";
  return text.startsWith("Error: ") ? text.slice(7) : null;
}

/**
 * A bot's picture as the apps draw it: an uploaded image (when one is stored)
 * or a drawn style with its shape resolved (a stored shape that does not fit
 * falls back to one picked from the id). `pictureAt`: when the upload changed.
 */
export function pictureOf(b: Pick<BotRow, "id" | "picture_style" | "shape">, pictureAt: number | null) {
  const style: PictureStyle =
    b.picture_style === "image" ? (pictureAt ? "image" : "soft") : b.picture_style === "antenna" ? "antenna" : "soft";
  return {
    pictureStyle: style,
    shape: shapeFor(style === "antenna" ? "antenna" : "soft", b.shape, b.id),
    pictureUrl: style === "image" ? `/api/bots/${b.id}/picture?v=${pictureAt}` : null,
  };
}

export const botDTO = (
  b: BotRow,
  state: RunState,
  activeThread: string | null = null,
  allowedSites: string[] = [],
  preview: PreviewDTO | null = null,
  pictureAt: number | null = null,
  status: { failure: string | null; nextRoutineAt: number | null; recentReplies?: number[]; run?: string | null } = {
    failure: null,
    nextRoutineAt: null,
  },
): BotDTO => ({
  id: b.id,
  name: b.name,
  color: b.color,
  ...pictureOf(b, pictureAt),
  preview,
  recentReplies: status.recentReplies ?? [],
  readAt: b.read_at,
  pinned: b.pinned_at !== null,
  markedUnread: b.unread_mark === 1,
  sectionId: b.section_id,
  hidden: b.hidden === 1,
  instructions: b.instructions,
  model: b.model,
  effort: b.effort,
  computerId: b.computer_id,
  workspace: b.workspace,
  permissions: { shell: b.perm_shell, write: b.perm_write, browser: b.perm_browser, desktop: b.perm_desktop },
  allowedSites,
  state,
  activeThread,
  run: status.run ?? null,
  failure: status.failure,
  nextRoutineAt: status.nextRoutineAt,
  template: b.template_name ? { id: b.template_id, name: b.template_name } : null,
  createdAt: b.created_at,
});

export const sectionDTO = (s: SectionRow): SectionDTO => ({ id: s.id, name: s.name });

export const vaultRequestDTO = (r: VaultRequestRow): VaultRequestDTO => ({
  id: r.id,
  botId: r.bot_id,
  threadId: r.thread_id,
  toolUseId: r.tool_use_id,
  name: r.name,
  kind: r.kind,
  url: r.url,
  username: r.username,
  reason: r.reason,
  createdAt: r.created_at,
  expiresAt: r.expires_at,
});

export const templateContentOf = (t: TemplateRow): TemplateContent => JSON.parse(t.content_json) as TemplateContent;

export const templateDTO = (t: TemplateRow, viewerId: string, author: string): TemplateDTO => ({
  id: t.id,
  ...templateContentOf(t),
  mine: t.user_id === viewerId,
  author,
  inGallery: t.in_gallery === 1,
  createdAt: t.created_at,
  updatedAt: t.updated_at,
});

/** What apps get of a computer's capabilities: Cua Driver's tool definitions (some 50 KB) are for bots alone. */
const forApps = (caps: ComputerCapabilities): ComputerCapabilities => {
  if (!caps.desktop?.tools) return caps;
  const { tools: _tools, ...desktop } = caps.desktop;
  return { ...caps, desktop };
};

export const computerDTO = (c: ComputerRow, online: boolean, lastSeen: number | null, botIds: string[]): ComputerDTO => ({
  id: c.id,
  name: c.name,
  online,
  lastSeen,
  hostname: c.hostname,
  platform: c.platform,
  arch: c.arch,
  release: c.release,
  username: c.username,
  homedir: c.homedir,
  agentVersion: c.agent_version,
  capabilities: forApps(capabilitiesOfRow(c)),
  off: partsOff(c),
  createdAt: c.created_at,
  botIds,
});

/** A message as the apps get it: its pictures stay on the server, and it says where they are. */
export const messageDTO = (m: MessageRow): MessageDTO => {
  // A stored row is one of pi's session entries as it was made (a notice: its own parts).
  const stored = JSON.parse(m.content_json);
  // Only the rows apps are shown come here (SHOWN_ROLES): pi's other entries stay on the server.
  const role = m.role as MessageDTO["role"];
  const meta = parse(m.meta_json) as Record<string, unknown> | null;
  const message = Array.isArray(stored) ? null : stored.type === "message" ? stored.message : null;
  const raw = Array.isArray(stored) ? stored : role === "compaction" ? [] : (message?.content ?? []);
  const parts = markFiles(inputParts(typeof raw === "string" ? [{ type: "text", text: raw }] : raw, meta), meta);
  return {
    id: m.id,
    threadId: m.thread_id,
    role,
    // Pictures and files stay on the server: the message says where each one is.
    content: linkFiles(
      linkPictures(parts, (n) => messagePictureUrl(m.bot_id, m.id, n)),
      (n) => messageFileUrl(m.bot_id, m.id, n),
    ) as any[],
    ...(role === "toolResult"
      ? {
          toolCallId: message.toolCallId,
          toolName: message.toolName,
          isError: message.isError === true,
          input: message.details?.input,
          ...(message.details?.desktop ? { desktop: message.details.desktop } : {}),
          ...(message.details?.browser ? { browser: message.details.browser } : {}),
          ...(Array.isArray(message.details?.files)
            ? { files: message.details.files.map((f: BotFile) => ({ ...f, url: botFileUrl(m.bot_id, f.id) })) }
            : {}),
        }
      : {}),
    meta,
    createdAt: m.created_at,
  };
};

export const inboxDTO = (i: InboxRow): InboxDTO => {
  // Pictures and files stay on the server; the app only shows how many there are.
  const { images, files, ...meta } = (parse(i.meta_json) ?? {}) as Record<string, unknown>;
  return {
    id: i.id,
    threadId: i.thread_id,
    text: i.text,
    pictures: Array.isArray(images) ? images.length : 0,
    files: Array.isArray(files) ? files.length : 0,
    meta,
    createdAt: i.created_at,
  };
};

export const approvalDTO = (a: ApprovalRow): ApprovalDTO => ({
  id: a.id,
  botId: a.bot_id,
  threadId: a.thread_id,
  group: a.perm_group,
  title: a.title,
  site: a.site,
  toolUseId: a.tool_use_id,
  tool: a.tool,
  input: JSON.parse(a.input_json),
  createdAt: a.created_at,
  expiresAt: a.expires_at,
});

export const memoryDTO = (m: MemoryRow): MemoryDTO => ({ id: m.id, text: m.text, createdAt: m.created_at });
