// The client's platform first: the store reads it as it loads.
import "./platform-web.ts";
// Inter: OpenBot's typeface (bundled, no font service).
import "./fonts.css";
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { errorText } from "../client/api.ts";
import { ALONE, showInMain, WATCH } from "./alone.ts";
import "./desktop.ts";
import { loadSession, needsYou, toast, useStore } from "../client/store.ts";
import { Icon } from "./icons.tsx";
import { usePhone } from "./phone.ts";
import { pageTitle } from "./title.ts";
import { fitToViewport } from "./viewport.ts";

import { BotPage } from "./views/BotSettings.tsx";
import { Chat } from "./views/Chat.tsx";
import { Login } from "./views/Login.tsx";
import { NewBot } from "./views/NewBot.tsx";
import { ServerConsole } from "./views/ServerConsole.tsx";
import { applyTheme, Settings, showThemeColor } from "./views/Settings.tsx";
import { Share } from "./views/Share.tsx";
import { Sidebar } from "./views/Sidebar.tsx";
import { SharedTemplate, Templates } from "./views/Templates.tsx";
import { VaultPage } from "./views/Vault.tsx";
import { WatchAlone } from "./views/WatchAlone.tsx";
import { watchWindowButtons } from "./window-buttons.ts";

// In the desktop app on a Mac and on Windows the page draws the top of the window (no title bar), and leaves
// room for the window's own buttons: the Mac's at its left ("hidden"), Windows's at its right ("buttons").
const titleBar = (window as unknown as { openbotDesktop?: { titleBar?: string } }).openbotDesktop?.titleBar;
if (titleBar === "hidden") document.documentElement.classList.add("titlebar-hidden", "titlebar-mac");
if (titleBar === "buttons") {
  document.documentElement.classList.add("titlebar-hidden", "titlebar-win");
  watchWindowButtons();
}

const readRoute = () => location.hash.replace(/^#\/?/, "");

/**
 * Makes the web app installable: the manifest, icons and theme color (added
 * here, not in index.html, because Bun's bundler would try to bundle them),
 * and the service worker, which needs HTTPS or localhost.
 */
function installable() {
  const add = (tag: string, attrs: Record<string, string>) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    document.head.appendChild(el);
  };
  add("link", { rel: "manifest", href: "/manifest.webmanifest" });
  add("link", { rel: "apple-touch-icon", href: "/icons/apple-touch-icon.png" });
  add("meta", { name: "theme-color", content: "#121212" });
  add("meta", { name: "apple-mobile-web-app-capable", content: "yes" });
  add("meta", { name: "apple-mobile-web-app-title", content: "OpenBot" });
  if ("serviceWorker" in navigator && (location.protocol === "https:" || ["localhost", "127.0.0.1"].includes(location.hostname))) {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }
}
installable();
applyTheme();
// The system's light or dark changes the status bar's colour too, when the theme follows it (and only that).
window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", showThemeColor);
fitToViewport();

/**
 * Hash routes: #/bots/<id>, #/bots/<id>/settings, #/templates,
 * #/vault; #/settings[/<section>] (and #/computers) open Settings over the page.
 */
function useRoute(): string {
  const read = readRoute;
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const on = () => setRoute(readRoute());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return route;
}

