// The buttons of an approval's notification, by the server's categories (src/server/native-push.ts), and the
// answer each sends. Their Allow is the card's own: on a desktop approval it covers the rest of the task.

export const APPROVAL = "APPROVAL";
export const APPROVAL_TASK = "APPROVAL_TASK";
export const ALLOW = "ALLOW";
export const ALLOW_TASK = "ALLOW_TASK";
export const DENY = "DENY";

/** Each category's buttons, in the order the system shows them. */
export const APPROVAL_BUTTONS: Record<string, { identifier: string; buttonTitle: string; destructive?: boolean }[]> = {
  [APPROVAL]: [
    { identifier: ALLOW, buttonTitle: "Allow" },
    { identifier: DENY, buttonTitle: "Deny", destructive: true },
  ],
  [APPROVAL_TASK]: [
    { identifier: ALLOW_TASK, buttonTitle: "Allow for this task" },
    { identifier: DENY, buttonTitle: "Deny", destructive: true },
  ],
};

/** What a pressed button answers, or null for a tap on the notification itself. */
export function answerOf(action: string): "allow" | "run" | "deny" | null {
  return action === ALLOW ? "allow" : action === ALLOW_TASK ? "run" : action === DENY ? "deny" : null;
}
