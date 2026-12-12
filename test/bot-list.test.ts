// The order of your list of bots (the canvas's "Right-click on a bot" board, "The whole list").

import { describe, expect, test } from "bun:test";
import { groupBots, railBots } from "../src/client/bot-list.ts";
import type { BotDTO, SectionDTO } from "../src/shared/api.ts";

const bot = (name: string, keep: Partial<Pick<BotDTO, "pinned" | "hidden" | "sectionId">> = {}) =>
  ({ id: name.toLowerCase(), name, pinned: false, hidden: false, sectionId: null, ...keep }) as BotDTO;
const launch: SectionDTO = { id: "s1", name: "Launch" };
const servers: SectionDTO = { id: "s2", name: "Servers" };
const read = (groups: ReturnType<typeof groupBots>) => groups.map((g) => [g.label, ...g.bots.map((b) => b.name)]);
const nobody = () => false;

describe("the list of bots", () => {
  test("without sections it is what it was: one group called Bots", () => {
    expect(read(groupBots([bot("Writer"), bot("Ops")], [], nobody))).toEqual([["Bots", "Writer", "Ops"]]);
    // Nothing at all: the group stays, to say how to begin.
    expect(read(groupBots([], [], nobody))).toEqual([["Bots"]]);
  });

  test("from the top: Needs you, Pinned, your sections in your order, Other bots, Hidden bots", () => {
    const bots = [
      bot("Writer", { sectionId: "s1" }),
      bot("Ops", { sectionId: "s2" }),
      bot("Scout", { sectionId: "s1" }),
      bot("Mail", { pinned: true }),
      bot("Books"),
      bot("Old", { hidden: true }),
      bot("Asks"),
    ];
    expect(read(groupBots(bots, [servers, launch], (b) => b.name === "Asks"))).toEqual([
      ["Needs you", "Asks"],
      ["Pinned", "Mail"],
      ["Servers", "Ops"],
      ["Launch", "Writer", "Scout"],
      ["Other bots", "Books"],
      ["Hidden bots", "Old"],
    ]);
  });

  test("a bot stands in one group: needing you first, then hidden, then pinned, then its section", () => {
    const all = bot("All", { pinned: true, hidden: true, sectionId: "s1" });
    expect(read(groupBots([all], [launch], () => true))).toEqual([["Needs you", "All"], ["Launch"]]);
    expect(read(groupBots([all], [launch], nobody))).toEqual([["Launch"], ["Hidden bots", "All"]]);
    expect(read(groupBots([{ ...all, hidden: false }], [launch], nobody))).toEqual([["Pinned", "All"], ["Launch"]]);
    expect(read(groupBots([{ ...all, hidden: false, pinned: false }], [launch], nobody))).toEqual([["Launch", "All"]]);
  });

  test("a section of yours shows with nothing in it; other groups with nothing in them do not", () => {
    expect(read(groupBots([bot("Writer", { sectionId: "s1" })], [launch, servers], nobody))).toEqual([["Launch", "Writer"], ["Servers"]]);
    // Looking for a name: only what was found.
    expect(read(groupBots([bot("Writer", { sectionId: "s1" })], [launch, servers], nobody, true))).toEqual([["Launch", "Writer"]]);
    expect(read(groupBots([], [launch], nobody, true))).toEqual([["Other bots"]]);
  });

  test("a bot in a section this device does not know stands with the others", () => {
    expect(read(groupBots([bot("Lost", { sectionId: "gone" })], [launch], nobody))).toEqual([["Launch"], ["Other bots", "Lost"]]);
  });

  test("the folded sidebar follows the list, without the hidden bots", () => {
    const bots = [
      bot("Writer", { sectionId: "s1" }),
      bot("Ops"),
      bot("Mail", { pinned: true }),
      bot("Old", { hidden: true }),
      bot("Asks", { hidden: true }),
    ];
    const [needs, rest] = railBots(groupBots(bots, [launch], (b) => b.name === "Asks"));
    expect(needs.map((b) => b.name)).toEqual(["Asks"]);
    expect(rest.map((b) => b.name)).toEqual(["Mail", "Writer", "Ops"]);
  });
});
