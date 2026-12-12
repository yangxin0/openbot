// What a tap in a chat opens (the canvas's "Pictures and files on a phone", PLAN 160g): a message's pictures over
// everything (app/picture.tsx) or a file's text on a sheet (app/file.tsx), and the system's share sheet for
// either. What to show is kept here while its screen is open: a route takes words, not a chat's pictures.

import { File, Paths } from "expo-file-system";
import { router } from "expo-router";
import * as Sharing from "expo-sharing";
import type { ChatPicture } from "../../../src/client/chat-pictures.ts";

export interface PicturesToShow {
  pictures: ChatPicture[];
  first: number;
  /** The web app's caption: "You sent this, Today 9:12", or the bot and its step. */
  caption: string;
  /** The name it is shared under, without its ending: "screenshot-2026-12-12". */
  file: string;
}

export interface FileToShow {
  /** Fetched and kept like a picture; or its text, not sent yet. */
  file: ChatPicture | { text: string };
  name: string;
  caption: string;
}

let showing: { pictures?: PicturesToShow; file?: FileToShow } = {};
export const shown = () => showing;

export function showPictures(p: PicturesToShow) {
  showing = { pictures: p };
  router.push("/picture" as never);
}

export function showFile(f: FileToShow) {
  showing = { file: f };
  router.push("/file" as never);
}

const ENDINGS: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };

/**
 * The system's share sheet for a picture or a file, under its name (Save Image, Save to Files, another app).
 * `src` is the phone's copy (a file) or, for what is not sent yet, a data: address; `text` a file's own words.
 */
export async function share(what: { src?: string; text?: string; name: string; type: string }) {
  const ending = ENDINGS[what.type];
  const named = new File(Paths.cache, ending && !what.name.endsWith(`.${ending}`) ? `${what.name}.${ending}` : what.name);
  if (named.exists) named.delete();
  if (what.text !== undefined) named.write(what.text);
  else if (what.src?.startsWith("data:")) {
    const base64 = what.src.slice(what.src.indexOf(",") + 1);
    named.write(Uint8Array.from(atob(base64), (ch) => ch.charCodeAt(0)));
  } else if (what.src) new File(what.src).copy(named);
  await Sharing.shareAsync(named.uri, { mimeType: what.type, dialogTitle: what.name });
}
