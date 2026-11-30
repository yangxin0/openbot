import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { errorText } from "./api.ts";
import { loadSession, toast, useStore } from "./store.ts";
import { Chat } from "./views/Chat.tsx";
import { Computers } from "./views/Computers.tsx";
import { GroupChat, NewGroup } from "./views/GroupChat.tsx";
import { Login } from "./views/Login.tsx";
import { NewBot } from "./views/NewBot.tsx";
import { Settings } from "./views/Settings.tsx";
import { Sidebar } from "./views/Sidebar.tsx";
import { SharedTemplate, Templates } from "./views/Templates.tsx";
import { VaultPage } from "./views/Vault.tsx";

const readRoute = () => location.hash.replace(/^#\/?/, "");

/** Hash routes: #/bots/<id>, #/computers, #/settings. */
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
  const computers = useStore((s) => s.computers);
  const notice = useStore((s) => s.toast);
  const route = useRoute();
  const [newBot, setNewBot] = useState(false);
  const [newGroup, setNewGroup] = useState(false);

  useEffect(() => {
    loadSession().catch((err) => toast(errorText(err)));
  }, []);

  // With no route, open the first bot.
  useEffect(() => {
    if (user && !route && bots.length) location.hash = `#/bots/${bots[0].id}`;
  }, [user, route, bots]);

  if (user === undefined) return <div className="boot">OpenBot</div>;
  const sharedMatch = /^shared\/([\w-]+)$/.exec(route);
  // A share link's preview is readable without an account.
  if (user === null) return sharedMatch ? <SharedTemplate token={sharedMatch[1]} /> : <Login />;

  let main: React.ReactNode;
  const botMatch = /^bots\/([\w-]+)(?:\/threads\/([^/]+))?$/.exec(route);
  const chatMatch = /^chats\/([\w-]+)$/.exec(route);
  if (botMatch) {
    const threadId = botMatch[2] ? decodeURIComponent(botMatch[2]) : "main";
    main = <Chat key={`${botMatch[1]}|${threadId}`} botId={botMatch[1]} threadId={threadId} />;
  } else if (chatMatch) main = <GroupChat key={chatMatch[1]} chatId={chatMatch[1]} />;
  else if (sharedMatch) main = <SharedTemplate key={sharedMatch[1]} token={sharedMatch[1]} />;
  else if (route === "templates") main = <Templates />;
  else if (route === "vault") main = <VaultPage />;
  else if (route === "computers") main = <Computers />;
  else if (route === "settings") main = <Settings />;
  else main = <Welcome hasComputers={computers.length > 0} onNewBot={() => setNewBot(true)} />;

  return (
    <div className="app">
      <Sidebar route={route} onNewBot={() => setNewBot(true)} onNewGroup={() => setNewGroup(true)} />
      <main className="main">{main}</main>
      {newBot ? <NewBot onClose={() => setNewBot(false)} /> : null}
      {newGroup ? <NewGroup onClose={() => setNewGroup(false)} /> : null}
      {notice ? (
        <div className={`toast ${notice.kind}`} role="status">
          {notice.text}
        </div>
      ) : null}
    </div>
  );
}

function Welcome({ hasComputers, onNewBot }: { hasComputers: boolean; onNewBot: () => void }) {
  return (
    <div className="welcome">
      <h1>Put a bot to work on one of your computers.</h1>
      <ol className="steps">
        <li className={hasComputers ? "done" : undefined}>
          <strong>Connect a computer.</strong> Run one command on your laptop, a home server or a cloud VM.{" "}
          <a href="#/computers">Add a computer</a>
        </li>
        <li>
          <strong>Create a bot and bind it to that computer.</strong> Each bot works in its own folder there.{" "}
          <button type="button" className="link" onClick={onNewBot}>
            Create a bot
          </button>
        </li>
        <li>
          <strong>Tell it what to do.</strong> It runs commands, edits files, remembers what matters and can work on a schedule.
        </li>
      </ol>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
