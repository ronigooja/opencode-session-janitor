import { statSync } from "node:fs"
import { defaults, RunResult, Settings, VacuumRun, type Job, type Status, type Task } from "../contract.ts"
import { cleanup } from "./cleanup.ts"
import { jobCounts, openDatabase, type JobInput } from "./db.ts"
import { acquireLock, lockActive } from "./lock.ts"
import { pruneBackups } from "./retention.ts"
import { trim } from "./trim.ts"
import { databaseBytes, idleReason, vacuum as runVacuum, type VacuumOptions } from "./vacuum.ts"

export const jobs = ["cleanup", "trim"] as const
let running: Task | null = null
const hour = 3_600_000
type Storage = { get(key: string): Promise<unknown>; set(key: string, value: Settings | RunResult | VacuumRun): Promise<void> }

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function settingsFrom(value: unknown) {
  const options = object(value)
  const cleanup = object(options.cleanup)
  const trim = object(options.trim)
  return Settings.safeParse({
    cleanup: { ...defaults.cleanup, ...cleanup, pinned: { ...defaults.cleanup.pinned, ...object(cleanup.pinned) } },
    trim: { ...defaults.trim, ...trim, pinned: { ...defaults.trim.pinned, ...object(trim.pinned) } },
  }).data ?? defaults
}

export function scheduler(options: Omit<JobInput, "now"> & {
  dataDir: string; lockDir: string; initialSettings: unknown; storage: Storage
  removeSession: (input: { sessionID: string }) => Promise<void>
  vacuumTiming?: Pick<VacuumOptions, "observationMs" | "sampleMs">
}) {
  const { storage, lockDir, dataDir, dbPath } = options
  const fallback = settingsFrom(options.initialSettings)
  const log = (error: unknown) => console.error("[session-janitor]", error)
  const read = async (key: string) => {
    try { return await storage.get(key) } catch (error) { log(error) }
  }
  const readSettings = async () => Settings.safeParse(await read("settings")).data ?? fallback
  const readLast = async (job: Job) => RunResult.safeParse(await read(`last.${job}`)).data ?? null
  const readVacuum = async () => VacuumRun.safeParse(await read("last.vacuum")).data ?? null
  const taskBlocker = () => running ? `${running} is already running` : lockActive(lockDir) ? "another janitor task is running" : null
  const storageStats = (): Status["storage"] => {
    try {
      using db = openDatabase(dbPath, true)
      const freelist = db.query<{ freelist_count: number }, []>("PRAGMA freelist_count").get()!.freelist_count
      const pageSize = db.query<{ page_size: number }, []>("PRAGMA page_size").get()!.page_size
      const fileBytes = statSync(dbPath).size
      let walBytes = 0
      try { walBytes = statSync(`${dbPath}-wal`).size } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
      }
      return { fileBytes, walBytes, reclaimableBytes: freelist * pageSize, checkedAt: Date.now() }
    } catch (error) {
      log(error)
      return null
    }
  }
  const databaseBlocker = () => {
    using db = openDatabase(dbPath, true)
    return idleReason(db)
  }
  const status = async (last?: VacuumRun): Promise<Status> => {
    const [settings, cleanup, trim, lastVacuum] = await Promise.all([readSettings(), readLast("cleanup"), readLast("trim"), last ?? readVacuum()])
    let blockedBy: string | null
    try { blockedBy = taskBlocker() ?? databaseBlocker() } catch { blockedBy = "could not check whether the database is idle" }
    return { settings, last: { cleanup, trim }, vacuum: { last: lastVacuum, blockedBy }, running, dataDir, database: dbPath, storage: storageStats() }
  }

  async function run(requested: readonly Job[], trigger: RunResult["trigger"]) {
    let release: (() => void) | undefined
    try {
      release = acquireLock(lockDir)
      if (!release) return
      const settings = await readSettings()
      for (const job of jobs) {
        if (!requested.includes(job)) continue
        const policy = settings[job]
        const previous = await readLast(job)
        const at = Date.now()
        if (trigger === "schedule" && previous && at - previous.at < policy.intervalHours * hour) continue

        running = job
        const result: RunResult = { ...jobCounts(), at, durationMs: 0, trigger, backupsPruned: 0 }
        const input = { ...options, now: at, days: policy.days, pinnedDays: policy.pinned.days }
        try {
          if (job === "cleanup") await cleanup(input, result)
          else await trim(input, result)
        } catch (error) {
          log(error)
          result.error = String(error)
        }
        try {
          await pruneBackups(options.backupDir, job, Date.now(), policy, result)
        } catch (error) {
          log(error)
          result.error = result.error ? `${result.error}; ${error}` : String(error)
        }
        result.durationMs = Date.now() - at
        try { await storage.set(`last.${job}`, result) } catch (error) { log(error) }
      }
    } catch (error) {
      log(error)
    } finally {
      if (release) {
        running = null
        try { release() } catch (error) { log(error) }
      }
    }
  }

  async function vacuum() {
    let release: (() => void) | undefined
    const at = Date.now()
    const result: VacuumRun = { at, durationMs: 0, beforeBytes: 0, afterBytes: 0, checkpointPending: false }
    try {
      const task = taskBlocker()
      if (task) throw new Error(task)
      release = acquireLock(lockDir)
      if (!release) throw new Error("another janitor task is running")
      running = "vacuum"
      result.beforeBytes = result.afterBytes = databaseBytes(dbPath)
      const reason = databaseBlocker()
      if (reason) throw new Error(reason)
      Object.assign(result, await runVacuum({ dbPath, ...options.vacuumTiming }))
    } catch (error) {
      result.error = error instanceof Error ? error.message : String(error)
      if (release) {
        try { result.afterBytes = databaseBytes(dbPath) } catch { /* Preserve the original error. */ }
      }
    } finally {
      result.durationMs = Date.now() - at
      try { await storage.set("last.vacuum", result) } catch (error) {
        log(error)
        result.error = result.error ? `${result.error}; could not save VACUUM result` : "could not save VACUUM result"
      } finally {
        if (release) {
          running = null
          try { release() } catch (error) { log(error) }
        }
      }
    }
    return status(result)
  }

  return { status: () => status(), run, vacuum, async update(settings: Settings) { await storage.set("settings", settings); return status() } }
}
