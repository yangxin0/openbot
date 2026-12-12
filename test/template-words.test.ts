// What the apps say about a template (src/client/templates.ts), the same in the web app and on the phone.

import { expect, test } from "bun:test";
import { templateCounts, templateRoutineWhen } from "../src/client/templates.ts";
import type { TemplateDTO } from "../src/shared/api.ts";

test("what a template holds, on one line", () => {
  const t = { memories: ["a"], routines: [], model: null, updatedAt: Date.now() } as unknown as TemplateDTO;
  expect(templateCounts(t)).toBe("1 memory, 0 routines. Updated just now.");
  expect(templateCounts({ ...t, memories: ["a", "b"], model: "anthropic/claude" })).toBe(
    "2 memories, 0 routines, suggests anthropic/claude. Updated just now.",
  );
});

test("when a template's routine runs", () => {
  expect(templateRoutineWhen({ name: "r", kind: "schedule", cron: "0 8 * * *", timezone: "UTC", prompt: "p" })).toBe(
    'cron "0 8 * * *" UTC',
  );
  expect(templateRoutineWhen({ name: "r", kind: "webhook", prompt: "p" })).toBe("webhook (a new URL is made)");
});
