// The desktop app's tray menu and badge (apps/desktop/src/main.ts): how many
// things need you, the bots that need you and the bots at work (each with a
// small picture), and which of your bots work on this computer.

import type { BotDTO } from "../shared/api.ts";
import { moodOf } from "./moods.ts";
import { stillPictureSvg } from "./pictures.tsx";
import { getState, MAIN, moodFacts, needsYou, type State, subscribe, tkey } from "./store.ts";
import { toolTitle } from "./views/Chat.tsx";
import { wantText } from "./views/Sidebar.tsx";

interface TrayBot {
  id: string;
  name: string;
  what: string;
  /** A 32 px PNG (data URL) of the bot's picture, once drawn. */
  icon: string | null;
}

export interface TraySummary {
  needs: TrayBot[];
  working: TrayBot[];
  /** Names of your bots that work on this computer. */
  here: string[];
}

interface ComputerState {
  enabled: boolean;
  status: string;
  detail: string;
  computerId?: string | null;
}

interface Bridge {
  setWaiting(count: number): void;
  /** Newer desktop apps only. */
  setTray?(summary: TraySummary): void;
  computer?(): Promise<ComputerState>;
  onComputer?(fn: (s: ComputerState) => void): void;
}

const desktop = (window as unknown as { openbotDesktop?: Bridge }).openbotDesktop;
const MAX = 8;

/** Pictures drawn so far, by what they look like; null while one is being drawn or when it failed. */
const icons = new Map<string, string | null>();
let thisComputer: string | null = null;

const iconKey = (b: BotDTO) => [b.id, b.color, b.pictureStyle, b.shape, b.pictureUrl ?? ""].join("|");

async function draw(b: BotDTO): Promise<string> {
  const img = new Image();
  const image = b.pictureStyle === "image" && b.pictureUrl;
  img.src = image ? (b.pictureUrl as string) : `data:image/svg+xml;charset=utf-8,${encodeURIComponent(stillPictureSvg(b, 16))}`;
  await img.decode();
  const canvas = document.createElement("canvas");
  canvas.width = 32;
  canvas.height = 32;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("no canvas");
  if (image) {
    ctx.beginPath();
    ctx.arc(16, 16, 16, 0, Math.PI * 2);
    ctx.clip();
  }
  ctx.drawImage(img, 0, 0, 32, 32);
  return canvas.toDataURL("image/png");
}

function icon(b: BotDTO): string | null {
  const key = iconKey(b);
  if (icons.has(key)) return icons.get(key) ?? null;
  icons.set(key, null);
  draw(b)
    .then((url) => {
      icons.set(key, url);
      send();
    })
    .catch(() => {});
  return null;
}

/** What a working bot is doing: its running step, if its chat is loaded. */
function doing(s: State, b: BotDTO): string {
  const list = s.messages[tkey(b.id, b.activeThread ?? MAIN)] ?? [];
  const last = list[list.length - 1];
  if (last?.role === "assistant") {
    const tool = [...last.content].reverse().find((c) => c?.type === "tool_use");
    if (tool) return toolTitle(tool.name, tool.input, tool.toolset_name);
  }
  return "Working";
}

export function summaryOf(s: State, computerId: string | null): TraySummary {
  const facts = moodFacts(s);
  const needs: TrayBot[] = [];
  const working: TrayBot[] = [];
  for (const b of s.bots) {
    const mood = moodOf(b, facts);
    if (mood === "waiting" && needs.length < MAX) {
      const a = s.approvals.find((x) => x.botId === b.id);
      const r = s.vaultRequests.find((x) => x.botId === b.id);
      needs.push({ id: b.id, name: b.name, what: wantText(a, r), icon: icon(b) });
    } else if (mood === "working" && working.length < MAX) {
      working.push({ id: b.id, name: b.name, what: doing(s, b), icon: icon(b) });
    }
  }
  const here = computerId ? s.bots.filter((b) => b.computerId === computerId).map((b) => b.name) : [];
  return { needs, working, here };
}

let lastCount = -1;
let lastSummary = "";
function send() {
  if (!desktop) return;
  const s = getState();
  const count = needsYou(s);
  if (count !== lastCount) {
    lastCount = count;
    desktop.setWaiting(count);
  }
  if (!desktop.setTray) return;
  const summary = summaryOf(s, thisComputer);
  const json = JSON.stringify(summary);
  if (json === lastSummary) return;
  lastSummary = json;
  desktop.setTray(summary);
}

if (desktop) {
  subscribe(send);
  const learn = (c: ComputerState | null) => {
    thisComputer = c?.computerId ?? null;
    send();
  };
  desktop
    .computer?.()
    .then(learn)
    .catch(() => {});
  desktop.onComputer?.(learn);
}
