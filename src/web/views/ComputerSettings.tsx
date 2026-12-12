import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { api, errorText } from "../../client/api.ts";
import { needsCount } from "../../client/computer-parts.ts";
import { loadTabs, toast, useStore } from "../../client/store.ts";
import { timeAgo } from "../../client/transcript.ts";
import type { BotDTO, ComputerDTO } from "../../shared/api.ts";
import type { AcpAgentInfo, Part } from "../../shared/protocol.ts";
import { Icon } from "../icons.tsx";
import { bridge, useThisComputer } from "../this-computer.ts";
import { copy, Field, Modal, osLabel } from "../ui.tsx";

const BROWSERS = { chrome: "Google Chrome", msedge: "Microsoft Edge", chromium: "Chromium" };

/** "used by Writer and Ops" */
function usedBy(bots: BotDTO[]): string {
  if (bots.length === 0) return "no bots";
  const names = bots.map((b) => b.name);
  return `used by ${names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0]}`;
}

function summaryOf(c: ComputerDTO, bots: BotDTO[]): string {
  const os = c.platform ? osLabel({ platform: c.platform, arch: null }) : "";
  return [c.online ? "Online" : c.lastSeen ? `Offline, last seen ${timeAgo(c.lastSeen)}` : "Not connected yet", os, usedBy(bots)]
    .filter(Boolean)
    .join(", ");
}

/** One of several computers, on one line; it opens in place. */
export function ComputerLine({ computer: c, bots, onOpen }: { computer: ComputerDTO; bots: BotDTO[]; onOpen: () => void }) {
  const needs = c.online ? needsCount(c) : 0;
  return (
    <div className="card computer-line">
      <button type="button" className="card-row action" aria-expanded={false} onClick={onOpen}>
        <span className={c.online ? "row-icon on" : "row-icon"}>
          <Icon name="monitor" />
        </span>
        <span className="row-text">
          {c.name}
          <span className="row-hint">{summaryOf(c, bots)}</span>
        </span>
        {needs ? <span className="part-note">{needs === 1 ? "1 thing needs you" : `${needs} things need you`}</span> : null}
        <span className="part-chevron">
          <Icon name="chevron" size={16} />
        </span>
      </button>
    </div>
  );
}

/** A computer's three parts, each with its switch, what is missing and how to fix it (the canvas's "A bot's computer"). */
export function ComputerDetails({
  computer: c,
  bots,
  asked,
  onClose,
}: {
  computer: ComputerDTO;
  bots: BotDTO[];
  /** You came for this one (from a bot's card): it is brought into view. */
  asked?: boolean;
  onClose?: () => void;
}) {
  const ref = useRef<HTMLElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when it opens
  useEffect(() => {
    if (asked) ref.current?.scrollIntoView({ block: "start" });
  }, []);
  const here = useThisComputer()?.computerId === c.id;
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState(c.name);
  useEffect(() => setName(c.name), [c.name]);
  // What it can do is looked at again when someone comes to see.
  useEffect(() => {
    if (c.online) void api.post(`/api/computers/${c.id}/checks`, {}).catch(() => {});
  }, [c.id, c.online]);

  const rename = (e: FormEvent) => {
    e.preventDefault();
    setNaming(false);
    if (!name.trim() || name === c.name) return setName(c.name);
    api.patch(`/api/computers/${c.id}`, { name }).catch((err) => toast(errorText(err)));
  };
  const remove = async () => {
    const note = bots.length ? ` ${bots.length} bot(s) bound to it will have no computer.` : "";
    if (!confirm(`Remove ${c.name}? Its agent is disconnected and must join again to come back.${note}`)) return;
    await api.del(`/api/computers/${c.id}`).catch((err) => toast(errorText(err)));
  };

  return (
    <section ref={ref} className="computer-set" aria-label={c.name}>
      <div className="computer-head">
        <span className={c.online ? "row-icon on" : "row-icon"}>
          <Icon name="monitor" />
        </span>
        {naming ? (
          <form className="row-text" onSubmit={rename}>
            <input
              aria-label="Computer name"
              // biome-ignore lint/a11y/noAutofocus: opened by pressing Rename
              autoFocus
              value={name}
              maxLength={64}
              onChange={(e) => setName(e.target.value)}
              onBlur={rename}
            />
          </form>
        ) : (
          <span className="row-text">
            <strong>{c.name}</strong>
            <span className="row-hint">{summaryOf(c, bots)}</span>
          </span>
        )}
        <button type="button" className="pill" onClick={() => setNaming(true)}>
          Rename
        </button>
        {onClose ? (
          <button type="button" className="round-icon plain" aria-label={`Fold ${c.name}`} aria-expanded={true} onClick={onClose}>
            <span className="part-chevron open">
              <Icon name="chevron" size={16} />
            </span>
          </button>
        ) : null}
      </div>
      <DesktopPart computer={c} here={here} />
      <BrowserPart computer={c} bots={bots} />
      <AgentsPart computer={c} here={here} />
      <div className="computer-foot">
        <span>
          {c.agentVersion ? `OpenBot agent ${c.agentVersion}` : "Its agent has not connected yet"}
          {c.hostname ? `, as ${c.username ?? "?"} on ${c.hostname}` : ""}
        </span>
        <button type="button" className="pill danger" onClick={remove}>
          Remove computer
        </button>
      </div>
    </section>
  );
}

