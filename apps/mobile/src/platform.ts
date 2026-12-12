// The phone app's platform for the shared client (src/client/platform.ts, PLAN 160b): the server is the
// one you chose on this phone; its session goes as the cookie of each request and of the live connection;
// the copy is in SQLite (copy.ts); a picture to show is a file in the app's cache. index.ts loads this
// first, so the client has it before any of its code runs.

import { fetch as expoFetch } from "expo/fetch";
import { getRandomBytes } from "expo-crypto";
import { File, Paths } from "expo-file-system";
import * as Network from "expo-network";
import Storage from "expo-sqlite/kv-store";
import { AppState } from "react-native";
import { setPlatform } from "../../../src/client/platform.ts";
import { sqliteCopy, sqlitePictures } from "./copy.ts";
import { currentServer, currentSession } from "./servers.ts";

/** The session, as the cookie the server reads (none before signing in). */
const session = (): Record<string, string> => {
  const token = currentSession();
  return token ? { cookie: `openbot_session=${token}` } : {};
};

/** A server's address for a path of its own. */
function at(path: string): string {
  const server = currentServer();
  // As a browser's fetch says the server was not reached.
  if (!server) throw new TypeError("No server is chosen.");
  return server.origin + path;
}

const EXTENSIONS: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };
let shown = 0;

setPlatform({
  async fetch(path, init) {
    const url = at(path);
    try {
      return (await expoFetch(url, {
        ...(init as object),
        // The session goes by hand: the system's own cookie store is not used.
        credentials: "omit",
        headers: { ...(init?.headers as Record<string, string> | undefined), ...session() },
      })) as unknown as Response;
    } catch (err) {
      // Expo's fetch says "not reached" its own way; the client knows a browser's (a TypeError).
      if (init?.signal?.aborted) throw err;
      throw new TypeError(err instanceof Error ? err.message : String(err));
    }
  },
  socket: () => ({ url: at("/api/ws").replace(/^http/, "ws"), headers: session() }),
  copy: sqliteCopy,
  pictures: sqlitePictures,
  setting: (key) => Storage.getItemSync(key),
  setSetting: (key, value) => Storage.setItemSync(key, value),
  looked: () => AppState.currentState === "active",
  onBack(fn) {
    AppState.addEventListener("change", (now) => {
      if (now === "active") fn();
    });
    Network.addNetworkStateListener((n) => {
      if (n.isConnected) fn();
    });
  },
  onNetwork(fn) {
    Network.addNetworkStateListener(() => fn());
  },
  random: (count) => getRandomBytes(count),
  async show(bytes, type) {
    const file = new File(Paths.cache, `shown-${Date.now()}-${shown++}.${EXTENSIONS[type] ?? "bin"}`);
    file.write(bytes);
    return file.uri;
  },
  unshow(src) {
    if (!src.startsWith("file:")) return;
    try {
      new File(src).delete();
    } catch {
      // Gone already.
    }
  },
});
