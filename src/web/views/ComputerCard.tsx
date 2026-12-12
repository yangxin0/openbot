import { type ReactNode, useEffect, useState } from "react";
import { api, errorText } from "../../client/api.ts";
import {
  type AgentState,
  agentStates,
  agentsState,
  backOnline,
  browserState,
  desktopState,
  type PartState,
  siteMark,
  tabNeed,
  tabTitle,
} from "../../client/computer-parts.ts";
import { loadAgentRuns, loadTabs, patchBot, toast, useStore } from "../../client/store.ts";
import { timeAgo } from "../../client/transcript.ts";
import type { BotDTO, ComputerDTO } from "../../shared/api.ts";
import type { AcpAgentInfo, Part } from "../../shared/protocol.ts";
import { Icon } from "../icons.tsx";
import { bridge, useThisComputer } from "../this-computer.ts";
import { BotMark, Menu } from "../ui.tsx";
import { CommandDialog } from "./ComputerSettings.tsx";
import { PairDialog } from "./Computers.tsx";

/** Opens the view on a part: a tab of the browser, or an agent. */
export type Watch = (part: Part, at?: { tab?: string; agent?: string }) => void;

const NO_TABS: never[] = [];

/** The computer behind a bot: its desktop, its browser's tabs and its coding agents (the canvas's "A bot's computer"). */
export function ComputerCard({ bot, onWatch }: { bot: BotDTO; onWatch: Watch }) {
  const computer = useStore((s) => s.computers.find((c) => c.id === bot.computerId));
  return (
    <div className="card parts-card">
      <div className="card-row">
        <span className={computer?.online ? "row-icon on" : "row-icon"}>
          <Icon name="monitor" />
        </span>
        <span className="row-text">
          {computer ? computer.name : "No computer"}
          <span className="row-hint">
            {computer
              ? computer.online
                ? "Online"
                : `Offline, last seen ${timeAgo(computer.lastSeen)}`
              : "It can chat but not run commands"}
          </span>
        </span>
        <ChangeComputer bot={bot} label={computer ? "Change" : "Choose"} />
      </div>
      {computer?.online ? <Parts bot={bot} computer={computer} onWatch={onWatch} /> : null}
      {computer && !computer.online ? (
        <div className="card-row">
          <span className="row-text row-hint">{backOnline(computer)}</span>
        </div>
      ) : null}
    </div>
  );
}

function Parts({ bot, computer: c, onWatch }: { bot: BotDTO; computer: ComputerDTO; onWatch: Watch }) {
  const tabs = useStore((s) => s.tabs[bot.id]);
  const runs = useStore((s) => s.agentRuns[c.id]);
  const approvals = useStore((s) => s.approvals);
  const here = useThisComputer()?.computerId === c.id;
  useEffect(() => {
    loadTabs(bot.id).catch(() => {});
  }, [bot.id]);
  useEffect(() => {
    loadAgentRuns(c.id).catch(() => {});
  }, [c.id]);
  const [opening, setOpening] = useState(false);
  const [command, setCommand] = useState<AcpAgentInfo | null>(null);

  const desktop = desktopState(c);
  const browser = browserState(c, tabs);
  const states = agentStates(c, bot, runs ?? NO_TABS, approvals);
  const agents = agentsState(c, states);
  /** The bot handed a step over in its browser: the tab it is on waits for you. */
  const handed = approvals.some((a) => a.group === "handoff" && a.botId === bot.id && a.input.screen !== "desktop");

  const open = async () => {
    setOpening(true);
    try {
      await api.post(`/api/bots/${bot.id}/browser`);
      onWatch("browser");
    } catch (err) {
      toast(errorText(err));
    } finally {
      setOpening(false);
    }
  };
  const settings = `#/settings/computers/${c.id}`;
  const fix = () => {
    const d = c.capabilities.desktop;
    if (here && d && bridge?.openPermission) void bridge.openPermission(d.screen ? "input" : "screen");
    else location.hash = settings;
  };
  const agentClick = (s: AgentState) => {
    if (s.kind === "needs" && s.agent.status === "sign-in") {
      if (here && bridge?.agent) void bridge.agent({ action: "sign-in", id: s.agent.id });
      else setCommand(s.agent);
    } else if (s.kind === "needs") location.hash = settings;
    else onWatch("agents", { agent: s.agent.id });
  };

  return (
    <>
      <PartRow icon="pointer" name="Desktop" state={desktop}>
        {desktop.action === "watch" ? (
          <button type="button" className="pill" aria-label="Watch the desktop" onClick={() => onWatch("desktop")}>
            <Icon name="eye" size={16} /> Watch
          </button>
        ) : desktop.action === "fix" ? (
          <button type="button" className="pill" onClick={fix}>
            Fix
          </button>
        ) : desktop.action === "add" ? (
          <a className="pill" href={settings}>
            Add
          </a>
        ) : null}
      </PartRow>
      {tabs && !browser.action && !browser.need && !c.off.includes("browser") ? (
        <Fold icon="globe" name="Browser" state={browser}>
          {tabs.map((t) => {
            const mark = siteMark(t.url);
            const need = tabNeed(t) || (handed && t.active ? "Asks you" : "");
            return (
              <li key={t.id}>
                <button type="button" onClick={() => onWatch("browser", t.active ? {} : { tab: t.id })}>
                  <span className="site-mark" style={{ background: mark.color }} aria-hidden="true">
                    {mark.letter}
                  </span>
                  <span className="part-cut">{tabTitle(t)}</span>
                  {t.active ? (
                    <span className="part-note">
                      <BotMark bot={bot} size={16} still decorative />
                      Here
                    </span>
                  ) : null}
                  {need ? (
                    <span className="part-note need">
                      <span className="part-dot need" aria-hidden="true" />
                      {need}
                    </span>
                  ) : null}
                </button>
              </li>
            );
          })}
        </Fold>
      ) : (
        <PartRow icon="globe" name="Browser" state={browser}>
          {browser.action === "open" ? (
            <button type="button" className="pill" disabled={opening} onClick={open}>
              {opening ? "Opening" : "Open"}
            </button>
          ) : browser.action === "fix" ? (
            <a className="pill" href={settings}>
              Fix
            </a>
          ) : browser.action === "watch" ? (
            <button type="button" className="pill" aria-label="Watch the browser" onClick={() => onWatch("browser")}>
              <Icon name="eye" size={16} /> Watch
            </button>
          ) : null}
        </PartRow>
      )}
      {states.length && !c.off.includes("agents") ? (
        <Fold icon="agent" name="Agents" state={agents}>
          {states.map((s) => {
            const need = s.kind === "asks" || s.kind === "needs";
            const still = s.kind === "checking" || (s.kind === "new" && !s.run);
            const inside = (
              <>
                <span className={`part-dot ${need ? "need" : still ? "off" : s.kind === "working" ? "busy" : ""}`} aria-hidden="true" />
                <span className="part-cut">{s.run ? `${s.agent.name}: ${lower(s.run.title)}` : s.agent.name}</span>
                <span className={need ? "part-note need" : "part-note"}>{s.label}</span>
              </>
            );
            return (
              <li key={s.agent.id}>
                {s.kind === "checking" ? (
                  <div className="part-line">{inside}</div>
                ) : (
                  <button type="button" onClick={() => agentClick(s)}>
                    {inside}
                  </button>
                )}
              </li>
            );
          })}
        </Fold>
      ) : (
        <PartRow icon="agent" name="Agents" state={agents}>
          {agents.action === "add" ? (
            <a className="pill" href={settings}>
              Add
            </a>
          ) : null}
        </PartRow>
      )}
      {command ? (
        <CommandDialog
          title={`Sign in to ${command.name}`}
          text={`Run this on ${c.name}. It opens the sign-in page there.`}
          command={`openbot-computer agents sign-in ${command.id}`}
          onClose={() => setCommand(null)}
        />
      ) : null}
    </>
  );
}

