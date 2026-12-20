import { parseArgs } from "node:util"
import { binaryColumns, readBackup, tableOrder, type Row } from "./core/backup.ts"
import { openDatabase } from "./core/db.ts"
import { databasePath } from "./core/paths.ts"

function parentsFirst(rows: Row[]) {
  const byID = new Map(rows.map(row => [row.id, row]))
  const visited = new Set<Row>()
  const visiting = new Set<Row>()
  const ordered: Row[] = []
  function visit(row: Row) {
    if (visited.has(row)) return
    if (visiting.has(row)) throw new Error("Session backup contains a parent cycle")
    visiting.add(row)
    const parent = byID.get(row.parent_id)
    if (parent) visit(parent)
    visiting.delete(row)
    visited.add(row)
    ordered.push(row)
  }
  rows.forEach(visit)
  return ordered
}

function identifier(key: string) { return `"${key.replaceAll('"', '""')}"` }

export async function restore(file: string, dbPath: string) {
  const backup = await readBackup(file)
  using db = openDatabase(dbPath)
  const insert = db.transaction(() => {
    let restored = 0
    for (const table of tableOrder) {
      const rows = backup.tables[table] ?? []
      for (const row of table === "session_v2" ? parentsFirst(rows) : rows) {
        const columns = Object.keys(row)
        const values = columns.map(key => {
          const value = row[key]
          return key === binaryColumns[table] && typeof value === "string" ? Buffer.from(value, "base64") : value
        })
        const insert = db.query(`INSERT OR IGNORE INTO ${table} (${columns.map(identifier).join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`)
        restored += insert.run(...values).changes
      }
    }
    return restored
  })
  return insert.immediate()
}

if (import.meta.main) {
  try {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: {
      database: { type: "string" }, force: { type: "boolean" }, "i-stopped-the-service": { type: "boolean" },
    } })
    if (positionals.length !== 1 || (!values.force && !values["i-stopped-the-service"])) {
      throw new Error("Usage: restore.ts <backup.json.gz> [--database path] (--i-stopped-the-service | --force)")
    }
    const count = await restore(positionals[0], databasePath(values))
    console.log(`Restored ${count} rows`)
  } catch (error) {
    console.error("[session-janitor]", error)
    process.exitCode = 1
  }
}
