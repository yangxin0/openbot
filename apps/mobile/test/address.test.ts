// What a typed server address means (apps/mobile/src/address.ts).

import { expect, test } from "bun:test";
import { serverName, serverOrigin } from "../src/address.ts";

test("an address is https unless it says http, without a path, its host in small letters", () => {
  expect(serverOrigin("bots.example.com")).toBe("https://bots.example.com");
  expect(serverOrigin("  Bots.Example.com/chat ")).toBe("https://bots.example.com");
  expect(serverOrigin("http://192.0.2.7:8080")).toBe("http://192.0.2.7:8080");
  expect(serverOrigin("HTTPS://bots.example.com:8443/")).toBe("https://bots.example.com:8443");
  expect(serverName("http://192.0.2.7:8080")).toBe("192.0.2.7:8080");
});

test("what is not a server address says so", () => {
  for (const raw of ["", "   ", "ftp://bots.example.com", "https://", "https://me:secret@bots.example.com", "not an address at all"])
    expect(serverOrigin(raw)).toBeNull();
});
