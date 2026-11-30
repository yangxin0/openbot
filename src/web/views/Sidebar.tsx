import { useMemo } from "react";
import type { BotDTO, ComputerDTO } from "../../shared/api.ts";
import { useStore } from "../store.ts";
import { BotMark, Led, osLabel } from "../ui.tsx";

interface Group {
  computer: ComputerDTO | null;
  bots: BotDTO[];
}

export function Sidebar({ route, onNewBot }: { route: string; onNewBot: () => void }) {
  const bots = useStore((s) => s.bots);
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
        <a href="#/settings" className={route === "settings" ? "active" : undefined}>
          Settings
        </a>
      </div>
    </nav>
  );
}
