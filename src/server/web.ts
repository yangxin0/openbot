// The web UI: Bun bundles index.html with its TSX and CSS at startup.

import index from "../web/index.html";

export async function webRoutes(): Promise<Record<string, unknown>> {
  return { "/": index };
}
