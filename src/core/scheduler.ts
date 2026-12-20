import { statSync } from "node:fs"
import { defaults, RunResult, Settings, type Job, type Status } from "../contract.ts"
import { cleanup } from "./cleanup.ts"
import { jobCounts, openDatabase, type JobInput } from "./db.ts"
import { acquireLock } from "./lock.ts"
import { pruneBackups } from "./retention.ts"
import { trim } from "./trim.ts"

export const jobs = ["cleanup", "trim"] as const
let running: Job | null = null
const hour = 3_600_000
type Storage = { get(key: string): Promise<unknown>; set(key: string, value: Settings | RunResult): Promise<void> }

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
}) {
  const { storage, lockDir, dataDir, dbPath } = options
  const fallback = settingsFrom(options.initialSettings)
  const readSettings = async () => Settings.safeParse(await storage.get("settings")).data ?? fallback
  const readLast = async (job: Job) => RunResult.safeParse(await storage.get(`last.${job}`)).data ?? null
  const log = (error: unknown) => console.error("[session-janitor]", error)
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
  const status = async (): Promise<Status> => {
    const [settings, cleanup, trim] = await Promise.all([readSettings(), readLast("cleanup"), readLast("trim")])
    return { settings, last: { cleanup, trim }, running, dataDir, database: dbPath, storage: storageStats() }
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

  return { status, run, async update(settings: Settings) { await storage.set("settings", settings); return status() } }
}
