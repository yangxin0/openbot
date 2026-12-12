import { type ChangeEvent, type FormEvent, useEffect, useRef, useState } from "react";
import { api, errorText } from "../../client/api.ts";
import { FROM_TEMPLATE_NOTE } from "../../client/new-bot.ts";
import { refreshTemplates, toast, useStore } from "../../client/store.ts";
import { timeAgo } from "../../client/transcript.ts";
import type { BotDTO, MemoryDTO, RoutineDTO, TemplateContent, TemplateDTO, TemplateShareDTO } from "../../shared/api.ts";
import { copy, Field, Modal } from "../ui.tsx";
import { Login } from "./Login.tsx";
import { NewBot } from "./NewBot.tsx";

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function Templates() {
  const templates = useStore((s) => s.templates);
  const [editing, setEditing] = useState<TemplateDTO | "new" | null>(null);
  const [sharing, setSharing] = useState<TemplateDTO | null>(null);
  const [using, setUsing] = useState<TemplateDTO | null>(null);
  const file = useRef<HTMLInputElement>(null);

  useEffect(() => {
    refreshTemplates().catch((err) => toast(errorText(err)));
  }, []);

  const importFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      const t = await api.post<TemplateDTO>("/api/templates", data);
      await refreshTemplates();
      toast(`Imported ${t.name}.`, "info");
    } catch (err) {
      toast(err instanceof SyntaxError ? "That file is not JSON." : errorText(err));
    }
  };

  const mine = templates.filter((t) => t.mine);
  const gallery = templates.filter((t) => !t.mine);
  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>Templates</h1>
          <p className="muted">Bot blueprints: instructions, chosen memories and routines. Never a conversation, a computer or a secret.</p>
        </div>
        <div className="row-buttons">
          <button type="button" onClick={() => file.current?.click()}>
            Import file
          </button>
          <button type="button" className="primary" onClick={() => setEditing("new")}>
            New template
          </button>
          <input ref={file} type="file" accept=".json,application/json" hidden onChange={importFile} />
        </div>
      </header>

      <section className="template-section">
        <h2>Yours</h2>
        {mine.length === 0 ? (
          <div className="empty-block">
            <p>No templates yet. Open a bot's settings and choose “Save as template”, write one here, or import a file.</p>
          </div>
        ) : (
          <ul className="template-list">
            {mine.map((t) => (
              <TemplateRow key={t.id} template={t} onUse={() => setUsing(t)} onEdit={() => setEditing(t)} onShare={() => setSharing(t)} />
            ))}
          </ul>
        )}
      </section>

      {gallery.length ? (
        <section className="template-section">
          <h2>Gallery</h2>
          <p className="muted">Shared by other people on this server.</p>
          <ul className="template-list">
            {gallery.map((t) => (
              <TemplateRow key={t.id} template={t} onUse={() => setUsing(t)} />
            ))}
          </ul>
        </section>
      ) : null}

      {editing ? <EditTemplate template={editing === "new" ? null : editing} onClose={() => setEditing(null)} /> : null}
      {sharing ? <ShareTemplate template={sharing} onClose={() => setSharing(null)} /> : null}
      {using ? <NewBot template={using} onClose={() => setUsing(null)} /> : null}
    </div>
  );
}

