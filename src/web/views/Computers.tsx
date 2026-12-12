import { useEffect, useMemo, useRef, useState } from "react";
import { api, errorText } from "../../client/api.ts";
import { toast, useStore } from "../../client/store.ts";
import type { ComputerDTO } from "../../shared/api.ts";
import { bridge, useThisComputer } from "../this-computer.ts";
import { copy, Field, Led, Modal } from "../ui.tsx";
import { ComputerDetails, ComputerLine } from "./ComputerSettings.tsx";

/**
 * Your computers, in Settings. Like Grok Bot, the rest of the app shows a
 * computer only behind the bot that works on it (its chat header and
 * settings); here you rename, remove and add them.
 */
export function ComputersPanel({ open: wanted }: { open?: string }) {
  const computers = useStore((s) => s.computers);
  const bots = useStore((s) => s.bots);
  const [pairing, setPairing] = useState(false);
  const here = useThisComputer()?.computerId;
  /** The open one; with one computer it always is, with more it is asked for, or the one you are at. */
  const [picked, setPicked] = useState<string | null | undefined>(undefined);
  const open = computers.length === 1 ? computers[0].id : picked === undefined ? (wanted ?? here ?? null) : picked;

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
        <div className="computer-sets">
          {computers.map((c) => {
            const its = bots.filter((b) => b.computerId === c.id);
            return c.id === open ? (
              <ComputerDetails
                key={c.id}
                computer={c}
                bots={its}
                asked={c.id === wanted}
                onClose={computers.length > 1 ? () => setPicked(null) : undefined}
              />
            ) : (
              <ComputerLine key={c.id} computer={c} bots={its} onOpen={() => setPicked(c.id)} />
            );
          })}
        </div>
      )}
      {pairing ? <PairDialog onClose={() => setPairing(false)} /> : null}
    </div>
  );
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
  if (!bridge?.setComputer || !state) return null;
  const toggle = async () => {
    setBusy(true);
    await bridge?.setComputer?.(!state.enabled).catch((err) => toast(errorText(err)));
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
