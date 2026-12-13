// The phone app's live view (PLAN 160g2, the canvas's "Watching on a phone"): this web app's LiveView alone, in
// the app's web view (alone.ts, `?window=watch#/bots/<id>`), opened at the part, tab or agent the app asked for;
// a step the bot handed over (`take`) makes the screen yours at once. Closing it tells the app, as does a view
// that cannot be shown.

import { useEffect, useRef } from "react";
import { useStore } from "../../client/store.ts";
import { PARTS, type Part } from "../../shared/protocol.ts";
import { closeWatch } from "../alone.ts";
import { LiveView } from "./LiveView.tsx";

/** How long the bot may take to come (with the live connection) before the app hears it cannot be shown. */
const BOT_MS = 20_000;

export function WatchAlone({ route, signedIn }: { route: string; signedIn: boolean }) {
  const botId = /^bots\/([\w-]+)$/.exec(route)?.[1];
  const q = new URLSearchParams(location.search);
  const asked = q.get("part");
  const part: Part = PARTS.includes(asked as Part) ? (asked as Part) : "browser";
  const bot = useStore((s) => s.bots.find((b) => b.id === botId));
  const computer = useStore((s) => (bot ? (s.computers.find((c) => c.id === bot.computerId) ?? null) : null));
  // A step handed over by this bot only.
  const take = useStore((s) => s.approvals.find((a) => a.id === q.get("take") && a.group === "handoff" && a.botId === botId));
  // Not signed in (the ticket's cookie did not stay), or the bot never comes: the app hears it cannot be shown,
  // and closes its view (it has no other way out). A bot that was here and went (deleted): it closes too.
  const seen = useRef(false);
  useEffect(() => {
    if (!signedIn) return closeWatch(true);
    if (bot) {
      seen.current = true;
      return;
    }
    if (seen.current) return closeWatch();
    const late = setTimeout(() => closeWatch(true), BOT_MS);
    return () => clearTimeout(late);
  }, [bot, signedIn]);
  if (!signedIn) return <div className="boot">Open it again from the app.</div>;
  if (!bot) return <div className="boot">OpenBot</div>;
  return (
    <LiveView
      bot={bot}
      computer={computer}
      start={{ part, tab: q.get("tab") ?? undefined, agent: q.get("agent") ?? undefined }}
      take={take}
      onClose={() => closeWatch()}
    />
  );
}
