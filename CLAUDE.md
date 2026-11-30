# CLAUDE.md

Read both files below before you change anything. They are the source of truth; this file only
points to them.

- Repository guide, design rules and workflow: @AGENTS.md
- Lessons learned (mistakes not to repeat): @LESSONS.md

When you learn something that would have saved you time, add it to `LESSONS.md` in the same
commit as the change.

## Commits and pull requests

Do not put any Claude or AI marker in commit messages or pull request descriptions: no
`Co-Authored-By: Claude ...` trailer, no "Generated with Claude Code" line.

Wrap commit message bodies at 72 characters and keep the subject under 72 (see AGENTS.md).
Never pass a long body as a single `git commit -m` line; write the message to a file and use
`git commit -F`, then run `bun scripts/check-commits.ts HEAD~1..HEAD`.
