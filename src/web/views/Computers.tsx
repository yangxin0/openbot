import { useEffect, useMemo, useRef, useState } from "react";
import type { ComputerDTO } from "../../shared/api.ts";
import { api, errorText } from "../api.ts";
import { toast, useStore } from "../store.ts";
import { BotMark, copy, Field, Led, Modal, osLabel, timeAgo } from "../ui.tsx";

/**
 * Your computers, in Settings. Like Grok Bot, the rest of the app shows a
 * computer only behind the bot that works on it (its chat header and
 * settings); here you rename, remove and add them.
 */
export function ComputersPanel() {
  const computers = useStore((s) => s.computers);
  const bots = useStore((s) => s.bots);
  const [pairing, setPairing] = useState(false);

  return (
    <div id="computers">
      <p className="section-intro">
        Your bots work on these computers; each bot's details say which one. The OpenBot desktop app makes the computer it runs on one of
        them. Add a server or another machine with one command.
      </p>
      <ThisComputer />
      <div className="card-head-row">
        <h3 className="card-head">Your computers</h3>
        <button type="button" onClick={() => setPairing(true)}>
          Add a computer
        </button>
      </div>
      {computers.length === 0 ? (
        <div className="card">
          <p className="card-empty">No computers yet. Until you add one, bots can chat but not run commands.</p>
        </div>
      ) : (
        <ul className="card computer-list">
          {computers.map((c) => (
            <ComputerRow key={c.id} computer={c} bots={bots.filter((b) => b.computerId === c.id)} />
          ))}
        </ul>
      )}
      {pairing ? <PairDialog onClose={() => setPairing(false)} /> : null}
    </div>
  );
}

interface DesktopState {
  enabled: boolean;
  status: string;
  detail: string;
}
interface DesktopComputer {
  computer(): Promise<DesktopState>;
  setComputer(on: boolean): Promise<void>;
  onComputer(fn: (s: DesktopState) => void): void;
}
/** The desktop app's bridge, when OpenBot runs inside it. */
const desktop = (window as unknown as { openbotDesktop?: Partial<DesktopComputer> }).openbotDesktop;

/** In the desktop app: the state of the computer the app runs on (null elsewhere). */
export function useThisComputer(): DesktopState | null {
  const [state, setState] = useState<DesktopState | null>(null);
  useEffect(() => {
    if (!desktop?.computer || !desktop.onComputer) return;
    void desktop.computer().then(setState);
    desktop.onComputer(setState);
  }, []);
  return state;
}

const STATUS: Record<string, string> = {
  off: "Bots cannot use this computer.",
  pairing: "Pairing with this server…",
  starting: "Starting…",
  reconnecting: "Reconnecting…",
};

/** In the desktop app: the computer the app runs on is one of yours, with no command to type. */
function ThisComputer() {
  const state = useThisComputer();
  const [busy, setBusy] = useState(false);
  if (!desktop?.setComputer || !state) return null;
  const toggle = async () => {
    setBusy(true);
    await desktop.setComputer?.(!state.enabled).catch((err) => toast(errorText(err)));
    setBusy(false);
  };
  const line =
    state.status === "connected"
      ? `Bots can use this computer as “${state.detail}”.`
      : state.status === "error"
        ? state.detail
        : state.status === "off" && state.detail
          ? `${state.detail} ${STATUS.off}`
          : STATUS[state.status];
  return (
    <div className="card this-computer">
      <div>
        <h3>This computer</h3>
        <p className={state.status === "error" ? "error-text" : "muted"}>{line}</p>
        <p className="field-hint">
          While the OpenBot app is open, your bots can work on this computer; you can turn that off here or in the tray. Each bot's
          permissions still decide what it may do here.
        </p>
      </div>
      <button type="button" className={state.enabled ? "" : "primary"} disabled={busy} onClick={toggle}>
        {state.enabled ? "Stop letting bots use it" : "Let bots use this computer"}
      </button>
    </div>
  );
}

function ComputerRow({ computer: c, bots }: { computer: ComputerDTO; bots: { id: string; name: string; color: string; shape: string }[] }) {
  const [name, setName] = useState(c.name);
  useEffect(() => setName(c.name), [c.name]);

  const rename = () => {
    if (!name.trim() || name === c.name) return;
    api.patch(`/api/computers/${c.id}`, { name }).catch((err) => toast(errorText(err)));
  };
  const remove = async () => {
    const note = bots.length ? ` ${bots.length} bot(s) bound to it will have no computer.` : "";
    if (!confirm(`Remove ${c.name}? Its agent is disconnected and must join again to come back.${note}`)) return;
    await api.del(`/api/computers/${c.id}`).catch((err) => toast(errorText(err)));
  };

  return (
    <li className="computer">
      <div className="computer-main">
        <Led on={c.online} />
        <input
          className="computer-name"
          aria-label="Computer name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={rename}
        />
        <span className="muted">{c.online ? "Online" : `Offline, last seen ${timeAgo(c.lastSeen)}`}</span>
      </div>
      <dl className="computer-facts">
        <div>
          <dt>System</dt>
          <dd>{c.platform ? `${osLabel(c)} ${c.release ?? ""}` : "Not connected yet"}</dd>
        </div>
        <div>
          <dt>Host</dt>
          <dd>{c.hostname ? `${c.username ?? ""}@${c.hostname}` : "-"}</dd>
        </div>
        <div>
          <dt>Agent</dt>
          <dd>{c.agentVersion ?? "-"}</dd>
        </div>
      </dl>
      <Capabilities computer={c} />
      <div className="computer-bots">
        {bots.length ? (
          bots.map((b) => (
            <a key={b.id} href={`#/bots/${b.id}`} className="chip">
              <BotMark name={b.name} color={b.color} shape={b.shape} size={16} />
              {b.name}
            </a>
          ))
        ) : (
          <span className="muted">No bots bound</span>
        )}
      </div>
      <button type="button" className="danger-outline small" onClick={remove}>
        Remove
      </button>
    </li>
  );
}