function TemplateRow({
  template: t,
  onUse,
  onEdit,
  onShare,
}: {
  template: TemplateDTO;
  onUse: () => void;
  onEdit?: () => void;
  onShare?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const toggleGallery = () =>
    api
      .patch(`/api/templates/${t.id}`, { inGallery: !t.inGallery })
      .then(refreshTemplates)
      .catch((err) => toast(errorText(err)));
  const remove = async () => {
    if (!confirm(`Delete the template ${t.name}? Bots made from it stay as they are.`)) return;
    await api
      .del(`/api/templates/${t.id}`)
      .then(refreshTemplates)
      .catch((err) => toast(errorText(err)));
  };
  const addToMine = () =>
    api
      .post("/api/templates", { copyOf: t.id })
      .then(refreshTemplates)
      .then(() => toast(`${t.name} is now in your templates.`, "info"))
      .catch((err) => toast(errorText(err)));

  return (
    <li className="template">
      <div className="template-main">
        <div className="template-title">
          <strong>{t.name}</strong>
          {t.mine ? t.inGallery ? <span className="cap">In the gallery</span> : null : <span className="muted">by {t.author}</span>}
        </div>
        {t.description ? <p className="template-description">{t.description}</p> : null}
        <p className="muted template-counts">
          {count(t.memories.length, "memory", "memories")}, {count(t.routines.length, "routine", "routines")}
          {t.model ? `, suggests ${t.model}` : ""}. Updated {timeAgo(t.updatedAt)}.
        </p>
      </div>
      <div className="row-buttons template-actions">
        <button type="button" className="primary small" onClick={onUse}>
          Create a bot
        </button>
        <button type="button" className="small" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? "Hide details" : "Details"}
        </button>
      </div>
      {open ? (
        <div className="template-details">
          <TemplatePreview content={t} />
          <div className="row-buttons">
            <a className="button small" href={`/api/templates/${t.id}/file`} download>
              Download file
            </a>
            {t.mine ? (
              <>
                <button type="button" className="small" onClick={onEdit}>
                  Edit
                </button>
                <button type="button" className="small" onClick={onShare}>
                  Share link
                </button>
                <button type="button" className="small" onClick={toggleGallery}>
                  {t.inGallery ? "Remove from gallery" : "Add to gallery"}
                </button>
                <button type="button" className="danger-outline small" onClick={remove}>
                  Delete
                </button>
              </>
            ) : (
              <button type="button" className="small" onClick={addToMine}>
                Copy to my templates
              </button>
            )}
          </div>
        </div>
      ) : null}
    </li>
  );
}

