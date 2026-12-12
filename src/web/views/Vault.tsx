import { type FormEvent, useEffect, useState } from "react";
import { api, errorText } from "../../client/api.ts";
import { toast, useStore } from "../../client/store.ts";
import { timeAgo } from "../../client/transcript.ts";
import type { VaultItemDTO, VaultKind, VaultUseDTO } from "../../shared/api.ts";
import { BotMark, copy, Field, Modal } from "../ui.tsx";

const KIND_LABEL: Record<VaultKind, string> = { login: "Login", secret: "Secret", note: "Note" };
const SECRET_LABEL: Record<VaultKind, string> = { login: "Password", secret: "Value", note: "Note" };
const SECRET_FIELD = { login: "password", secret: "value", note: "text" } as const;

export function VaultPage() {
  const [items, setItems] = useState<VaultItemDTO[] | null>(null);
  const [editing, setEditing] = useState<VaultItemDTO | "new" | null>(null);
  const [uses, setUses] = useState<VaultItemDTO | null>(null);
  const load = () =>
    api
      .get<VaultItemDTO[]>("/api/vault")
      .then(setItems)
      .catch((err) => toast(errorText(err)));
  // biome-ignore lint/correctness/useExhaustiveDependencies: load once when the page opens
  useEffect(() => {
    void load();
  }, []);

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>Vault</h1>
          <p className="muted">
            Logins and secrets your bots can use without the model seeing them. A bot writes a placeholder; the server puts the value in
            only when it sends the command to the computer.
          </p>
        </div>
        <button type="button" className="primary" onClick={() => setEditing("new")}>
          Add to the vault
        </button>
      </header>
      <p className="note">
        Values are encrypted on this server and can be replaced but never shown again. The server must be able to decrypt them for bots that
        work unattended, so whoever runs this server can read the vault.
      </p>

      {items === null ? null : items.length === 0 ? (
        <div className="empty-block">
          <p>The vault is empty. Add a login or a token, then choose which bots may use it.</p>
        </div>
      ) : (
        <ul className="vault-list">
          {items.map((item) => (
            <VaultRow key={item.id} item={item} onEdit={() => setEditing(item)} onUses={() => setUses(item)} onChanged={load} />
          ))}
        </ul>
      )}
      {editing ? (
        <VaultEditor
          item={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void load();
          }}
        />
      ) : null}
      {uses ? <VaultUses item={uses} onClose={() => setUses(null)} /> : null}
    </div>
  );
}

function VaultRow({
  item,
  onEdit,
  onUses,
  onChanged,
}: {
  item: VaultItemDTO;
  onEdit: () => void;
  onUses: () => void;
  onChanged: () => void;
}) {
  const bots = useStore((s) => s.bots);
  const allowed = bots.filter((b) => item.botIds.includes(b.id));
  const remove = async () => {
    if (!confirm(`Delete ${item.name} from the vault? Bots that use ${item.placeholder} will fail until you add it again.`)) return;
    await api.del(`/api/vault/${item.id}`).catch((err) => toast(errorText(err)));
    onChanged();
  };
  return (
    <li className="vault-item">
      <div className="vault-main">
        <div className="template-title">
          <strong className="mono">{item.name}</strong>
          <span className="cap">{KIND_LABEL[item.kind]}</span>
          {item.policy === "allow" ? <span className="cap warn">Used without asking</span> : null}
        </div>
        {item.kind === "login" ? (
          <p className="muted vault-meta">
            {item.username ?? "no username"}
            {item.url ? ` at ${item.url}` : ""}
          </p>
        ) : null}
        <p className="vault-placeholder">
          <code>{item.placeholder}</code>
          <button type="button" className="link" onClick={() => copy(item.placeholder)}>
            Copy
          </button>
        </p>
        <p className="muted vault-meta">
          {allowed.length ? (
            <span className="vault-bots">
              {allowed.map((b) => (
                <span key={b.id} className="vault-bot">
                  <BotMark bot={b} size={16} /> {b.name}
                </span>
              ))}
            </span>
          ) : (
            "No bot may use it yet."
          )}
        </p>
        {item.lastUsedAt ? <p className="muted vault-meta">Last used {timeAgo(item.lastUsedAt)}.</p> : null}
      </div>
      <div className="row-buttons template-actions">
        <button type="button" className="small" onClick={onEdit}>
          Edit
        </button>
        <button type="button" className="small" onClick={onUses}>
          Use log
        </button>
        <button type="button" className="danger-outline small" onClick={remove}>
          Delete
        </button>
      </div>
    </li>
  );
}