/** A part's card: its switch, and its rows while it is on. */
function PartCard({
  computer: c,
  part,
  icon,
  name,
  about,
  children,
}: {
  computer: ComputerDTO;
  part: Part;
  icon: string;
  name: string;
  about: string;
  children: ReactNode;
}) {
  const on = !c.off.includes(part);
  const [busy, setBusy] = useState(false);
  const toggle = async () => {
    setBusy(true);
    await api.patch(`/api/computers/${c.id}`, { parts: { [part]: !on } }).catch((err) => toast(errorText(err)));
    setBusy(false);
  };
  return (
    <div className="card part-card">
      <div className="card-row">
        <span className="row-icon">
          <Icon name={icon} />
        </span>
        <span className="row-text">
          {name}
          <span className="row-hint">{about}</span>
        </span>
        <button type="button" className="switch" role="switch" aria-checked={on} aria-label={name} disabled={busy} onClick={toggle} />
      </div>
      {on ? children : null}
    </div>
  );
}

function PartLine({
  dot,
  name,
  hint,
  need,
  children,
}: {
  dot: string | null;
  name: string;
  hint?: string;
  need?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="card-row part-row">
      {dot === null ? null : <span className={`part-dot ${dot}`} aria-hidden="true" />}
      <span className="row-text">
        {name}
        {hint ? <span className={need ? "row-hint need" : "row-hint"}>{hint}</span> : null}
      </span>
      {children}
    </div>
  );
}

/** Asks a computer to look again at what it has (a screen's programs, a browser's libraries). */
const lookAgain = (c: ComputerDTO) => void api.post(`/api/computers/${c.id}/checks`, {}).catch(() => {});

function DesktopPart({ computer: c, here }: { computer: ComputerDTO; here: boolean }) {
  const d = c.capabilities.desktop;
  /** Without a screen: a Linux server gets one of OpenBot's own, which is not there or did not start. */
  const own = c.capabilities.ownScreen;
  /** The programs the window names, kept while it is open: they are found while it still shows. */
  const [adding, setAdding] = useState<string[] | null>(null);
  const mac = c.platform === "darwin";
  const row = (name: string, which: "screen" | "input", allowed: boolean, about?: string) => (
    <PartLine
      dot={allowed ? "" : "need"}
      name={name}
      need={!allowed}
      hint={
        allowed
          ? about
          : mac
            ? "Turn it on for OpenBot in System Settings"
            : which === "screen"
              ? "It does not let OpenBot see it"
              : "It does not let OpenBot use them"
      }
    >
      {allowed ? (
        <span className="part-note">Allowed</span>
      ) : mac && here && bridge?.openPermission ? (
        <button type="button" className="pill" onClick={() => void bridge?.openPermission?.(which)}>
          Open System Settings
        </button>
      ) : null}
    </PartLine>
  );
  return (
    <PartCard computer={c} part="desktop" icon="pointer" name="Desktop" about="Bots use its apps; you watch and take over">
      {d ? (
        <>
          {row("Mouse and keyboard", "input", d.input)}
          {row(
            mac ? "Screen recording" : "Screen",
            "screen",
            d.screen,
            d.own ? `OpenBot's own, ${d.width} × ${d.height}, kept in memory` : undefined,
          )}
        </>
      ) : own?.state === "failed" ? (
        <PartLine dot="need" name="Its screen did not start" need hint={own.reason}>
          <button type="button" className="pill" onClick={() => lookAgain(c)}>
            Try again
          </button>
        </PartLine>
      ) : own?.state === "missing" ? (
        <PartLine
          dot="off"
          name="This computer has no screen"
          hint={
            own.known
              ? "OpenBot can give it one of its own, kept in memory"
              : `Install ${own.lacks.join(" and ")} there; the screen then starts by itself`
          }
        >
          {own.known ? (
            <button type="button" className="pill" onClick={() => setAdding(own.lacks)}>
              Add a screen
            </button>
          ) : null}
        </PartLine>
      ) : (
        <PartLine dot="off" name={c.platform ? "This computer has no screen" : "Not known yet"} />
      )}
      {adding ? (
        <CommandDialog
          title={`A screen for ${c.name}`}
          text={`Run this on ${c.name}. It installs what is missing from the system's packages (${adding.join(" and ")}) and asks for your password there. OpenBot then starts a screen of its own.`}
          command="openbot-computer install-packages"
          onClose={() => {
            setAdding(null);
            lookAgain(c);
          }}
        />
      ) : null}
    </PartCard>
  );
}

