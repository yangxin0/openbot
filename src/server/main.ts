#!/usr/bin/env bun
// OpenBot server command line.

import { startApp } from "./app.ts";
import { hashPassword, validateCredentials } from "./auth.ts";
import { loadConfig, VERSION } from "./config.ts";
import { newSecret, Store } from "./db.ts";
import { loadVaultKeys, rotateKey } from "./vault.ts";

const HELP = `OpenBot server ${VERSION}

Usage:
  openbot-server serve                     start the server (default)
  openbot-server user add <name> [--admin] create an account; prints a generated password
  openbot-server user passwd <name>        set a new generated password
  openbot-server user list                 list accounts
  openbot-server vault rotate-key          re-encrypt the vault under a new key

Configuration is read from environment variables; see README.md.
Pass --password-stdin to "user add" or "user passwd" to read the password from stdin instead.`;

async function main(argv: string[]) {
  const [cmd = "serve", sub, name] = argv;
  if (cmd === "--help" || cmd === "-h" || cmd === "help") return console.log(HELP);
  if (cmd === "--version" || cmd === "-v") return console.log(VERSION);
  if (cmd === "serve") return serve();
  if (cmd === "user") return user(sub, name, argv);
  if (cmd === "vault") return vault(sub);
  console.error(`Unknown command "${cmd}".\n\n${HELP}`);
  process.exit(2);
}

async function serve() {
  // Relative paths in the settings are read against the caller's folder.
  const config = loadConfig();
  const { webRoutes } = await import("./web.ts");
  const development = process.env.NODE_ENV === "development";
  const app = await startApp(config, { routes: await webRoutes({ development }), development });
  console.log(`OpenBot ${VERSION} listening on ${app.url}`);
  const relayOn = [app.relay?.port ? `UDP port ${app.relay.port}` : "", app.relay?.tcpPort ? `TCP port ${app.relay.tcpPort}` : ""].filter(
    Boolean,
  );
  if (relayOn.length) console.log(`Relay for live views on ${relayOn.join(" and ")}`);
  if (app.relayError) console.log(`No relay for live views over UDP: ${app.relayError}.`);
  if (app.relayTcpError) console.log(`No relay for live views over TCP: ${app.relayTcpError}.`);
  if (!relayOn.length && (app.relayError || app.relayTcpError)) console.log("A view then needs a direct way to its computer.");
  console.log(
    `Models: ${
      app.models
        .list()
        .map((m) => m.id)
        .join(", ") || "none"
    }`,
  );
  if (app.store.countUsers() === 0) console.log("No accounts yet: open the web app to create the first (admin) account.");

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`${signal}: stopping`);
    // Bun can stay alive with open WebSockets; exit explicitly.
    const timer = setTimeout(() => process.exit(0), 5000);
    await app.stop().catch(() => {});
    clearTimeout(timer);
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

async function user(sub: string | undefined, name: string | undefined, argv: string[]) {
  const config = loadConfig();
  const store = new Store(config.dbPath);
  try {
    if (sub === "list") {
      for (const u of store.db.query("SELECT username, is_admin, created_at FROM users ORDER BY created_at").all() as {
        username: string;
        is_admin: number;
        created_at: number;
      }[]) {
        console.log(`${u.username}${u.is_admin ? " (admin)" : ""}  created ${new Date(u.created_at).toISOString()}`);
      }
      return;
    }
    if ((sub !== "add" && sub !== "passwd") || !name) {
      console.error(HELP);
      process.exit(2);
    }
    const fromStdin = argv.includes("--password-stdin");
    const password = fromStdin ? (await Bun.stdin.text()).replace(/\r?\n$/, "") : newSecret(12);
    const problem = validateCredentials(name, password);
    if (problem) throw new Error(problem);

    if (sub === "add") {
      if (store.userByName(name)) throw new Error(`The account "${name}" exists already.`);
      store.createUser(name, await hashPassword(password), argv.includes("--admin") || store.countUsers() === 0);
      console.log(`Created account "${name}".`);
    } else {
      const u = store.userByName(name);
      if (!u) throw new Error(`No account named "${name}".`);
      store.setPassword(u.id, await hashPassword(password));
      console.log(`Changed the password of "${name}".`);
    }
    if (!fromStdin) console.log(`Password: ${password}`);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  } finally {
    store.close();
  }
}

/** Stop the server first: it reads the key only at startup. */
async function vault(sub: string | undefined) {
  if (sub !== "rotate-key") {
    console.error(HELP);
    process.exit(2);
  }
  const config = loadConfig();
  const store = new Store(config.dbPath);
  try {
    const { count, note } = rotateKey(store, loadVaultKeys(config));
    console.log(`Re-encrypted ${count} vault item(s). ${note}`);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  } finally {
    store.close();
  }
}

await main(process.argv.slice(2));
