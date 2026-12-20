import { afterEach, beforeEach, expect, spyOn, test } from "bun:test"
import { Database } from "bun:sqlite"
import { readFileSync } from "node:fs"
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { defaults } from "../src/contract.ts"
import { readBackup } from "../src/core/backup.ts"
import { cleanup } from "../src/core/cleanup.ts"
import { day } from "../src/core/db.ts"
import { acquireLock } from "../src/core/lock.ts"
import { pruneBackups } from "../src/core/retention.ts"
import { scheduler } from "../src/core/scheduler.ts"
import { trim } from "../src/core/trim.ts"
import { restore } from "../src/restore.ts"

const now = Date.now()
const old = now - 40 * day
const schema = readFileSync(new URL("./fixture/schema.sql", import.meta.url), "utf8")
let dir: string, dbPath: string, stateFile: string, backupDir: string, db: Database

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "janitor-test-"))
  dbPath = path.join(dir, "opencode.db")
  backupDir = path.join(dir, "backups")
  stateFile = path.join(dir, "state.json")
  db = new Database(dbPath)
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; ${schema}`)
  db.query("INSERT INTO project(id, worktree, time_created, time_updated, sandboxes) VALUES ('p', '/', 1, 1, '[]')").run()
})

afterEach(async () => {
  db.close()
  await rm(dir, { recursive: true, force: true })
})

function session(id: string, parent: string | null = null, updated = old) {
  db.query(`INSERT INTO session_v2 (id, project_id, parent_id, slug, directory, version, time_created, time_updated)
    VALUES (?, 'p', ?, ?, '/', '2.5.1', ?, ?)`).run(id, parent, id, old, updated)
}
function message(s: string, seq: number, created = old, type = "user", data = {}) {
  db.query("INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)").run(`${s}-${seq}`, s, type, seq, created, created, JSON.stringify(data))
}
function boundary(s: string, seq: number, data = {}) { message(s, seq, old, "compaction", { status: "completed", ...data }) }
function sequences(id: string) {
  return db.query<{ seq: number }, [string]>("SELECT seq FROM session_message WHERE session_id = ? ORDER BY seq").all(id).map(row => row.seq)
}
function pins(...ids: string[]) { return writeFile(stateFile, JSON.stringify({ pinned: ids })) }
function options(pinnedDays: number | null = 7) { return { dbPath, backupDir, stateFile, now, days: 7, pinnedDays, pauseMs: 0 } }

test("cleanup ages whole families, honors descendant pins and skips busy members; backup restores family", async () => {
  session("stale"); session("child", "stale"); session("grandchild", "child")
  session("recent"); session("recent-child", "recent", now)
  session("pinned"); session("pin-child", "pinned")
  session("busy"); session("busy-child", "busy")
  db.query("UPDATE session_v2 SET time_busy = ? WHERE id = 'busy-child'").run(now)
  for (const id of ["stale", "child", "grandchild"]) message(id, 1)
  db.query("INSERT INTO codemode_repl_session(session_id,visible_seq,root_blob,bytes,time_updated) VALUES ('child',1,?,1,?)").run(Buffer.from([42]), old)
  db.query("INSERT INTO codemode_repl_blob VALUES ('repl', 1, ?)").run(Buffer.from([43]))
  db.query("INSERT INTO codemode_repl_blob_ref VALUES ('child','repl')").run()
  await pins("pin-child")
  const seen: string[] = []
  const result = await cleanup({ ...options(null), removeSession: async ({ sessionID }) => {
    expect(sessionID).toBe("stale")
    const folder = path.join(backupDir, "cleanup/regular")
    const [file] = await readdir(folder)
    expect(file).toMatch(/^\d{8}T\d{6}Z-stale\.json\.gz$/)
    expect((await readBackup(path.join(folder, file))).tables.session_message).toHaveLength(3)
    db.exec("DELETE FROM session_v2 WHERE id IN ('stale','child','grandchild'); DELETE FROM codemode_repl_blob WHERE hash='repl'")
    seen.push(sessionID)
  } })
  expect(seen).toEqual(["stale"])
  expect(result).toMatchObject({ sessions: 3, messages: 3, skipped: 2 })
  await restore(result.backups[0], dbPath)
  expect(sequences("grandchild")).toEqual([1])
  expect(db.query("SELECT hex(root_blob) AS hex FROM codemode_repl_session").get()).toEqual({ hex: "2A" })
  expect(db.query("SELECT hex(data) AS hex FROM codemode_repl_blob").get()).toEqual({ hex: "2B" })
  expect(db.query("PRAGMA foreign_key_check").all()).toEqual([])

  const pinned = await cleanup({ ...options(), removeSession: async () => {} })
  expect(pinned.backups.some(file => file.includes("/cleanup/pinned/") && file.endsWith("-pinned.json.gz"))).toBe(true)
})

test("trim stops at first recent message, preserves protections, and restores blob and part rows", async () => {
  for (const id of ["prefix", "keep", "epoch", "fork", "native", "legacy", "revert", "busy", "automation", "pinned"]) {
    session(id)
    for (let seq = 1; seq <= 5; seq++) message(id, seq, id === "prefix" && seq === 2 ? now : old)
  }
  for (const id of ["prefix", "epoch", "fork", "revert", "busy", "automation", "pinned"]) boundary(id, 6)
  boundary("keep", 6, { metadata: { keepID: "keep-3" } })
  boundary("native", 6, { native: { messages: [] } })
  boundary("legacy", 6, { providerContext: [] })
  db.query("INSERT INTO instruction_state VALUES ('epoch',4,4,'{}','{}')").run()
  for (const seq of [5, 3]) {
    session(`fork-${seq}`)
    db.query("UPDATE session_v2 SET fork_session_id = 'fork', fork_boundary = ? WHERE id = ?").run(JSON.stringify({ messageID: `fork-${seq}` }), `fork-${seq}`)
  }
  db.exec(`UPDATE session_v2 SET revert = '{}' WHERE id = 'revert'; UPDATE session_v2 SET time_busy = ${now} WHERE id = 'busy';
    INSERT INTO automation(id,project_id,session_id,directory,name,trigger,tz,action,status,last_message_id,time_created,time_updated)
    VALUES ('a','p','keep','/','a','{}','UTC','{}','paused','automation-2',1,1);
    INSERT INTO session_part(message_id,session_id,ordinal,type,time_created,time_updated,data)
    VALUES ('prefix-1','prefix',0,'text',1,1,'{}');`)
  for (const hash of ["unique", "shared", "unrelated"]) db.query("INSERT INTO blob(hash,mime,bytes,data,time_created) VALUES (?,'image/png',1,?,1)").run(hash, Buffer.from([42]))
  db.exec(`INSERT INTO blob_ref VALUES ('prefix','prefix-1','unique',1), ('prefix','prefix-1','shared',1), ('prefix','prefix-2','shared',2);`)
  await pins("pinned")
  const result = await trim(options(null))
  expect(result).toMatchObject({ sessions: 5, messages: 9, skipped: 5 })
  expect(sequences("prefix")).toEqual([2, 3, 4, 5, 6])
  expect(sequences("keep")).toEqual([3, 4, 5, 6])
  expect(sequences("epoch")).toEqual([4, 5, 6])
  expect(sequences("fork")).toEqual([3, 4, 5, 6])
  expect(sequences("automation")).toEqual([2, 3, 4, 5, 6])
  for (const id of ["native", "legacy", "revert", "busy", "pinned"]) expect(sequences(id)).toEqual([1, 2, 3, 4, 5, 6])
  expect(db.query("SELECT hash FROM blob ORDER BY hash").all()).toEqual([{ hash: "shared" }, { hash: "unrelated" }])
  const file = result.backups.find(file => file.endsWith("-prefix.json.gz"))!
  const backup = await readBackup(file)
  expect(backup).toMatchObject({ sessionID: "prefix", boundarySeq: 6, limit: 6 })
  expect(backup.tables.session_part).toHaveLength(1)
  expect(backup.tables.blob_ref).toHaveLength(2)
  expect(backup.tables.blob?.map(row => row.data)).toEqual(["Kg==", "Kg=="])
  await restore(file, dbPath)
  expect(sequences("prefix")).toEqual([1, 2, 3, 4, 5, 6])
  expect(db.query("SELECT hex(data) AS hex FROM blob WHERE hash='unique'").get()).toEqual({ hex: "2A" })
  expect(db.query("SELECT time_updated FROM session_v2 WHERE id='prefix'").get()).toEqual({ time_updated: old })
  expect(db.query("PRAGMA foreign_key_check").all()).toEqual([])
})

test("trim rechecks compaction after the backup, before deleting", async () => {
  session("changing")
  message("changing", 1)
  boundary("changing", 2)
  const trimming = trim(options())
  // Async backup I/O yields to a separate SQLite writer.
  await mkdir(path.join(backupDir, "trim/regular"), { recursive: true })
  const write = () => boundary("changing", 3)
  await new Promise<void>(resolve => {
    const inspect = () => {
      void readdir(path.join(backupDir, "trim/regular")).then(files => {
        if (files.length) { write(); resolve() }
        else setImmediate(inspect)
      })
    }
    inspect()
  })
  expect(await trimming).toMatchObject({ sessions: 0, messages: 0, skipped: 1 })
  expect(sequences("changing")).toEqual([1, 2, 3])
})

test("retention observes regular vs pinned expiration, including never", async () => {
  const oldFiles = ["regular/old.json.gz", "pinned/old.json.gz"]
  for (const file of [...oldFiles, "regular/new.json.gz"]) {
    const full = path.join(backupDir, "trim", file)
    await mkdir(path.dirname(full), { recursive: true })
    await writeFile(full, "backup")
    if (oldFiles.includes(file)) await utimes(full, new Date(old), new Date(old))
  }
  const result = { backupsPruned: 0 }
  await pruneBackups(backupDir, "trim", now, { ...defaults.trim, pinned: { ...defaults.trim.pinned, backupRetentionDays: null } }, result)
  expect(await readdir(path.join(backupDir, "trim/regular"))).toEqual(["new.json.gz"])
  expect(await readdir(path.join(backupDir, "trim/pinned"))).toEqual(["old.json.gz"])
  expect(result.backupsPruned).toBe(1)
  await pruneBackups(backupDir, "trim", now, defaults.trim, result)
  expect(result.backupsPruned).toBe(2)
})

test("lock is exclusive in process and honors active and stale lock files", async () => {
  const release = acquireLock(dir)!
  expect(release).toBeFunction()
  expect(acquireLock(dir)).toBeUndefined()
  release()
  await writeFile(path.join(dir, ".lock"), JSON.stringify({ pid: process.pid, at: now }))
  expect(acquireLock(dir, now)).toBeUndefined()
  const recovered = acquireLock(dir, now + 7 * 3_600_000)
  expect(recovered).toBeFunction()
  recovered?.()
  await writeFile(path.join(dir, ".lock"), JSON.stringify({ pid: 2147483647, at: now }))
  const recoveredDead = acquireLock(dir, now)
  expect(recoveredDead).toBeFunction()
  recoveredDead?.()
})

test("scheduler orders manual jobs and re-reads settings and due times across instances", async () => {
  session("saved")
  message("saved", 1)
  boundary("saved", 2)
  const values = new Map<string, unknown>()
  const completed: string[] = []
  const storage = {
    async get(key: string) { return values.get(key) },
    async set(key: string, value: unknown) { values.set(key, value); completed.push(key) },
  }
  const config = {
    dbPath, backupDir, stateFile, dataDir: dir, lockDir: dir, storage, pauseMs: 0,
    initialSettings: { cleanup: { pinned: { days: null } } },
    removeSession: async () => { expect(sequences("saved")).toEqual([1, 2]) },
  }
  const first = scheduler(config)
  const second = scheduler(config)
  expect((await second.status()).settings.cleanup.pinned).toEqual({ days: null, backupRetentionDays: 30 })
  await first.run(["trim", "cleanup", "trim"], "manual")
  expect(sequences("saved")).toEqual([2])
  expect(completed).toEqual(["last.cleanup", "last.trim"])
  await second.run(["cleanup", "trim"], "schedule")
  expect(completed).toEqual(["last.cleanup", "last.trim"])
  expect((await second.status()).last.trim).toMatchObject({ trigger: "manual", messages: 1 })
  await second.update({ ...defaults, trim: { ...defaults.trim, days: 2 } })
  expect((await first.status()).settings.trim.days).toBe(2)
})

test("trim applies a root pin to the whole family", async () => {
  session("root")
  session("child", "root")
  for (const id of ["root", "child"]) {
    for (let seq = 1; seq <= 3; seq++) message(id, seq)
    boundary(id, 4)
  }
  await pins("root")
  expect(await trim(options(null))).toMatchObject({ sessions: 0, skipped: 2 })
  expect(sequences("child")).toEqual([1, 2, 3, 4])
  await pins("child")
  expect(await trim(options(null))).toMatchObject({ sessions: 0, skipped: 2 })
  await pins()
  expect(await trim(options(null))).toMatchObject({ sessions: 2, messages: 6 })
})

test("status reports free pages and missing WAL, and tolerates a missing database", async () => {
  const statsPath = path.join(dir, "stats.db")
  const statsDb = new Database(statsPath)
  statsDb.exec("CREATE TABLE payload(data BLOB); INSERT INTO payload VALUES (zeroblob(100000));")
  const makeScheduler = (database: string) => scheduler({
    dbPath: database, backupDir, stateFile, dataDir: dir, lockDir: dir, initialSettings: {}, pauseMs: 0,
    storage: { async get() { return undefined }, async set() {} }, removeSession: async () => {},
  })
  const janitor = makeScheduler(statsPath)
  const before = (await janitor.status()).storage!
  statsDb.exec("DELETE FROM payload")
  statsDb.close()
  const after = (await janitor.status()).storage!
  expect(after.reclaimableBytes).toBeGreaterThan(before.reclaimableBytes)
  expect(after.fileBytes).toBeGreaterThan(0)
  expect(after.walBytes).toBe(0)
  expect(after.checkedAt).toBeGreaterThanOrEqual(now)
  const log = spyOn(console, "error").mockImplementation(() => {})
  try {
    expect((await makeScheduler(path.join(dir, "missing.db")).status()).storage).toBeNull()
    expect(log).toHaveBeenCalledTimes(1)
  } finally { log.mockRestore() }
})

function vacuumScheduler(removeSession: (input: { sessionID: string }) => Promise<void> = async () => {}) {
  const saved = new Map<string, unknown>()
  const options = {
    dbPath, backupDir, stateFile, dataDir: dir, lockDir: dir, initialSettings: {}, pauseMs: 0,
    vacuumTiming: { observationMs: 300, sampleMs: 20 }, removeSession,
    storage: {
      async get(key: string) { return saved.get(key) },
      async set(key: string, value: unknown) { saved.set(key, value) },
    },
  }
  return { first: scheduler(options), second: scheduler(options), saved }
}

test("VACUUM status reports each idle blocker and a lock owned outside the scheduler", async () => {
  const { first } = vacuumScheduler()
  session("activity")
  expect((await first.status()).vacuum).toEqual({ last: null, blockedBy: null })
  const fixtures = [
    ["UPDATE session_v2 SET time_busy=1", "busy", "UPDATE session_v2 SET time_busy=NULL"],
    ["UPDATE session_v2 SET time_compacting=1", "compacting", "UPDATE session_v2 SET time_compacting=NULL"],
    ["INSERT INTO session_inbox(id, session_id, type, payload, delivery, enqueued_seq, time_created) VALUES ('i', 'activity', 'x', '{}', 'x', 1, 1)", "queued work", "DELETE FROM session_inbox"],
    ["INSERT INTO job(notification_id, id, session_id, kind, status, recovery, time_created, time_updated) VALUES ('n', 'j', 'activity', 'x', 'running', '{}', 1, 1)", "background job", "DELETE FROM job"],
  ]
  for (const [setup, reason, teardown] of fixtures) {
    db.exec(setup)
    expect((await first.status()).vacuum.blockedBy).toContain(reason)
    db.exec(teardown)
  }
  await writeFile(path.join(dir, ".lock"), JSON.stringify({ pid: process.ppid, at: Date.now() }))
  expect((await first.status()).vacuum.blockedBy).toBe("another janitor task is running")
})

test("cleanup and VACUUM exclude one another and blocked results are persisted", async () => {
  session("stale")
  const entered = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  const { first, second, saved } = vacuumScheduler(async () => {
    entered.resolve()
    await finish.promise
  })
  const cleanup = first.run(["cleanup"], "manual")
  try {
    await entered.promise
    const rejected = await second.vacuum()
    expect(rejected.running).toBe("cleanup")
    expect(rejected.vacuum.last?.error).toBe("cleanup is already running")
    expect(saved.get("last.vacuum")).toEqual(rejected.vacuum.last)
  } finally { finish.resolve(); await cleanup }

  const vacuum = second.vacuum()
  expect((await first.status()).running).toBe("vacuum")
  expect((await first.status()).vacuum.blockedBy).toBe("vacuum is already running")
  await first.run(["trim"], "manual")
  const result = await vacuum
  expect(result.last.trim).toBeNull()
  expect(result.running).toBeNull()
  expect(result.vacuum.last?.error).toBeUndefined()
  expect(result.vacuum.last?.durationMs).toBeGreaterThanOrEqual(300)
  expect((await first.status()).vacuum.last).toEqual(result.vacuum.last)
})

test("VACUUM persists a quiet-check abort", async () => {
  const { first, saved } = vacuumScheduler()
  session("idle")
  const operation = first.vacuum()
  await Bun.sleep(150)
  db.exec("UPDATE session_v2 SET time_busy=1")
  const result = await operation
  expect(result.running).toBeNull()
  expect(result.vacuum.blockedBy).toBe("an OpenCode session is busy")
  expect(result.vacuum.last?.error).toContain("an OpenCode session is busy")
  expect(saved.get("last.vacuum")).toEqual(result.vacuum.last)
})

test("cleanup and trim pause only after writing backups", async () => {
  session("cleanup-work")
  session("cleanup-recent", null, now)
  const timer = spyOn(globalThis, "setTimeout")
  try {
    await cleanup({ ...options(), pauseMs: 1, removeSession: async ({ sessionID }) => {
      db.query("DELETE FROM session_v2 WHERE id = ?").run(sessionID)
    } })
    expect(timer.mock.calls.filter(call => call[1] === 1)).toHaveLength(1)
    timer.mockClear()
    session("trim-work")
    message("trim-work", 1)
    boundary("trim-work", 2)
    session("trim-no-work")
    await trim({ ...options(), pauseMs: 1 })
    expect(timer.mock.calls.filter(call => call[1] === 1)).toHaveLength(1)
  } finally { timer.mockRestore() }
})
