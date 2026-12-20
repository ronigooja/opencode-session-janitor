import { z } from "zod"
import { Rpc } from "@opencode/plugin"

/** Whole days, or `null` meaning "off" (never trim / never delete / keep backups forever). Only pinned sessions accept `null`. */
const Days = z.number().int().min(1).max(36500)
const Hours = z.number().min(1).max(8760)

export const PinnedPolicy = z.object({
  days: Days.nullable(),
  backupRetentionDays: Days.nullable(),
})

export const JobSettings = z.object({
  intervalHours: Hours,
  days: Days,
  backupRetentionDays: Days,
  pinned: PinnedPolicy,
})

export const Settings = z.object({
  cleanup: JobSettings,
  trim: JobSettings,
})
export type Settings = z.infer<typeof Settings>
export type JobSettings = z.infer<typeof JobSettings>

export const defaults: Settings = {
  cleanup: { intervalHours: 24, days: 30, backupRetentionDays: 30, pinned: { days: 30, backupRetentionDays: 30 } },
  trim: { intervalHours: 24, days: 7, backupRetentionDays: 30, pinned: { days: 7, backupRetentionDays: 30 } },
}

export const Job = z.enum(["cleanup", "trim"])
export type Job = z.infer<typeof Job>

/** Result of one run of one job. Counts cover the run only. */
export const RunResult = z.object({
  at: z.number(),
  durationMs: z.number(),
  trigger: z.enum(["schedule", "manual"]),
  /** Sessions deleted (cleanup, counting descendants) or sessions whose history was trimmed (trim). */
  sessions: z.number(),
  /** Messages removed, including those of deleted sessions. */
  messages: z.number(),
  /** Sessions or families skipped because they were busy, pinned with "off", or otherwise unsafe. */
  skipped: z.number(),
  /** Backup files written in this run. */
  backups: z.array(z.string()),
  /** Old backup files removed by retention in this run. */
  backupsPruned: z.number(),
  error: z.string().optional(),
})
export type RunResult = z.infer<typeof RunResult>

/** Database file usage. Free pages can be returned to the file system only by a manual VACUUM with the service stopped. */
export const Storage = z.object({
  fileBytes: z.number(),
  walBytes: z.number(),
  reclaimableBytes: z.number(),
  checkedAt: z.number(),
})
export type Storage = z.infer<typeof Storage>

/** Result of one online VACUUM. Sizes include the WAL. */
export const VacuumRun = z.object({
  at: z.number(),
  durationMs: z.number(),
  beforeBytes: z.number(),
  afterBytes: z.number(),
  /** A reader kept the WAL from being truncated; it shrinks after a later checkpoint. */
  checkpointPending: z.boolean(),
  error: z.string().optional(),
})
export type VacuumRun = z.infer<typeof VacuumRun>

export const Task = z.enum(["cleanup", "trim", "vacuum"])
export type Task = z.infer<typeof Task>

export const Status = z.object({
  settings: Settings,
  /** Null when the database could not be inspected. */
  storage: Storage.nullable(),
  last: z.object({ cleanup: RunResult.nullable(), trim: RunResult.nullable() }),
  vacuum: z.object({
    last: VacuumRun.nullable(),
    /** Why VACUUM is not allowed right now (sessions running, a task running, …); null when allowed. */
    blockedBy: z.string().nullable(),
  }),
  running: Task.nullable(),
  dataDir: z.string(),
  database: z.string(),
})
export type Status = z.infer<typeof Status>

export const Definition = Rpc.define({
  id: "ronigooja.session-janitor",
  methods: {
    status: { input: z.object({}), output: Status },
    update: { input: z.object({ settings: Settings }), output: Status },
    run: { input: z.object({ jobs: z.array(Job).min(1) }), output: Status },
    /** Online VACUUM, only while no session or task is running. Failure is reported in vacuum.last.error. */
    vacuum: { input: z.object({}), output: Status },
  },
  events: {},
}) satisfies Rpc.PortableDefinition
