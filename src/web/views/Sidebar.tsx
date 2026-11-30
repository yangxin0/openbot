import { useMemo } from "react";
import type { BotDTO, ComputerDTO } from "../../shared/api.ts";
import { useStore } from "../store.ts";
import { BotMark, Led, osLabel } from "../ui.tsx";

interface Group {
  computer: ComputerDTO | null;
  bots: BotDTO[];
}

export function Sidebar({ route, onNewBot, onNewGroup }: { route: string; onNewBot: () => void; onNewGroup: () => void }) {
  const bots = useStore((s) => s.bots);
  const chats = useStore((s) => s.chats);
  const computers = useStore((s) => s.computers);
  const approvals = useStore((s) => s.approvals);
  const live = useStore((s) => s.live);

  // Bots sit under the computer they are bound to; that binding is the point of OpenBot.
  const groups = useMemo<Group[]>(() => {
    const list: Group[] = computers.map((c) => ({ computer: c, bots: bots.filter((b) => b.computerId === c.id) }));
    const unbound = bots.filter((b) => !b.computerId || !computers.some((c) => c.id === b.computerId));
    if (unbound.length) list.push({ computer: null, bots: unbound });
    return list;
  }, [bots, computers]);

  const waiting = useMemo(() => {
    const m = new Map<string, number>();
    for (const a of approvals) m.set(a.botId, (m.get(a.botId) ?? 0) + 1);
    return m;
  }, [approvals]);

  return (
    <nav className="sidebar" aria-label="Bots and computers">
      <div className="brand">
        <span className="wordmark">OpenBot</span>
        {!live ? <span className="offline-tag">Reconnecting</span> : null}
      </div>
      <button type="button" className="primary new-bot" onClick={onNewBot}>
        New bot
      </button>

      <div className="machines">
        <section className="groups">
          <div className="section-head">
            <span>Group chats</span>
            <button type="button" className="icon add" aria-label="New group chat" title="New group chat" onClick={onNewGroup}>
              +
            </button>
          </div>
          {chats.length ? (
            <ul className="bot-list group-list">
              {chats.map((c) => {
                const active = route === `chats/${c.id}`;
                const members = c.memberIds.map((id) => bots.find((b) => b.id === id)).filter((b): b is BotDTO => !!b);
                const busy = members.some((b) => b.activeThread === `chat:${c.id}`);
                const cards = approvals.filter((a) => a.threadId === `chat:${c.id}`).length;
                return (
                  <li key={c.id}>
                    <a
                      className={active ? "bot-link active" : "bot-link"}
                      href={`#/chats/${c.id}`}
                      aria-current={active ? "page" : undefined}
                    >
                      <span className="stacked-marks" aria-hidden="true">
                        {members.slice(0, 3).map((b) => (
                          <BotMark key={b.id} name={b.name} color={b.color} size={16} />
                        ))}
                      </span>
                      <span className="bot-name">{c.title}</span>
                      {cards ? (
                        <span className="badge attention" title="Waiting for your approval">
                          {cards}
                        </span>
                      ) : busy ? (
                        <span className="working" title="Working" />
                      ) : null}
                    </a>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="machine-empty">Put several bots in one conversation.</p>
          )}
        </section>

        {groups.map((g) => (
          <section
            key={g.computer?.id ?? "unbound"}
            className={g.computer ? (g.computer.online ? "machine online" : "machine") : "machine unbound"}
          >
            <a className="machine-head" href={g.computer ? "#/computers" : undefined} title={g.computer ? osLabel(g.computer) : undefined}>
              {g.computer ? <Led on={g.computer.online} /> : <span className="led none" aria-hidden="true" />}
              <span className="machine-name">{g.computer ? g.computer.name : "Not bound to a computer"}</span>
            </a>
            {g.bots.length ? (
              <ul className="bot-list">
                {g.bots.map((b) => {
                  const active = route === `bots/${b.id}`;
                  const cards = waiting.get(b.id) ?? 0;
                  return (
                    <li key={b.id}>
                      <a
                        className={active ? "bot-link active" : "bot-link"}
                        href={`#/bots/${b.id}`}
                        aria-current={active ? "page" : undefined}
                      >
                        <BotMark name={b.name} color={b.color} size={20} />
                        <span className="bot-name">{b.name}</span>
                        {cards ? (
                          <span className="badge attention" title="Waiting for your approval">
                            {cards}
                          </span>
                        ) : b.state === "running" ? (
                          <span className="working" title="Working" />
                        ) : null}
                      </a>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="machine-empty">No bots here yet</p>
            )}
          </section>
        ))}
        {groups.length === 0 ? <p className="machine-empty">Add a computer to get started.</p> : null}
      </div>

      <div className="sidebar-foot">
        <a href="#/computers" className={route === "computers" ? "active" : undefined}>
          Computers
        </a>
        <a href="#/templates" className={route === "templates" ? "active" : undefined}>
          Templates
        </a>
        <a href="#/vault" className={route === "vault" ? "active" : undefined}>
          Vault
        </a>
        <a href="#/settings" className={route === "settings" ? "active" : undefined}>
          Settings
        </a>
      </div>
    </nav>
  );
}
