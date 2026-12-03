// The way to a model provider through a proxy: HTTP, HTTPS or SOCKS5.
//
// `fetch` goes to a Unix socket of ours, which carries the connection on through the proxy. Not
// Bun's own `proxy` option: it knows no SOCKS5 and connects directly, without a word, when
// NO_PROXY names the service. Here nothing ever goes around the proxy: when it fails, the call
// fails and says why. TLS is between the server and the service, so the proxy sees neither key
// nor messages of an https address; the proxy looks the service's name up itself.

import { mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";
import { type ProxyKind, proxyAddress } from "../shared/proxy.ts";
import { ProviderError } from "./agent/providers/types.ts";

export interface ProxySettings {
  kind: ProxyKind;
  host: string;
  port: number;
  username?: string;
  password?: string;
}

/** What went wrong with the proxy, in words for people. */
export class ProxyError extends ProviderError {}

/** How long a proxy may take to answer, and then to reach the service. */
const CONNECT_MS = 8_000;
const HANDSHAKE_MS = 12_000;
const MAX_HEAD = 16_384;

const off = (p: ProxySettings) =>
  new ProxyError(`The proxy at ${proxyAddress(p)} doesn't answer. Check that it's on and the port is right.`);
const notOne = (p: ProxySettings) =>
  new ProxyError(
    `What answers at ${proxyAddress(p)} isn't ${p.kind === "socks5" ? "a SOCKS5" : p.kind === "https" ? "an HTTPS" : "an HTTP"} proxy.`,
  );
const refused = (p: ProxySettings) =>
  new ProxyError(p.username ? "The proxy refused the user name or password." : "The proxy wants a user name and password.");
const unreachable = (host: string) => new ProxyError(`The proxy works, but it can't reach ${host}.`);
const forbidden = (host: string) => new ProxyError(`The proxy works, but it doesn't allow ${host}.`);

/** Bytes of a socket, asked for piece by piece; what is left over goes on with the connection. */
class Reader {
  private data: Buffer = Buffer.alloc(0);
  private wake: (() => void) | null = null;
  private ended = false;
  private onData = (d: Buffer) => {
    this.data = Buffer.concat([this.data, d]);
    this.wake?.();
  };
  private onEnd = () => {
    this.ended = true;
    this.wake?.();
  };

  constructor(private socket: net.Socket) {
    socket.on("data", this.onData);
    socket.on("end", this.onEnd);
    socket.on("close", this.onEnd);
    socket.on("error", this.onEnd);
  }

  private async until(have: () => boolean): Promise<void> {
    while (!have()) {
      if (this.ended) throw new Error("closed");
      await new Promise<void>((resolve) => {
        this.wake = resolve;
      });
    }
  }

  async take(n: number): Promise<Buffer> {
    await this.until(() => this.data.length >= n);
    const out = this.data.subarray(0, n);
    this.data = this.data.subarray(n);
    return out;
  }

  /** Up to and with the end mark. */
  async through(mark: string): Promise<string> {
    await this.until(() => this.data.includes(mark) || this.data.length > MAX_HEAD);
    const at = this.data.indexOf(mark);
    if (at < 0) throw new Error("too long");
    return (await this.take(at + mark.length)).toString("latin1");
  }

  /** Stops reading; what came already and was not taken. */
  release(): Buffer {
    this.socket.pause();
    this.socket.off("data", this.onData);
    this.socket.off("end", this.onEnd);
    this.socket.off("close", this.onEnd);
    this.socket.off("error", this.onEnd);
    return this.data;
  }
}

/** A connection to the proxy itself. */
function toProxy(p: ProxySettings): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    let connected = false;
    const fail = (err: Error) => {
      clearTimeout(timer);
      socket.destroy();
      if (secure) secure.destroy();
      reject(err);
    };
    const timer = setTimeout(() => fail(off(p)), CONNECT_MS);
    const done = (s: net.Socket) => {
      clearTimeout(timer);
      s.removeAllListeners("error");
      s.on("error", () => s.destroy());
      resolve(s);
    };
    let secure: tls.TLSSocket | null = null;
    const socket = net.connect({ host: p.host, port: p.port });
    socket.setNoDelay(true);
    socket.on("error", () => fail(connected ? notOne(p) : off(p)));
    socket.once("connect", () => {
      connected = true;
      if (p.kind !== "https") return done(socket);
      secure = tls.connect({ socket, servername: net.isIP(p.host) ? undefined : p.host, host: p.host, ALPNProtocols: ["http/1.1"] });
      const s = secure;
      s.once("secureConnect", () => done(s));
      s.on("error", (err: NodeJS.ErrnoException) =>
        fail(
          /CERT|SELF_SIGNED|ISSUER|ALTNAME|UNABLE_TO/.test(String(err.code))
            ? new ProxyError("The proxy's certificate isn't trusted, so nothing was sent to it.")
            : notOne(p),
        ),
      );
      s.once("close", () => fail(notOne(p)));
    });
  });
}

