# Architecture

## Components and flow

- The server plugin in [`src/server.ts`](../../src/server.ts) creates the
  scheduler, registers the RPC contract, and starts the first scheduled check
  about 60 seconds after load; subsequent checks are 10 minutes apart.
- The contract in [`src/contract.ts`](../../src/contract.ts) defines settings,
  status/result types, and `ronigooja.session-janitor` methods.
- [`src/core/scheduler.ts`](../../src/core/scheduler.ts) reloads saved settings,
  gates scheduled jobs by each job's `intervalHours`, runs cleanup before trim,
  records results, and serializes work with the shared lock/task guard.
- [`src/tui.tsx`](../../src/tui.tsx) exposes the dialog through the command
  palette and `/janitor`; it calls the server RPC rather than editing SQLite.
- [`src/restore.ts`](../../src/restore.ts) restores a gzip JSON backup while the
  caller explicitly confirms that the service is stopped.

## Cleanup and trim invariants

Both jobs acquire the cross-process directory lock and set the shared task guard;
cleanup, trim, and VACUUM therefore exclude one another. A lock is stale only
after its age limit or dead owner permits recovery; see
[`src/core/lock.ts`](../../src/core/lock.ts).

Cleanup considers a whole root family. It deletes only when every member is old
enough, and skips a family with an active automation, busy or compacting member,
suspended member, queued inbox work, or running job. It backs up the family,
then re-inspects it (including pins and member rows) before calling OpenCode's
session-delete API. See [`src/core/cleanup.ts`](../../src/core/cleanup.ts).

Trim uses direct SQLite writes. It requires a completed non-native compaction and
removes only the oldest contiguous prefix older than the cutoff and before all
protected boundaries. It always keeps the latest completed compaction and later
messages, `keepID`, the current instruction epoch, fork boundaries, and messages
referenced by automations. It skips native compactions, staged reverts, pinned
families configured `off`, and sessions that are busy, compacting, suspended,
queued, or running a job. It removes related parts and references and then
unreferenced blobs. It backs up first and rechecks the compaction, prefix, pin,
timestamps, cutoff, and boundary before each delete batch. See
[`src/core/trim.ts`](../../src/core/trim.ts).

Both jobs pause after each processed session/family (default 200 ms), and trim
also yields between 500-message batches. Backup retention runs after each job.

## VACUUM flow

VACUUM is manual and uses the same lock and task guard; it never runs from the
scheduler. The operation requires a populated absolute database path, WAL mode,
and free space of at least twice the current database-plus-WAL size. The database
must be idle: no busy or compacting session, queued session work, or running
OpenCode background job.

The worker thread performs a 10-second quiet check, sampling every 500 ms. It
compares SQLite `data_version`, WAL size and WAL mtime, and idle state. Any write
or activity aborts before compaction. The worker then checks WAL mode and runs `VACUUM`, `quick_check`,
and `wal_checkpoint(TRUNCATE)`. The result records `checkpointPending` when an
open reader prevents truncating the WAL; the rewrite remains valid and a later
checkpoint can reclaim that residual space. A write after the final sample can
race with SQLite acquiring the writer lock; the service connection uses a 5 s
busy timeout. See [`src/core/vacuum.ts`](../../src/core/vacuum.ts).
