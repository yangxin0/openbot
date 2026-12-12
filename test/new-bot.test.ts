// A new bot as both apps make it (src/client/new-bot.ts): its computer, its picture, its model's first
// choice, and what is sent.

import { describe, expect, test } from "bun:test";
import { defaultModelWords, freshPicture, newBotBody, newBotComputer } from "../src/client/new-bot.ts";
import type { ComputerDTO, ModelOption, TemplateContent } from "../src/shared/api.ts";
import { PICTURE_COLORS, SOFT_SHAPES } from "../src/shared/pictures.ts";

const computer = (name: string, online: boolean) => ({ id: name, name, online }) as ComputerDTO;
const models = [{ id: "a/one", label: "One" }] as ModelOption[];
const template = (model: string | null) => ({ name: "Notes", model }) as TemplateContent;

describe("a new bot", () => {
  test("works on the desktop app's computer, else on one that is online, else on any, else none", () => {
    const list = [computer("old", false), computer("box", true), computer("mac", true)];
    expect(newBotComputer(list, "mac")?.name).toBe("mac");
    expect(newBotComputer(list, "gone")?.name).toBe("box");
    expect(newBotComputer(list)?.name).toBe("box");
    expect(newBotComputer([computer("old", false)])?.name).toBe("old");
    expect(newBotComputer([])).toBeNull();
  });

  test("starts with a soft shape and a colour of the picker's", () => {
    const p = freshPicture();
    expect(p.pictureStyle).toBe("soft");
    expect(SOFT_SHAPES as readonly string[]).toContain(p.shape);
    expect(PICTURE_COLORS.map((c): string => c.hex)).toContain(p.color);
  });

  test("its model's first choice says whose it is", () => {
    expect(defaultModelWords(null, models)).toBe("The server's default");
    expect(defaultModelWords(template("a/one"), models)).toBe("The template's choice (One)");
    expect(defaultModelWords(template("b/two"), models)).toBe("The server's default (the template's model is not available here)");
  });

  test("blank, it sends its role and a model; from a template, the template", () => {
    const picture = { pictureStyle: "soft" as const, shape: "pebble", color: "#8b5cf6" };
    const base = { computerId: "box", picture, name: "Scribe", model: "", instructions: "Take notes.", defaultModel: "a/one" };
    expect(newBotBody({ ...base, from: null })).toEqual({
      computerId: "box",
      ...picture,
      name: "Scribe",
      model: "a/one",
      instructions: "Take notes.",
    });
    expect(newBotBody({ ...base, name: " ", from: { templateId: "t1" } })).toEqual({ computerId: "box", ...picture, templateId: "t1" });
    expect(newBotBody({ ...base, model: "b/two", from: { shareToken: "s" } })).toMatchObject({ model: "b/two", shareToken: "s" });
  });
});
