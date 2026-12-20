# Reference

The authoritative definitions are [`src/contract.ts`](../../src/contract.ts),
[`src/core/paths.ts`](../../src/core/paths.ts), [`src/core/backup.ts`](../../src/core/backup.ts), and
[`src/tui/types.ts`](../../src/tui/types.ts). The table below is the one place
this documentation repeats defaults.

## Settings

| Field | Cleanup | Trim | Meaning |
|---|---:|---:|---|
| `intervalHours` | 24 | 24 | Minimum scheduled interval; range 1–8760 |
| `days` | 30 | 7 | Cleanup family inactivity / trim message age; whole days 1–36500 |
| `backupRetentionDays` | 30 | 30 | Regular backup retention; whole days 1–36500 |
| `pinned.days` | 30 | 7 | Pinned-family threshold; whole days 1–36500 or `null` |
| `pinned.backupRetentionDays` | 30 | 30 | Pinned backup retention; whole days 1–36500 or `null` |

Only pinned fields accept `null`; in the TUI, `off` means `null`. `pinned.days`
exempts pinned families from that job. `pinned.backupRetentionDays` keeps those
backups indefinitely. A pin applies to the entire session family and does not
otherwise exempt it. Saved TUI settings take precedence over initial plugin
settings.

Options are `dataDir` (default `$XDG_DATA_HOME/opencode`, otherwise
`~/.local/share/opencode`), `database` (absolute `OPENCODE_DB`, otherwise
`<dataDir>/opencode.db`), `stateFile` (default
`$XDG_STATE_HOME/opencode/session.json`, otherwise
`~/.local/state/opencode/session.json`), `backupDir` (default
`<dataDir>/plugin-data/opencode-session-janitor/backups`), and `pauseMs` (default
200; nonnegative, including 0). Pins are read from `stateFile` by
[`src/core/pinned.ts`](../../src/core/pinned.ts).

## Status and RPC

RPC id is `ronigooja.session-janitor`. Methods are `status({})`,
`update({ settings })`, `run({ jobs: ["cleanup" | "trim"] })`, and `vacuum({})`.
`Status` contains `settings`, nullable `storage`, `last.cleanup`, `last.trim`,
`vacuum.last`, nullable `vacuum.blockedBy`, nullable `running`, `dataDir`, and
`database`. `RunResult` contains `at`, `durationMs`, `trigger`, `sessions`,
`messages`, `skipped`, backup paths, `backupsPruned`, and optional `error`.
`VacuumRun` contains start/duration, before/after sizes, `checkpointPending`, and
optional `error`. See the contract for exact schemas and meanings.

## Backups and keys

Backups are gzip-compressed JSON in format `opencode-session-janitor/v1`, under
`<backupDir>/<cleanup|trim>/<regular|pinned>/`. Names contain an ISO timestamp
and encoded session ID, ending in `.json.gz` (a numeric suffix avoids collisions).
The header records the OpenCode schema version; binary columns are base64. Files
are mode 0600 and may contain sensitive session data. Retention uses file mtime.

In the TUI: ↑/↓ move; Tab or ←/→ switch jobs; Enter edit; `O` toggle a pinned
field off; `D` reset; Ctrl+S save; `R` run; `V` VACUUM; Ctrl+R refresh; Esc
cancel or close. Unsaved settings must be saved before a run, and runs use saved
settings. The palette title is **Session janitor** and the slash command is
`/janitor`.