function VaultEditor({ item, onClose, onSaved }: { item: VaultItemDTO | null; onClose: () => void; onSaved: () => void }) {
  const bots = useStore((s) => s.bots);
  const [kind, setKind] = useState<VaultKind>(item?.kind ?? "login");
  const [name, setName] = useState(item?.name ?? "");
  const [url, setUrl] = useState(item?.url ?? "");
  const [username, setUsername] = useState(item?.username ?? "");
  const [secret, setSecret] = useState("");
  const [policy, setPolicy] = useState(item?.policy ?? "ask");
  const [botIds, setBotIds] = useState<string[]>(item?.botIds ?? []);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const fields: Record<string, unknown> = { name, policy, botIds };
    if (kind === "login") Object.assign(fields, { url: url.trim() || null, username: username.trim() || null });
    if (secret) fields[SECRET_FIELD[kind]] = secret;
    try {
      if (item) await api.patch(`/api/vault/${item.id}`, fields);
      else await api.post("/api/vault", { ...fields, kind });
      setSecret("");
      onSaved();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  const label = SECRET_LABEL[kind];
  return (
    <Modal title={item ? `Edit ${item.name}` : "Add to the vault"} onClose={onClose}>
      <form className="stack" onSubmit={submit} autoComplete="off">
        {item ? null : (
          <Field label="Kind">
            <select value={kind} onChange={(e) => setKind(e.target.value as VaultKind)}>
              <option value="login">Login (website, username, password)</option>
              <option value="secret">Secret (a token or key)</option>
              <option value="note">Note</option>
            </select>
          </Field>
        )}
        <Field label="Name" hint="Bots use it in placeholders. Lowercase letters, digits, - and _.">
          <input
            className="mono"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            maxLength={48}
            placeholder={kind === "login" ? "bank" : "github-token"}
          />
        </Field>
        {kind === "login" ? (
          <>
            <Field label="Website (optional)">
              <input type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/login" />
            </Field>
            <Field label="Username (optional)" hint="Bots and the vault list can see it.">
              <input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" />
            </Field>
          </>
        ) : null}
        <Field label={item ? `New ${label.toLowerCase()} (leave empty to keep it)` : label} hint="It is encrypted and never shown again.">
          {kind === "note" ? (
            <textarea rows={4} value={secret} onChange={(e) => setSecret(e.target.value)} required={!item} spellCheck={false} />
          ) : (
            <input
              type="password"
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              required={!item}
              autoComplete="new-password"
            />
          )}
        </Field>
        <fieldset className="checklist">
          <legend>Bots that may use it</legend>
          {bots.length === 0 ? <p className="muted">No bots yet.</p> : null}
          {bots.map((b) => (
            <label key={b.id}>
              <input
                type="checkbox"
                checked={botIds.includes(b.id)}
                onChange={() => setBotIds(botIds.includes(b.id) ? botIds.filter((x) => x !== b.id) : [...botIds, b.id])}
              />
              <span>{b.name}</span>
            </label>
          ))}
        </fieldset>
        <Field label="Each use">
          <select value={policy} onChange={(e) => setPolicy(e.target.value as "ask" | "allow")}>
            <option value="ask">Ask me every time (recommended)</option>
            <option value="allow">Allow those bots without asking</option>
          </select>
        </Field>
        {error ? <p className="error-text">{error}</p> : null}
        <div className="row-buttons end">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={busy || !name.trim() || (!item && !secret)}>
            {item ? "Save" : "Add to the vault"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function VaultUses({ item, onClose }: { item: VaultItemDTO; onClose: () => void }) {
  const [uses, setUses] = useState<VaultUseDTO[] | null>(null);
  useEffect(() => {
    api
      .get<VaultUseDTO[]>(`/api/vault/${item.id}/uses`)
      .then(setUses)
      .catch((err) => toast(errorText(err)));
  }, [item.id]);
  const OUTCOME = { allowed: "used (allowed without asking)", approved: "used after your approval", denied: "denied" } as const;
  return (
    <Modal title={`Use log: ${item.name}`} onClose={onClose}>
      {uses === null ? null : uses.length === 0 ? (
        <p className="muted">No bot has used it yet.</p>
      ) : (
        <ul className="vault-uses">
          {uses.map((u) => (
            <li key={u.id}>
              <strong>{u.botName}</strong> {OUTCOME[u.outcome]} in <span className="mono">{u.tool}</span>
              <span className="muted"> {timeAgo(u.createdAt)}</span>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
