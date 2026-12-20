import { defaults, type Job, type RunResult, type Settings, type Storage, type VacuumRun } from "../contract.ts"
import type { Cursor, FieldKey } from "./types.ts"
import { fieldKeys, jobs } from "./types.ts"

export type ParseResult = { value: number | null } | { error: string }

const nullable = (field: FieldKey) => field.startsWith("pinned.")

export function parseSetting(input: string, field: FieldKey): ParseResult {
  const text = input.trim()
  if (nullable(field) && (text === "" || text.toLowerCase() === "off")) return { value: null }
  if (field === "intervalHours") {
    if (!/^\d+(\.\d{1,2})?$/.test(text)) return { error: "Enter hours from 1 to 8760 (up to 2 decimals)." }
    const value = Number(text)
    if (value < 1 || value > 8760) return { error: "Enter hours from 1 to 8760 (up to 2 decimals)." }
    return { value }
  }
  const error = nullable(field) ? "Enter whole days from 1 to 36500, or off." : "Enter whole days from 1 to 36500."
  if (!/^\d+$/.test(text)) return { error }
  const value = Number(text)
  if (value < 1 || value > 36500) return { error }
  return { value }
}

export function getField(settings: Settings, job: Job, field: FieldKey): number | null {
  if (field === "pinned.days") return settings[job].pinned.days
  if (field === "pinned.backupRetentionDays") return settings[job].pinned.backupRetentionDays
  return settings[job][field]
}

export function setField(settings: Settings, job: Job, field: FieldKey, value: number | null): Settings {
  const copy = structuredClone(settings)
  if (value === null && !nullable(field)) return copy
  if (field === "pinned.days") copy[job].pinned.days = value
  else if (field === "pinned.backupRetentionDays") copy[job].pinned.backupRetentionDays = value
  else if (value !== null) copy[job][field] = value
  return copy
}

export function sameSettings(a: Settings, b: Settings): boolean {
  return jobs.every((job) => fieldKeys.every((field) => getField(a, job, field) === getField(b, job, field)))
}

export function isFieldDirty(saved: Settings, draft: Settings, job: Job, field: FieldKey): boolean {
  return getField(saved, job, field) !== getField(draft, job, field)
}

export function defaultFor(job: Job, field: FieldKey): number {
  if (field === "pinned.days") return defaults[job].pinned.days ?? 0
  if (field === "pinned.backupRetentionDays") return defaults[job].pinned.backupRetentionDays ?? 0
  return defaults[job][field]
}

export function toggleOff(settings: Settings, job: Job, field: FieldKey): Settings {
  if (!nullable(field)) return structuredClone(settings)
  const current = getField(settings, job, field)
  return setField(settings, job, field, current === null ? defaultFor(job, field) : null)
}

const rowCount = fieldKeys.length

export function moveCursor(cursor: Cursor, delta: number): Cursor {
  const index = jobs.indexOf(cursor.job) * rowCount + cursor.row + delta
  const clamped = Math.max(0, Math.min(jobs.length * rowCount - 1, index))
  return { job: jobs[Math.floor(clamped / rowCount)]!, row: clamped % rowCount }
}

export function switchJob(cursor: Cursor): Cursor {
  return { job: cursor.job === "cleanup" ? "trim" : "cleanup", row: cursor.row }
}

export function formatCount(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "0"
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",")
}

export function plural(n: number, one: string, many = `${one}s`): string {
  const count = Number.isFinite(n) && n > 0 ? Math.round(n) : 0
  return `${formatCount(count)} ${count === 1 ? one : many}`
}

export function formatValue(field: FieldKey, value: number | null): string {
  if (value === null) return "off"
  if (field === "intervalHours") return value === 1 ? "1 hour" : `${value} hours`
  return value === 1 ? "1 day" : `${value} days`
}

const pad = (value: number) => String(value).padStart(2, "0")

export function formatDateTime(at: number): string {
  if (!Number.isFinite(at)) return "unknown time"
  const date = new Date(at)
  if (Number.isNaN(date.getTime())) return "unknown time"
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

const minute = 60_000
const hour = 60 * minute
const day = 24 * hour

export function relativeTime(at: number, now: number): string {
  const d = now - at
  if (!Number.isFinite(d)) return "unknown time"
  if (d < 45_000) return "just now"
  if (d < hour) return `${Math.max(1, Math.floor(d / minute))} min ago`
  if (d < day) return `${Math.floor(d / hour)} h ago`
  if (d < 30 * day) return `${Math.floor(d / day)} d ago`
  if (d < 365 * day) return `${Math.floor(d / day / 30)} mo ago`
  return `${Math.floor(d / day / 365)} y ago`
}

export function formatWhen(at: number, now: number): string {
  return `${formatDateTime(at)} · ${relativeTime(at, now)}`
}

export function formatDuration(ms: number): string {
  if (!(ms > 0)) return "0 ms"
  if (ms < 1000) return `${Math.round(ms)} ms`
  const tenths = Math.round(ms / 100) / 10
  if (ms < minute && tenths < 60) return `${tenths} s`
  const seconds = Math.round(ms / 1000)
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) {
    const rest = seconds % 60
    return rest === 0 ? `${minutes} min` : `${minutes} min ${rest} s`
  }
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return m === 0 ? `${h} h` : `${h} h ${m} min`
}

