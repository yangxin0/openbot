// Templates: bot blueprints that can be saved, exported as a file, imported
// and turned into new bots. A template never holds a conversation, a computer
// binding, webhook URLs, approvals or vault items.

import { z } from "zod";
import type { TemplateContent, TemplateFile } from "../shared/api.ts";
import type { BotRow, Store } from "./db.ts";
import { validCron, validTimezone } from "./routines.ts";

export const TEMPLATE_FORMAT = "openbot-template";
export const TEMPLATE_VERSION = 1;
export const MAX_TEMPLATES_PER_USER = 100;

export class TemplateError extends Error {}

/** A working-folder name, never a path. */
const folder = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9][A-Za-z0-9 ._-]*$/, "The working folder must be a plain folder name (letters, digits, spaces, . _ -).")
  .refine((s) => !s.includes(".."), "The working folder must be a plain folder name.");

const routine = z
  .object({
    name: z.string().trim().min(1).max(100),
    kind: z.enum(["schedule", "webhook"]),
    cron: z.string().max(100).nullable().optional(),
    timezone: z.string().max(64).nullable().optional(),
    prompt: z.string().trim().min(1).max(10_000),
  })
  .transform((r) =>
    r.kind === "schedule"
      ? { name: r.name, kind: r.kind, cron: r.cron ?? "", timezone: r.timezone ?? "UTC", prompt: r.prompt }
      : { name: r.name, kind: r.kind, cron: null, timezone: null, prompt: r.prompt },
  );

export const templateContent = z.object({
  name: z.string().trim().min(1).max(64),
  description: z.string().trim().max(500).default(""),
  instructions: z.string().max(20_000).default(""),
  model: z.string().min(1).max(200).nullable().default(null),
  effort: z.enum(["low", "medium", "high", "xhigh", "max"]).default("high"),
  workspace: folder.optional(),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .nullable()
    .default(null),
  memories: z.array(z.string().trim().min(1).max(2000)).max(100).default([]),
  routines: z.array(routine).max(50).default([]),
});

/** Content as it arrives from people and files; checked and completed. */
export function checkContent(input: z.input<typeof templateContent>): TemplateContent {
  const parsed = templateContent.safeParse(input);
  if (!parsed.success) throw new TemplateError(z.prettifyError(parsed.error));
  const c = parsed.data;
  // Schedules must be valid here, so a bot made from the template never fails halfway.
  for (const r of c.routines) {
    if (r.kind === "schedule") {
      r.timezone = validTimezone(r.timezone ?? "UTC");
      r.cron = validCron(r.cron ?? "", r.timezone);
    }
  }
  return { ...c, workspace: c.workspace ?? folderName(c.name) };
}

/** A template file (JSON already parsed). */
export function parseFile(raw: unknown): TemplateContent {
  if (typeof raw !== "object" || raw === null || (raw as { format?: unknown }).format !== TEMPLATE_FORMAT) {
    throw new TemplateError(`This is not an OpenBot template file (format must be "${TEMPLATE_FORMAT}").`);
  }
  const version = (raw as { version?: unknown }).version;
  if (typeof version === "number" && version > TEMPLATE_VERSION) {
    throw new TemplateError(`This template file needs a newer OpenBot (file version ${version}, this server reads ${TEMPLATE_VERSION}).`);
  }
  if (version !== TEMPLATE_VERSION) throw new TemplateError(`Unknown template file version: ${JSON.stringify(version)}.`);
  const { format: _f, version: _v, ...content } = raw as Record<string, unknown>;
  return checkContent(content as z.input<typeof templateContent>);
}

export function toFile(c: TemplateContent): TemplateFile {
  return { format: TEMPLATE_FORMAT, version: TEMPLATE_VERSION, ...c };
}

/** A template from one of your bots, with the memories and routines you picked. */
export function fromBot(
  store: Store,
  bot: BotRow,
  pick: { memoryIds?: string[]; routineIds?: string[]; name?: string; description?: string },
): TemplateContent {
  const memories = store.memories(bot.id);
  const routines = store.routinesOf(bot.id);
  const unknownMemory = (pick.memoryIds ?? []).find((id) => !memories.some((m) => m.id === id));
  if (unknownMemory) throw new TemplateError(`The bot has no memory ${unknownMemory}.`);
  const unknownRoutine = (pick.routineIds ?? []).find((id) => !routines.some((r) => r.id === id));
  if (unknownRoutine) throw new TemplateError(`The bot has no routine ${unknownRoutine}.`);
  const own = /^~\/OpenBot\/([^/]+)$/.exec(bot.workspace)?.[1];
  return checkContent({
    name: pick.name ?? bot.name,
    description: pick.description ?? "",
    instructions: bot.instructions,
    model: bot.model,
    effort: bot.effort,
    workspace: own && folder.safeParse(own).success ? own : folderName(bot.name),
    color: bot.color,
    memories: memories.filter((m) => pick.memoryIds?.includes(m.id)).map((m) => m.text),
    routines: routines
      .filter((r) => pick.routineIds?.includes(r.id))
      .map((r) => ({ name: r.name, kind: r.kind, cron: r.cron, timezone: r.timezone, prompt: r.prompt })),
  });
}

export function folderName(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "bot"
  );
}
