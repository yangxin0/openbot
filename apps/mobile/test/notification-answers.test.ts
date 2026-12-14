// An approval's notification on a phone (apps/mobile/src/notification-answers.ts): its Allow is the card's own.

import { expect, test } from "bun:test";
import { APPROVAL, APPROVAL_BUTTONS, APPROVAL_TASK, answerOf } from "../src/notification-answers.ts";

test("a desktop approval's Allow says and allows the task; any other allows this once", () => {
  expect(APPROVAL_BUTTONS[APPROVAL_TASK]?.map((b) => b.buttonTitle)).toEqual(["Allow for this task", "Deny"]);
  expect(APPROVAL_BUTTONS[APPROVAL]?.map((b) => b.buttonTitle)).toEqual(["Allow", "Deny"]);
  const [task, taskDeny] = APPROVAL_BUTTONS[APPROVAL_TASK] ?? [];
  const [once, deny] = APPROVAL_BUTTONS[APPROVAL] ?? [];
  expect([task, once, deny, taskDeny].map((b) => answerOf(b?.identifier ?? ""))).toEqual(["run", "allow", "deny", "deny"]);
  // A tap on the notification itself answers nothing.
  expect(answerOf("expo.modules.notifications.actions.DEFAULT")).toBeNull();
});
