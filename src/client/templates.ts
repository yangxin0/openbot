// Templates in the apps' words: what one holds on one line, a routine of it, and what sharing one means. The
// web app's Templates and the phone's both say these.

import type { TemplateDTO, TemplateRoutine } from "../shared/api.ts";
import { timeAgo } from "./transcript.ts";

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "2 memories, 1 routine, suggests anthropic/claude. Updated 3 d ago." */
export const templateCounts = (t: TemplateDTO) =>
  `${count(t.memories.length, "memory", "memories")}, ${count(t.routines.length, "routine", "routines")}${
    t.model ? `, suggests ${t.model}` : ""
  }. Updated ${timeAgo(t.updatedAt)}.`;

/** When a template's routine runs. */
export const templateRoutineWhen = (r: TemplateRoutine) =>
  r.kind === "schedule" ? `cron "${r.cron}" ${r.timezone}` : "webhook (a new URL is made)";

export const TEMPLATES_ABOUT = "Bot blueprints: instructions, chosen memories and routines. Never a conversation, a computer or a secret.";
export const NO_TEMPLATES = "No templates yet. Open a bot's settings and choose “Save as template”, write one here, or import a file.";
export const SHARE_NOTE =
  "Anyone with a link can read this template, including its instructions, memories and routines. Adding it needs an account on this server. To share with another server, download the file instead.";
