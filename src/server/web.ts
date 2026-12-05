// The web UI: index.html with its TSX and CSS, bundled by Bun. In development Bun does that
// itself, with hot reload. Otherwise the files are built once at startup and sent compressed
// to whoever takes that: uncompressed, with the font inside the stylesheet in two formats,
// the app's own files were 771 KB, a minute and a half on a slow link after every update,
// with a blank window meanwhile.

import { join } from "node:path";
import index from "../web/index.html";

type Handler = (req: Request) => Response;

/** A file that stays the same while the server runs, sent compressed when the other side takes it. */
export function staticFile(bytes: Uint8Array<ArrayBuffer>, type: string, cache: string, tag: string): Handler {
  const gzip = Bun.gzipSync(bytes, { level: 9 });
  const etag = `"${tag}"`;
  return (req) => {
    const headers: Record<string, string> = { "content-type": type, "cache-control": cache, etag, vary: "accept-encoding" };
    if (req.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
    if (/\bgzip\b/.test(req.headers.get("accept-encoding") ?? ""))
      return new Response(gzip, { headers: { ...headers, "content-encoding": "gzip" } });
    return new Response(bytes, { headers });
  };
}

async function build(): Promise<Record<string, Handler>> {
  const out = await Bun.build({
    entrypoints: [join(import.meta.dir, "../web/index.html")],
    minify: true,
    target: "browser",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  if (!out.success) throw new AggregateError(out.logs, "The web app could not be built.");
  const routes: Record<string, Handler> = {};
  for (const file of out.outputs) {
    const path = file.path.replace(/^\.?\/?/, "/");
    const page = path === "/index.html";
    // The page is asked for every time and names its files by what is in them, so those are kept for good.
    routes[page ? "/" : path] = staticFile(
      new Uint8Array(await file.arrayBuffer()),
      file.type,
      page ? "no-cache" : "public, max-age=31536000, immutable",
      file.hash ?? Bun.hash(await file.arrayBuffer()).toString(36),
    );
  }
  return routes;
}

let built: Promise<Record<string, Handler>> | null = null;

export async function webRoutes(opts: { development?: boolean } = {}): Promise<Record<string, unknown>> {
  if (opts.development) return { "/": index };
  built ??= build();
  return built;
}
