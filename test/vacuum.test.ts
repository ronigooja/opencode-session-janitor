import { afterEach, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { vacuum, type VacuumOptions } from "../src/core/vacuum.ts"

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

async function fixture() {
  const dir = await mkdtemp(path.join(tmpdir(), "vacuum-test-"))
  dirs.push(dir)
  const dbPath = path.join(dir, "opencode.db")
  {
    using db = new Database(dbPath)
    db.exec(`PRAGMA journal_mode=WAL; CREATE TABLE payload(value TEXT);
      CREATE TABLE session_v2(time_busy INTEGER, time_idle INTEGER, time_compacting INTEGER);
      INSERT INTO session_v2 VALUES (0, 0, NULL);
      CREATE TABLE session_inbox(id INTEGER); CREATE TABLE job(status TEXT);
      INSERT INTO payload VALUES ('keep'), (zeroblob(100000)); DELETE FROM payload WHERE typeof(value) = 'blob';`)
  }
  const events: string[] = []
  const options: VacuumOptions = {
    dbPath,
    observationMs: 300,
    sampleMs: 20,
    async freeBytes() { return 1_000_000 },
  }
  return { options, events, progress: (stage: string) => { events.push(stage) } }
}

test("compacts the WAL database with another connection still open", async () => {
  const { options, events, progress } = await fixture()
  using db = new Database(options.dbPath)
  const result = await vacuum(options, progress)
  expect(events).toEqual(["checking", "vacuuming", "done"])
  expect(result.afterBytes).toBeLessThan(result.beforeBytes)
  expect(result.checkpointPending).toBe(false)
  expect(db.query("SELECT value FROM payload").all()).toEqual([{ value: "keep" }])
})

test("checks space for the database and WAL before observing", async () => {
  const { options, events, progress } = await fixture()
  await writeFile(`${options.dbPath}-wal`, Buffer.alloc(1_000_000))
  await expect(vacuum(options, progress)).rejects.toMatchObject({ stage: "checking" })
  expect(events).toEqual(["checking"])
})

test("detects another connection's commit, including when the WAL is reset", async () => {
  const { options } = await fixture()
  using db = new Database(options.dbPath)
  const operation = vacuum(options)
  await Bun.sleep(100)
  db.exec("INSERT INTO payload VALUES ('commit'); PRAGMA wal_checkpoint(TRUNCATE)")
  await expect(operation).rejects.toThrow("database writes detected during the 0.3 s quiet check")
})

test("detects a WAL mtime change without a SQL commit", async () => {
  const { options } = await fixture()
  using db = new Database(options.dbPath)
  db.exec("INSERT INTO payload VALUES ('preexisting WAL frame')")
  const operation = vacuum(options)
  await Bun.sleep(100)
  await utimes(`${options.dbPath}-wal`, 1, 1)
  await expect(operation).rejects.toThrow("database writes detected during the 0.3 s quiet check")
})

test("reports when a session becomes busy during the quiet check", async () => {
  const { options } = await fixture()
  using db = new Database(options.dbPath)
  const operation = vacuum(options)
  await Bun.sleep(100)
  db.exec("UPDATE session_v2 SET time_busy=1")
  await expect(operation).rejects.toThrow("an OpenCode session is busy")
})

test("an active writer causes a bounded failure without losing its write", async () => {
  const { options, events, progress } = await fixture()
  using db = new Database(options.dbPath)
  db.exec("BEGIN IMMEDIATE; INSERT INTO payload VALUES ('writer');")
  await expect(vacuum(options, progress)).rejects.toThrow(/vacuuming:.*(?:busy|locked)/i)
  db.exec("COMMIT")
  await vacuum(options)
  expect(events).toEqual(["checking", "vacuuming"])
  expect(db.query("SELECT value FROM payload ORDER BY value").all()).toEqual([{ value: "keep" }, { value: "writer" }])
})

test("a pinned WAL reports deferred disk reclamation without disrupting the reader", async () => {
  const { options } = await fixture()
  using reader = new Database(options.dbPath, { readonly: true })
  reader.exec("BEGIN")
  expect(reader.query("SELECT value FROM payload").all()).toEqual([{ value: "keep" }])
  const result = await vacuum(options)
  expect(result.checkpointPending).toBe(true)
  expect(reader.query("SELECT value FROM payload").all()).toEqual([{ value: "keep" }])
  reader.exec("COMMIT")
  using db = new Database(options.dbPath)
  expect(db.query("PRAGMA wal_checkpoint(TRUNCATE)").get()).toMatchObject({ busy: 0 })
})

test("refuses rollback-journal mode", async () => {
  const { options } = await fixture()
  {
    using db = new Database(options.dbPath)
    db.exec("PRAGMA journal_mode=DELETE")
  }
  await expect(vacuum(options)).rejects.toThrow("online VACUUM requires SQLite WAL mode")
})
