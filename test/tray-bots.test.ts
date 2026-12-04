// Which bots the desktop app's tray shows, the picture that takes its icon's place, and
// the bot you chose as the icon.

import { describe, expect, test } from "bun:test";
import type { ApprovalDTO, BotDTO } from "../src/shared/api.ts";
import { PICTURE_COLORS } from "../src/shared/pictures.ts";
import type { MoodFacts } from "../src/web/moods.ts";
import { botGlyphSvg, stillPictureSvg } from "../src/web/pictures.tsx";
import { iconBot, iconChoices, trayBots } from "../src/web/tray-bots.ts";

const NOW = Date.UTC(2026, 11, 3, 12);
const bot = (id: string, over: Partial<BotDTO> = {}): BotDTO =>
  ({
    id,
    name: id,
    color: "#8b5cf6",
    pictureStyle: "soft",
    shape: "drop",
    pictureUrl: null,
    preview: { text: "Hi.", at: NOW - 1000, author: null },
    computerId: null,
    state: "idle",
    activeThread: null,
    failure: null,
    nextRoutineAt: null,
    createdAt: NOW - 10_000,
    readAt: NOW,
    recentReplies: [],
    ...over,
  }) as BotDTO;
const wrote = (at: number) => ({ recentReplies: [at], readAt: at - 1 });
const facts = (needs: string[] = []): MoodFacts => ({
  computers: [],
  approvals: needs.map((botId) => ({ botId }) as ApprovalDTO),
  vaultRequests: [],
  now: NOW,
});
const ids = (list: BotDTO[]) => list.map((b) => b.id);

describe("the tray's icon", () => {
  test("is the bot with the newest message you have not read, then the next one, then none", () => {
    const list = [bot("a", wrote(NOW - 50)), bot("b", wrote(NOW - 10)), bot("c", { recentReplies: [NOW - 5], readAt: NOW - 5 })];
    expect(trayBots(list, facts()).message?.id).toBe("b");
    list[1] = { ...list[1], readAt: NOW - 10 };
    expect(trayBots(list, facts()).message?.id).toBe("a");
    list[0] = { ...list[0], readAt: NOW };
    expect(trayBots(list, facts()).message).toBeNull();
  });

  test("a chat you are looking at never shows, nor does a bot that only works or waits", () => {
    expect(trayBots([bot("a", wrote(NOW))], facts(), "a").message).toBeNull();
    expect(trayBots([bot("a", wrote(NOW))], facts(), "b").message?.id).toBe("a");
    expect(trayBots([bot("a", { state: "running" }), bot("b")], facts(["b"])).message).toBeNull();
  });

  test("a bot that also works or needs you can be the one that wrote", () => {
    expect(trayBots([bot("a", { state: "running", ...wrote(NOW) })], facts()).message?.id).toBe("a");
    expect(trayBots([bot("a", wrote(NOW))], facts(["a"])).message?.id).toBe("a");
  });
});

describe("the tray's menu", () => {
  test("those that need you, new messages (newest first), at work, then used last; each once", () => {
    const list = [
      bot("old", { preview: { text: "", at: NOW - 900, author: null } }),
      bot("busy", { state: "running" }),
      bot("wrote1", wrote(NOW - 50)),
      bot("wrote2", { state: "running", ...wrote(NOW - 10) }),
      bot("asks"),
    ];
    const t = trayBots(list, facts(["asks"]));
    expect(ids(t.recent)).toEqual(["asks", "wrote2", "wrote1", "busy", "old"]);
    expect(ids(t.needs)).toEqual(["asks"]);
    expect(ids(t.working)).toEqual(["busy", "wrote2"]);
  });

  test("has five bots, and always the one in the icon", () => {
    const list = Array.from({ length: 7 }, (_, i) => bot(`n${i}`));
    expect(trayBots(list, facts(ids(list))).recent.length).toBe(5);
    const more = [...list, bot("w", wrote(NOW))];
    expect(ids(trayBots(more, facts(ids(list))).recent)).toEqual(["n0", "n1", "n2", "n3", "n4", "w"]);
  });
});

describe("a picture in the bar", () => {
  const edge = (svg: string) => svg.includes("stroke-opacity");
  const drawn = (color: string, style: "soft" | "antenna", bar: boolean) =>
    stillPictureSvg({ id: "x", name: "x", color, pictureStyle: style }, 20, bar);

  test("only a dark one gets a light edge, and only in the bar", () => {
    for (const style of ["soft", "antenna"] as const) {
      expect(PICTURE_COLORS.filter((c) => edge(drawn(c.hex, style, true))).map((c) => c.name)).toEqual(["Graphite"]);
      expect(edge(drawn("#3d3d3d", style, false))).toBe(false);
    }
  });

  test("every style has the same margin there", () => {
    for (const style of ["soft", "antenna"] as const) expect(drawn("#f0383e", style, true)).toContain('viewBox="0 0 100 100"');
  });
});

describe("a bot you chose as the icon", () => {
  test("it must be one of your bots, without an uploaded picture; else the drop", () => {
    const list = [bot("a"), bot("b", { pictureStyle: "image", pictureUrl: "/api/bots/b/picture" }), bot("c")];
    expect(ids(iconChoices(list))).toEqual(["a", "c"]);
    expect(iconBot(list, "c")?.id).toBe("c");
    expect(iconBot(list, "b")).toBeNull();
    expect(iconBot(list, "gone")).toBeNull();
    expect(iconBot(list, null)).toBeNull();
  });

  test("it is black on clear, with its eyes cut out, glancing, or as an outline", () => {
    for (const style of ["soft", "antenna"] as const) {
      const b = { id: "x", name: "x", color: "#f0383e", pictureStyle: style };
      const ready = botGlyphSvg(b, "ready", 40);
      expect(ready).toContain('mask="url(#m)"');
      expect(ready).not.toContain("#f0383e");
      expect(botGlyphSvg(b, "look3", 40)).not.toBe(ready);
      expect(botGlyphSvg(b, "look3", 40)).not.toBe(botGlyphSvg(b, "look-3", 40));
      const off = botGlyphSvg(b, "off", 40);
      expect(off).toContain('fill="none" stroke="#000"');
      expect(off).not.toContain("mask");
    }
  });
});
