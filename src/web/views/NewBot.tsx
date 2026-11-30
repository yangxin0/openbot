import { type FormEvent, useState } from "react";
import type { BotDTO } from "../../shared/api.ts";
import { api, errorText } from "../api.ts";
import { refreshBots, useStore } from "../store.ts";
import { Field, Modal } from "../ui.tsx";

export function NewBot({ onClose }: { onClose: () => void }) {
  const computers = useStore((s) => s.computers);
  const config = useStore((s) => s.config);
  const firstOnline = computers.find((c) => c.online) ?? computers[0];
  const [name, setName] = useState("");
  const [computerId, setComputerId] = useState(firstOnline?.id ?? "");
  const [model, setModel] = useState(config?.defaultModel ?? "");
  const [instructions, setInstructions] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const bot = await api.post<BotDTO>("/api/bots", { name, computerId: computerId || null, model, instructions });
      await refreshBots();
      location.hash = `#/bots/${bot.id}`;
      onClose();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  const models = config?.models ?? [];
  return (
    <Modal title="New bot" onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <Field label="Name">
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Researcher" required maxLength={64} />
        </Field>
        <Field
          label="Computer"
          hint={
            computers.length ? "Where the bot runs commands. You can change it later." : "Add a computer first to let the bot run commands."
          }
        >
          <select value={computerId} onChange={(e) => setComputerId(e.target.value)}>
            <option value="">No computer (chat only)</option>
            {computers.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
                {c.online ? "" : " (offline)"}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Model">
          <select value={model} onChange={(e) => setModel(e.target.value)}>
            {!models.some((m) => m.id === model) && model ? <option value={model}>{model}</option> : null}
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Role and instructions (optional)" hint="For example: “You maintain my blog in ~/blog. Publish only after I approve.”">
          <textarea rows={4} value={instructions} onChange={(e) => setInstructions(e.target.value)} />
        </Field>
        {error ? <p className="error-text">{error}</p> : null}
        <div className="row-buttons end">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={busy || !name.trim()}>
            Create bot
          </button>
        </div>
      </form>
    </Modal>
  );
}
