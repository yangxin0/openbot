// The desktop app's tray and badge (apps/desktop/src/main.ts): how many things need
// you, the bot you chose as the icon (drawn in one colour), the bot that wrote to
// you (its picture takes the icon's place), your recent
// bots (those that need you first, their picture with an amber dot), and which of
// your bots work on this computer. Older desktop apps read the separate lists of
// who needs you and who works.

import { wantText } from "../client/bot-list.ts";
import { botGlyphSvg, stillPictureSvg } from "../client/picture-svg.ts";
import { chatInView, getState, MAIN, moodFacts, needsYou, type State, subscribe, tkey } from "../client/store.ts";
import { doingLabel } from "../client/tool-words.ts";
import type { BotDTO } from "../shared/api.ts";
import { TRAY_GLYPHS, type TrayGlyph } from "../shared/brand.ts";
import { ALONE } from "./alone.ts";
import { iconBot, trayBots } from "./tray-bots.ts";

interface TrayBot {
  id: string;
  name: string;
  what: string;
  /** A PNG (data URL) of the bot's picture, once drawn: see `Kind`. */
  icon: string | null;
  needs: boolean;
}

export interface TraySummary {
  /** The bot you chose as the icon, in black on clear (PNGs, 40 px), one per glyph; null: the drop. */
  glyph: Record<TrayGlyph, string> | null;
  /** The bot with the newest message you have not read: its picture is the tray's icon. */
  message: TrayBot | null;
  /** The tray menu's bots: those that need you, new messages, those at work, then the ones used last. */
  recent: TrayBot[];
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

/**
 * A picture for the menu (32 px), the same with an amber dot (it needs you), the icon
 * itself (40 px), or the bot in one colour as the icon, in one of its glyphs (40 px).
 */
type Kind = "menu" | "dot" | "bar" | TrayGlyph;

/** Pictures drawn so far, by what they look like; null while one is being drawn or when it failed. */
const icons = new Map<string, string | null>();
let thisComputer: string | null = null;

const iconKey = (b: BotDTO, kind: Kind) => [b.id, b.color, b.pictureStyle, b.shape, b.pictureUrl ?? "", kind].join("|");

/** Loads an image, also while the window is hidden. */
function load(src: string): Promise<HTMLImageElement> {
  const img = new Image();
  return new Promise((resolve, reject) => {
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("no picture"));
    img.src = src;
  });
}

const isGlyph = (kind: Kind): kind is TrayGlyph => (TRAY_GLYPHS as string[]).includes(kind);

async function draw(b: BotDTO, kind: Kind): Promise<string> {
  const size = kind === "menu" || kind === "dot" ? 32 : 40;
  const image = !isGlyph(kind) && b.pictureStyle === "image" && b.pictureUrl;
  const svg = () => (isGlyph(kind) ? botGlyphSvg(b, kind, size) : stillPictureSvg(b, size / 2, kind === "bar"));
  const img = await load(image ? (b.pictureUrl as string) : `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg())}`);
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("no canvas");
  if (image) {
    // Cut round, in the icon with the margin the drawn pictures have; a wide or tall one loses its ends.
    const r = kind === "bar" ? size * 0.41 : size / 2;
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, r, 0, Math.PI * 2);
    ctx.clip();
    const scale = (2 * r) / Math.min(img.naturalWidth, img.naturalHeight);
    const [w, h] = [img.naturalWidth * scale, img.naturalHeight * scale];
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);
  } else {
    ctx.drawImage(img, 0, 0, size, size);
  }
  if (kind === "dot") {
    // An amber dot at the top right, in a clear ring so it reads on any menu.
    ctx.globalCompositeOperation = "destination-out";
    ctx.beginPath();
    ctx.arc(25, 7, 8.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalCompositeOperation = "source-over";
    ctx.fillStyle = "#f2a93b";
    ctx.beginPath();
    ctx.arc(25, 7, 5.5, 0, Math.PI * 2);
    ctx.fill();
  }
  return canvas.toDataURL("image/png");
}

function icon(b: BotDTO, kind: Kind): string | null {
  const key = iconKey(b, kind);
  if (icons.has(key)) return icons.get(key) ?? null;
  icons.set(key, null);
  draw(b, kind)
    .then((url) => {
      icons.set(key, url);
      send();
    })
    // A picture that did not load is tried again a little later.
    .catch(() => setTimeout(() => icons.delete(key), 30_000));
  return null;
}

/** What a working bot is doing: its running step, if its chat is loaded. */
function doing(s: State, b: BotDTO): string {
  const k = tkey(b.id, b.activeThread ?? MAIN);
  return doingLabel(s.messages[k], s.streaming[k]);
}

/** The chosen bot's glyphs, once all of them are drawn. */
function glyphsOf(b: BotDTO | null): Record<TrayGlyph, string> | null {
  if (!b) return null;
  const drawn = TRAY_GLYPHS.map((g) => [g, icon(b, g)] as const);
  return drawn.every(([, url]) => url) ? (Object.fromEntries(drawn) as Record<TrayGlyph, string>) : null;
}

export function summaryOf(s: State, computerId: string | null): TraySummary {
  const { recent, needs, working, message } = trayBots(s.bots, moodFacts(s), chatInView());
  const item = (b: BotDTO): TrayBot => {
    const waits = needs.includes(b);
    const a = s.approvals.find((x) => x.botId === b.id);
    const r = s.vaultRequests.find((x) => x.botId === b.id);
    const what = waits ? wantText(a, r) : working.includes(b) ? doing(s, b) : "";
    return { id: b.id, name: b.name, what, icon: icon(b, waits ? "dot" : "menu"), needs: waits };
  };
  return {
    glyph: glyphsOf(iconBot(s.bots, s.user?.trayBot)),
    message: message && { id: message.id, name: message.name, what: "", icon: icon(message, "bar"), needs: false },
    recent: recent.map(item),
    needs: needs.map(item),
    working: working.map(item),
    here: computerId ? s.bots.filter((b) => b.computerId === computerId).map((b) => b.name) : [],
  };
}

let lastCount = -1;
let lastSummary = "";
function send() {
  // A bot's own window leaves the tray and the count to the main window's page.
  if (!desktop || ALONE) return;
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
