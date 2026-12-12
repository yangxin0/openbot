// A new bot, in the apps' words and rules: the web app's Create a bot and the phone's New bot both make one
// this way. Like Grok Bot, it asks nothing about computers; its page can move it.

import type { ComputerDTO, ModelOption, TemplateContent } from "../shared/api.ts";
import { PICTURE_COLORS, type PictureStyle, SOFT_SHAPES } from "../shared/pictures.ts";

/** What a bot made from a template starts with; shown wherever a template can be used. */
export const FROM_TEMPLATE_NOTE =
  "A bot made from a template starts with every permission on Ask, and its routines start paused. Read the instructions first: someone else may have written them.";

const pick = <T>(list: readonly T[]): T => list[Math.floor(Math.random() * list.length)] as T;

/** A new bot's picture: a soft shape and a colour picked at random (the picker changes them). */
export const freshPicture = (): { pictureStyle: PictureStyle; shape: string; color: string } => ({
  pictureStyle: "soft",
  shape: pick(SOFT_SHAPES),
  color: pick(PICTURE_COLORS.slice(1, -1)).hex,
});

/** The computer a new bot works on: the one of the desktop app you use (its name), else one that is online. */
export function newBotComputer(computers: ComputerDTO[], here?: string | null): ComputerDTO | null {
  return computers.find((c) => c.online && here && c.name === here) ?? computers.find((c) => c.online) ?? computers[0] ?? null;
}

/** The model menu's first choice: the template's model, or the server's default. */
export function defaultModelWords(chosen: TemplateContent | null, models: ModelOption[]): string {
  const suggested = chosen?.model ? (models.find((m) => m.id === chosen.model)?.label ?? null) : null;
  if (suggested) return `The template's choice (${suggested})`;
  return chosen?.model ? "The server's default (the template's model is not available here)" : "The server's default";
}

/** What making the bot sends: blank (its model and role), from one of the templates, or from a share link. */
export function newBotBody(o: {
  computerId: string | null;
  picture: { pictureStyle: PictureStyle; shape: string; color: string };
  name: string;
  /** "" for the menu's first choice. */
  model: string;
  from: { templateId: string } | { shareToken: string } | null;
  instructions: string;
  defaultModel?: string;
}): Record<string, unknown> {
  const common = {
    computerId: o.computerId,
    ...o.picture,
    ...(o.name.trim() ? { name: o.name } : {}),
    ...(o.model ? { model: o.model } : {}),
  };
  return o.from ? { ...common, ...o.from } : { ...common, model: o.model || o.defaultModel, instructions: o.instructions };
}
