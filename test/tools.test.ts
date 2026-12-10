import { describe, expect, test } from "bun:test";
import { BROWSER_ACTION, desktopTools, needsApproval, TOOL_BY_NAME, TOOLS, toolSpecs, toolsFor } from "../src/server/agent/tools.ts";
import type { BotRow } from "../src/server/db.ts";
import { BASIC_CAPABILITIES } from "../src/shared/protocol.ts";

const bot = (perm: Partial<Pick<BotRow, "perm_shell" | "perm_write" | "perm_browser" | "perm_desktop">> = {}): BotRow => ({
  id: "bot_x",
  user_id: "usr_x",
  name: "Test",
  color: "#000",
  shape: "",
  picture_style: "soft",
  instructions: "",
  model: "mock/scripted",
  effort: "high",
  computer_id: null,
  workspace: "~/OpenBot/test",
  perm_shell: "ask",
  perm_write: "ask",
  perm_browser: "ask",
  perm_desktop: "ask",
  template_id: null,
  template_name: null,
  read_at: null,
  pinned_at: null,
  unread_mark: 0,
  section_id: null,
  hidden: 0,
  created_at: 0,
  updated_at: 0,
  ...perm,
});

describe("tool specs", () => {
  test("every tool has an object schema the model APIs accept", () => {
    for (const spec of toolSpecs()) {
      expect(spec.input_schema.type).toBe("object");
      expect(spec.input_schema.$schema).toBeUndefined();
      expect(spec.description.length).toBeGreaterThan(20);
    }
  });

  test("tool names are unique", () => {
    expect(new Set(TOOLS.map((t) => t.name)).size).toBe(TOOLS.length);
  });

  test("required fields are marked required", () => {
    const shell = toolSpecs().find((s) => s.name === "shell")!;
    expect(shell.input_schema.required).toEqual(["command"]);
  });

  test("input validation rejects bad input", () => {
    const shell = TOOL_BY_NAME.get("shell")!;
    expect(shell.schema.safeParse({ command: "ls" }).success).toBe(true);
    expect(shell.schema.safeParse({}).success).toBe(false);
    expect(shell.schema.safeParse({ command: "ls", timeout_seconds: 99999 }).success).toBe(false);
  });
});

describe("approvals", () => {
  test("the desktop and Cua Driver's tools follow the desktop permission; a run's grant covers them", () => {
    const desktop = TOOL_BY_NAME.get("desktop")!;
    const caps = {
      ...BASIC_CAPABILITIES,
      desktop: {
        driver: "macos" as const,
        width: 1,
        height: 1,
        scale: 1,
        screen: true,
        input: true,
        tools: [{ name: "click", description: "Click.", inputSchema: { type: "object" } }],
      },
    };
    const [click] = desktopTools(caps);
    expect(needsApproval(bot(), desktop, undefined, null, { purpose: "x" })).toBe(true);
    expect(needsApproval(bot(), click!, undefined, null, { element_token: "s00000001:1" })).toBe(true);
    expect(needsApproval(bot({ perm_desktop: "allow" }), click!, undefined, null, {})).toBe(false);
    expect(needsApproval(bot(), click!, { run: new Set(["desktop"]), sites: [] }, null, {})).toBe(false);
    // Offered once the bot called desktop in the run, in place of it; never without a desktop that has them.
    expect(toolsFor(caps).map((t) => t.name)).toContain("desktop");
    expect(toolsFor(caps).map((t) => t.name)).not.toContain("click");
    expect(toolsFor(caps, true).map((t) => t.name)).toContain("click");
    expect(toolsFor(caps, true).map((t) => t.name)).not.toContain("desktop");
    expect(toolsFor({ ...caps, desktop: { ...caps.desktop, tools: [] } }).map((t) => t.name)).not.toContain("desktop");
  });

  test("a script's reads never ask; its clicks, typing and a dialog's OK follow the browser permission", () => {
    const ask = (input: Record<string, unknown>) => needsApproval(bot(), BROWSER_ACTION, undefined, "a.example", input);
    for (const action of ["read_page", "find", "screenshot", "wait_for", "navigate", "scroll", "list_tabs"])
      expect(ask({ action })).toBe(false);
    for (const action of ["left_click", "type", "form_input", "key", "file_upload", "left_click_drag"]) expect(ask({ action })).toBe(true);
    expect(ask({ action: "dialog", accept: false })).toBe(false);
    expect(ask({ action: "dialog", accept: true })).toBe(true);
    // The script itself asks nothing: each of its actions does.
    expect(needsApproval(bot(), TOOL_BY_NAME.get("browser")!)).toBe(false);
  });

  test("reads never ask", () => {
    expect(needsApproval(bot(), TOOL_BY_NAME.get("read_file")!)).toBe(false);
    expect(needsApproval(bot(), TOOL_BY_NAME.get("list_files")!)).toBe(false);
  });

  test("server tools never ask", () => {
    expect(needsApproval(bot(), TOOL_BY_NAME.get("memory_save")!)).toBe(false);
  });

  test("shell and screenshot follow the shell permission", () => {
    expect(needsApproval(bot(), TOOL_BY_NAME.get("shell")!)).toBe(true);
    expect(needsApproval(bot(), TOOL_BY_NAME.get("screenshot")!)).toBe(true);
    expect(needsApproval(bot({ perm_shell: "allow" }), TOOL_BY_NAME.get("shell")!)).toBe(false);
    expect(needsApproval(bot({ perm_shell: "allow" }), TOOL_BY_NAME.get("write_file")!)).toBe(true);
  });

  test("file changes follow the write permission", () => {
    expect(needsApproval(bot({ perm_write: "allow" }), TOOL_BY_NAME.get("write_file")!)).toBe(false);
    expect(needsApproval(bot({ perm_write: "allow" }), TOOL_BY_NAME.get("edit_file")!)).toBe(false);
  });
});
