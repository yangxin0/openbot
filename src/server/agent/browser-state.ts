// The browser's tabs and downloads after an action, as words for the model (a browser result's
// browser_state block, which the computer sends with each browser result).

/** The tabs and downloads after a browser action, as the model reads them. */
export function browserStateText(b: any): string {
  const tabs = (b.tabs ?? []) as { tab_id: string; title: string; url: string; active?: boolean }[];
  const changes = (b.state_changes ?? []) as any[];
  const opened = changes.filter((c) => c.type === "tab_opened").map((c) => c.tab_id);
  const lines = tabs.map(
    (t) => `  - ${t.tab_id}: "${t.title}" (${t.url})${t.active ? " (current)" : ""}${opened.includes(t.tab_id) ? " (just opened)" : ""}`,
  );
  const files = changes.flatMap((c) => {
    const from = c.url ? ` from ${c.url}` : "";
    if (c.type === "download_started") return [`Download ${c.download_id} started${from}.`];
    if (c.type === "download_completed") {
      return [
        `Download ${c.download_id}${from} completed${c.path ? `, saved to ${c.path}` : ""}${c.size_bytes !== undefined ? ` (${c.size_bytes} bytes)` : ""}.`,
      ];
    }
    return c.type === "download_failed" ? [`Download ${c.download_id}${from} failed${c.error ? `: ${c.error}` : ""}.`] : [];
  });
  return [lines.length ? `Tabs:\n${lines.join("\n")}` : "No tabs open.", ...files].join("\n");
}
