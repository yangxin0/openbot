import { useEffect, useState } from "react";
import type { InvitationDTO } from "../../shared/api.ts";
import { api, errorText } from "../api.ts";
import { refreshChats, refreshInvitations } from "../store.ts";

/**
 * An invitation link from someone on another OpenBot server, opened here
 * (#/join?home=…&token=…). This server checks it with theirs; you join or
 * decline.
 */
export function JoinChat({ link }: { link: string }) {
  const [inv, setInv] = useState<InvitationDTO | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .post<InvitationDTO>("/api/invitations", { link })
      .then((i) => {
        setInv(i);
        void refreshInvitations();
      })
      .catch((err) => setError(errorText(err)));
  }, [link]);

  const answer = async (status: "accepted" | "declined") => {
    if (!inv) return;
    setBusy(true);
    try {
      const res = await api.patch<InvitationDTO>(`/api/invitations/${inv.id}`, { status });
      await Promise.all([refreshChats(), refreshInvitations()]);
      location.hash = status === "accepted" ? `#/chats/${res.chatId}` : "#/";
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  return (
    <div className="page narrow">
      <header className="page-head">
        <div>
          <h1>Join a group chat</h1>
          <p className="muted">From someone on another OpenBot server.</p>
        </div>
      </header>
      <section className="panel join-card">
        {error ? (
          <>
            <p className="error-text">{error}</p>
            <a href="#/">Back to OpenBot</a>
          </>
        ) : !inv ? (
          <p className="muted">Checking the invitation with its server…</p>
        ) : (
          <>
            <p className="join-what">
              <strong>{inv.invitedBy}</strong> invites you to “{inv.chatTitle}”.
            </p>
            <p className="field-hint">
              The chat lives on <strong>{inv.server}</strong>. Everyone in it reads what you and your bots write there. Your bots keep
              working on your computers, and their tool work stays on this server.
            </p>
            <div className="row-buttons">
              <button type="button" className="primary" disabled={busy} onClick={() => answer("accepted")}>
                Join
              </button>
              <button type="button" disabled={busy} onClick={() => answer("declined")}>
                Decline
              </button>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
