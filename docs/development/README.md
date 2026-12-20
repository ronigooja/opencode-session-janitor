# Development

## Setup and checks

From the checkout:

```sh
npm install
npx tsc --noEmit
BUN_BE_BUN=1 opencode test
```

Job tests build their databases from
[`test/fixture/schema.sql`](../../test/fixture/schema.sql). For manual
experiments, follow [Safe isolated-instance testing](#safe-isolated-instance-testing).

## File map

| Path | Owns |
|---|---|
| [`src/contract.ts`](../../src/contract.ts) | Settings, defaults, result/status schemas, RPC |
| [`src/server.ts`](../../src/server.ts) | Server registration and scheduler lifecycle |
| [`src/core/`](../../src/core/) | Scheduler, cleanup, trim, backups, paths, lock, and VACUUM |
| [`src/tui.tsx`](../../src/tui.tsx), [`src/tui/`](../../src/tui/) | TUI command, state, views, formatting, keymap |
| [`src/restore.ts`](../../src/restore.ts) | Offline backup restoration |

Tests are split into [`test/jobs.test.ts`](../../test/jobs.test.ts) for cleanup,
trim, scheduler, retention, lock, and status behavior;
[`test/vacuum.test.ts`](../../test/vacuum.test.ts) for SQLite/WAL VACUUM; and
[`test/tui-format.test.ts`](../../test/tui-format.test.ts) for settings, display,
and keymap helpers.

## Safe isolated-instance testing

Use a temporary copy of the database or a fresh instance with distinct
`XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_STATE_HOME`, and `OPENCODE_DB`. Start
that instance only after confirming its service URL and PID differ from the live
service. Point the plugin's `database`, `dataDir`, `stateFile`, and `backupDir`
options at the isolated paths. Stop only the isolated service, and remove
temporary data after the test. Never infer isolation from a directory name alone.
