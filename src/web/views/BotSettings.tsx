import { type FormEvent, useEffect, useState } from "react";
import { BOT_SHAPES, type BotDTO, type BotShape, type Effort, type Permission, type RoutineDTO } from "../../shared/api.ts";
import { api, errorText } from "../api.ts";
import { Icon } from "../icons.tsx";
import { loadMemories, loadRoutines, toast, useStore } from "../store.ts";
import { accentStyle, BotMark, copy, Field, Menu, Modal, PICTURE_COLORS, timeAgo } from "../ui.tsx";
import { BotChannels } from "./Channels.tsx";
import { PairDialog } from "./Computers.tsx";
import { SaveAsTemplate } from "./Templates.tsx";

export async function patchBot(bot: BotDTO, patch: Record<string, unknown>) {
  try {
    await api.patch(`/api/bots/${bot.id}`, patch);
  } catch (err) {
    toast(errorText(err));
  }
}

/** The computer picker's last choice: opens "Add a computer" instead of choosing one. */
const ADD_COMPUTER = "add";

/** Which computer the bot works on; "Add a computer…" pairs one and moves the bot to it. */
export function ComputerSelect({ bot }: { bot: BotDTO }) {
  const computers = useStore((s) => s.computers);
  const [pairing, setPairing] = useState(false);
  return (
    <>
      <select
        aria-label="Works on"
        value={bot.computerId ?? ""}
        onChange={(e) => {
          if (e.target.value === ADD_COMPUTER) setPairing(true);
          else void patchBot(bot, { computerId: e.target.value || null });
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
      {pairing ? (
        <PairDialog forBot={bot.name} onJoined={(c) => void patchBot(bot, { computerId: c.id })} onClose={() => setPairing(false)} />
      ) : null}
    </>
  );
}

/** A bot's picture: one of the shapes, in one of the colors. */
export function PicturePicker({
  shape,
  color,
  onChange,
}: {
  shape: string;
  color: string;
  onChange: (p: { shape?: BotShape; color?: string }) => void;
}) {
  return (
    <div className="picture-picker">
      <fieldset className="shape-grid">
        <legend className="sr-only">Shape</legend>
        {BOT_SHAPES.map((s) => (
          <label key={s} className={shape === s ? "shape on" : "shape"} title={s}>
            <input type="radio" name="picture-shape" className="sr-only" checked={shape === s} onChange={() => onChange({ shape: s })} />
            <BotMark name={s} color={color} shape={s} size={40} />
          </label>
        ))}
      </fieldset>
      <fieldset className="color-grid">
        <legend className="sr-only">Color</legend>
        {PICTURE_COLORS.map((c) => (
          <label key={c} className={color.toLowerCase() === c ? "swatch on" : "swatch"} style={{ background: c }} title={c}>
            <input
              type="radio"
              name="picture-color"
              className="sr-only"
              aria-label={`Color ${c}`}
              checked={color.toLowerCase() === c}
              onChange={() => onChange({ color: c })}
            />
          </label>
        ))}
      </fieldset>
    </div>
  );
}

/**
 * A bot's settings, opened from the gear in its details: like Grok Bot, a page
 * with a banner in the bot's color, its picture and name, and tabs.
 */
export function BotPage({ botId }: { botId: string }) {
  const bot = useStore((s) => s.bots.find((b) => b.id === botId));
  const config = useStore((s) => s.config);
  const computers = useStore((s) => s.computers);
  const [tab, setTab] = useState<"general" | "channels">("general");
  const [name, setName] = useState(bot?.name ?? "");
  const [instructions, setInstructions] = useState(bot?.instructions ?? "");
  const [workspace, setWorkspace] = useState(bot?.workspace ?? "");
  const [saving, setSaving] = useState(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset drafts when another bot is shown
  useEffect(() => {
    if (!bot) return;
    setName(bot.name);
    setInstructions(bot.instructions);
    setWorkspace(bot.workspace);
  }, [bot?.id]);

  if (!bot) return <div className="empty-main">This bot does not exist anymore.</div>;
  const models = config?.models ?? [];
  const model = models.find((m) => m.id === bot.model);
  const computer = computers.find((c) => c.id === bot.computerId);

  return (
    <div className="bot-page" style={accentStyle(bot.color)}>
      <div className="bot-page-body">
        <div className="bot-hero">
          <BotMark name={bot.name} color={bot.color} shape={bot.shape} size={88} state={bot.state} />
          <div className="bot-hero-text">
            <input
              className="hero-name"
              aria-label="Name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onBlur={() => name.trim() && name !== bot.name && patchBot(bot, { name })}
              onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
            />
            <p className="hero-facts">
              {model?.label ?? bot.model}, {computer ? `works on ${computer.name}` : "no computer yet"}
            </p>
          </div>
          <a className="round-icon" href={`#/bots/${bot.id}`} aria-label="Close settings" title="Close settings">
            <Icon name="close" />
          </a>
        </div>

        <div className="tabs" role="tablist" aria-label={`${bot.name} settings`}>
          <button type="button" role="tab" aria-selected={tab === "general"} onClick={() => setTab("general")}>
            General
          </button>
          <button type="button" role="tab" aria-selected={tab === "channels"} onClick={() => setTab("channels")}>
            Channels
          </button>
        </div>

        {tab === "channels" ? (
          <BotChannels bot={bot} />
        ) : (
          <>
            <h3 className="card-head">Picture</h3>
            <div className="card padded">
              <PicturePicker shape={bot.shape} color={bot.color} onChange={(p) => patchBot(bot, p)} />
            </div>

            <h3 className="card-head">Role and instructions</h3>
            <div className="card padded stack">
              <textarea
                rows={6}
                value={instructions}
                aria-label="Role and instructions"
                placeholder="Who the bot is and how it should work. For example: “You maintain my blog in ~/blog. Publish only after I approve.”"
                onChange={(e) => setInstructions(e.target.value)}
              />
              {instructions !== bot.instructions ? (
                <div className="row-buttons end">
                  <button type="button" onClick={() => setInstructions(bot.instructions)}>
                    Cancel
                  </button>
                  <button type="button" className="primary" onClick={() => patchBot(bot, { instructions })}>
                    Save
                  </button>
                </div>
              ) : (
                <p className="field-hint">It also follows what it saves to memory.</p>
              )}
            </div>

            <h3 className="card-head">Model</h3>
            <div className="card">
              <label className="card-row">
                <span className="row-text">Model</span>
                <select value={bot.model} onChange={(e) => patchBot(bot, { model: e.target.value })}>
                  {!model ? <option value={bot.model}>{bot.model}</option> : null}
                  {models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </label>
              {bot.model.includes("claude") ? (
                <label className="card-row">
                  <span className="row-text">
                    Effort
                    <span className="row-hint">Higher effort thinks longer and costs more.</span>
                  </span>
                  <select value={bot.effort} onChange={(e) => patchBot(bot, { effort: e.target.value as Effort })}>
                    {["low", "medium", "high", "xhigh", "max"].map((e) => (
                      <option key={e} value={e}>
                        {e}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
            </div>

            <h3 className="card-head">Computer</h3>
            <div className="card">
              <div className="card-row">
                <span className="row-text">
                  Works on
                  <span className="row-hint">Commands and file changes happen there. You can move the bot at any time.</span>
                </span>
                <ComputerSelect bot={bot} />
              </div>
              <label className="card-row">
                <span className="row-text">
                  Working folder
                  <span className="row-hint">Relative paths start here. Created when first used.</span>
                </span>
                <input
                  className="row-input"
                  value={workspace}
                  onChange={(e) => setWorkspace(e.target.value)}
                  onBlur={() => workspace.trim() && workspace !== bot.workspace && patchBot(bot, { workspace })}
                  spellCheck={false}
                />
              </label>
            </div>

            <h3 className="card-head">Permissions</h3>
            <div className="card">
              <PermissionRow
                label="Run commands and take screenshots"
                value={bot.permissions.shell}
                onChange={(v) => patchBot(bot, { permissions: { shell: v } })}
              />
              <PermissionRow
                label="Change files"
                value={bot.permissions.write}
                onChange={(v) => patchBot(bot, { permissions: { write: v } })}
              />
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
              {bot.allowedSites.map((site) => (
                <div key={site} className="card-row">
                  <span className="row-text">
                    {site}
                    <span className="row-hint">Browser actions always allowed</span>
                  </span>
                  <button
                    type="button"
                    className="small"
                    onClick={() =>
                      api.del(`/api/bots/${bot.id}/site-grants/${encodeURIComponent(site)}`).catch((err) => toast(errorText(err)))
                    }
                  >
                    Stop allowing
                  </button>
                </div>
              ))}
            </div>
            <p className="card-note">
              Reading files and web pages is always allowed. With “Ask”, the bot waits for your approval in the chat, where you can allow
              once, for the rest of the task, or always.
            </p>

            <h3 className="card-head">More</h3>
            <div className="card">
              <div className="card-row">
                <span className="row-text">
                  Save as template
                  <span className="row-hint">
                    {bot.template ? `Made from the template ${bot.template.name}.` : "Share this bot's setup without its conversation."}
                  </span>
                </span>
                <button type="button" onClick={() => setSaving(true)}>
                  Save as template
                </button>
              </div>
              <div className="card-row">
                <span className="row-text">
                  Clear chat
                  <span className="row-hint">Memories and routines stay.</span>
                </span>
                <button
                  type="button"
                  onClick={async () => {
                    if (!confirm(`Clear the conversation with ${bot.name}? Memories and routines stay.`)) return;
                    await api.del(`/api/bots/${bot.id}/messages`).catch((err) => toast(errorText(err)));
                  }}
                >
                  Clear chat
                </button>
              </div>
              <div className="card-row">
                <span className="row-text">
                  Delete bot
                  <span className="row-hint">With its conversation, memories and routines.</span>
                </span>
                <button
                  type="button"
                  className="danger-outline"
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
            </div>
            {saving ? <SaveAsTemplate bot={bot} onClose={() => setSaving(false)} /> : null}
          </>
        )}
      </div>
    </div>
  );
}

function PermissionRow({ label, value, onChange }: { label: string; value: Permission; onChange: (v: Permission) => void }) {
  return (
    <div className="card-row">
      <span className="row-text">{label}</span>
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

/** What the bot remembers: it saves facts when you ask it to, and you can add or delete them. */
export function MemoryList({ bot }: { bot: BotDTO }) {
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
    <>
      <div className="card">
        {memories?.length ? (
          memories.map((m) => (
            <div key={m.id} className="card-row">
              <span className="row-text plain">{m.text}</span>
              <button
                type="button"
                className="round-icon small plain"
                aria-label="Delete memory"
                title="Delete"
                onClick={() => api.del(`/api/bots/${bot.id}/memories/${m.id}`).catch((err) => toast(errorText(err)))}
              >
                <Icon name="close" size={16} />
              </button>
            </div>
          ))
        ) : (
          <p className="card-empty">Nothing yet. The bot saves facts here when you ask it to remember something.</p>
        )}
      </div>
      <form className="inline-form" onSubmit={add}>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Add a fact the bot should know" />
        <button type="submit" disabled={!text.trim()}>
          Add
        </button>
      </form>
    </>
  );
}

/** The bot's routines: each with a switch; "Create a routine" adds one. */
export function RoutineList({ bot }: { bot: BotDTO }) {
  const routines = useStore((s) => s.routines[bot.id]);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    loadRoutines(bot.id).catch(() => {});
  }, [bot.id]);

  return (
    <div className="card">
      {(routines ?? []).map((r) => (
        <RoutineRow key={r.id} routine={r} />
      ))}
      <button type="button" className="card-row action" onClick={() => setEditing(true)}>
        <span className="row-icon">
          <Icon name="clock" />
        </span>
        <span className="row-text">Create a routine</span>
        <Icon name="chevron" size={18} />
      </button>
      {editing ? <NewRoutine bot={bot} onClose={() => setEditing(false)} /> : null}
    </div>
  );
}

/** "Every day at 8:00", "Fridays at 9:00", "Every 15 minutes"; other schedules as written. */
export function describeCron(cron: string): string {
  const f = cron.trim().split(/\s+/);
  if (f.length !== 5) return cron;
  const [min, hour, dom, mon, dow] = f;
  const step = (v: string) => /^\*\/(\d+)$/.exec(v)?.[1];
  if (step(min) && hour === "*" && dom === "*" && mon === "*" && dow === "*") return `Every ${step(min)} minutes`;
  if (min === "0" && step(hour) && dom === "*" && mon === "*" && dow === "*") return `Every ${step(hour)} hours`;
  if (min === "0" && hour === "*" && dom === "*" && mon === "*" && dow === "*") return "Every hour";
  if (/^\d+$/.test(min) && /^\d+$/.test(hour) && dom === "*" && mon === "*") {
    const time = `${hour}:${min.padStart(2, "0")}`;
    if (dow === "*") return `Every day at ${time}`;
    if (dow === "1-5") return `Weekdays at ${time}`;
    if (dow === "0,6" || dow === "6,0") return `Weekends at ${time}`;
    const days = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays", "Sundays"];
    if (/^[0-7]$/.test(dow)) return `${days[Number(dow)]} at ${time}`;
  }
  return cron;
}

function RoutineRow({ routine: r }: { routine: RoutineDTO }) {
  const [menu, setMenu] = useState(false);
  const act = (p: Promise<unknown>) => p.catch((err) => toast(errorText(err)));
  const when =
    r.kind === "schedule"
      ? `${describeCron(r.cron ?? "")} (${(r.timezone ?? "").split("/").pop()?.replace(/_/g, " ")})`
      : "When its URL is called";
  const details = [
    r.prompt,
    r.enabled && r.nextRunAt ? `Next run ${new Date(r.nextRunAt).toLocaleString()}` : "",
    r.lastRunAt ? `Last run ${timeAgo(r.lastRunAt)}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <div className={r.enabled ? "card-row routine" : "card-row routine paused"}>
      <span className="row-icon">
        <Icon name="clock" />
      </span>
      <span className="row-text" title={details}>
        {r.name}
        <span className="row-hint">{when}</span>
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={r.enabled}
        aria-label={`${r.name} on`}
        className="switch"
        onClick={() => act(api.patch(`/api/routines/${r.id}`, { enabled: !r.enabled }))}
      />
      <span className="menu-anchor">
        <button type="button" className="round-icon small plain" aria-label={`More for ${r.name}`} onClick={() => setMenu(!menu)}>
          <Icon name="more" size={18} />
        </button>
        {menu ? (
          <Menu onClose={() => setMenu(false)} align="right">
            <button type="button" role="menuitem" onClick={() => act(api.post(`/api/routines/${r.id}/runs`))}>
              Run now
            </button>
            {r.webhookUrl ? (
              <button type="button" role="menuitem" onClick={() => copy(r.webhookUrl!)}>
                Copy its URL
              </button>
            ) : null}
            <button
              type="button"
              role="menuitem"
              className="danger"
              onClick={() => confirm(`Delete the routine “${r.name}”?`) && act(api.del(`/api/routines/${r.id}`))}
            >
              Delete
            </button>
          </Menu>
        ) : null}
      </span>
    </div>
  );
}

export function NewRoutine({ bot, onClose }: { bot: BotDTO; onClose: () => void }) {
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
