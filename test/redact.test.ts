import { describe, expect, test } from "bun:test";
import { findPlaceholders, substitute } from "../src/server/agent/vault-use.ts";
import { Redactor } from "../src/shared/redact.ts";

describe("Redactor", () => {
  const r = () =>
    new Redactor([
      { value: "hunter2", label: "{{vault:pw}}" },
      { value: "hunter2-long", label: "{{vault:long}}" },
      { value: "x", label: "{{vault:tiny}}" },
    ]);

  test("whole strings, longest value first, very short values ignored", () => {
    expect(r().text("a hunter2 b hunter2-long c x")).toBe("a {{vault:pw}} b {{vault:long}} c x");
    expect(new Redactor().text("hunter2")).toBe("hunter2");
  });

  test("a value split across chunks is still hidden", () => {
    const red = r();
    const out = ["pass: hun", "ter", "2 and more", " hunter2-l", "ong!"].map((c) => red.push(c)).join("") + red.flush();
    expect(out).toBe("pass: {{vault:pw}} and more {{vault:long}}!");
  });

  test("every split point of a stream gives the same text", () => {
    const text = "start hunter2 middle hunter2-long end hunter2";
    for (let i = 1; i < text.length; i++) {
      const red = r();
      expect(red.push(text.slice(0, i)) + red.push(text.slice(i)) + red.flush()).toBe(r().text(text));
    }
  });

  test("character by character", () => {
    const red = r();
    const text = "a hunter2-long b hunter2 c";
    const out = [...text].map((ch) => red.push(ch)).join("") + red.flush();
    expect(out).toBe("a {{vault:long}} b {{vault:pw}} c");
  });
});

describe("placeholders", () => {
  test("found anywhere in the input, once each", () => {
    const input = {
      command: "curl -u {{vault:bank.username}}:{{vault:bank.password}} x",
      env: { T: "{{vault:token}}" },
      list: ["{{vault:token}}"],
    };
    expect(findPlaceholders(input)).toEqual([
      { raw: "{{vault:bank.username}}", name: "bank", field: "username" },
      { raw: "{{vault:bank.password}}", name: "bank", field: "password" },
      { raw: "{{vault:token}}", name: "token", field: null },
    ]);
    expect(findPlaceholders({ command: "{{vault:Bad}} {{ vault:x }} {{vault:}}" })).toEqual([]);
  });

  test("substitution makes a copy", () => {
    const input = { command: "echo {{vault:token}}", env: { T: "{{vault:token}}" }, n: 3 };
    const out = substitute(input, new Map([["{{vault:token}}", "s3cret"]]));
    expect(out).toEqual({ command: "echo s3cret", env: { T: "s3cret" }, n: 3 });
    expect(input.command).toBe("echo {{vault:token}}");
  });
});
