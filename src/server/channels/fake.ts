// A channel for tests: messages are injected by the test and replies are
// recorded. Only available when the server runs with the mock model.

import type { Decision } from "../agent/runner.ts";
import type { AdapterFactory } from "./manager.ts";
import type { AdapterContext, ApprovalPrompt, ChannelAdapter, ConversationRef, Incoming, Sender } from "./types.ts";

export class FakeAdapter implements ChannelAdapter {
  ctx: AdapterContext | null = null;
  sent: { conversation: string; text: string }[] = [];
  prompts: { conversation: string; prompt: ApprovalPrompt }[] = [];
  resolved: { approvalId: string; status: string }[] = [];

  async start(ctx: AdapterContext) {
    this.ctx = ctx;
    ctx.status("connected");
  }
  async stop() {
    this.ctx = null;
  }
  async send(c: ConversationRef, text: string) {
    this.sent.push({ conversation: c.externalId, text });
  }
  async sendApproval(c: ConversationRef, prompt: ApprovalPrompt) {
    this.prompts.push({ conversation: c.externalId, prompt });
  }
  async approvalResolved(_c: ConversationRef, approvalId: string, status: string) {
    this.resolved.push({ approvalId, status });
  }

  /** The test: someone writes. */
  inject(msg: Incoming) {
    this.ctx?.receive(msg);
  }
  /** The test: someone presses a button. */
  press(approvalId: string, decision: Decision, sender: Sender): boolean {
    return this.ctx?.answer(approvalId, decision, sender) ?? false;
  }
}

export const fakeFactory: AdapterFactory = {
  kind: "fake",
  label: "Test channel",
  check: (credentials) => ({ credentials: { token: String((credentials as { token?: unknown })?.token ?? "fake") }, settings: {} }),
  create: () => new FakeAdapter(),
  linkHint: (code) => `Send ${code}`,
};