function BrowserPart({ computer: c, bots }: { computer: ComputerDTO; bots: BotDTO[] }) {
  const tabs = useStore((s) => s.tabs);
  const ids = bots.map((b) => b.id).join();
  useEffect(() => {
    for (const id of ids.split(",").filter(Boolean)) loadTabs(id).catch(() => {});
  }, [ids]);
  const b = c.capabilities.browser;
  /** Without a browser of its own: OpenBot's is on its way, could not be fetched, or cannot start. */
  const own = c.capabilities.ownBrowser;
  const [installing, setInstalling] = useState(false);
  const known = bots.filter((x) => tabs[x.id] !== undefined);
  const open = c.capabilities.tabs
    ? known
        .map((x) => {
          const n = tabs[x.id]?.length;
          return `${x.name} ${n === undefined ? "not open" : n === 1 ? "1 tab" : `${n} tabs`}`;
        })
        .join(", ")
    : "";
  return (
    <PartCard computer={c} part="browser" icon="globe" name="Browser" about="Each bot has a Chrome of its own, without a window">
      {b ? (
        // The browser OpenBot brought is named as what it is.
        <PartLine dot="" name={[b.own ? "Chrome for Testing" : BROWSERS[b.engine], b.version].filter(Boolean).join(" ")}>
          {open ? <span className="part-note part-who">{open}</span> : null}
        </PartLine>
      ) : own?.state === "getting" ? (
        <PartLine
          dot="off"
          name={`Getting a browser for bots… ${own.percent}%`}
          hint="Chrome for Testing, fetched once and kept in OpenBot's folder"
        />
      ) : own?.state === "failed" ? (
        <PartLine dot="need" name="Could not get a browser" need hint={own.reason}>
          <button type="button" className="pill" onClick={() => lookAgain(c)}>
            Try again
          </button>
        </PartLine>
      ) : own?.state === "lacks" ? (
        <PartLine
          dot="need"
          name="Chrome cannot start here"
          need
          hint={
            own.known
              ? "This system lacks libraries it needs"
              : "This system lacks libraries it needs. Install them there; the browser is then found by itself"
          }
        >
          {own.known ? (
            <button type="button" className="pill" onClick={() => setInstalling(true)}>
              Install
            </button>
          ) : null}
        </PartLine>
      ) : (
        <PartLine dot="need" name="No Chrome, Edge or Chromium found" need hint="Install one there; it is found by itself" />
      )}
      {installing ? (
        <CommandDialog
          title="Libraries for Chrome"
          text={`Run this on ${c.name}. It installs the libraries and fonts Chrome needs from the system's packages and asks for your password there. The browser is then found by itself.`}
          command="openbot-computer install-packages"
          onClose={() => {
            setInstalling(false);
            lookAgain(c);
          }}
        />
      ) : null}
    </PartCard>
  );
}

const STANDS: Record<AcpAgentInfo["status"], { dot: string; hint: string; note?: string }> = {
  ready: { dot: "", hint: "Signed in on this computer", note: "Ready" },
  "sign-in": { dot: "need", hint: "Not signed in" },
  failed: { dot: "need", hint: "Does not start" },
  checking: { dot: "off", hint: "Started to see how it stands", note: "Checking" },
  unchecked: { dot: "off", hint: "Not checked" },
  new: { dot: "off", hint: "Not used yet: it downloads when first used" },
  missing: { dot: "off", hint: "Not installed" },
};

