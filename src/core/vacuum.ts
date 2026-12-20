import { statSync } from "node:fs"
import { realpath, statfs } from "node:fs/promises"
import path from "node:path"
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads"
import { openDatabase, pause } from "./db.ts"

export type VacuumStage = "checking" | "vacuuming" | "done"
/** Sizes include the database and WAL; concurrent service activity can affect them. */
export type VacuumResult = { beforeBytes: number; afterBytes: number; durationMs: number; checkpointPending: boolean }
export type VacuumOptions = {
  dbPath: string
  freeBytes?: (dbPath: string) => Promise<number>
  observationMs?: number
  sampleMs?: number
}

export class VacuumError extends Error {
  constructor(public readonly stage: VacuumStage, cause: unknown) {
    const message = cause instanceof Error ? cause.message : String(cause)
    super(`${stage}: ${message}`, { cause })
    this.name = "VacuumError"
  }
}

export async function freeBytes(file: string) {
  const stats = await statfs(path.dirname(file))
  return Number(stats.bavail) * Number(stats.bsize)
}

function walStat(dbPath: string) {
  try { return statSync(`${dbPath}-wal`, { bigint: true }) } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
  }
}

export function databaseBytes(dbPath: string) {
  const db = statSync(dbPath)
  if (!db.isFile() || db.size === 0) throw new Error("the database is not a populated file")
  return db.size + Number(walStat(dbPath)?.size ?? 0n)
}

export function idleReason(db: ReturnType<typeof openDatabase>) {
  const row = db.query<{ reason: string | null }, []>(`SELECT CASE
    WHEN EXISTS (SELECT 1 FROM session_v2 WHERE time_busy > coalesce(time_idle, -1)) THEN 'an OpenCode session is busy'
    WHEN EXISTS (SELECT 1 FROM session_v2 WHERE time_compacting IS NOT NULL) THEN 'an OpenCode session is compacting'
    WHEN EXISTS (SELECT 1 FROM session_inbox) THEN 'an OpenCode session has queued work'
    WHEN EXISTS (SELECT 1 FROM job WHERE status = 'running') THEN 'an OpenCode background job is running'
  END AS reason`).get()
  return row?.reason ?? null
}

const quietMs = 10_000
const quietSampleMs = 500

async function quietCheck(dbPath: string, observationMs: number, sampleMs: number) {
  using reader = openDatabase(dbPath, true)
  reader.exec("PRAGMA busy_timeout=1000")
  const version = reader.query<{ data_version: number }, []>("PRAGMA data_version")
  const initialVersion = version.get()!.data_version
  const initialWal = walStat(dbPath)
  const deadline = performance.now() + observationMs
  while (true) {
    const reason = idleReason(reader)
    if (reason) throw new Error(reason)
    const wal = walStat(dbPath)
    if (version.get()!.data_version !== initialVersion || wal?.size !== initialWal?.size || wal?.mtimeNs !== initialWal?.mtimeNs) {
      throw new Error(`database writes detected during the ${observationMs / 1000} s quiet check`)
    }
    const remaining = deadline - performance.now()
    if (remaining <= 0) return
    await pause(Math.min(sampleMs, remaining))
  }
}

function compact(dbPath: string) {
  using db = openDatabase(dbPath)
  if (db.query<{ journal_mode: string }, []>("PRAGMA journal_mode").get()?.journal_mode !== "wal") {
    throw new Error("online VACUUM requires SQLite WAL mode")
  }
  // SQLite acquires the writer lock before copying data and commits the rewrite
  // on this connection. WAL readers can continue using their existing snapshots.
  db.exec("PRAGMA busy_timeout=1000")
  db.exec("VACUUM")
  const result = db.query<{ quick_check: string }, []>("PRAGMA quick_check(1)").get()
  if (result?.quick_check !== "ok") throw new Error(`SQLite quick_check failed: ${result?.quick_check ?? "no result"}`)
  // An active reader can pin the WAL. The committed rewrite remains valid;
  // report that returning space to the filesystem is still pending.
  const checkpoint = db.query<{ busy: number }, []>("PRAGMA wal_checkpoint(TRUNCATE)").get()
  return checkpoint?.busy !== 0
}

type WorkerResult = { checkpointPending: boolean } | { error: string }
type WorkerInput = { vacuumDbPath: string; observationMs: number; sampleMs: number }

// Keep synchronous SQLite work off the service event loop.
function compactInWorker(input: WorkerInput, onVacuuming: () => void) {
  return new Promise<boolean>((resolve, reject) => {
    const worker = new Worker(import.meta.filename, { workerData: input })
    let result: WorkerResult | undefined
    let failure: unknown
    worker.on("message", message => {
      if (message === "vacuuming") onVacuuming()
      else result = message
    })
    worker.once("error", error => { failure = error })
    worker.once("exit", code => {
      if (code === 0 && result && "checkpointPending" in result && !failure) resolve(result.checkpointPending)
      else reject(failure ?? new Error(result && "error" in result ? result.error : `SQLite worker exited with code ${code}`))
    })
  })
}

if (!isMainThread && typeof workerData?.vacuumDbPath === "string") {
  const { vacuumDbPath, observationMs, sampleMs } = workerData as WorkerInput
  try {
    await quietCheck(vacuumDbPath, observationMs, sampleMs)
    parentPort!.postMessage("vacuuming")
    // VACUUM cannot run inside a transaction: a writer may start between the
    // last sample and SQLite acquiring the write lock.
    parentPort!.postMessage({ checkpointPending: compact(vacuumDbPath) } satisfies WorkerResult)
  } catch (error) {
    parentPort!.postMessage({ error: error instanceof Error ? error.message : String(error) })
  }
}

export async function vacuum(options: VacuumOptions, onProgress: (stage: VacuumStage) => void = () => {}): Promise<VacuumResult> {
  let stage: VacuumStage = "checking"
  const progress = (next: VacuumStage) => {
    stage = next
    try { onProgress(next) } catch (error) { console.error("[session-janitor] VACUUM progress callback failed", error) }
  }
  const startedAt = performance.now()
  let result: Omit<VacuumResult, "durationMs">

  progress("checking")
  try {
    if (!path.isAbsolute(options.dbPath)) throw new Error("the database path must name a local file")
    const dbPath = await realpath(options.dbPath)
    const beforeBytes = databaseBytes(dbPath)
    // SQLite may use up to twice the original database size for the rebuilt
    // copy and journal. Include the existing WAL in this conservative estimate.
    const needed = 2 * beforeBytes
    if (!(await (options.freeBytes ?? freeBytes)(dbPath) >= needed)) {
      throw new Error(`insufficient free space: need at least ${needed} bytes`)
    }

    const checkpointPending = await compactInWorker({
      vacuumDbPath: dbPath, observationMs: options.observationMs ?? quietMs, sampleMs: options.sampleMs ?? quietSampleMs,
    }, () => progress("vacuuming"))
    result = { beforeBytes, afterBytes: databaseBytes(dbPath), checkpointPending }
  } catch (error) {
    throw new VacuumError(stage, error)
  }
  progress("done")
  return { ...result, durationMs: Math.round(performance.now() - startedAt) }
}
