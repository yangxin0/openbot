// The actions of a bot's browser as the server asks its computer for them: each one action of a script
// (src/server/agent/browser-script.ts), done by the agent (src/computer/browser.ts).

/** Actions on one element, a ref: which one it is is said first, and it must be the one allowed. */
export const BROWSER_AIMED: ReadonlySet<string> = new Set([
  "left_click",
  "right_click",
  "middle_click",
  "double_click",
  "triple_click",
  "hover",
  "type",
  "form_input",
  "file_upload",
  "scroll_to",
]);

/** Actions that only read or move around; the rest need the browser permission. */
export const BROWSER_READ_MEMBERS: ReadonlySet<string> = new Set([
  "navigate",
  "screenshot",
  "zoom",
  "read_page",
  "find",
  "get_page_text",
  "wait",
  "wait_for",
  "describe",
  "list_tabs",
  "switch_tab",
  "new_tab",
  "close_tab",
  "scroll",
  "scroll_to",
  "hover",
]);
