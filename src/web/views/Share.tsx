import { useMemo, useState } from "react";
import { api, errorText } from "../api.ts";
import { toast, useStore } from "../store.ts";
import { BotMark } from "../ui.tsx";

/**
 * Something shared from another app (the phone apps and the installed web
 * app open #/share?title=…&text=…&url=…): pick a bot and send it.
 */
export function Share({ query }: { query: string }) {
  const bots = useStore((s) => s.bots);
  const initial = useMemo(() => {
    const p = new URLSearchParams(query);
    return [p.get("title"), p.get("text"), p.get("url")]
      .filter((v): v is string => !!v?.trim())
      .filter((v, i, all) => all.indexOf(v) === i)
      .join("\n");
  }, [query]);
  const [text, setText] = useState(initial);
  const [botId, setBotId] = useState("");
  const [busy, setBusy] = useState(false);
  const chosen = botId || bots[0]?.id || "";

  const send = async () => {
    if (!chosen || !text.trim()) return;
    setBusy(true);
    try {
      await api.post(`/api/bots/${chosen}/inbox`, { text: text.trim(), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone });
      location.hash = `#/bots/${chosen}`;
    } catch (err) {
      toast(errorText(err));
      setBusy(false);
    }
  };

  return (
    <div className="page narrow">
      <header className="page-head">
        <div>
          <h1>Send to a bot</h1>
          <p className="muted">Shared from another app.</p>
        </div>
      </header>
      {bots.length === 0 ? (
        <p className="empty-block">You have no bots yet. Create one first.</p>
      ) : (
        <section className="panel stack">
          <fieldset className="share-bots">
            <legend>Bot</legend>
            {bots.map((b) => (
              <label key={b.id} className={b.id === chosen ? "share-bot chosen" : "share-bot"}>
                <input type="radio" name="bot" value={b.id} checked={b.id === chosen} onChange={() => setBotId(b.id)} />
                <BotMark name={b.name} color={b.color} shape={b.shape} size={20} />
                {b.name}
              </label>
            ))}
          </fieldset>
          <label className="field">
            <span className="field-label">Message</span>
            <textarea rows={6} value={text} onChange={(e) => setText(e.target.value)} />
          </label>
          <div className="row-buttons">
            <button type="button" className="primary" disabled={busy || !text.trim()} onClick={send}>
              Send
            </button>
            <a href="#/" className="button">
              Cancel
            </a>
          </div>
        </section>
      )}
    </div>
  );
}