const basic = (p: ProxySettings) =>
  p.username ? `Proxy-Authorization: Basic ${Buffer.from(`${p.username}:${p.password ?? ""}`).toString("base64")}\r\n` : "";

/** Asks an HTTP or HTTPS proxy for a connection to the service. */
async function tunnel(p: ProxySettings, socket: net.Socket, read: Reader, host: string, port: number) {
  const at = proxyAddress({ host, port });
  socket.write(`CONNECT ${at} HTTP/1.1\r\nHost: ${at}\r\n${basic(p)}\r\n`);
  const status = Number(/^HTTP\/1\.[01] (\d{3})/.exec(await read.through("\r\n\r\n"))?.[1]);
  if (status >= 200 && status < 300) return;
  if (status === 407) throw refused(p);
  if (!status) throw notOne(p);
  throw status >= 500 ? unreachable(host) : forbidden(host);
}

/** Asks a SOCKS5 proxy for a connection to the service (RFC 1928, RFC 1929). */
async function socks(p: ProxySettings, socket: net.Socket, read: Reader, host: string, port: number) {
  socket.write(Buffer.from(p.username ? [5, 2, 0, 2] : [5, 1, 0]));
  const [version, method] = await read.take(2);
  if (version !== 5) throw notOne(p);
  if (method === 2 && p.username) {
    const [name, word] = [Buffer.from(p.username), Buffer.from(p.password ?? "")];
    socket.write(Buffer.concat([Buffer.from([1, name.length]), name, Buffer.from([word.length]), word]));
    if ((await read.take(2))[1] !== 0) throw refused(p);
  } else if (method !== 0) throw refused(p);
  const ip = net.isIP(host);
  const to =
    ip === 4
      ? Buffer.from([1, ...host.split(".").map(Number)])
      : ip === 6
        ? Buffer.concat([Buffer.from([4]), ipv6(host)])
        : Buffer.concat([Buffer.from([3, Buffer.byteLength(host)]), Buffer.from(host)]);
  socket.write(Buffer.concat([Buffer.from([5, 1, 0]), to, Buffer.from([port >> 8, port & 255])]));
  const [again, reply, , type] = await read.take(4);
  if (again !== 5) throw notOne(p);
  if (reply !== 0) throw reply === 2 ? forbidden(host) : unreachable(host);
  await read.take((type === 1 ? 4 : type === 4 ? 16 : (await read.take(1))[0]) + 2);
}

function ipv6(host: string): Buffer {
  const [head, tail] = host.split("::").map((half) => half.split(":").filter(Boolean));
  const words = tail === undefined ? head : [...head, ...Array(8 - head.length - tail.length).fill("0"), ...tail];
  return Buffer.from(words.flatMap((w) => [Number.parseInt(w, 16) >> 8, Number.parseInt(w, 16) & 255]));
}

