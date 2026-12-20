# OpenCode Session Janitor

An OpenCode V2 plugin, tested with 2.5.1, with a server component for scheduled session maintenance and a TUI component for settings, status, and manual operations. It backs up data before deleting it and prunes old backups according to retention settings.

## Install

From the checkout, run `npm install`. Add this entry to the `plugins` array in `~/.config/opencode/opencode.json`, replacing the placeholder with the absolute checkout path:

```json
{ "package": "/absolute/path/to/opencode-session-janitor" }
```

The first scheduled check is approximately 60 seconds after the plugin loads, then checks recur every 10 minutes. **Review the defaults and configure settings before installing on a large history**: eligible data can be deleted on that first check. Each job runs only when its configured interval has elapsed since its last run; cleanup runs before trim when both are requested.

## Settings and defaults

The optional plugin `settings` object contains `cleanup` and `trim`, each with the fields below. Saved TUI settings take precedence over initial plugin settings. Intervals are 1–8760 hours; day values are whole numbers from 1–36500.

| Field | Cleanup default | Trim default | Meaning |
|---|---:|---:|---|
| `intervalHours` | 24 | 24 | Minimum interval between scheduled runs |
| `days` | 30 | 7 | Family inactivity threshold for cleanup; message age threshold for trim |
| `backupRetentionDays` | 30 | 30 | Regular backup retention |
| `pinned.days` | 30 | 7 | Threshold for pinned families |
| `pinned.backupRetentionDays` | 30 | 30 | Pinned backup retention |

Pins are read from the TUI's local state file `$XDG_STATE_HOME/opencode/session.json` (default `~/.local/state/opencode/session.json`). A pin on any member applies to the whole session family. Only pinned fields accept `null` in settings or `off` in the TUI: `pinned.days` exempts the family from that job, and `pinned.backupRetentionDays` keeps its backups indefinitely. Pins do not exempt sessions by default.

Other plugin options:

| Option | Default and purpose |
|---|---|
| `dataDir` | `$XDG_DATA_HOME/opencode`, or `~/.local/share/opencode` |
| `database` | Absolute `OPENCODE_DB` if set, otherwise `<dataDir>/opencode.db` |
| `stateFile` | Pin state file described above |
| `backupDir` | `<dataDir>/plugin-data/opencode-session-janitor/backups` |
| `pauseMs` | 200 ms after each processed session or family; a nonnegative number, including 0 |

## Maintenance behavior

**Cleanup** backs up a root session and its descendants when every family member is older than the threshold, then calls the official session deletion API. It skips unsafe families, including those with active automations, busy or compacting sessions, suspended sessions, queued work, or running jobs.

**Trim** writes SQLite directly because OpenCode has no message-deletion API. For each session with a completed compaction, it removes only the oldest contiguous prefix of messages older than the threshold and preceding all protected boundaries. It always keeps the latest completed compaction and everything after it, the `keepID` range, the current instruction epoch, fork boundaries, and messages referenced by automations. It skips native compactions, staged reverts, and busy, compacting, suspended, queued, or running-job sessions. Related message parts and references are removed; unreferenced blobs are deleted. Work is backed up first and rechecked before deletion.

Direct writes depend on the OpenCode 2.5.1 SQLite schema and may be incompatible with other versions. Backup and restore should be understood before enabling maintenance.

## TUI and disk space

Open **Session janitor** from the command palette or enter `/janitor`. The dialog shows job results and database, WAL, and reclaimable-page sizes. Use ↑/↓ to select a setting, Tab or ←/→ to switch jobs, Enter to edit, `O` to toggle a pinned field off, `D` to reset a field, Ctrl+S to save, `R` to run the selected job, `V` for VACUUM, Ctrl+R to refresh, and Esc to cancel or close. Manual runs use saved settings.

Online VACUUM runs while the service remains up, but is blocked by busy or compacting sessions, queued work, running background jobs, or another janitor task. This includes an active response in the session you are typing in. It first checks for idleness and observes 10 seconds without database writes, then rewrites the database in WAL mode. A write arriving just after the check can still wait or fail; the service-side SQLite `busy_timeout` is 5 seconds. Allow free disk space of at least **twice the database plus WAL size**. A reader can delay WAL truncation until a later checkpoint.

## Back up and restore

Backups are gzip-compressed JSON in the `opencode-session-janitor/v1` format, under `<backupDir>/<cleanup|trim>/<regular|pinned>/`, with timestamp and session ID in the filename. Retention removes matching backup files older than the configured age based on modification time. Backups can contain sensitive session data.

Stop the OpenCode service before restoring. From the checkout, run:

```sh
BUN_BE_BUN=1 opencode src/restore.ts <file> --i-stopped-the-service
```

Use `--database /absolute/path/to/opencode.db` if the target is not the default database. Restore inserts backed-up rows with `INSERT OR IGNORE`; existing conflicting rows are not overwritten. Restart the service after restoring.

## Development

From the checkout:

```sh
npm install
npx tsc --noEmit
BUN_BE_BUN=1 opencode test
```

| Path | Responsibility |
|---|---|
| [`src/contract.ts`](src/contract.ts) | Settings, defaults, and RPC contract |
| [`src/server.ts`](src/server.ts) | Server plugin registration and scheduling |
| [`src/core/`](src/core/) | Maintenance, backup, retention, locking, paths, and VACUUM |
| [`src/tui.tsx`](src/tui.tsx), [`src/tui/`](src/tui/) | TUI plugin and dialog |
| [`src/restore.ts`](src/restore.ts) | Offline backup restoration |

## License

[MIT](LICENSE).
