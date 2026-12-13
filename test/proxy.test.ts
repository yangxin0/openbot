// Going to a model provider through a proxy: every kind, everything that can fail, and never
// around it.

import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { createProviderEntry, Models } from "../src/server/agent/models.ts";
import type { ProviderConfig } from "../src/server/config.ts";
import { loadConfig } from "../src/server/config.ts";
import { ProxyRoute, type ProxySettings } from "../src/server/proxy.ts";
import { proxyAddress, readProxy } from "../src/shared/proxy.ts";
import { certificate, type FakeProxy, fakeProxy } from "./fixtures/fake-proxy.ts";

const pem = certificate();
let http: FakeProxy;
let https: FakeProxy;
let socks5: FakeProxy;
let direct = 0;
const answer = async (req: Request) => {
  direct++;
  const { pathname } = new URL(req.url);
  if (pathname === "/stream")
    return new Response(
      new ReadableStream({
        async start(c) {
          for (const n of [1, 2, 3]) {
            c.enqueue(`data: ${n}\n\n`);
            await Bun.sleep(30);
          }
          c.close();
        },
      }),
    );
  if (pathname === "/size") return new Response(String((await req.text()).length));
  if (pathname === "/away") return Response.redirect("http://elsewhere.example/");
  if (pathname === "/v1/models") return Response.json({ data: [{ id: "one", display_name: "One" }], has_more: false });
  return new Response(`hello from ${req.headers.get("host")}`);
};
const plain = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: answer });
const routes: ProxyRoute[] = [];
const route = (kind: "http" | "https" | "socks5", over: Partial<ProxySettings> = {}) => {
  const r = new ProxyRoute({ kind, host: "localhost", port: { http, https, socks5 }[kind].port, ...over });
  routes.push(r);
  return r;
};
const text = async (r: ProxyRoute, url: string, init?: RequestInit) => (await r.fetch(url, init)).text();
const fails = (r: ProxyRoute, url: string) =>
  r.fetch(url).then(
    () => "it worked",
    (e) => e.message,
  );

beforeAll(async () => {
  http = await fakeProxy("http");
  https = await fakeProxy("https", pem);
  socks5 = await fakeProxy("socks5");
}, 15_000);

afterEach(() => {
  for (const r of routes.splice(0)) r.close();
  for (const p of [http, https, socks5]) Object.assign(p, { wants: null, answer: 0, asked: [] });
  direct = 0;
});

afterAll(() => {
  for (const p of [http, https, socks5]) p.stop();
  plain.stop(true);
  pem.remove();
});

describe("an address as people write it", () => {
  test("host and port, or all in one", () => {
    expect(readProxy(" proxy.example:1080 ")).toEqual({ host: "proxy.example", port: 1080 });
    expect(readProxy("socks5://ann:p%40ss:word@10.0.0.5:1080/")).toEqual({
      kind: "socks5",
      host: "10.0.0.5",
      port: 1080,
      username: "ann",
      password: "p@ss:word",
    });
    expect(readProxy("HTTPS://proxy.example:443")).toEqual({ kind: "https", host: "proxy.example", port: 443 });
    expect(readProxy("socks5h://proxy.example:9050")?.kind).toBe("socks5");
    expect(readProxy("http://[::1]:8080")).toEqual({ kind: "http", host: "::1", port: 8080 });
    expect(proxyAddress({ host: "::1", port: 8080 })).toBe("[::1]:8080");
  });

  test("what is none", () => {
    for (const t of [
      "",
      "proxy.example",
      "ftp://proxy.example:21",
      "proxy.example:0",
      "proxy.example:70000",
      "a b:80",
      "-x:80",
      "proxy:80/path",
    ])
      expect(readProxy(t)).toBeNull();
  });
});

