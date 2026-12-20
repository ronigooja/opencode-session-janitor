import { randomUUID } from "node:crypto"
import { lstat, mkdir, open, readFile, rename, unlink } from "node:fs/promises"
import path from "node:path"
import { promisify } from "node:util"
import { unzip, gzip } from "node:zlib"
import type { Database, SQLQueryBindings } from "bun:sqlite"
import { schemaVersion } from "./db.ts"

export const format = "opencode-session-janitor/v1"
export const tableOrder = ["session_v2", "session_message", "session_part", "session_inbox", "instruction_entry", "instruction_state", "blob", "blob_ref", "codemode_repl_blob", "codemode_repl_session", "codemode_repl_blob_ref"] as const
export type Table = typeof tableOrder[number]
export type Row = Record<string, string | number | null>
export type BackupTables = Partial<Record<Table, Row[]>>
export type Backup = {
  format: typeof format
  kind: "cleanup" | "trim"
  createdAt: string
  opencodeSchema?: number
  tables: BackupTables
  sessionID?: string
  boundarySeq?: number
  limit?: number
}

export const binaryColumns: Partial<Record<Table, string>> = {
  blob: "data", codemode_repl_blob: "data", codemode_repl_session: "root_blob",
}

export function rows(db: Database, table: Table, where: string, ...args: SQLQueryBindings[]): Row[] {
  return db.query<Record<string, string | number | null | Uint8Array>, SQLQueryBindings[]>(`SELECT * FROM ${table} WHERE ${where}`).all(...args).map(row =>
    Object.fromEntries(Object.entries(row).map(([key, value]) => [key, value instanceof Uint8Array ? Buffer.from(value).toString("base64") : value])),
  )
}

export function backupFile(dir: string, kind: Backup["kind"], pinned: boolean, now: number, id: string) {
  const stamp = new Date(now).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z")
  return path.join(dir, kind, pinned ? "pinned" : "regular", `${stamp}-${encodeURIComponent(id)}.json.gz`)
}

export function backupHeader(db: Database, kind: Backup["kind"], now: number) {
  return { format, kind, createdAt: new Date(now).toISOString(), opencodeSchema: schemaVersion(db) } as const
}

export async function readBackup(file: string): Promise<Backup> {
  const backup = JSON.parse((await promisify(unzip)(await readFile(file))).toString())
  if (backup?.format !== format || !["cleanup", "trim"].includes(backup.kind) || !backup.tables || typeof backup.tables !== "object") {
    throw new Error(`Invalid session janitor backup: ${file}`)
  }
  return backup
}

export async function writeBackup(file: string, backup: Backup) {
  const dir = path.dirname(file)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const temp = `${file}.${randomUUID()}.tmp`
  try {
    const compressed = await promisify(gzip)(JSON.stringify(backup))
    const handle = await open(temp, "wx", 0o600)
    try {
      await handle.writeFile(compressed)
      await handle.sync()
    } finally {
      await handle.close()
    }
    // Jobs are serialized; keep the earlier backup if two runs share a timestamp.
    const original = file
    for (let index = 2; ; index++) {
      try {
        await lstat(file)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
        break
      }
      file = original.replace(/\.json\.gz$/, `.${index}.json.gz`)
    }
    await rename(temp, file)
    try {
      const directory = await open(dir, "r")
      try { await directory.sync() } finally { await directory.close() }
      const check = await readBackup(file)
      if (check.kind !== backup.kind || Object.keys(check.tables).length !== Object.keys(backup.tables).length ||
          tableOrder.some(table => check.tables[table]?.length !== backup.tables[table]?.length)) {
        throw new Error(`Backup row counts differ: ${file}`)
      }
      return file
    } catch (error) {
      await unlink(file).catch(() => {})
      throw error
    }
  } finally {
    await unlink(temp).catch(() => {})
  }
}
