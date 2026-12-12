// Small client for the RESTful JSON API. Each app asks the server its own way (platform.ts).

import { platform } from "./platform.ts";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await platform().fetch(path, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  const data = text ? JSON.parse(text) : undefined;
  if (!res.ok) throw new ApiError(res.status, data?.error ?? `Request failed (${res.status}).`);
  return data as T;
}

/** Sends a file as the raw body (an uploaded picture): a browser's file, or bytes and their type (the phone's). */
async function upload(path: string, file: Blob | { bytes: Uint8Array<ArrayBuffer>; type: string }): Promise<void> {
  const [body, type] = file instanceof Blob ? [file, file.type] : [file.bytes, file.type];
  const res = await platform().fetch(path, { method: "PUT", headers: { "content-type": type }, body });
  if (res.ok) return;
  const text = await res.text();
  let message = `Upload failed (${res.status}).`;
  try {
    message = JSON.parse(text).error ?? message;
  } catch {
    // Not JSON; keep the status.
  }
  throw new ApiError(res.status, message);
}

export const api = {
  get: <T>(path: string) => request<T>("GET", path),
  post: <T>(path: string, body: unknown = {}) => request<T>("POST", path, body),
  patch: <T>(path: string, body: unknown) => request<T>("PATCH", path, body),
  put: <T>(path: string, body: unknown) => request<T>("PUT", path, body),
  del: (path: string) => request<void>("DELETE", path),
  upload,
};

export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