describe("through it", () => {
  test("SOCKS5: the proxy looks the name up; a password; IPv4", async () => {
    socks5.wants = "ann:s3cret";
    const r = route("socks5", { username: "ann", password: "s3cret" });
    expect(await text(r, `http://home.example:${plain.port}/`)).toBe(`hello from home.example:${plain.port}`);
    expect(await text(r, `http://127.0.0.1:${plain.port}/`)).toContain("hello");
    expect(socks5.asked).toEqual([
      { to: `name home.example:${plain.port}`, as: "ann:s3cret" },
      { to: `IPv4 127.0.0.1:${plain.port}`, as: "ann:s3cret" },
    ]);
  });

  test("HTTP: pages of an http address are asked of the proxy itself, each with the password", async () => {
    http.wants = "ann:s3cret";
    const r = route("http", { username: "ann", password: "s3cret" });
    const url = `http://home.example:${plain.port}`;
    expect(await text(r, `${url}/x?y=1`)).toBe(`hello from home.example:${plain.port}`);
    expect(await text(r, `${url}/size`, { method: "POST", body: "x".repeat(300_000) })).toBe("300000");
    expect(http.asked).toEqual([
      { to: `GET ${url}/x?y=1`, as: "ann:s3cret" },
      { to: `POST ${url}/size`, as: "ann:s3cret" },
    ]);
  });

  test("what streams streams, in the same connection again", async () => {
    const r = route("socks5");
    const url = `http://home.example:${plain.port}`;
    expect(await text(r, `${url}/stream`)).toBe("data: 1\n\ndata: 2\n\ndata: 3\n\n");
    expect(await text(r, `${url}/size`, { method: "POST", body: "x".repeat(2_000_000) })).toBe("2000000");
    expect(socks5.asked).toHaveLength(1);
  });

  test("a redirect is not followed", async () => {
    const res = await route("socks5").fetch(`http://home.example:${plain.port}/away`);
    expect(res.status).toBe(302);
  });

  // Certificates are trusted for a whole process, so https runs in one of its own, with the
  // variables that make Bun go around a proxy.
  test("https: an HTTP, HTTPS and SOCKS5 proxy carry TLS to the service; NO_PROXY and HTTP_PROXY change nothing", async () => {
    const secure = Bun.serve({ port: 0, hostname: "127.0.0.1", tls: { key: pem.key, cert: pem.cert }, fetch: answer });
    const run = async (env: Record<string, string>) => {
      const child = Bun.spawn([process.execPath, join(import.meta.dir, "fixtures/through-proxy.ts")], {
        env: {
          ...process.env,
          NODE_EXTRA_CA_CERTS: pem.certFile,
          PORTS: JSON.stringify({ http: http.port, https: https.port, socks5: socks5.port, service: secure.port }),
          ...env,
        },
        stdout: "pipe",
        stderr: "pipe",
      });
      return `${await new Response(child.stdout).text()}${await new Response(child.stderr).text()}`.trim().split("\n");
    };
    const all = ["http", "https", "socks5"].map((k) => `${k}: hello from api.example:${secure.port}`);
    expect(await run({})).toEqual([...all, "other name: ERR_TLS_CERT_ALTNAME_INVALID"]);
    for (const p of [http, https]) expect(p.asked[0]).toEqual({ to: `CONNECT api.example:${secure.port}`, as: "ann:s3cret" });
    expect(socks5.asked[0].to).toBe(`name api.example:${secure.port}`);
    const before = [http, https, socks5].map((p) => p.asked.length);
    expect(await run({ NO_PROXY: "*", no_proxy: "*", HTTPS_PROXY: "http://127.0.0.1:9", https_proxy: "http://127.0.0.1:9" })).toEqual([
      ...all,
      "other name: ERR_TLS_CERT_ALTNAME_INVALID",
    ]);
    expect([http, https, socks5].map((p, i) => p.asked.length - before[i])).toEqual([1, 1, 2]);
    secure.stop(true);
  }, 20_000);
});