/** A connection to the service through the proxy, and what came on it already. */
async function connectThrough(p: ProxySettings, host: string, port: number): Promise<{ socket: net.Socket; early: Buffer }> {
  const socket = await toProxy(p);
  const read = new Reader(socket);
  let tooLong = false;
  const late = setTimeout(() => {
    tooLong = true;
    socket.destroy();
  }, HANDSHAKE_MS);
  try {
    await (p.kind === "socks5" ? socks : tunnel)(p, socket, read, host, port);
    return { socket, early: read.release() };
  } catch (err) {
    read.release();
    socket.destroy();
    if (tooLong) throw new ProxyError(`The proxy at ${proxyAddress(p)} didn't answer in time.`);
    // It answered something else or hung up.
    throw err instanceof ProxyError ? err : notOne(p);
  } finally {
    clearTimeout(late);
  }
}

/** One provider's way through its proxy. */
export class ProxyRoute {
  private dir: string | null = null;
  private roads = new Map<string, Promise<string>>();
  private servers: net.Server[] = [];
  private failure: { error: ProxyError; at: number } | null = null;

  constructor(private settings: ProxySettings) {}

  /** `fetch` through the proxy, never around it. */
  readonly fetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const road = await this.road(url);
    const started = performance.now();
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    // An http address asks an HTTP proxy for each page itself, so each has its own connection.
    const asks = url.protocol === "http:" && this.settings.kind !== "socks5";
    if (asks) headers.set("connection", "close");
    // A redirect leads elsewhere: not ours to follow on this road.
    const options = { ...init, headers, redirect: "manual", unix: road } as RequestInit;
    let res: Response;
    try {
      res = await fetch(input as string, options);
    } catch (err) {
      const failed = this.failure as { error: ProxyError; at: number } | null;
      throw failed && failed.at >= started ? failed.error : err;
    }
    if (asks && res.status === 407) throw refused(this.settings);
    return res;
  }) as typeof fetch;

  /** The socket that leads to this address, made when it is first needed. */
  private road(url: URL): Promise<string> {
    const known = this.roads.get(url.origin);
    if (known) return known;
    const host = url.hostname.replace(/^\[|\]$/g, "");
    const port = Number(url.port) || (url.protocol === "https:" ? 443 : 80);
    const made = new Promise<string>((resolve, reject) => {
      // Only this account may use it: the folder is its own.
      this.dir ??= mkdtempSync(join(tmpdir(), "openbot-"));
      const path = join(this.dir, `${this.roads.size}.sock`);
      const server = net.createServer({ pauseOnConnect: true }, (client) => void this.carry(client, url, host, port));
      server.once("error", reject);
      server.listen(path, () => resolve(path));
      server.unref();
      this.servers.push(server);
    });
    this.roads.set(url.origin, made);
    return made;
  }

  private async carry(client: net.Socket, url: URL, host: string, port: number) {
    client.on("error", () => client.destroy());
    try {
      const p = this.settings;
      const plain = url.protocol === "http:" && p.kind !== "socks5";
      const { socket, early } = plain ? { socket: await toProxy(p), early: Buffer.alloc(0) } : await connectThrough(p, host, port);
      if (client.destroyed) return void socket.destroy();
      client.once("close", () => socket.destroy());
      socket.once("close", () => client.destroy());
      if (early.length) client.write(early);
      if (plain) {
        // "POST /v1/x HTTP/1.1" becomes "POST http://home.example/v1/x HTTP/1.1", as such a proxy wants it.
        const read = new Reader(client);
        client.resume();
        const [method, path, version] = (await read.through("\r\n")).trimEnd().split(" ");
        socket.write(`${method} ${url.origin}${path} ${version}\r\n${basic(p)}`);
        socket.write(read.release());
      }
      client.pipe(socket);
      socket.pipe(client);
    } catch (err) {
      if (err instanceof ProxyError) this.failure = { error: err, at: performance.now() };
      client.destroy();
    }
  }

  close() {
    for (const s of this.servers) s.close();
    this.servers = [];
    this.roads.clear();
    if (this.dir) rmSync(this.dir, { recursive: true, force: true });
    this.dir = null;
  }
}
