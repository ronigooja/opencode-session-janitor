# OpenCode Session Janitor

An OpenCode V2 plugin, tested with OpenCode 2.5.1. It manages stale sessions and
old compacted messages in `opencode.db`, writes its own restorable backups before
deletion, and can manually reclaim SQLite free pages while OpenCode remains up.

It does **not** manage OpenCode's `snapshot/`, `worktree/`, `shell/`, or
`tool-output/` directories. OpenCode deletes `shell/` and `tool-output/` after
seven days; neither OpenCode nor this plugin automatically cleans `snapshot/` or
`worktree/`.

## Install and open

From this checkout, run `npm install`, then add the absolute checkout path to the
`plugins` array in `~/.config/opencode/opencode.json`:

```json
{ "package": "/absolute/path/to/opencode-session-janitor" }
```

**Before the first scheduled check, review the settings.** A check starts about
60 seconds after load, and eligible data can be deleted then. Open **Session
janitor** from the command palette or enter `/janitor`.

## Where to read next

- Need a map of the repository or a task-specific starting point? Read
  [`docs/README.md`](docs/README.md).
- Need runtime design, ordering, safety invariants, or VACUUM internals? Read
  [`docs/architecture/README.md`](docs/architecture/README.md).
- Need exact settings, RPC fields, paths, backup format, or keys? Read
  [`docs/reference/README.md`](docs/reference/README.md).
- Need installation checks, restore, VACUUM prerequisites, or symptoms? Read
  [`docs/operations/README.md`](docs/operations/README.md).
- Need to modify or test the plugin? Read
  [`docs/development/README.md`](docs/development/README.md) and [`AGENTS.md`](AGENTS.md).
- Need the reasons behind durable design choices? Read
  [`docs/decisions/README.md`](docs/decisions/README.md).

License: [MIT](LICENSE).
