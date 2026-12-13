// The live view's web view opens this server's pages only (src/same-server.ts).

import { expect, test } from "bun:test";
import { sameServer } from "../src/same-server.ts";

const HERE = "https://bots.example.com";

test("this server's pages", () => {
  for (const to of [HERE, `${HERE}/`, `${HERE}/page-tickets`, `${HERE}/?window=watch#/bots/bot_x`, `${HERE}/api/ws`])
    expect(sameServer(HERE, to)).toBe(true);
  expect(sameServer("http://127.0.0.1:8080", "http://127.0.0.1:8080/?window=watch")).toBe(true);
});

test("nothing else", () => {
  for (const to of [
    "https://elsewhere.example/",
    "https://bots.example.com.elsewhere.example/",
    "https://bots.example.com@elsewhere.example/",
    "http://bots.example.com/",
    "https://bots.example.com:8443/",
    "about:blank",
    "data:text/html,hi",
    "blob:https://bots.example.com/1",
    "javascript:alert(1)",
    "tel:123",
    "openbot://watch",
    "",
  ])
    expect(sameServer(HERE, to)).toBe(false);
});

test("no server known: nothing at all", () => {
  for (const to of ["about:blank", "https://bots.example.com/", "tel:123", ""]) expect(sameServer("", to)).toBe(false);
});