/** What bots can do on this computer, as the computer reported it. */
function Capabilities({ computer: c }: { computer: ComputerDTO }) {
  if (!c.platform) return null;
  const caps = c.capabilities;
  const items: { label: string; warn?: string }[] = [];
  for (const a of caps.acp) items.push({ label: `${a.name} coding agent` });
  if (caps.browser) items.push({ label: `Browser (${caps.browser.engine}${caps.browser.headed ? "" : ", headless"})` });
  if (caps.desktop) {
    const d = caps.desktop;
    const missing = [!d.screen && "screen recording", !d.input && "mouse and keyboard"].filter(Boolean).join(" and ");
    items.push({ label: `Desktop ${d.width}×${d.height}`, warn: missing ? `Allow ${missing} for the agent on this computer.` : undefined });
  }
  if (!caps.tools.includes("screenshot")) items.push({ label: "No screenshots" });
  return (
    <div className="computer-caps">
      {items.length ? (
        items.map((i) => (
          <span key={i.label} className={i.warn ? "cap warn" : "cap"} title={i.warn}>
            {i.label}
            {i.warn ? " (needs permission)" : ""}
          </span>
        ))
      ) : (
        <span className="muted">Commands and files only</span>
      )}
    </div>
  );
}

/**
 * A one-time code and the command that adds a computer. Opened from a bot's
 * settings, `forBot` names the bot and `onJoined` moves it to the new computer.
 */
export function PairDialog({
  onClose,
  forBot,
  onJoined,
}: {
  onClose: () => void;
  forBot?: string;
  onJoined?: (computer: ComputerDTO) => void;
}) {
  const computers = useStore((s) => s.computers);
  const config = useStore((s) => s.config);
  const [name, setName] = useState("");
  const [code, setCode] = useState<{ code: string; expiresAt: number; serverUrl: string } | null>(null);
  const [error, setError] = useState("");
  const known = useRef(new Set(computers.map((c) => c.id)));
  const joined = useMemo(() => computers.find((c) => !known.current.has(c.id)), [computers]);
  const reported = useRef(false);
  useEffect(() => {
    if (!joined || !onJoined || reported.current) return;
    reported.current = true;
    onJoined(joined);
  }, [joined, onJoined]);

  const create = async () => {
    setError("");
    try {
      setCode(await api.post("/api/pairing-codes", { name: name.trim() || undefined }));
    } catch (err) {
      setError(errorText(err));
    }
  };

  const server = code?.serverUrl ?? config?.publicUrl ?? location.origin;
  const commands = code
    ? [
        config?.installer
          ? { label: "Install and connect (macOS, Linux)", text: `curl -fsSL ${server}/install.sh | sh -s -- ${code.code}` }
          : null,
        { label: "With the agent already installed", text: `openbot-computer join ${server} ${code.code}` },
        { label: "From a clone of the OpenBot repository", text: `bun src/computer/main.ts join ${server} ${code.code}` },
      ].filter((c): c is { label: string; text: string } => c !== null)
    : [];

  return (
    <Modal title="Add a computer" onClose={onClose} wide>
      {joined ? (
        <div className="stack">
          <p className="success">
            <Led on={joined.online} /> <strong>{joined.name}</strong> is connected.
            {forBot ? ` ${forBot} now works on it.` : ""}
          </p>
          <p className="muted">
            To keep it connected after a restart, run <code>openbot-computer install-service</code> on it.
          </p>
          <div className="row-buttons end">
            <button type="button" className="primary" onClick={onClose}>
              Done
            </button>
          </div>
        </div>
      ) : !code ? (
        <div className="stack">
          <p>You get a one-time code. Run one command on the computer you want to add; it connects to this server and appears here.</p>
          <Field label="Name (optional)" hint="Defaults to the computer's host name.">
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="home-server" />
          </Field>
          {error ? <p className="error-text">{error}</p> : null}
          <div className="row-buttons end">
            <button type="button" className="primary" onClick={create}>
              Create pairing code
            </button>
          </div>
        </div>
      ) : (
        <div className="stack">
          <div className="pair-code">{code.code}</div>
          <p className="muted center">Valid for 15 minutes, for one computer. Waiting for it to connect…</p>
          {commands.map((c) => (
            <div key={c.label} className="command">
              <span className="field-label">{c.label}</span>
              <div className="command-line">
                <code>{c.text}</code>
                <button type="button" className="small" onClick={() => copy(c.text)}>
                  Copy
                </button>
              </div>
            </div>
          ))}
          <p className="field-hint">The agent runs bot commands as the user who starts it. Use a normal user account, not root.</p>
        </div>
      )}
    </Modal>
  );
}
