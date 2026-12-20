# Operations

## Verify installation

From the checkout, confirm the plugin is registered:

```sh
opencode api get /api/plugin
```

Then verify the route and id from [`src/contract.ts`](../../src/contract.ts):

```sh
opencode api post /api/rpc/ronigooja.session-janitor/status --data '{"input":{}}'
```

The server log is `~/.local/share/opencode/log/opencode.log` by default.

## Run VACUUM

VACUUM is manual from the TUI. Stop **all OpenCode sessions**, including the one
in which you type this instruction, before starting it; the TUI will otherwise
report a blocker. Have free space of at least twice database-plus-WAL size; peak
WAL is approximately the database size. A reader can leave `checkpointPending`
until a later checkpoint. See the exact flow in
[`../architecture/README.md`](../architecture/README.md).

Measured evidence (macOS, OpenCode 2.5.1, 2026-12-20, approximately 1.39 GB DB):
the first live scheduled run cleaned 1,335 sessions / 61,442 messages in 49 s
and wrote 167 backups (82 MB); trim handled 21 sessions / 38,131 messages in 9 s
and wrote 21 backups (49 MB). Reclaimable space rose to approximately 556 MB;
the service stayed up. Service RSS rose approximately 1.3→2.6 GB; release was
not investigated. VACUUM on a copy took approximately 5.2 s for compaction and
15 s total including the quiet check, with peak WAL approximately 1.36 GB.
Interactive TUI visuals and live VACUUM were not verified.

## Restore

Stop the service first, then run from the checkout:

```sh
BUN_BE_BUN=1 opencode src/restore.ts <backup.json.gz> --i-stopped-the-service
BUN_BE_BUN=1 opencode src/restore.ts <backup.json.gz> --database /absolute/path/to/opencode.db --i-stopped-the-service
```

Restart OpenCode after restoring. The restore inserts rows in dependency order
with `INSERT OR IGNORE`; existing conflicting rows are not overwritten. `--force`
is an explicit alternative to `--i-stopped-the-service`; use it only when the
service really is stopped. Implementation: [`src/restore.ts`](../../src/restore.ts).

## Troubleshooting

- **VACUUM blocked:** read `status.vacuum.blockedBy`. Current strings include
  `an OpenCode session is busy`, `an OpenCode session is compacting`, `an OpenCode
  session has queued work`, `an OpenCode background job is running`,
  `another janitor task is running`, and `<task> is already running`.
- **Quiet-check abort:** a write, WAL size/mtime change, or activity during the
  10-second observation reports `database writes detected during the 10 s quiet
  check` (or an idle blocker). Nothing has been compacted at that point; stop
  activity and retry.
- **Job error:** inspect `last.cleanup.error` or `last.trim.error` in the status
  response and the `[session-janitor]` lines in the OpenCode log. The last result
  preserves the error while counts and backup paths describe that run.
