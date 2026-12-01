/** The tab title: how many things need you, then the open chat ("(2) Writer · OpenBot"). */
export function pageTitle(waiting: number, chat: string | null): string {
  return `${waiting > 0 ? `(${waiting}) ` : ""}${chat ? `${chat} · ` : ""}OpenBot`;
}
