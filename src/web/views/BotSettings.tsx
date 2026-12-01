import { type FormEvent, useEffect, useState } from "react";
import type { BotDTO, Effort, Permission, RoutineDTO } from "../../shared/api.ts";
import { api, errorText } from "../api.ts";
import { loadMemories, loadRoutines, toast, useStore } from "../store.ts";
import { copy, Field, Modal, timeAgo } from "../ui.tsx";
import { BotChannels } from "./Channels.tsx";
import { PairDialog } from "./Computers.tsx";
import { SaveAsTemplate } from "./Templates.tsx";

async function patchBot(bot: BotDTO, patch: Record<string, unknown>) {
  try {
    await api.patch(`/api/bots/${bot.id}`, patch);
  } catch (err) {
    toast(errorText(err));
  }
}

/** The computer picker's last choice: opens "Add a computer" instead of choosing one. */
const ADD_COMPUTER = "add";

export function BotSettings({ bot, onClose }: { bot: BotDTO; onClose: () => void }) {
  const computers = useStore((s) => s.computers);
  const config = useStore((s) => s.config);
  const [instructions, setInstructions] = useState(bot.instructions);
  const [workspace, setWorkspace] = useState(bot.workspace);
  const [name, setName] = useState(bot.name);
  const [saving, setSaving] = useState(false);
  const [pairing, setPairing] = useState(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset drafts when another bot is shown
  useEffect(() => {
    setInstructions(bot.instructions);
    setWorkspace(bot.workspace);
    setName(bot.name);
  }, [bot.id]);

  const models = config?.models ?? [];
  const modelKnown = models.some((m) => m.id === bot.model);
  const isClaude = bot.model.includes("claude");

  return (
    <aside className="settings" aria-label={`${bot.name} settings`}>
      <div className="settings-close">
        <button type="button" onClick={onClose}>
          Close settings
        </button>
      </div>
      <section>
        <h2>Computer</h2>
        <Field
          label="Works on"
          hint="Commands and file changes happen on this computer. You can move the bot to another computer at any time."
        >
          <select
            value={bot.computerId ?? ""}
            onChange={(e) => {
              if (e.target.value === ADD_COMPUTER) setPairing(true);
              else patchBot(bot, { computerId: e.target.value || null });
            }}
          >
            <option value="">No computer (chat only)</option>
            {computers.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
                {c.online ? "" : " (offline)"}
              </option>
            ))}
            <option value={ADD_COMPUTER}>Add a computer…</option>
          </select>
        </Field>
        {pairing ? (
          <PairDialog forBot={bot.name} onJoined={(c) => patchBot(bot, { computerId: c.id })} onClose={() => setPairing(false)} />
        ) : null}
        <Field label="Working folder" hint="Relative paths in commands start here. Created when first used.">
          <input
            value={workspace}
            onChange={(e) => setWorkspace(e.target.value)}
            onBlur={() => workspace.trim() && workspace !== bot.workspace && patchBot(bot, { workspace })}
            spellCheck={false}
          />
        </Field>
      </section>

      <section>
        <h2>Permissions</h2>
        <PermissionRow
          label="Run commands and take screenshots"
          value={bot.permissions.shell}
          onChange={(v) => patchBot(bot, { permissions: { shell: v } })}
        />
        <PermissionRow label="Change files" value={bot.permissions.write} onChange={(v) => patchBot(bot, { permissions: { write: v } })} />
        <PermissionRow
          label="Click and type in the browser"
          value={bot.permissions.browser}
          onChange={(v) => patchBot(bot, { permissions: { browser: v } })}
        />
        <PermissionRow
          label="Control the desktop (mouse and keyboard)"
          value={bot.permissions.desktop}
          onChange={(v) => patchBot(bot, { permissions: { desktop: v } })}
        />
        {bot.allowedSites.length ? (
          <div className="allowed-sites">
            <span className="field-label">Browser actions always allowed on</span>
            <ul className="memory-list">
              {bot.allowedSites.map((site) => (
                <li key={site}>
                  <span>{site}</span>
                  <button
                    type="button"
                    className="icon"
                    aria-label={`Stop allowing ${site}`}
                    onClick={() =>
                      api.del(`/api/bots/${bot.id}/site-grants/${encodeURIComponent(site)}`).catch((err) => toast(errorText(err)))
                    }
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <p className="field-hint">
          Reading files and web pages is always allowed. With “Ask”, the bot waits for your approval in the chat, where you can allow once,
          for the rest of the task, or always.
        </p>
      </section>

      <section>
        <h2>Bot</h2>
        <Field label="Name">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => name.trim() && name !== bot.name && patchBot(bot, { name })}
          />
        </Field>
        <Field label="Model">
          <select value={bot.model} onChange={(e) => patchBot(bot, { model: e.target.value })}>
            {!modelKnown ? <option value={bot.model}>{bot.model}</option> : null}
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </Field>
        {isClaude ? (
          <Field label="Effort" hint="Higher effort thinks longer and costs more.">
            <select value={bot.effort} onChange={(e) => patchBot(bot, { effort: e.target.value as Effort })}>
              {["low", "medium", "high", "xhigh", "max"].map((e) => (
                <option key={e} value={e}>
                  {e}
                </option>
              ))}
            </select>
          </Field>
        ) : null}
        <Field label="Role and instructions" hint="Who the bot is and how it should work. It also follows what it saves to memory.">
          <textarea rows={6} value={instructions} onChange={(e) => setInstructions(e.target.value)} />
        </Field>
        {instructions !== bot.instructions ? (
          <button type="button" className="primary small" onClick={() => patchBot(bot, { instructions })}>
            Save instructions
          </button>
        ) : null}
        {bot.template ? <p className="muted">Made from the template {bot.template.name}.</p> : null}
        <div className="row-buttons">
          <button type="button" className="small" onClick={() => setSaving(true)}>
            Save as template
          </button>
        </div>
        {saving ? <SaveAsTemplate bot={bot} onClose={() => setSaving(false)} /> : null}
      </section>

      <BotChannels bot={bot} />
      <Memories bot={bot} />
      <Routines bot={bot} />

      <section>
        <h2>Conversation</h2>
        <div className="row-buttons">
          <button
            type="button"
            className="small"
            onClick={async () => {
              if (!confirm(`Clear the conversation with ${bot.name}? Memories and routines stay.`)) return;
              await api.del(`/api/bots/${bot.id}/messages`).catch((err) => toast(errorText(err)));
            }}
          >
            Clear chat
          </button>
          <button
            type="button"
            className="danger-outline small"
            onClick={async () => {
              if (!confirm(`Delete ${bot.name} with its conversation, memories and routines?`)) return;
              try {
                await api.del(`/api/bots/${bot.id}`);
                location.hash = "#/";
              } catch (err) {
                toast(errorText(err));
              }
            }}
          >
            Delete bot
          </button>
        </div>
      </section>
    </aside>
  );
}

function PermissionRow({ label, value, onChange }: { label: string; value: Permission; onChange: (v: Permission) => void }) {
  return (
    <div className="perm-row">
      <span>{label}</span>
      <fieldset className="segmented" aria-label={label}>
        {(["ask", "allow"] as const).map((v) => (
          <button key={v} type="button" aria-pressed={value === v} className={value === v ? "on" : ""} onClick={() => onChange(v)}>
            {v === "ask" ? "Ask" : "Allow"}
          </button>
        ))}
      </fieldset>
    </div>
  );
}

function Memories({ bot }: { bot: BotDTO }) {
  const memories = useStore((s) => s.memories[bot.id]);
  const [text, setText] = useState("");
  useEffect(() => {
    loadMemories(bot.id).catch(() => {});
  }, [bot.id]);

  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    try {
      await api.post(`/api/bots/${bot.id}/memories`, { text });
      setText("");
    } catch (err) {
      toast(errorText(err));
    }
  };

  return (
    <section>
      <h2>Memory</h2>
      {memories?.length ? (
        <ul className="memory-list">
          {memories.map((m) => (
            <li key={m.id}>
              <span>{m.text}</span>
              <button
                type="button"
                className="icon"
                aria-label="Delete memory"
                onClick={() => api.del(`/api/bots/${bot.id}/memories/${m.id}`).catch((err) => toast(errorText(err)))}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="field-hint">Nothing saved yet. The bot saves facts here when you ask it to remember something.</p>
      )}
      <form className="inline-form" onSubmit={add}>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Add a fact the bot should know" />
        <button type="submit" className="small" disabled={!text.trim()}>
          Add
        </button>
      </form>
    </section>
  );
}

function Routines({ bot }: { bot: BotDTO }) {
  const routines = useStore((s) => s.routines[bot.id]);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    loadRoutines(bot.id).catch(() => {});
  }, [bot.id]);

  return (
    <section>
      <h2>Routines</h2>
      {routines?.length ? (
        <ul className="routine-list">
          {routines.map((r) => (
            <RoutineRow key={r.id} routine={r} />
          ))}
        </ul>
      ) : (
        <p className="field-hint">Routines send the bot a prompt on a schedule or when a webhook URL is called.</p>
      )}
      <button type="button" className="small" onClick={() => setEditing(true)}>
        Add routine
      </button>
      {editing ? <NewRoutine bot={bot} onClose={() => setEditing(false)} /> : null}
    </section>
  );
}

function RoutineRow({ routine: r }: { routine: RoutineDTO }) {
  const act = (p: Promise<unknown>) => p.catch((err) => toast(errorText(err)));
  return (
    <li className={r.enabled ? "routine" : "routine paused"}>
      <div className="routine-head">
        <strong>{r.name}</strong>
        <span className="muted">{r.kind === "schedule" ? `${r.cron} (${r.timezone})` : "Webhook"}</span>
      </div>
      <p className="routine-prompt">{r.prompt}</p>
      {r.webhookUrl ? (
        <div className="webhook">
          <code>{r.webhookUrl}</code>
          <button type="button" className="small" onClick={() => copy(r.webhookUrl!)}>
            Copy URL
          </button>
        </div>
      ) : null}
      <p className="muted small-text">
        {r.enabled
          ? r.nextRunAt
            ? `Next run ${new Date(r.nextRunAt).toLocaleString()}`
            : r.kind === "webhook"
              ? "Runs when called"
              : ""
          : "Paused"}
        {r.lastRunAt ? `. Last run ${timeAgo(r.lastRunAt)}` : ""}
      </p>
      <div className="row-buttons">
        <button type="button" className="small" onClick={() => act(api.post(`/api/routines/${r.id}/runs`))}>
          Run now
        </button>
        <button type="button" className="small" onClick={() => act(api.patch(`/api/routines/${r.id}`, { enabled: !r.enabled }))}>
          {r.enabled ? "Pause" : "Resume"}
        </button>
        <button
          type="button"
          className="small danger-outline"
          onClick={() => confirm(`Delete the routine “${r.name}”?`) && act(api.del(`/api/routines/${r.id}`))}
        >
          Delete
        </button>
      </div>
    </li>
  );
}

function NewRoutine({ bot, onClose }: { bot: BotDTO; onClose: () => void }) {
  const [kind, setKind] = useState<"schedule" | "webhook">("schedule");
  const [name, setName] = useState("");
  const [cron, setCron] = useState("0 8 * * *");
  const [timezone, setTimezone] = useState(Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [prompt, setPrompt] = useState("");
  const [error, setError] = useState("");

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api.post(`/api/bots/${bot.id}/routines`, kind === "schedule" ? { kind, name, cron, timezone, prompt } : { kind, name, prompt });
      onClose();
    } catch (err) {
      setError(errorText(err));
    }
  };

  return (
    <Modal title={`New routine for ${bot.name}`} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <fieldset className="segmented wide" aria-label="Trigger">
          <button
            type="button"
            aria-pressed={kind === "schedule"}
            className={kind === "schedule" ? "on" : ""}
            onClick={() => setKind("schedule")}
          >
            On a schedule
          </button>
          <button
            type="button"
            aria-pressed={kind === "webhook"}
            className={kind === "webhook" ? "on" : ""}
            onClick={() => setKind("webhook")}
          >
            When a URL is called
          </button>
        </fieldset>
        <Field label="Name">
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Morning report" required />
        </Field>
        {kind === "schedule" ? (
          <div className="two">
            <Field label="Schedule (cron)" hint="minute hour day month weekday. “0 8 * * 1-5” is 08:00 on weekdays.">
              <input value={cron} onChange={(e) => setCron(e.target.value)} spellCheck={false} required />
            </Field>
            <Field label="Time zone">
              <input value={timezone} onChange={(e) => setTimezone(e.target.value)} spellCheck={false} required />
            </Field>
          </div>
        ) : (
          <p className="field-hint">You get a secret URL. Each POST to it runs the bot with the request body attached as data.</p>
        )}
        <Field label="What should the bot do?">
          <textarea rows={4} value={prompt} onChange={(e) => setPrompt(e.target.value)} required />
        </Field>
        {error ? <p className="error-text">{error}</p> : null}
        <div className="row-buttons end">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary">
            Create routine
          </button>
        </div>
      </form>
    </Modal>
  );
}