function AgentsPart({ computer: c, here }: { computer: ComputerDTO; here: boolean }) {
  const [busy, setBusy] = useState("");
  const [adding, setAdding] = useState(false);
  const [command, setCommand] = useState<{ title: string; text: string; command: string } | null>(null);
  const local = here && bridge?.agent ? bridge.agent : null;

  const check = (id: string) => void api.post(`/api/computers/${c.id}/checks`, { agent: id }).catch((err) => toast(errorText(err)));
  const signIn = (a: AcpAgentInfo) => {
    if (local) return void local({ action: "sign-in", id: a.id }).then((r) => r.error && toast(r.error));
    setCommand({
      title: `Sign in to ${a.name}`,
      text: `Run this on ${c.name}. It opens the sign-in page there.`,
      command: `openbot-computer agents sign-in ${a.id}`,
    });
  };
  const install = async (a: AcpAgentInfo) => {
    if (!local) {
      return setCommand({
        title: `Install ${a.name}`,
        text: `Run this on ${c.name}. It needs Node.js there.`,
        command: `openbot-computer agents install ${a.id}`,
      });
    }
    setBusy(a.id);
    const r = await local({ action: "install", id: a.id }).catch((err) => ({ error: errorText(err) }));
    setBusy("");
    if (r.error) toast(r.error);
  };
  const add = () => {
    if (local) return setAdding(true);
    setCommand({
      title: "Add an agent",
      text: `Run this on ${c.name}, with its name and the command that starts it. It runs as you: add only programs you trust.`,
      command: 'openbot-computer agents add Goose "goose acp"',
    });
  };

  return (
    <PartCard computer={c} part="agents" icon="agent" name="Agents" about="Coding agents on this computer that bots may give work to">
      {c.capabilities.acp.map((a) => {
        const s = STANDS[a.status];
        const hint = a.status === "failed" && a.detail ? a.detail : s.hint;
        return (
          <PartLine
            key={a.id}
            dot={s.dot}
            name={a.name}
            hint={a.id === "claude" && a.status !== "failed" ? `Claude Agent SDK. ${hint}` : hint}
            need={a.status === "failed"}
          >
            {s.note ? <span className="part-note">{s.note}</span> : null}
            {a.status === "sign-in" ? (
              <button type="button" className="pill" onClick={() => signIn(a)}>
                Sign in
              </button>
            ) : a.status === "missing" ? (
              <button type="button" className="pill" disabled={busy === a.id} onClick={() => void install(a)}>
                {busy === a.id ? "Installing" : "Install"}
              </button>
            ) : a.status === "failed" || a.status === "new" || a.status === "unchecked" ? (
              <button type="button" className="pill" disabled={!c.online} onClick={() => check(a.id)}>
                Check
              </button>
            ) : null}
          </PartLine>
        );
      })}
      <div className="card-row part-row">
        <span className="row-text row-hint">Any other agent that speaks ACP</span>
        <button type="button" className="pill" onClick={add}>
          Add an agent
        </button>
      </div>
      {adding && local ? <AddAgent computer={c} add={local} onClose={() => setAdding(false)} /> : null}
      {command ? <CommandDialog {...command} onClose={() => setCommand(null)} /> : null}
    </PartCard>
  );
}

/** Any other agent that speaks ACP: its name and the command that starts it. */
function AddAgent({
  computer: c,
  add,
  onClose,
}: {
  computer: ComputerDTO;
  add: NonNullable<NonNullable<typeof bridge>["agent"]>;
  onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [command, setCommand] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const r = await add({ action: "add", name: name.trim(), command: command.trim() }).catch((err) => ({ error: errorText(err) }));
    setBusy(false);
    if (r.error) setError(r.error);
    else onClose();
  };
  return (
    <Modal title="Add an agent" onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <Field label="Name">
          <input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="Goose" />
        </Field>
        <Field label="Command that starts it">
          <input
            className="mono"
            value={command}
            maxLength={500}
            spellCheck={false}
            autoCapitalize="off"
            onChange={(e) => setCommand(e.target.value)}
            placeholder="goose acp"
          />
        </Field>
        <p className="field-hint">It runs on {c.name}, as you. Add only programs you trust.</p>
        {error ? <p className="error-text">{error}</p> : null}
        <div className="row-buttons end">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={busy || !name.trim() || !command.trim()}>
            Add
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** What to run on a computer, seen from another device: a program is never added from far away. */
export function CommandDialog({ title, text, command, onClose }: { title: string; text: string; command: string; onClose: () => void }) {
  return (
    <Modal title={title} onClose={onClose}>
      <div className="stack">
        <p>{text}</p>
        <div className="command-line">
          <code>{command}</code>
          <button type="button" className="pill small" onClick={() => copy(command)}>
            Copy
          </button>
        </div>
        <div className="row-buttons end">
          <button type="button" className="primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </Modal>
  );
}
