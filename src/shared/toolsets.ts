// The actions of the `browser` tool, shared by the server and the computer agent. They follow the
// members of Anthropic's browser toolset, whose formats the agent keeps.

/** browser_toolset_20260801: 27 default members and file_upload; the other optional ones stay off. */
export const BROWSER_MEMBERS = [
  "navigate",
  "screenshot",
  "zoom",
  "left_click",
  "right_click",
  "middle_click",
  "double_click",
  "triple_click",
  "hover",
  "left_click_drag",
  "left_mouse_down",
  "left_mouse_up",
  "mouse_move",
  "scroll",
  "scroll_to",
  "type",
  "key",
  "hold_key",
  "wait",
  "read_page",
  "find",
  "get_page_text",
  "form_input",
  "file_upload",
  "new_tab",
  "list_tabs",
  "switch_tab",
  "close_tab",
] as const;

/** Browser members that only read or move around; the rest need the browser permission. */
export const BROWSER_READ_MEMBERS: ReadonlySet<string> = new Set([
  "navigate",
  "screenshot",
  "zoom",
  "read_page",
  "find",
  "get_page_text",
  "wait",
  "list_tabs",
  "switch_tab",
  "new_tab",
  "close_tab",
  "scroll",
  "scroll_to",
  "mouse_move",
  "hover",
]);
