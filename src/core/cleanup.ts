import type { Database } from "bun:sqlite"
import { backupFile, backupHeader, rows, writeBackup, type BackupTables } from "./backup.ts"
import { day, jobCounts, openDatabase, pause, tables, unsafeSession, type JobInput } from "./db.ts"
import { pinnedSessions } from "./pinned.ts"

type CleanupOptions = JobInput & { days: number; pinnedDays: number | null; removeSession: (input: { sessionID: string }) => Promise<void> }
const family = `WITH RECURSIVE family(id) AS (
  SELECT id FROM session_v2 WHERE id = ? AND parent_id IS NULL
  UNION ALL SELECT s.id FROM session_v2 s JOIN family f ON s.parent_id = f.id
)`

function inspect(db: Database, root: string, pins: Set<string>, options: CleanupOptions) {
  const members = db.query<{ id: string; time_updated: number; unsafe: number }, [string]>(`${family}
    SELECT s.id, s.time_updated, CASE WHEN ${unsafeSession}
      OR EXISTS (SELECT 1 FROM automation a WHERE a.session_id = s.id AND a.status = 'active') THEN 1 ELSE 0 END AS unsafe
    FROM family f JOIN session_v2 s ON s.id = f.id ORDER BY s.id`).all(root)
  if (!members.length) return
  const pinned = members.some(member => pins.has(member.id))
  const days = pinned ? options.pinnedDays : options.days
  if (days === null) return { skip: true } as const
  if (members.some(member => member.time_updated >= options.now - days * day)) return
  if (members.some(member => member.unsafe)) return { skip: true } as const
  return { skip: false, pinned, members } as const
}

function snapshot(db: Database, root: string, available: Set<string>) {
  // A single JSON argument avoids SQLite's bind parameter limit for large families.
  const ids = JSON.stringify(db.query<{ id: string }, [string]>(`${family} SELECT id FROM family`).all(root).map(row => row.id))
  const members = "IN (SELECT value FROM json_each(?))"
  const result: BackupTables = { session_v2: rows(db, "session_v2", `id ${members}`, ids) }
  const sessionTables = ["session_message", "session_part", "session_inbox", "instruction_entry", "instruction_state", "blob_ref", "codemode_repl_session", "codemode_repl_blob_ref"] as const
  for (const table of sessionTables) {
    if (available.has(table)) result[table] = rows(db, table, `session_id ${members}`, ids)
  }
  for (const [table, ref] of [["blob", "blob_ref"], ["codemode_repl_blob", "codemode_repl_blob_ref"]] as const) {
    if (available.has(table) && available.has(ref)) {
      result[table] = rows(db, table, `hash IN (SELECT hash FROM ${ref} WHERE session_id ${members})`, ids)
    }
  }
  return result
}

export async function cleanup(options: CleanupOptions, result = jobCounts()) {
  const pins = await pinnedSessions(options.stateFile)
  using db = openDatabase(options.dbPath, true)
  const available = tables(db)
  const roots = db.query<{ id: string }, []>("SELECT id FROM session_v2 WHERE parent_id IS NULL").all()
  const planFamily = db.transaction((root: string) => {
    const plan = inspect(db, root, pins, options)
    if (!plan || plan.skip) return plan
    return { ...plan, backup: { ...backupHeader(db, "cleanup", options.now), tables: snapshot(db, root, available) } }
  })

  for (const { id } of roots) {
    const plan = planFamily(id)
    if (!plan) continue
    if (plan.skip) { result.skipped++; continue }

    const file = backupFile(options.backupDir, "cleanup", plan.pinned, options.now, id)
    result.backups.push(await writeBackup(file, plan.backup))
    try {
      const current = inspect(db, id, await pinnedSessions(options.stateFile), options)
      if (!current || current.skip || current.pinned !== plan.pinned || JSON.stringify(current.members) !== JSON.stringify(plan.members)) {
        result.skipped++
        continue
      }

      await options.removeSession({ sessionID: id })
      result.sessions += plan.members.length
      result.messages += plan.backup.tables.session_message?.length ?? 0
    } finally {
      await pause(options.pauseMs)
    }
  }
  return result
}
