import { type FormEvent, useEffect, useState } from "react";
import { api, errorText } from "../../client/api.ts";
import { haveBot, refreshTemplates, useStore } from "../../client/store.ts";
import type { BotDTO, TemplateContent, TemplateDTO } from "../../shared/api.ts";
import { PICTURE_COLORS, SOFT_SHAPES } from "../../shared/pictures.ts";
import { type PictureChoice, PicturePicker } from "../pictures.tsx";
import { useThisComputer } from "../this-computer.ts";
import { Field, Modal } from "../ui.tsx";

const pick = <T,>(list: readonly T[]): T => list[Math.floor(Math.random() * list.length)];

/** What a bot made from a template starts with; shown wherever a template can be used. */
export const FROM_TEMPLATE_NOTE =
  "A bot made from a template starts with every permission on Ask, and its routines start paused. Read the instructions first: someone else may have written them.";

/**
 * A new bot: blank, from one of your or the gallery's templates, or from a
 * share link (`shared`). With a template, the instructions, memories and
 * routines come from it, and the model defaults to its suggestion.
 */
export function NewBot({
  onClose,
  template: given,
  shared,
}: {
  onClose: () => void;
  template?: TemplateDTO;
  shared?: { token: string; content: TemplateContent };
}) {
  const computers = useStore((s) => s.computers);
  const config = useStore((s) => s.config);
  const templates = useStore((s) => s.templates);
  const here = useThisComputer();
  // Like Grok Bot, a new bot asks nothing about computers. It works on the computer
  // of the desktop app you use, else on one that is online; its settings can move it.
  const computer =
    computers.find((c) => c.online && here?.status === "connected" && c.name === here.detail) ??
    computers.find((c) => c.online) ??
    computers[0] ??
    null;
  const [templateId, setTemplateId] = useState(given?.id ?? "");
  const [name, setName] = useState("");
  // A new bot starts with a random soft shape and colour; the picker changes them.
  const fresh = (): PictureChoice => ({ pictureStyle: "soft", shape: pick(SOFT_SHAPES), color: pick(PICTURE_COLORS.slice(1, -1)).hex });
  const [picture, setPicture] = useState<PictureChoice>(fresh);
  const [model, setModel] = useState("");
  const [instructions, setInstructions] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!given && !shared) refreshTemplates().catch(() => {});
  }, [given, shared]);

  const chosen: TemplateContent | null = shared?.content ?? given ?? templates.find((t) => t.id === templateId) ?? null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const common = { computerId: computer?.id ?? null, ...picture, ...(name.trim() ? { name } : {}), ...(model ? { model } : {}) };
      const bot = await api.post<BotDTO>(
        "/api/bots",
        shared
          ? { ...common, shareToken: shared.token }
          : chosen
            ? { ...common, templateId }
            : { ...common, model: model || config?.defaultModel, instructions },
      );
      haveBot(bot);
      location.hash = `#/bots/${bot.id}`;
      onClose();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  const models = config?.models ?? [];
  const suggested = chosen?.model ? (models.find((m) => m.id === chosen.model)?.label ?? null) : null;
  return (
    <Modal title={chosen ? `New bot from ${chosen.name}` : "Create a new bot"} onClose={onClose}>
      <form className="new-bot" onSubmit={submit}>
        <PicturePicker
          name={name || "New bot"}
          value={picture}
          onChange={(p) => setPicture((old) => ({ ...old, ...p }))}
          onReset={() => setPicture(fresh())}
        />
        <input
          className="name-input"
          aria-label="Name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={chosen?.name ?? "Name your bot"}
          required={!chosen}
          maxLength={64}
          // biome-ignore lint/a11y/noAutofocus: the dialog opens to name the bot
          autoFocus
        />
        {chosen ? (
          <p className="note">
            {chosen.description ? `${chosen.description} ` : ""}
            {FROM_TEMPLATE_NOTE}
          </p>
        ) : null}
        <details className="more-options" open={!!given || !!shared}>
          <summary>More options</summary>
          <div className="stack">
            {!given && !shared && templates.length ? (
              <Field label="Start from">
                <select value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
                  <option value="">A blank bot</option>
                  {templates.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                      {t.mine ? "" : ` (gallery, by ${t.author})`}
                    </option>
                  ))}
                </select>
              </Field>
            ) : null}
            <Field label="Model">
              <select value={model} onChange={(e) => setModel(e.target.value)}>
                <option value="">
                  {suggested
                    ? `The template's choice (${suggested})`
                    : chosen?.model
                      ? "The server's default (the template's model is not available here)"
                      : "The server's default"}
                </option>
                {models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </Field>
            {chosen ? null : (
              <Field label="Role and instructions" hint="You can also give it its job in your first message.">
                <textarea rows={3} value={instructions} onChange={(e) => setInstructions(e.target.value)} />
              </Field>
            )}
          </div>
        </details>
        {computers.length > 1 && computer ? (
          <p className="field-hint center">
            It works on <strong>{computer.name}</strong>; you can move it to another computer in its details.
          </p>
        ) : computers.length === 0 ? (
          <p className="field-hint center">
            Until you add a computer (in Settings, or with the OpenBot desktop app), it can chat but not run commands.
          </p>
        ) : null}
        {error ? <p className="error-text">{error}</p> : null}
        <div className="row-buttons end">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={busy || (!chosen && !name.trim())}>
            Create
          </button>
        </div>
      </form>
    </Modal>
  );
}
