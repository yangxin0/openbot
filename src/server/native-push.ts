// Push to the iOS and Android apps: Apple's APNs (HTTP/2, a token signed
// with the admin's .p8 key) and Google's FCM HTTP v1 API (an access token
// from a service account). Both are used only when the admin configures
// them; the credentials must belong to the same app build (bundle id,
// Firebase project) that the phones run. Messages carry what Web Push
// carries: what needs you, never secrets or tool output.

import { createPrivateKey, createSign, type KeyObject, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import http2 from "node:http2";
import type { PushMessage } from "./push.ts";

export type SendResult = "sent" | "gone" | "failed";

const b64url = (b: Buffer | string) => Buffer.from(b).toString("base64url");

// ---------- APNs ----------

export interface ApnsSettings {
  /** The .p8 key's file, or its text in `key` (a key saved in the server console). */
  keyFile: string;
  key?: string;
  keyId: string;
  teamId: string;
  /** The app's bundle id. */
  topic: string;
  /** https://api.push.apple.com, the sandbox, or a test server. */
  host: string;
}

export class Apns {
  private key: KeyObject;
  private token: { value: string; at: number } | null = null;
  private session: http2.ClientHttp2Session | null = null;

  constructor(private s: ApnsSettings) {
    this.key = createPrivateKey(s.key ?? readFileSync(s.keyFile));
  }

  /** The provider token: an ES256 JWT, reused for 50 minutes (Apple refuses refreshing more than every 20). */
  private bearer(): string {
    const now = Math.floor(Date.now() / 1000);
    if (this.token && now - this.token.at < 50 * 60) return this.token.value;
    const head = b64url(JSON.stringify({ alg: "ES256", kid: this.s.keyId }));
    const claims = b64url(JSON.stringify({ iss: this.s.teamId, iat: now }));
    const sig = sign("sha256", Buffer.from(`${head}.${claims}`), { key: this.key, dsaEncoding: "ieee-p1363" });
    this.token = { value: `${head}.${claims}.${b64url(sig)}`, at: now };
    return this.token.value;
  }

  private connect(): http2.ClientHttp2Session {
    if (this.session && !this.session.closed && !this.session.destroyed) return this.session;
    const session = http2.connect(this.s.host);
    session.on("error", () => session.destroy());
    session.on("goaway", () => session.close());
    session.unref();
    this.session = session;
    return session;
  }

  send(deviceToken: string, msg: PushMessage): Promise<SendResult> {
    const payload = JSON.stringify({
      aps: {
        alert: { title: msg.title, body: msg.body },
        sound: "default",
        "thread-id": msg.tag.split("-")[0],
        // The phone app's buttons for it: Allow (once) and Deny, or Allow for this task and Deny.
        ...(msg.approvalId ? { category: msg.allowsTask ? "APPROVAL_TASK" : "APPROVAL" } : {}),
      },
      url: msg.url,
      ...(msg.approvalId ? { approvalId: msg.approvalId } : {}),
    });
    return new Promise((resolve) => {
      let req: http2.ClientHttp2Stream;
      try {
        req = this.connect().request({
          ":method": "POST",
          ":path": `/3/device/${deviceToken}`,
          authorization: `bearer ${this.bearer()}`,
          "apns-topic": this.s.topic,
          "apns-push-type": "alert",
          "apns-priority": msg.approvalId || msg.urgent ? "10" : "5",
          "apns-collapse-id": msg.tag.slice(0, 64),
          "content-type": "application/json",
        });
      } catch {
        return resolve("failed");
      }
      let status = 0;
      let body = "";
      const timer = setTimeout(() => {
        req.close();
        resolve("failed");
      }, 15_000);
      req.on("response", (h) => {
        status = Number(h[":status"]);
      });
      req.on("data", (d: Buffer) => {
        body += d.toString();
      });
      req.on("error", () => {
        clearTimeout(timer);
        resolve("failed");
      });
      req.on("end", () => {
        clearTimeout(timer);
        if (status === 200) return resolve("sent");
        const reason = (() => {
          try {
            return (JSON.parse(body) as { reason?: string }).reason ?? "";
          } catch {
            return "";
          }
        })();
        // The app was removed, or the token belongs to another app build.
        resolve(status === 410 || ["BadDeviceToken", "DeviceTokenNotForTopic", "Unregistered"].includes(reason) ? "gone" : "failed");
      });
      req.end(payload);
    });
  }

  close() {
    this.session?.close();
  }
}

// ---------- FCM ----------

interface ServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
  token_uri: string;
}

export class Fcm {
  private account: ServiceAccount;
  private access: { token: string; until: number } | null = null;

  /** `api` is https://fcm.googleapis.com, or a test server. The account is a file, or its JSON text. */
  constructor(
    serviceAccount: string,
    private api: string,
  ) {
    const text = serviceAccount.trimStart().startsWith("{") ? serviceAccount : readFileSync(serviceAccount, "utf8");
    const sa = JSON.parse(text) as Partial<ServiceAccount>;
    if (!sa.project_id || !sa.client_email || !sa.private_key) throw new Error("The FCM service account file is missing fields.");
    this.account = { token_uri: "https://oauth2.googleapis.com/token", ...sa } as ServiceAccount;
  }

  /** An OAuth access token for FCM, from a JWT signed with the service account's key. */
  private async accessToken(): Promise<string> {
    if (this.access && this.access.until > Date.now() + 60_000) return this.access.token;
    const now = Math.floor(Date.now() / 1000);
    const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
    const claims = b64url(
      JSON.stringify({
        iss: this.account.client_email,
        scope: "https://www.googleapis.com/auth/firebase.messaging",
        aud: this.account.token_uri,
        iat: now,
        exp: now + 3600,
      }),
    );
    const signer = createSign("RSA-SHA256");
    signer.update(`${head}.${claims}`);
    const assertion = `${head}.${claims}.${b64url(signer.sign(this.account.private_key))}`;
    const res = await fetch(this.account.token_uri, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!res.ok || !body.access_token) throw new Error(`FCM sign-in failed (${res.status}).`);
    this.access = { token: body.access_token, until: Date.now() + (body.expires_in ?? 3600) * 1000 };
    return body.access_token;
  }

  async send(deviceToken: string, msg: PushMessage): Promise<SendResult> {
    try {
      const res = await fetch(`${this.api}/v1/projects/${this.account.project_id}/messages:send`, {
        method: "POST",
        headers: { authorization: `Bearer ${await this.accessToken()}`, "content-type": "application/json" },
        body: JSON.stringify({
          message: {
            token: deviceToken,
            notification: { title: msg.title, body: msg.body },
            data: { url: msg.url, tag: msg.tag, ...(msg.approvalId ? { approvalId: msg.approvalId } : {}) },
            android: { priority: msg.approvalId || msg.urgent ? "HIGH" : "NORMAL", notification: { tag: msg.tag } },
          },
        }),
        signal: AbortSignal.timeout(15_000),
      });
      if (res.ok) return "sent";
      const text = await res.text();
      // The app was removed or reinstalled: the token is no longer valid.
      return res.status === 404 || /UNREGISTERED/.test(text) ? "gone" : "failed";
    } catch {
      return "failed";
    }
  }
}
