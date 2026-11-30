# LESSONS.md

Things that cost time or caused bugs. Read before working here; add to it when you learn
something new. Newest first.

## Tooling

- **TypeScript 7 is the native compiler.** `typescript-eslint` depends on the old TypeScript
  API, so the linter is Biome (`biome.json`), not ESLint.
- **`bun test` fails when there are no test files.** The `test` script passes
  `--pass-with-no-tests`.

## Bun

- **Handle SIGTERM yourself.** A compiled Bun 1.3.x program with an open WebSocket can stay
  alive after SIGTERM until systemd kills it. Both the server and the computer agent close
  their sockets and call `process.exit` on SIGTERM and SIGINT.
- **`bun:sqlite` with `strict: true`** binds `{ id }` to `$id` without the `$` prefix and throws
  on missing parameters. The store relies on this.

## Model API

- **Keep the conversation append-only.** Newer Claude models bind each thinking block to the
  exact conversation before it. Editing the system prompt or earlier messages makes those
  blocks invalid (a 400 on new accounts). The Anthropic provider sends
  `block_binding.prefix_mismatch_behavior: "drop_block"` so that rare edits (new memory,
  changed instructions) drop stale thinking instead of failing.
- **Facts that change every turn go into the new user message, not the system prompt.** The
  `<openbot-context>` block (time, bound computer, its status) is added to each new user
  message so the system prompt and the cached prefix stay stable.
- **Server-side compaction:** everything before the latest `compaction` block is ignored by the
  API, but a request must still start with a user turn, so the replay starts with a short stub
  user message.
