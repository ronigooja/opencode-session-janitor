import type { Plugin } from "@opencode/plugin/tui"
import type { Job, Settings, Status, Task } from "../contract.ts"

export type Theme = ReturnType<Plugin.Context["theme"]["surface"]>
export type FieldKey = "intervalHours" | "days" | "backupRetentionDays" | "pinned.days" | "pinned.backupRetentionDays"
export type Phase = "loading" | "error" | "ready"
export type Cursor = { job: Job, row: number }
export type Api = {
  status(input: {}): Promise<Status>
  update(input: { settings: Settings }): Promise<Status>
  run(input: { jobs: Job[] }): Promise<Status>
  vacuum(input: {}): Promise<Status>
}

export type SettingRowDef = { key: FieldKey, label: Record<Job, string>, unit: "hours" | "days" }

export const jobs: readonly Job[] = ["cleanup", "trim"]
export const titles: Record<Job, string> = { cleanup: "Session cleanup", trim: "History trim" }
export const taskTitles: Record<Task, string> = { ...titles, vacuum: "VACUUM" }
export const descriptions: Record<Job, string> = {
  cleanup: "Deletes sessions (with sub-sessions) not updated for the set time. Saves a restorable backup before deleting.",
  trim: "Deletes old messages already replaced by a finished compaction, never the active context. Saves a restorable backup before deleting.",
}
export const settingRows: readonly SettingRowDef[] = [
  { key: "intervalHours", label: { cleanup: "Check every", trim: "Check every" }, unit: "hours" },
  { key: "days", label: { cleanup: "Delete idle sessions after", trim: "Trim compacted history after" }, unit: "days" },
  { key: "backupRetentionDays", label: { cleanup: "Keep backups for", trim: "Keep backups for" }, unit: "days" },
  { key: "pinned.days", label: { cleanup: "Pinned: delete after", trim: "Pinned: trim after" }, unit: "days" },
  { key: "pinned.backupRetentionDays", label: { cleanup: "Pinned: keep backups for", trim: "Pinned: keep backups for" }, unit: "days" },
]
export const fieldKeys: readonly FieldKey[] = settingRows.map((row) => row.key)
export const wideWidth = 100
export const editMode = "janitor-edit"
export const rowID = (job: Job, row: number) => `janitor-row-${job}-${row}`
