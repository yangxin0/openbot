// The bridge between the page and the app: the server's web app reports
// notifications, how many things wait for you and who needs you or is working
// (the tray); the server picker adds a server. Nothing else of Electron or Node
// reaches the page.

import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("openbotDesktop", {
  platform: process.platform,
  /**
   * Who draws the top of the window (window-chrome.ts): "hidden" on macOS, where the page leaves room for the
   * traffic lights at its left; "buttons" on Windows, where it leaves room for the window's three buttons at its right.
   */
  titleBar: process.platform === "darwin" ? "hidden" : process.platform === "win32" ? "buttons" : "native",
  /** Windows: the colours of what lies under the window's buttons now, so that they are of a piece with it. */
  setWindowButtons: (colors: { color: string; symbol: string }) => ipcRenderer.send("openbot:window-buttons", colors),
  /** A notification from the server's live events; shown when the window is not in front. */
  notify: (n: { title: string; body: string; url?: string; tag?: string }) => ipcRenderer.send("openbot:notify", n),
  /** Approvals and vault requests waiting for you: the tray and the dock badge show the count. */
  setWaiting: (count: number) => ipcRenderer.send("openbot:waiting", count),
  /** The tray menu: bots that need you, bots at work (name, what, a small picture) and the bots on this computer. */
  setTray: (summary: unknown) => ipcRenderer.send("openbot:tray", summary),
  /** This computer (on by default once signed in): the agent's state, and turning it off or on again. */
  computer: (): Promise<{ enabled: boolean; status: string; detail: string; computerId: string | null }> =>
    ipcRenderer.invoke("openbot:computer"),
  setComputer: (on: boolean): Promise<void> => ipcRenderer.invoke("openbot:set-computer", on),
  onComputer: (fn: (s: { enabled: boolean; status: string; detail: string; computerId: string | null }) => void) => {
    ipcRenderer.on("openbot:computer", (_e, s) => fn(s));
  },
  /** Opens the system's settings for a permission OpenBot needs on this computer (macOS). */
  openPermission: (which: "screen" | "input"): Promise<void> => ipcRenderer.invoke("openbot:permission", which),
  /** Signs in to, installs or adds a coding agent on this computer; the app asks in a window of its own first. */
  agent: (what: unknown): Promise<{ error?: string }> => ipcRenderer.invoke("openbot:agent", what),
  /** Whether you are at this computer; the web app passes it to the server over its live socket. */
  onPresence: (fn: (active: boolean) => void) => {
    ipcRenderer.on("openbot:presence", (_e, active: boolean) => fn(active));
  },
  /** A bot's chat in a window of its own; asking again brings that window to the front. */
  openBot: (botId: string) => ipcRenderer.send("openbot:open-bot", botId),
  /** From a bot's window: shows a page of the web app in the main window. */
  showMain: (route: string) => ipcRenderer.send("openbot:show-main", route),
  /** Server picker only: checks an address and opens that server. */
  addServer: (url: string): Promise<{ error?: string }> => ipcRenderer.invoke("openbot:add-server", url),
  /** Server picker only: the servers this app knows. */
  servers: (): Promise<{ url: string; name: string }[]> => ipcRenderer.invoke("openbot:servers"),
});

// A deep link or a notification click opens a page of the web app.
ipcRenderer.on("openbot:navigate", (_e, route: string) => {
  location.hash = `#/${route}`;
});