const lower = (s: string) => (/^[A-Z][a-z]/.test(s) ? s[0].toLowerCase() + s.slice(1) : s);

function PartText({ name, state }: { name: string; state: PartState }) {
  return (
    <span className="row-text">
      {name}
      <span className={state.need ? "row-hint need" : "row-hint"}>{state.text || " "}</span>
    </span>
  );
}

function PartRow({ icon, name, state, children }: { icon: string; name: string; state: PartState; children?: ReactNode }) {
  return (
    <div className="card-row">
      <span className="row-icon">
        <Icon name={icon} />
      </span>
      <PartText name={name} state={state} />
      {children}
    </div>
  );
}

/** A part with a list under it; which are open is remembered on this device. */
function Fold({ icon, name, state, children }: { icon: string; name: string; state: PartState; children: ReactNode }) {
  const key = `openbot.part.${name}`;
  const [open, setOpen] = useState(() => localStorage.getItem(key) !== "closed");
  const toggle = () => {
    localStorage.setItem(key, open ? "closed" : "open");
    setOpen(!open);
  };
  return (
    <div className="part-fold">
      <button type="button" className="card-row action" aria-expanded={open} onClick={toggle}>
        <span className="row-icon">
          <Icon name={icon} />
        </span>
        <PartText name={name} state={state} />
        <span className={open ? "part-chevron open" : "part-chevron"}>
          <Icon name="chevron" size={16} />
        </span>
      </button>
      {open ? <ul className="part-list">{children}</ul> : null}
    </div>
  );
}

/** Which computer the bot works on: a menu under "Change". */
function ChangeComputer({ bot, label }: { bot: BotDTO; label: string }) {
  const computers = useStore((s) => s.computers);
  const [open, setOpen] = useState(false);
  const [pairing, setPairing] = useState(false);
  const pick = (id: string | null) => {
    if (id !== bot.computerId) void patchBot(bot, { computerId: id });
  };
  return (
    <span className="menu-anchor">
      <button type="button" className="pill" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        {label}
      </button>
      {open ? (
        <Menu onClose={() => setOpen(false)} align="right">
          {computers.map((c) => (
            <button key={c.id} type="button" role="menuitemradio" aria-checked={c.id === bot.computerId} onClick={() => pick(c.id)}>
              <span className={c.online ? "part-dot" : "part-dot off"} aria-hidden="true" />
              <span className="part-cut">{c.name}</span>
              {c.id === bot.computerId ? <Icon name="check" size={16} /> : c.online ? null : <span className="part-note">Offline</span>}
            </button>
          ))}
          <button type="button" role="menuitemradio" aria-checked={bot.computerId === null} onClick={() => pick(null)}>
            <span className="part-cut">No computer (chat only)</span>
            {bot.computerId === null ? <Icon name="check" size={16} /> : null}
          </button>
          <button type="button" role="menuitem" onClick={() => setPairing(true)}>
            <span className="part-cut">Add a computer</span>
          </button>
        </Menu>
      ) : null}
      {pairing ? <PairDialog forBot={bot.name} onJoined={(c) => pick(c.id)} onClose={() => setPairing(false)} /> : null}
    </span>
  );
}
