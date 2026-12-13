// A bot's chat in a window of its own (the canvas's "Right-click on a bot" board, "New
// window"). The desktop app opens the same web app with `?window=bot` in its address: the page
// then draws the chat alone, with no list of bots, and leaves the tray and notifications to the
// main window's page.

interface WindowBridge {
  /** Newer desktop apps only. */
  openBot?(botId: string): void;
  showMain?(route: string): void;
}

const desktop = typeof window === "undefined" ? undefined : (window as unknown as { openbotDesktop?: WindowBridge }).openbotDesktop;

/** This page is such a window. */
export const ALONE = typeof location !== "undefined" && new URLSearchParams(location.search).get("window") === "bot";

/**
 * The phone app's live view (PLAN 160g2, the canvas's "Watching on a phone"): its web view opens this server's
 * page with `?window=watch` (after a page ticket signed it in), and the page draws the live view alone. Closing
 * it tells the app, which closes the web view.
 */
export const WATCH = typeof location !== "undefined" && new URLSearchParams(location.search).get("window") === "watch";

const phoneApp =
  typeof window === "undefined"
    ? undefined
    : (window as unknown as { ReactNativeWebView?: { postMessage(m: string): void } }).ReactNativeWebView;

/** The live view closed (or cannot be shown: `failed`): the phone app closes its web view. */
export const closeWatch = (failed = false) => phoneApp?.postMessage(failed ? "failed" : "close");

/** The app can open a bot's chat in a window of its own (the desktop app; a browser cannot). */
export const canOpenWindows = typeof desktop?.openBot === "function";

/** Opens a bot's window, or brings the one it has to the front. */
export const openBotWindow = (botId: string) => desktop?.openBot?.(botId);

/** From a bot's window: another page of the app is shown in the main window. */
export const showInMain = (route: string) => desktop?.showMain?.(route);