describe("when it fails, it says why and nothing goes around it", () => {
  const url = () => `http://home.example:${plain.port}/`;
  const tunnelled = "https://api.example/";

  test("nothing answers", async () => {
    const free = net();
    for (const kind of ["http", "https", "socks5"] as const)
      expect(await fails(route(kind, { port: free }), url())).toBe(
        `The proxy at localhost:${free} doesn't answer. Check that it's on and the port is right.`,
      );
    expect(direct).toBe(0);
  });

  test("a wrong password, and none where one is wanted", async () => {
    for (const [kind, p] of [
      ["http", http],
      ["socks5", socks5],
    ] as const) {
      p.wants = "ann:s3cret";
      expect(await fails(route(kind, { username: "ann", password: "no" }), url())).toBe("The proxy refused the user name or password.");
      expect(await fails(route(kind), url())).toBe("The proxy wants a user name and password.");
    }
    expect(await fails(route("http", { username: "ann", password: "no" }), tunnelled)).toBe("The proxy refused the user name or password.");
    expect(direct).toBe(0);
  });

  test("the proxy cannot, or may not, reach the service", async () => {
    socks5.answer = 5;
    expect(await fails(route("socks5"), url())).toBe("The proxy works, but it can't reach home.example.");
    socks5.answer = 2;
    expect(await fails(route("socks5"), url())).toBe("The proxy works, but it doesn't allow home.example.");
    http.answer = 502;
    expect(await fails(route("http"), tunnelled)).toBe("The proxy works, but it can't reach api.example.");
    http.answer = 403;
    expect(await fails(route("http"), tunnelled)).toBe("The proxy works, but it doesn't allow api.example.");
    expect(direct).toBe(0);
  });

  test("it is not that kind of proxy", async () => {
    expect(await fails(route("socks5", { port: plain.port as number }), url())).toBe(
      `What answers at localhost:${plain.port} isn't a SOCKS5 proxy.`,
    );
    expect(await fails(route("http", { port: socks5.port }), tunnelled)).toBe(
      `What answers at localhost:${socks5.port} isn't an HTTP proxy.`,
    );
    expect(await fails(route("https", { port: http.port }), url())).toBe(`What answers at localhost:${http.port} isn't an HTTPS proxy.`);
  });

  test("a certificate nobody vouches for: nothing is sent", async () => {
    expect(await fails(route("https", { username: "ann", password: "s3cret" }), tunnelled)).toBe(
      "The proxy's certificate isn't trusted, so nothing was sent to it.",
    );
    expect(https.asked).toEqual([]);
  });
});

describe("every kind of provider goes through its proxy", () => {
  const types: ProviderConfig["type"][] = ["anthropic", "openai-chat", "openai-responses"];
  for (const type of types)
    test(type, async () => {
      const base = {
        id: "x",
        type,
        label: "X",
        apiKey: "k",
        baseUrl: `http://home.example:${plain.port}${type === "anthropic" ? "" : "/v1"}`,
      };
      const proxy: ProxySettings = { kind: "socks5", host: "127.0.0.1", port: socks5.port };
      const fresh = () => new Models({ ...loadConfig({}), providers: [], mockModel: false, extraModels: [] });
      const on = fresh();
      on.add(createProviderEntry({ ...base, proxy }));
      await on.refresh();
      expect(on.list().map((m) => m.id)).toEqual(["x/one"]);
      expect(socks5.asked.map((a) => a.to)).toEqual([`name home.example:${plain.port}`]);
      on.close();
      // The proxy's own words, not "X could not be reached: …".
      const off = fresh();
      off.add(createProviderEntry({ ...base, proxy: { ...proxy, port: net() } }));
      await off.refresh();
      expect(off.health.get("x")?.error ?? "").toStartWith("The proxy at 127.0.0.1:");
      // Asked by a bot, too: pi's request goes through the proxy and fails with its words.
      const target = off.resolve("x/one");
      const answer = await off.pi.completeSimple(
        target.model,
        { messages: [{ role: "user", content: "hi", timestamp: 0 }] },
        { ...(target.fetch ? { fetch: target.fetch } : {}), maxRetries: 0 },
      );
      expect(answer.stopReason).toBe("error");
      expect(answer.errorMessage ?? "").toContain("The proxy at 127.0.0.1:");
      off.close();
    }, 20_000);
});

/** A port nothing listens on. */
function net(): number {
  const s = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const { port } = s;
  s.stop(true);
  return port as number;
}
