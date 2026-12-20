# Repository instructions

- Cleanup and trim SQL are coupled to the OpenCode 2.5.1 schema. Verify the
  schema before upgrading; the executable fixture is
  [`test/fixture/schema.sql`](test/fixture/schema.sql).
- Never run experiments or tests against the live
  `~/.local/share/opencode/opencode.db`. Use a copy or an isolated OpenCode
  instance with separate XDG directories. Before any service lifecycle command,
  verify that the isolated service URL and PID differ from the live instance.
- Run the focused repository checks from the checkout:
  `npx tsc --noEmit` and `BUN_BE_BUN=1 opencode test`.
- Keep documentation synchronized with code and with the authority split in
  [`docs/README.md`](docs/README.md). Every new behavioral claim must be checked
  against its implementation or labeled as measured evidence.
