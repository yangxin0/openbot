// Members of Anthropic's client toolsets, shared by the server and the computer agent.

/** browser_toolset_20260801: 27 default members plus 4 optional ones (which stay off). */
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

export const BROWSER_HALT_TEXT = "Not executed: an earlier action in this turn failed.";

/** computer_toolset_20260801: 17 members. */
export const COMPUTER_MEMBERS = [
  "screenshot",
  "zoom",
  "left_click",
  "right_click",
  "middle_click",
  "double_click",
  "triple_click",
  "left_click_drag",
  "mouse_move",
  "left_mouse_down",
  "left_mouse_up",
  "cursor_position",
  "scroll",
  "type",
  "key",
  "hold_key",
  "wait",
] as const;

/** Computer members that only look; the rest control the desktop. */
export const COMPUTER_READ_MEMBERS: ReadonlySet<string> = new Set(["screenshot", "zoom", "cursor_position", "wait"]);

export const COMPUTER_HALT_TEXT = "Not executed: an earlier computer action in this turn failed.";
