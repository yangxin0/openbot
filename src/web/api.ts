// Small client for the RESTful JSON API.

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: "same-origin",
  });
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  const data = text ? JSON.parse(text) : undefined;
  if (!res.ok) throw new ApiError(res.status, data?.error ?? `Request failed (${res.status}).`);
  return data as T;
}

/** Sends a file as the raw body (an uploaded picture). */
async function upload(path: string, file: Blob): Promise<void> {
  const res = await fetch(path, { method: "PUT", headers: { "content-type": file.type }, body: file, credentials: "same-origin" });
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
