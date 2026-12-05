import { describe, expect, test } from "bun:test";
import { needsApproval, TOOL_BY_NAME, TOOLS, toolSpecs } from "../src/server/agent/tools.ts";
import type { BotRow } from "../src/server/db.ts";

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
  test("desktop actions follow the desktop permission, except waiting", () => {
    const computer = TOOL_BY_NAME.get("computer")!;
    expect(needsApproval(bot(), computer, undefined, null, { action: "screenshot" })).toBe(true);
    expect(needsApproval(bot(), computer, undefined, null, { action: "wait", duration: 1 })).toBe(false);
    expect(needsApproval(bot({ perm_desktop: "allow" }), computer, undefined, null, { action: "left_click" })).toBe(false);
  });

  test("browser reads never ask; clicks follow the browser permission", () => {
    const browser = TOOL_BY_NAME.get("browser")!;
    expect(needsApproval(bot(), browser, undefined, "a.example", { action: "read_page" })).toBe(false);
    expect(needsApproval(bot(), browser, undefined, "a.example", { action: "left_click" })).toBe(true);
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