export function countsLine(job: Job, r: RunResult): string {
  const verb = job === "cleanup" ? "Deleted" : "Trimmed"
  return `${verb} ${plural(r.sessions, "session")} · ${plural(r.messages, "message")}`
}

export function backupsLine(r: RunResult): string {
  return `Skipped ${formatCount(r.skipped)} · Backups written ${formatCount(r.backups.length)} · Backups pruned ${formatCount(r.backupsPruned)}`
}

export function runToast(job: Job, r: RunResult): string {
  if (r.sessions === 0 && r.messages === 0) return "Nothing to do."
  const verb = job === "cleanup" ? "Deleted" : "Trimmed"
  return `${verb} ${plural(r.sessions, "session")}, ${plural(r.messages, "message")}.`
}

export function triggerLine(r: RunResult): string {
  return `${r.trigger === "manual" ? "Manual run" : "Scheduled run"} · took ${formatDuration(r.durationMs)}`
}

export function errorMessage(e: unknown): string {
  const text = (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ").trim()
  return text || "Unknown error"
}

export function shortError(text: string, max = 300): string {
  const collapsed = text.replace(/\s+/g, " ").trim()
  if (collapsed.length <= max) return collapsed
  return `${collapsed.slice(0, Math.max(0, max - 1))}…`
}

export function truncateMiddle(text: string, max: number): string {
  if (text.length <= max) return text
  if (max < 5) return max <= 0 ? "" : `${text.slice(0, max - 1)}…`
  const head = Math.ceil((max - 1) / 2)
  const tail = Math.floor((max - 1) / 2)
  return `${text.slice(0, head)}…${text.slice(text.length - tail)}`
}

const helpRows: Record<Job, string[]> = {
  cleanup: [
    "How often this job runs. 1–8760 hours. Shared by regular and pinned sessions.",
    "Sessions not updated for this many days are backed up, then deleted.",
    "Backup files older than this many days are removed. 1–36500.",
    "Same as above, for pinned sessions only. Enter a number, or \"off\" (key O) to exempt pinned sessions.",
    "Backup retention for pinned sessions. Enter a number, or \"off\" (key O) to keep them forever.",
  ],
  trim: [
    "How often this job runs. 1–8760 hours. Shared by regular and pinned sessions.",
    "Messages older than this many days that a completed compaction replaced are backed up, then deleted.",
    "Backup files older than this many days are removed. 1–36500.",
    "Same as above, for pinned sessions only. Enter a number, or \"off\" (key O) to exempt pinned sessions.",
    "Backup retention for pinned sessions. Enter a number, or \"off\" (key O) to keep them forever.",
  ],
}

export function helpText(job: Job, row: number, draftValue: number | null): string {
  if (row === 3 && draftValue === null) return job === "cleanup" ? "Pinned sessions are never deleted." : "Pinned sessions are never trimmed."
  if (row === 4 && draftValue === null) return "Pinned backups are kept forever."
  return helpRows[job][row] ?? ""
}

export function confirmMessage(kind: "discard" | "run", job?: Job): string {
  if (kind === "discard") return "Discard unsaved changes? Enter discards and closes, Esc keeps editing."
  if (job === "cleanup") return "Run Session cleanup now? Idle sessions are backed up, then deleted. Enter to run, Esc to cancel."
  if (job === "trim") return "Run History trim now? Old compacted messages are backed up, then deleted. Enter to run, Esc to cancel."
  return ""
}

const KiB = 1024
const MiB = 1024 * KiB
const GiB = 1024 * MiB

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0 B"
  if (n < KiB) return `${Math.round(n)} B`
  if (n < MiB) return `${(n / KiB).toFixed(1)} KiB`
  if (n < GiB) return `${(n / MiB).toFixed(1)} MiB`
  return `${(n / GiB).toFixed(2)} GiB`
}

export const vacuumThreshold = 64 * MiB

export function storageLine(storage: Storage | null): { text: string, hint?: string } {
  if (storage === null) return { text: "Disk      unavailable" }
  const text = `Disk      ${formatBytes(storage.fileBytes)} database · ${formatBytes(storage.walBytes)} WAL · ${formatBytes(storage.reclaimableBytes)} reclaimable`
  if (storage.reclaimableBytes >= vacuumThreshold) return { text, hint: " · press V to run VACUUM" }
  return { text }
}

