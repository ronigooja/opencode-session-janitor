import type { Database } from "bun:sqlite"
import { backupFile, backupHeader, rows, writeBackup } from "./backup.ts"
import { day, jobCounts, openDatabase, pause, unsafeSession, type JobInput } from "./db.ts"
import { pinnedSessions } from "./pinned.ts"

type TrimOptions = JobInput & { days: number; pinnedDays: number | null }
type Boundary = { id: string; seq: number; native: number; keepID: string | null }
const completed = `type = 'compaction' AND json_extract(data, '$.status') = 'completed'`

function planTrim(db: Database, id: string) {
  const boundary = db.query<Boundary, [string]>(`SELECT id, seq,
    coalesce(json_extract(data, '$.native.messages'), json_extract(data, '$.providerContext')) IS NOT NULL AS native,
    json_extract(data, '$.metadata.keepID') AS keepID
    FROM session_message WHERE session_id = ? AND ${completed} ORDER BY seq DESC LIMIT 1`).get(id)
  if (!boundary) return

  const session = db.query<{ safe: number }, [string]>(`SELECT CASE WHEN s.revert IS NOT NULL OR ${unsafeSession}
    THEN 0 ELSE 1 END AS safe FROM session_v2 s WHERE s.id = ?`).get(id)
  if (boundary.native || !session?.safe) return { skip: true } as const

  const { limit } = db.query<{ limit: number }, [number, string, string | null, string, string, string, string]>(`
    SELECT min(seq) AS "limit" FROM (
      SELECT ? AS seq
      UNION ALL SELECT seq FROM session_message WHERE session_id = ? AND id = ?
      UNION ALL SELECT epoch_start FROM instruction_state WHERE session_id = ?
      UNION ALL SELECT m.seq FROM session_v2 f JOIN session_message m ON m.id = json_extract(f.fork_boundary, '$.messageID')
        WHERE f.fork_session_id = ? AND m.session_id = ?
      UNION ALL SELECT m.seq FROM automation a JOIN session_message m ON m.id = a.last_message_id WHERE m.session_id = ?
    )`).get(boundary.seq, id, boundary.keepID, id, id, id, id)!
  return { skip: false, boundary, limit } as const
}

const candidateWhere = `session_id = ?1 AND seq < min(?2, coalesce((
  SELECT min(seq) FROM session_message WHERE session_id = ?1 AND seq < ?2 AND time_created >= ?3
), ?2))`

export async function trim(options: TrimOptions, result = jobCounts()) {
  const pins = await pinnedSessions(options.stateFile)
  using db = openDatabase(options.dbPath)
  const sessions = db.query<{ id: string }, []>("SELECT id FROM session_v2").all()
  // A pin covers the whole family, as in cleanup: subagent sessions follow their pinned root.
  const pinnedFamily = (pinned: Set<string>) => new Set(pinned.size === 0 ? [] : db.query<{ id: string }, [string]>(`
    WITH RECURSIVE up(id, root) AS (
      SELECT id, parent_id FROM session_v2 WHERE id IN (SELECT value FROM json_each(?1))
      UNION ALL SELECT s.id, s.parent_id FROM session_v2 s JOIN up ON s.id = up.root
    ), roots(id) AS (SELECT id FROM up WHERE root IS NULL),
    down(id) AS (SELECT id FROM roots UNION ALL SELECT s.id FROM session_v2 s JOIN down ON s.parent_id = down.id)
    SELECT id FROM down`).all(JSON.stringify([...pinned])).map(row => row.id))
  const familyPins = pinnedFamily(pins)
  const snapshot = db.transaction((id: string, cutoff: number) => {
    const plan = planTrim(db, id)
    if (!plan || plan.skip) return plan
    const messages = rows(db, "session_message", `${candidateWhere} ORDER BY seq`, id, plan.limit, cutoff)
    if (!messages.length) return
    const messageIDs = "IN (SELECT value FROM json_each(?))"
    const ids = JSON.stringify(messages.map(row => row.id))
    const tables = {
      session_message: messages,
      session_part: rows(db, "session_part", `message_id ${messageIDs}`, ids),
      blob_ref: rows(db, "blob_ref", `message_id ${messageIDs}`, ids),
      blob: rows(db, "blob", `hash IN (SELECT hash FROM blob_ref WHERE message_id ${messageIDs})`, ids),
    }
    return { ...plan, backup: { ...backupHeader(db, "trim", options.now), sessionID: id, boundarySeq: plan.boundary.seq, limit: plan.limit, tables } }
  })

  const deleteBatch = db.transaction((id: string, boundary: Boundary, batch: { id: string; seq: number; time_updated: number }[], cutoff: number) => {
    const plan = planTrim(db, id)
    if (!plan || plan.skip || plan.boundary.seq !== boundary.seq || plan.boundary.id !== boundary.id) return false

    const prefix = db.query<typeof batch[number], [string, number]>(`SELECT id, seq, time_updated FROM session_message WHERE session_id = ? ORDER BY seq LIMIT ?`).all(id, batch.length)
    if (prefix.length !== batch.length || prefix.some((row, index) => row.id !== batch[index].id || row.seq !== batch[index].seq || row.time_updated !== batch[index].time_updated) ||
        batch.at(-1)!.seq >= plan.limit || db.query(`SELECT 1 FROM session_message WHERE session_id = ? AND seq <= ? AND time_created >= ? LIMIT 1`).get(id, batch.at(-1)!.seq, cutoff)) return false

    const ids = JSON.stringify(batch.map(row => row.id))
    const selected = "IN (SELECT value FROM json_each(?))"
    const hashes = db.query<{ hash: string }, [string]>(`SELECT DISTINCT hash FROM blob_ref WHERE message_id ${selected}`).all(ids)
    db.query(`DELETE FROM session_part WHERE message_id ${selected}`).run(ids)
    db.query(`DELETE FROM blob_ref WHERE message_id ${selected}`).run(ids)
    db.query(`DELETE FROM blob WHERE hash ${selected} AND NOT EXISTS (SELECT 1 FROM blob_ref WHERE blob_ref.hash = blob.hash)`).run(JSON.stringify(hashes.map(row => row.hash)))
    db.query(`DELETE FROM session_message WHERE id ${selected}`).run(ids)
    return true
  })

  try {
    for (const { id } of sessions) {
      const pinned = familyPins.has(id)
      const days = pinned ? options.pinnedDays : options.days
      if (days === null) { result.skipped++; continue }
      const cutoff = options.now - days * day
      const plan = snapshot(id, cutoff)
      if (!plan) continue
      if (plan.skip) { result.skipped++; continue }

      const file = backupFile(options.backupDir, "trim", pinned, options.now, id)
      result.backups.push(await writeBackup(file, plan.backup))
      try {
        if (pinnedFamily(await pinnedSessions(options.stateFile)).has(id) !== pinned) { result.skipped++; continue }

        const messages = plan.backup.tables.session_message.map(row => ({ id: String(row.id), seq: Number(row.seq), time_updated: Number(row.time_updated) }))
        for (let offset = 0; offset < messages.length; offset += 500) {
          const batch = messages.slice(offset, offset + 500)
          if (!deleteBatch.immediate(id, plan.boundary, batch, cutoff)) { result.skipped++; break }
          if (offset === 0) result.sessions++
          result.messages += batch.length
          // Allow the service to progress between short write transactions.
          if (offset + batch.length < messages.length) await new Promise<void>(resolve => setImmediate(resolve))
        }
      } finally {
        await pause(options.pauseMs)
      }
    }
  } finally {
    db.exec("PRAGMA wal_checkpoint(PASSIVE)")
  }
  return result
}