/** Everything a template would give a bot, so people read it before using it. */
export function TemplatePreview({ content: c }: { content: TemplateContent }) {
  return (
    <div className="template-preview">
      <dl className="facts">
        <dt>Working folder</dt>
        <dd className="mono">~/OpenBot/{c.workspace}</dd>
        <dt>Model</dt>
        <dd>{c.model ?? "the server's default"}</dd>
        <dt>Effort</dt>
        <dd>{c.effort}</dd>
      </dl>
      <h3>Instructions</h3>
      {c.instructions ? <pre className="template-instructions">{c.instructions}</pre> : <p className="muted">None.</p>}
      <h3>Memories</h3>
      {c.memories.length ? (
        <ul className="template-items">
          {c.memories.map((m, i) => (
            <li key={i}>{m}</li>
          ))}
        </ul>
      ) : (
        <p className="muted">None.</p>
      )}
      <h3>Routines</h3>
      {c.routines.length ? (
        <ul className="template-items">
          {c.routines.map((r, i) => (
            <li key={i}>
              <strong>{r.name}</strong> — {r.kind === "schedule" ? `cron "${r.cron}" ${r.timezone}` : "webhook (a new URL is made)"}:{" "}
              {r.prompt}
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">None.</p>
      )}
    </div>
  );
}

function EditTemplate({ template, onClose }: { template: TemplateDTO | null; onClose: () => void }) {
  const [name, setName] = useState(template?.name ?? "");
  const [description, setDescription] = useState(template?.description ?? "");
  const [instructions, setInstructions] = useState(template?.instructions ?? "");
  const [workspace, setWorkspace] = useState(template?.workspace ?? "");
  const [memories, setMemories] = useState((template?.memories ?? []).join("\n"));
  const [routines, setRoutines] = useState(template?.routines ?? []);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const fields = {
      name,
      description,
      instructions,
      ...(workspace.trim() ? { workspace } : {}),
      memories: memories
        .split("\n")
        .map((m) => m.trim())
        .filter(Boolean),
      routines,
    };
    try {
      if (template) await api.patch(`/api/templates/${template.id}`, fields);
      else await api.post("/api/templates", fields);
      await refreshTemplates();
      onClose();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  return (
    <Modal title={template ? `Edit ${template.name}` : "New template"} onClose={onClose} wide>
      <form className="stack" onSubmit={submit}>
        <Field label="Name">
          <input value={name} onChange={(e) => setName(e.target.value)} required maxLength={64} />
        </Field>
        <Field label="Description" hint="One line people see in the list and the gallery.">
          <input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} />
        </Field>
        <Field label="Role and instructions">
          <textarea rows={6} value={instructions} onChange={(e) => setInstructions(e.target.value)} />
        </Field>
        <Field label="Working folder" hint="A folder name; the bot works in ~/OpenBot/<folder>. Empty: made from the name.">
          <input value={workspace} onChange={(e) => setWorkspace(e.target.value)} maxLength={64} placeholder="release-notes" />
        </Field>
        <Field label="Memories" hint="One per line.">
          <textarea rows={4} value={memories} onChange={(e) => setMemories(e.target.value)} />
        </Field>
        {routines.length ? (
          <div className="field">
            <span className="field-label">Routines</span>
            <ul className="template-items">
              {routines.map((r, i) => (
                <li key={i}>
                  <strong>{r.name}</strong> — {r.kind === "schedule" ? `cron "${r.cron}" ${r.timezone}` : "webhook"}{" "}
                  <button type="button" className="link" onClick={() => setRoutines(routines.filter((_, j) => j !== i))}>
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {error ? <p className="error-text">{error}</p> : null}
        <div className="row-buttons end">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={busy || !name.trim()}>
            {template ? "Save template" : "Create template"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function ShareTemplate({ template, onClose }: { template: TemplateDTO; onClose: () => void }) {
  const [shares, setShares] = useState<TemplateShareDTO[] | null>(null);
  const load = () =>
    api
      .get<TemplateShareDTO[]>(`/api/templates/${template.id}/shares`)
      .then(setShares)
      .catch((err) => toast(errorText(err)));
  // biome-ignore lint/correctness/useExhaustiveDependencies: load once per template
  useEffect(() => {
    void load();
  }, [template.id]);

  const create = async () => {
    try {
      const s = await api.post<TemplateShareDTO>(`/api/templates/${template.id}/shares`);
      copy(s.url);
      toast("Link created and copied.", "info");
      await load();
    } catch (err) {
      toast(errorText(err));
    }
  };
  const revoke = async (s: TemplateShareDTO) => {
    if (!confirm("Revoke this link? Anyone who has it will get “not found”.")) return;
    await api.del(`/api/templates/${template.id}/shares/${s.id}`).catch((err) => toast(errorText(err)));
    await load();
  };

  return (
    <Modal title={`Share ${template.name}`} onClose={onClose}>
      <div className="stack">
        <p className="muted">
          Anyone with a link can read this template, including its instructions, memories and routines. Adding it needs an account on this
          server. To share with another server, download the file instead.
        </p>
        {shares?.length ? (
          <ul className="share-list">
            {shares.map((s) => (
              <li key={s.id}>
                <input className="mono" readOnly value={s.url} aria-label="Share link" onFocus={(e) => e.target.select()} />
                <button type="button" className="small" onClick={() => copy(s.url)}>
                  Copy
                </button>
                <button type="button" className="danger-outline small" onClick={() => revoke(s)}>
                  Revoke
                </button>
              </li>
            ))}
          </ul>
        ) : shares ? (
          <p className="muted">No links yet.</p>
        ) : null}
        <div className="row-buttons end">
          <button type="button" onClick={onClose}>
            Done
          </button>
          <button type="button" className="primary" onClick={create}>
            Create a link
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** "Save as template" from a bot: you pick which memories and routines go in. */
export function SaveAsTemplate({ bot, onClose }: { bot: BotDTO; onClose: () => void }) {
  const memories = useStore((s) => s.memories[bot.id]) ?? ([] as MemoryDTO[]);
  const routines = useStore((s) => s.routines[bot.id]) ?? ([] as RoutineDTO[]);
  const [name, setName] = useState(bot.name);
  const [description, setDescription] = useState("");
  const [memoryIds, setMemoryIds] = useState<string[]>([]);
  const [routineIds, setRoutineIds] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.post("/api/templates", { fromBot: { botId: bot.id, memoryIds, routineIds }, name, description });
      await refreshTemplates();
      toast(`Saved ${name} as a template.`, "info");
      onClose();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  return (
    <Modal title="Save as template" onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <p className="muted">
          The template gets the instructions, model, effort and working folder. The conversation, the computer, permissions and webhook URLs
          stay with the bot.
        </p>
        <Field label="Name">
          <input value={name} onChange={(e) => setName(e.target.value)} required maxLength={64} />
        </Field>
        <Field label="Description">
          <input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            maxLength={500}
            placeholder="What a bot made from it does"
          />
        </Field>
        {memories.length ? (
          <fieldset className="checklist">
            <legend>Memories to include</legend>
            {memories.map((m) => (
              <label key={m.id}>
                <input type="checkbox" checked={memoryIds.includes(m.id)} onChange={() => setMemoryIds(toggle(memoryIds, m.id))} />
                <span>{m.text}</span>
              </label>
            ))}
          </fieldset>
        ) : null}
        {routines.length ? (
          <fieldset className="checklist">
            <legend>Routines to include</legend>
            {routines.map((r) => (
              <label key={r.id}>
                <input type="checkbox" checked={routineIds.includes(r.id)} onChange={() => setRoutineIds(toggle(routineIds, r.id))} />
                <span>
                  <strong>{r.name}</strong> — {r.kind === "schedule" ? `cron "${r.cron}"` : "webhook"}
                </span>
              </label>
            ))}
          </fieldset>
        ) : null}
        {error ? <p className="error-text">{error}</p> : null}
        <div className="row-buttons end">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={busy || !name.trim()}>
            Save template
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** The page behind a share link (/t/<token>); anyone can read it, adding needs an account. */
export function SharedTemplate({ token }: { token: string }) {
  const user = useStore((s) => s.user);
  const [content, setContent] = useState<TemplateContent | null>(null);
  const [error, setError] = useState("");
  const [signIn, setSignIn] = useState(false);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    api
      .get<TemplateContent>(`/api/shared-templates/${encodeURIComponent(token)}`)
      .then(setContent)
      .catch((err) => setError(errorText(err)));
  }, [token]);

  if (signIn && !user) return <Login />;

  const addToMine = async () => {
    try {
      await api.post("/api/templates", { shareToken: token });
      await refreshTemplates();
      location.hash = "#/templates";
    } catch (err) {
      toast(errorText(err));
    }
  };

  return (
    <div className={user ? "page narrow" : "page narrow shared-page"}>
      {error ? (
        <div className="empty-block">
          <p>{error}</p>
        </div>
      ) : content ? (
        <>
          <header className="page-head">
            <div>
              <p className="muted">A shared OpenBot template</p>
              <h1>{content.name}</h1>
              {content.description ? <p>{content.description}</p> : null}
            </div>
          </header>
          <p className="note">{FROM_TEMPLATE_NOTE}</p>
          <TemplatePreview content={content} />
          <div className="row-buttons">
            {user ? (
              <>
                <button type="button" className="primary" onClick={() => setCreating(true)}>
                  Create a bot from it
                </button>
                <button type="button" onClick={addToMine}>
                  Add to my templates
                </button>
              </>
            ) : (
              <button type="button" className="primary" onClick={() => setSignIn(true)}>
                Sign in to add it
              </button>
            )}
          </div>
          {creating ? <NewBot shared={{ token, content }} onClose={() => setCreating(false)} /> : null}
        </>
      ) : (
        <p className="muted">Loading…</p>
      )}
    </div>
  );
}