export function vacuumReclaimed(run: VacuumRun): number {
  return run.error ? 0 : Math.max(0, run.beforeBytes - run.afterBytes)
}

export function vacuumSizesLine(run: VacuumRun): string | null {
  if (run.error) return null
  const before = formatBytes(run.beforeBytes)
  const after = formatBytes(run.afterBytes)
  const reclaimed = vacuumReclaimed(run)
  return reclaimed > 0
    ? `${before} → ${after} · reclaimed ${formatBytes(reclaimed)}`
    : `${before} → ${after} · nothing reclaimed`
}

export function vacuumErrorText(raw: string): string {
  const text = shortError(raw, 300).replace(/need at least (\d+) bytes/, (_, n: string) => `need at least ${formatBytes(Number(n))}`)
  const withPeriod = (value: string) => (value.endsWith(".") ? value : `${value}.`)
  if (text.startsWith("checking: ")) {
    const rest = text.slice("checking: ".length).replace(/\.$/, "")
    return `VACUUM stopped before compacting: ${rest}. Nothing was changed.`
  }
  if (text.startsWith("vacuuming: ")) return `VACUUM failed while compacting: ${withPeriod(text.slice("vacuuming: ".length))}`
  return `VACUUM failed: ${withPeriod(text)}`
}

export function vacuumToast(run: VacuumRun): { message: string, variant: "success" | "error" } {
  if (run.error) return { message: vacuumErrorText(run.error), variant: "error" }
  const reclaimed = vacuumReclaimed(run)
  const note = run.checkpointPending ? " The WAL will shrink after a later checkpoint." : ""
  if (reclaimed > 0) {
    return {
      message: `VACUUM reclaimed ${formatBytes(reclaimed)} (${formatBytes(run.beforeBytes)} → ${formatBytes(run.afterBytes)}).${note}`,
      variant: "success",
    }
  }
  return { message: `VACUUM finished; nothing to reclaim.${note}`, variant: "success" }
}

export function vacuumStage(elapsedMs: number): "checking" | "compacting" {
  return Number.isFinite(elapsedMs) && elapsedMs >= 10_000 ? "compacting" : "checking"
}

export function vacuumProgress(elapsedMs: number): string {
  const e = Math.max(0, Number.isFinite(elapsedMs) ? elapsedMs : 0)
  const glyph = "◐◓◑◒"[Math.floor(e / 500) % 4]
  if (vacuumStage(e) === "checking") return `${glyph} Checking for 10 s of inactivity… ${Math.floor(e / 1000)} s`
  return `${glyph} Compacting… ${Math.floor((e - 10_000) / 1000)} s`
}

export function vacuumBlockedLine(reason: string): string {
  const text = reason.replace(/\s+/g, " ").trim().replace(/\.$/, "")
  return text ? `Not available now: ${text}.` : "Not available now."
}

export function vacuumConfirmMessage(storage: Storage | null): string {
  const base = "Run VACUUM now? OpenCode stays running. First it needs 10 s with no OpenCode activity, and it stops automatically if anything writes to the database. A write arriving in the final moment may be delayed or fail."
  if (storage === null) return `${base} Takes 15 s or more. Enter to start, Esc to cancel.`
  return `${base} Takes 15 s or more and needs ${formatBytes(2 * (storage.fileBytes + storage.walBytes))} of free disk space. Enter to start, Esc to cancel.`
}

export type HintInput = {
  phase: "loading" | "error" | "ready"
  confirming: boolean
  editing: boolean
  saving: boolean
  vacuuming: boolean
  wide: boolean
  dirty: boolean
  row: number
}

export function hintsFor(input: HintInput): [string, string][] {
  if (input.phase === "loading") return [["Esc", "close"]]
  if (input.phase === "error") return [["Enter", "retry"], ["Esc", "close"]]
  if (input.confirming) return [["Enter", "confirm"], ["Esc", "cancel"]]
  if (input.editing) return [["Enter", "accept"], ["Ctrl+S", "accept & save"], ["Esc", "cancel"]]
  if (input.saving) return []
  const pinned = input.row === 3 || input.row === 4
  const hints: [string, string][] = input.wide
    ? [["↑↓", "move"], ["←→", "job"], ["Enter", "edit"]]
    : [["↑↓", "move"], ["Enter", "edit"]]
  if (pinned) hints.push(["O", "off"])
  if (input.wide) hints.push(["D", "default"])
  if (input.vacuuming) {
    hints.push(["Esc", "close"])
    return hints
  }
  hints.push(["R", "run"], ["V", "vacuum"])
  if (input.dirty) hints.push(["Ctrl+S", "save"])
  if (input.wide) hints.push(["Ctrl+R", "refresh"])
  hints.push(["Esc", "close"])
  return hints
}
