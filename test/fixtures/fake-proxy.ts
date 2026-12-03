// Proxies for tests: HTTP, HTTPS (with a certificate of its own) and SOCKS5, which write down
// what they were asked and can refuse in every way. Names under .example lead to this computer.

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";
import type { ProxyKind } from "../../src/shared/proxy.ts";

export interface FakeProxy {
  port: number;
  /** "name:password" it wants; null: none. */
  wants: string | null;
  /** How it answers a request for a connection: an HTTP status or a SOCKS reply; 0: connects. */
  answer: number;
  /** What it was asked for: "CONNECT api.example:443", with the credentials it got. */
  asked: { to: string; as: string | null }[];
  stop(): void;
}

/** A certificate for localhost and the .example names, as PEM files. */
export function certificate(): { dir: string; certFile: string; key: string; cert: string; remove(): void } {
  const dir = mkdtempSync(join(tmpdir(), "openbot-cert-"));
  const [keyFile, certFile] = [join(dir, "key.pem"), join(dir, "cert.pem")];
  const made = Bun.spawnSync(
    `openssl req -x509 -newkey rsa:2048 -nodes -keyout ${keyFile} -out ${certFile} -days 2 -subj /CN=localhost -addext subjectAltName=DNS:localhost,DNS:api.example,IP:127.0.0.1`.split(
      " ",
    ),
  );
  if (!made.success) throw new Error(made.stderr.toString());
  return {
    dir,
    certFile,
    key: readFileSync(keyFile, "utf8"),
    cert: readFileSync(certFile, "utf8"),
    remove: () => rmSync(dir, { recursive: true, force: true }),
  };
}

export async function fakeProxy(kind: ProxyKind, pem?: { key: string; cert: string }): Promise<FakeProxy> {
  const open = new Set<net.Socket>();
  const to = (host: string, port: number) => net.connect(port, host.endsWith(".example") ? "127.0.0.1" : host);
  const join2 = (a: net.Socket, b: net.Socket) => {
    a.pipe(b);
    b.pipe(a);
    a.on("close", () => b.destroy());
    b.on("close", () => a.destroy());
  };
  const http = (c: net.Socket) =>
    c.once("data", (d: Buffer) => {
      // What comes while it connects waits.
      c.pause();
      const text = d.toString("latin1");
      const [line] = text.split("\r\n");
      const auth = /proxy-authorization: Basic (\S+)/i.exec(text)?.[1];
      const as = auth ? Buffer.from(auth, "base64").toString() : null;
      const m = /^CONNECT \[?([^\s\]]+?)\]?:(\d+) /.exec(line);
      f.asked.push({ to: m ? `CONNECT ${m[1]}:${m[2]}` : line.replace(/ HTTP.*/, ""), as });
      const status = f.wants !== null && as !== f.wants ? 407 : f.answer;
      if (status) return void c.end(`HTTP/1.1 ${status} No\r\nContent-Length: 0\r\n\r\n`);
      const url = m ? null : URL.parse(line.split(" ")[1] ?? "");
      if (!m && !url) return void c.end("HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n");
      const up = to(m ? m[1] : (url as URL).hostname, Number(m ? m[2] : (url as URL).port || 80));
      up.on("error", () => c.end("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n"));
      up.once("connect", () => {
        if (m) c.write("HTTP/1.1 200 Connected\r\n\r\n");
        else up.write(text.replace((url as URL).origin, "").replace(/proxy-authorization: [^\r]*\r\n/i, ""), "latin1");
        join2(c, up);
      });
    });
  const socks = (c: net.Socket) => {
    let step: "hello" | "password" | "connect" | "on" = "hello";
    let as: string | null = null;
    c.on("data", (d: Buffer) => {
      if (step === "hello") {
        if (d[0] !== 5) return void c.destroy();
        const offers = d.subarray(2).includes(2);
        if (f.wants !== null && !offers) return void c.write(Buffer.from([5, 255]));
        step = offers && f.wants !== null ? "password" : "connect";
        c.write(Buffer.from([5, step === "password" ? 2 : 0]));
      } else if (step === "password") {
        const name = d.subarray(2, 2 + d[1]).toString();
        as = `${name}:${d.subarray(3 + d[1]).toString()}`;
        c.write(Buffer.from([1, as === f.wants ? 0 : 1]));
        step = "connect";
      } else if (step === "connect") {
        step = "on";
        c.removeAllListeners("data");
        const host =
          d[3] === 3
            ? d.subarray(5, 5 + d[4]).toString()
            : d[3] === 1
              ? [...d.subarray(4, 8)].join(".")
              : (d.subarray(4, 20).toString("hex").match(/.{4}/g) ?? []).join(":");
        const port = d.readUInt16BE(d.length - 2);
        f.asked.push({ to: `${["", "IPv4", "", "name", "IPv6"][d[3]]} ${host}:${port}`, as });
        const reply = (code: number) => c.write(Buffer.from([5, code, 0, 1, 0, 0, 0, 0, 0, 0]));
        if (f.answer) return void reply(f.answer);
        const up = to(host, port);
        up.on("error", () => reply(5));
        up.once("connect", () => {
          reply(0);
          join2(c, up);
        });
      }
    });
  };
  const each = (c: net.Socket) => {
    open.add(c);
    c.on("close", () => open.delete(c));
    c.on("error", () => c.destroy());
    (kind === "socks5" ? socks : http)(c);
  };
  const server = kind === "https" ? tls.createServer({ key: pem?.key, cert: pem?.cert }, each) : net.createServer(each);
  server.on("error", () => {});
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const f: FakeProxy = {
    port: (server.address() as net.AddressInfo).port,
    wants: null,
    answer: 0,
    asked: [],
    stop() {
      server.close();
      for (const c of open) c.destroy();
    },
  };
  return f;
}
