// What differs between the apps that use this client: the web app (in a browser and in the desktop
// app) and the phone app (PLAN 160a). Each gives it once, at its start, before any other part of the
// client runs (`setPlatform`); the client's code is otherwise the same everywhere.

import type { ComputerDTO } from "../shared/api.ts";
import type { CopyStore, PictureStore } from "./history.ts";

export interface Platform {
  /**
   * Asks the server. `path` is the server's own ("/api/bots"); the web app's page is on the
   * server, the phone app adds the server's address and the session. It rejects with a
   * TypeError when the server is not reached, as a browser's fetch does: the client then keeps
   * showing its copy and tries again.
   */
  fetch(path: string, init?: RequestInit): Promise<Response>;
  /** The live connection's address and what it carries to say who you are (the phone app's session). */
  socket(): { url: string; headers?: Record<string, string> };
  /** The copy this device keeps of your chats (history.ts), and the pictures of messages in it. */
  copy: CopyStore;
  pictures: PictureStore;
  /** Small things kept on this device by name; null when there is none or no storage. */
  setting(key: string): string | null;
  setSetting(key: string, value: string): void;
  /** Whether somebody is looking at the app now. */
  looked(): boolean;
  /**
   * Calls `fn` when the app is looked at again or the network is back: timers stand still while a
   * device sleeps and run rarely while an app is hidden.
   */
  onBack(fn: () => void): void;
  /** Calls `fn` when the network is back or changed (the way to each computer may be another). */
  onNetwork(fn: () => void): void;
  /** As many random bytes (ids of messages you send); a browser's crypto, the phone's own. */
  random(count: number): Uint8Array;
  /** Something an image can show for these bytes (a picture or a file of a message), and letting it go. */
  show(bytes: Uint8Array, type: string): Promise<string>;
  unshow(src: string): void;
  /** A bot's own window of the desktop app: the main window says what is new, not this one. */
  alone?: boolean;
  /** Finds the way to each of your computers before a live view needs it (the web app: ways.ts). */
  ways?: { check(computer: ComputerDTO): void; checkAll(computers: ComputerDTO[]): void; forget(): void };
  /** Says something new on this device (the desktop app's notifications). */
  notify?(n: { title: string; body: string; url?: string; tag?: string }): void;
  /** Whether you are at this device (the desktop app): the server holds phone pushes meanwhile. */
  onPresence?(fn: (active: boolean) => void): void;
  /** Your bots changed (an app that offers a shortcut for each). */
  botsChanged?(bots: { id: string; name: string }[]): void;
}

let current: Platform | null = null;

/** Gives the client its platform; once, before anything else of the client runs. */
export function setPlatform(p: Platform) {
  current = p;
}

export function platform(): Platform {
  if (!current) throw new Error("The app gives the client its platform (setPlatform) before the client runs.");
  return current;
}
