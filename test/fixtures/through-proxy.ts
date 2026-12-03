// Run by test/proxy.test.ts with a certificate this process trusts: an https service through
// each kind of proxy, and one that is not who it should be.

import { ProxyRoute } from "../../src/server/proxy.ts";

const ports = JSON.parse(process.env.PORTS ?? "{}") as Record<string, number>;
for (const kind of ["http", "https", "socks5"] as const) {
  const route = new ProxyRoute({ kind, host: "localhost", port: ports[kind], username: "ann", password: "s3cret" });
  const said = await route.fetch(`https://api.example:${ports.service}/`).then(
    (r) => r.text(),
    (e) => `${e.code ?? ""} ${e.message}`,
  );
  console.log(`${kind}: ${said}`);
  route.close();
}
const route = new ProxyRoute({ kind: "socks5", host: "localhost", port: ports.socks5 });
const code = await route.fetch(`https://other.example:${ports.service}/`).then(
  () => "it worked",
  (e) => e.code,
);
console.log(`other name: ${code}`);
route.close();
process.exit(0);