function App() {
  const user = useStore((s) => s.user);
  const bots = useStore((s) => s.bots);
  const notice = useStore((s) => s.toast);
  const route = useRoute();
  const [newBot, setNewBot] = useState(false);
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem("openbot.sidebar") === "rail");
  // Settings opens over the page you were on, which stays behind it.
  const behind = useRef("");
  const inSettings = route === "settings" || route.startsWith("settings/") || route === "computers";
  if (!inSettings) behind.current = route;
  const page = inSettings ? behind.current : route;
  // A phone shows one screen at a time: your bots first, a chat or a page instead of them (the canvas's Phone page).
  const phone = usePhone();

  useEffect(() => {
    loadSession().catch((err) => toast(errorText(err)));
  }, []);

  // With no route, open the first bot; a phone shows your bots then.
  useEffect(() => {
    if (user && !route && bots.length && !ALONE && !phone) location.hash = `#/bots/${bots[0].id}`;
  }, [user, route, bots, phone]);

  // A bot's window (the desktop app's "New window") stays with its bot: another page that is
  // asked for is shown by the main window, and the window closes when its bot is deleted.
  const own = useRef<{ botId: string; seen: boolean } | null>(null);
  useEffect(() => {
    if (!ALONE) return;
    const botId = /^bots\/([\w-]+)/.exec(route)?.[1];
    if (!own.current) {
      if (botId) own.current = { botId, seen: false };
      return;
    }
    if (botId === own.current.botId) return;
    showInMain(route);
    location.hash = `#/bots/${own.current.botId}`;
  }, [route]);
  useEffect(() => {
    if (!own.current) return;
    const there = bots.some((b) => b.id === own.current?.botId);
    if (there) own.current.seen = true;
    else if (own.current.seen) window.close();
  }, [bots]);

  // The tab title counts what needs you and names the open chat.
  const waiting = useStore((s) => (s.user ? needsYou(s) : 0));
  const chatName = useStore((s) => {
    const bot = /^bots\/([\w-]+)/.exec(page);
    return (bot && s.bots.find((b) => b.id === bot[1])?.name) || null;
  });
  useEffect(() => {
    document.title = pageTitle(waiting, chatName);
  }, [waiting, chatName]);

  if (user === undefined) return <div className="boot">OpenBot</div>;
  // The phone app's live view: the live view alone, signed in by its page ticket (never by signing in here).
  if (WATCH) return <WatchAlone route={route} signedIn={!!user} />;
  const sharedMatch = /^shared\/([\w-]+)$/.exec(route);
  const inviteMatch = /^invite\/([\w-]+)$/.exec(route);
  // A share link's preview is readable without an account; an invitation opens sign-up.
  if (user === null) return sharedMatch ? <SharedTemplate token={sharedMatch[1]} /> : <Login invite={inviteMatch?.[1]} />;
  // What went wrong, wherever you are.
  const popup = notice ? (
    <div className={`toast ${notice.kind}`} role="status">
      {notice.text}
    </div>
  ) : null;
  // The server console is a page of its own, without the sidebar.
  if (route === "server" || route.startsWith("server/"))
    return (
      <>
        <ServerConsole section={route.split("/")[1] ?? "overview"} />
        {popup}
      </>
    );

  let main: React.ReactNode;
  const botMatch = /^bots\/([\w-]+)(?:\/threads\/([^/]+))?$/.exec(page);
  const botSettings = /^bots\/([\w-]+)\/settings(?:\/(channels))?$/.exec(page);
  if (botSettings) main = <BotPage key={page} botId={botSettings[1]} tab={botSettings[2] === "channels" ? "channels" : "general"} />;
  else if (botMatch) {
    const threadId = botMatch[2] ? decodeURIComponent(botMatch[2]) : "main";
    main = <Chat key={`${botMatch[1]}|${threadId}`} botId={botMatch[1]} threadId={threadId} />;
  } else if (page === "share" || page.startsWith("share?")) main = <Share key={page} query={page.slice(6)} />;
  else if (sharedMatch) main = <SharedTemplate key={sharedMatch[1]} token={sharedMatch[1]} />;
  else if (page === "templates") main = <Templates />;
  else if (page === "vault") main = <VaultPage />;
  else if (inviteMatch)
    main = <div className="empty-main">You are signed in already. Sign out to use this invitation for a new account.</div>;
  else main = <Welcome onNewBot={() => setNewBot(true)} />;

  // A bot's chat in a window of its own: no list of bots, and nothing that opens one.
  if (ALONE)
    return (
      <div className="app alone">
        <main className="main">{main}</main>
        {popup}
      </div>
    );

  // On a phone, your bots are the first screen; anything else takes the whole screen, with a way back to them.
  const home = phone && !page;
  const classes = ["app", phone ? "phone" : collapsed ? "collapsed" : "", home ? "home" : ""];
  return (
    <div className={classes.filter(Boolean).join(" ")}>
      {!phone || home ? (
        <Sidebar
          route={route}
          phone={phone}
          collapsed={collapsed && !phone}
          onToggle={() => {
            localStorage.setItem("openbot.sidebar", collapsed ? "full" : "rail");
            setCollapsed(!collapsed);
          }}
          onNewBot={() => setNewBot(true)}
        />
      ) : null}
      {home ? null : <main className="main">{main}</main>}
      {/* After the page: what comes later wins where a top row moves the Mac window. */}
      {/* A chat has its own way back (Chat.tsx). */}
      {phone && !home && !botMatch ? (
        <div className="phone-bar">
          <a href="#/" className="float-btn" aria-label="Back to your bots">
            <Icon name="back" />
          </a>
        </div>
      ) : null}
      {newBot ? <NewBot onClose={() => setNewBot(false)} /> : null}
      {inSettings ? (
        <Settings
          section={route === "computers" ? "computers" : route.slice("settings/".length) || undefined}
          onClose={() => {
            location.hash = behind.current ? `#/${behind.current}` : "#/";
          }}
        />
      ) : null}
      {popup}
    </div>
  );
}

function Welcome({ onNewBot }: { onNewBot: () => void }) {
  return (
    <div className="welcome">
      <h1>Put a bot to work.</h1>
      <ol className="steps">
        <li>
          <strong>Create a bot.</strong> Give it a name; it works on one of your computers, and you can move it to another later.{" "}
          <button type="button" className="link" onClick={onNewBot}>
            Create a bot
          </button>
        </li>
        <li>
          <strong>Tell it what to do.</strong> It runs commands, edits files, remembers what matters and can work on a schedule.
        </li>
      </ol>
      <p className="muted">
        Bots work on your own computers. The OpenBot desktop app makes the computer it runs on one of them; for a server,{" "}
        <a href="#/computers">add a computer</a>.
      </p>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
