import { Database } from "bun:sqlite"

export const day = 86_400_000

export function openDatabase(path: string, readonly = false) {
  const db = new Database(path, { readonly, create: false })
  db.exec("PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;")
  return db
}
export function tables(db: Database) {
  return new Set(db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name))
}

export function schemaVersion(db: Database) {
  return db.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version
}

// `s` is a session_v2 alias in callers. Active automations protect cleanup;
// trim separately protects their message references regardless of status.
export const unsafeSession = `
  s.time_busy > coalesce(s.time_idle, -1)
  OR s.time_compacting IS NOT NULL OR s.time_suspended IS NOT NULL
  OR EXISTS (SELECT 1 FROM session_inbox i WHERE i.session_id = s.id)
  OR EXISTS (SELECT 1 FROM job j WHERE j.status = 'running' AND (j.session_id = s.id OR j.child_session_id = s.id))
`

export type JobInput = { dbPath: string; backupDir: string; stateFile: string; now: number; pauseMs?: number }

export async function pause(ms = 200) {
  if (ms > 0) await new Promise<void>(resolve => setTimeout(resolve, ms))
}

export function jobCounts() {
  return { sessions: 0, messages: 0, skipped: 0, backups: [] as string[] }
}
