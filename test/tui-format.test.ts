import { describe, expect, test } from "bun:test"
import { defaults, type RunResult, type Settings, type VacuumRun } from "../src/contract.ts"
import {
  backupsLine, confirmMessage, countsLine, defaultFor, errorMessage, formatBytes, formatCount, formatDateTime, formatDuration,
  formatValue, formatWhen, getField, helpText, hintsFor, isFieldDirty, moveCursor, parseSetting, plural, relativeTime,
  runToast, sameSettings, setField, shortError, storageLine, switchJob, toggleOff, triggerLine, truncateMiddle,
  vacuumBlockedLine, vacuumConfirmMessage, vacuumErrorText, vacuumProgress, vacuumReclaimed, vacuumSizesLine, vacuumStage, vacuumToast,
} from "../src/tui/format.ts"

const base = (): Settings => structuredClone(defaults)
const result = (overrides: Partial<RunResult> = {}): RunResult => ({
  at: 0, durationMs: 1200, trigger: "manual", sessions: 3, messages: 128, skipped: 1,
  backups: ["a", "b", "c"], backupsPruned: 2, ...overrides,
})

describe("parseSetting", () => {
  test("accepts trimmed whole numbers and leading zeros", () => {
    expect(parseSetting(" 17 ", "days")).toEqual({ value: 17 })
    expect(parseSetting("007", "days")).toEqual({ value: 7 })
  })
  test("pinned fields accept off and empty as null", () => {
    expect(parseSetting("OFF", "pinned.days")).toEqual({ value: null })
    expect(parseSetting("", "pinned.days")).toEqual({ value: null })
    expect(parseSetting("off", "pinned.backupRetentionDays")).toEqual({ value: null })
  })
  test("non-pinned days reject off, empty and malformed input with the exact error", () => {
    const error = { error: "Enter whole days from 1 to 36500." }
    for (const value of ["", "off", "0", "1.5", "-1", "36501", "1e2", "+5", "1 2"]) {
      expect(parseSetting(value, "days")).toEqual(error)
      expect(parseSetting(value, "backupRetentionDays")).toEqual(error)
    }
  })
  test("pinned days error mentions off", () => {
    expect(parseSetting("0", "pinned.days")).toEqual({ error: "Enter whole days from 1 to 36500, or off." })
    expect(parseSetting("x", "pinned.backupRetentionDays")).toEqual({ error: "Enter whole days from 1 to 36500, or off." })
  })
  test("hours accept up to 2 decimals within 1..8760", () => {
    expect(parseSetting("1.25", "intervalHours")).toEqual({ value: 1.25 })
    expect(parseSetting("8760", "intervalHours")).toEqual({ value: 8760 })
    expect(parseSetting("1.255", "intervalHours")).toEqual({ error: "Enter hours from 1 to 8760 (up to 2 decimals)." })
    expect(parseSetting("0.5", "intervalHours")).toEqual({ error: "Enter hours from 1 to 8760 (up to 2 decimals)." })
    expect(parseSetting("8761", "intervalHours")).toEqual({ error: "Enter hours from 1 to 8760 (up to 2 decimals)." })
  })
})

describe("settings helpers", () => {
  test("getField reads each field", () => {
    const s = base()
    expect(getField(s, "cleanup", "intervalHours")).toBe(24)
    expect(getField(s, "trim", "days")).toBe(7)
    expect(getField(s, "cleanup", "pinned.days")).toBe(30)
    expect(getField(s, "trim", "pinned.backupRetentionDays")).toBe(30)
  })
  test("setField is immutable", () => {
    const s = base()
    const snapshot = structuredClone(s)
    const next = setField(s, "cleanup", "days", 9)
    expect(s).toEqual(snapshot)
    expect(next.cleanup.days).toBe(9)
    expect(next).not.toBe(s)
  })
  test("setField with null on a non-nullable field is ignored", () => {
    const s = base()
    expect(setField(s, "cleanup", "days", null)).toEqual(s)
    expect(setField(s, "cleanup", "backupRetentionDays", null)).toEqual(s)
  })
  test("setField with null on a pinned field sets it off", () => {
    expect(setField(base(), "trim", "pinned.days", null).trim.pinned.days).toBeNull()
  })
  test("toggleOff both directions per job", () => {
    const s = base()
    expect(toggleOff(s, "cleanup", "pinned.days").cleanup.pinned.days).toBeNull()
    expect(toggleOff(toggleOff(s, "cleanup", "pinned.days"), "cleanup", "pinned.days").cleanup.pinned.days).toBe(30)
    expect(toggleOff(s, "trim", "pinned.backupRetentionDays").trim.pinned.backupRetentionDays).toBeNull()
    expect(toggleOff(toggleOff(s, "trim", "pinned.backupRetentionDays"), "trim", "pinned.backupRetentionDays").trim.pinned.backupRetentionDays).toBe(30)
  })
  test("toggleOff leaves non-pinned fields unchanged", () => {
    expect(toggleOff(base(), "cleanup", "days")).toEqual(base())
  })
  test("defaultFor reads contract defaults and never returns null for pinned", () => {
    expect(defaultFor("cleanup", "intervalHours")).toBe(24)
    expect(defaultFor("trim", "days")).toBe(7)
    expect(defaultFor("cleanup", "pinned.days")).toBe(30)
    expect(defaultFor("trim", "pinned.days")).toBe(7)
    expect(defaultFor("trim", "pinned.backupRetentionDays")).toBe(30)
  })
  test("sameSettings equal and unequal for each field", () => {
    expect(sameSettings(base(), base())).toBe(true)
    const jobs = ["cleanup", "trim"] as const
    const fields = ["intervalHours", "days", "backupRetentionDays", "pinned.days", "pinned.backupRetentionDays"] as const
    for (const job of jobs) for (const field of fields) {
      const changed = setField(base(), job, field, getField(base(), job, field) === null ? 5 : (getField(base(), job, field) ?? 0) + 1)
      expect(sameSettings(base(), changed)).toBe(false)
      expect(isFieldDirty(base(), changed, job, field)).toBe(true)
      expect(isFieldDirty(base(), changed, job, fields.find((f) => f !== field)!)).toBe(false)
    }
  })
})

describe("cursor", () => {
  test("moveCursor clamps at both ends", () => {
    expect(moveCursor({ job: "cleanup", row: 0 }, -1)).toEqual({ job: "cleanup", row: 0 })
    expect(moveCursor({ job: "trim", row: 4 }, 1)).toEqual({ job: "trim", row: 4 })
    expect(moveCursor({ job: "trim", row: 4 }, 99)).toEqual({ job: "trim", row: 4 })
    expect(moveCursor({ job: "cleanup", row: 0 }, -99)).toEqual({ job: "cleanup", row: 0 })
  })
  test("moveCursor crosses job boundary", () => {
    expect(moveCursor({ job: "cleanup", row: 4 }, 1)).toEqual({ job: "trim", row: 0 })
    expect(moveCursor({ job: "trim", row: 0 }, -1)).toEqual({ job: "cleanup", row: 4 })
    expect(moveCursor({ job: "cleanup", row: 0 }, 5)).toEqual({ job: "trim", row: 0 })
    expect(moveCursor({ job: "cleanup", row: 0 }, 4)).toEqual({ job: "cleanup", row: 4 })
  })
  test("switchJob keeps the row", () => {
    expect(switchJob({ job: "cleanup", row: 3 })).toEqual({ job: "trim", row: 3 })
    expect(switchJob({ job: "trim", row: 0 })).toEqual({ job: "cleanup", row: 0 })
  })
})

describe("formatting", () => {
  test("formatCount", () => {
    expect(formatCount(0)).toBe("0")
    expect(formatCount(999)).toBe("999")
    expect(formatCount(1000)).toBe("1,000")
    expect(formatCount(1234567)).toBe("1,234,567")
    expect(formatCount(2.6)).toBe("3")
    expect(formatCount(-4)).toBe("0")
    expect(formatCount(Number.NaN)).toBe("0")
  })
  test("plural 0/1/2", () => {
    expect(plural(0, "session")).toBe("0 sessions")
    expect(plural(1, "session")).toBe("1 session")
    expect(plural(2, "session")).toBe("2 sessions")
    expect(plural(1234, "message")).toBe("1,234 messages")
  })
  test("formatValue", () => {
    expect(formatValue("intervalHours", 24)).toBe("24 hours")
    expect(formatValue("intervalHours", 1)).toBe("1 hour")
    expect(formatValue("intervalHours", 1.5)).toBe("1.5 hours")
    expect(formatValue("days", 30)).toBe("30 days")
    expect(formatValue("backupRetentionDays", 1)).toBe("1 day")
    expect(formatValue("pinned.days", null)).toBe("off")
  })
  test("formatDateTime uses local time and handles invalid input", () => {
    expect(formatDateTime(new Date(2026, 11, 20, 4, 5).getTime())).toBe("2026-12-20 04:05")
    expect(formatDateTime(Number.NaN)).toBe("unknown time")
    expect(formatDateTime(Number.POSITIVE_INFINITY)).toBe("unknown time")
  })
  test("relativeTime boundaries", () => {
    const min = 60_000
    const hour = 60 * min
    const day = 24 * hour
    expect(relativeTime(0, 44_000)).toBe("just now")
    expect(relativeTime(0, 45_000)).toBe("1 min ago")
    expect(relativeTime(0, 59 * min)).toBe("59 min ago")
    expect(relativeTime(0, 60 * min)).toBe("1 h ago")
    expect(relativeTime(0, 23 * hour)).toBe("23 h ago")
    expect(relativeTime(0, day)).toBe("1 d ago")
    expect(relativeTime(0, 29 * day)).toBe("29 d ago")
    expect(relativeTime(0, 30 * day)).toBe("1 mo ago")
    expect(relativeTime(0, 365 * day)).toBe("1 y ago")
    expect(relativeTime(10_000, 0)).toBe("just now")
    expect(relativeTime(3 * hour, 0)).toBe("just now")
  })
  test("formatWhen combines date and relative time", () => {
    const at = new Date(2026, 11, 20, 14, 5).getTime()
    expect(formatWhen(at, at + 3 * 60 * 60_000)).toBe("2026-12-20 14:05 · 3 h ago")
  })
  test("formatDuration", () => {
    expect(formatDuration(0)).toBe("0 ms")
    expect(formatDuration(999)).toBe("999 ms")
    expect(formatDuration(1000)).toBe("1 s")
    expect(formatDuration(1234)).toBe("1.2 s")
    expect(formatDuration(125_000)).toBe("2 min 5 s")
    expect(formatDuration(120_000)).toBe("2 min")
    expect(formatDuration(3_660_000)).toBe("1 h 1 min")
    expect(formatDuration(Number.NaN)).toBe("0 ms")
    expect(formatDuration(-5)).toBe("0 ms")
  })
  test("countsLine for both jobs, singular, plural", () => {
    expect(countsLine("cleanup", result())).toBe("Deleted 3 sessions · 128 messages")
    expect(countsLine("trim", result())).toBe("Trimmed 3 sessions · 128 messages")
    expect(countsLine("cleanup", result({ sessions: 1, messages: 1 }))).toBe("Deleted 1 session · 1 message")
    expect(countsLine("trim", result({ sessions: 0, messages: 0 }))).toBe("Trimmed 0 sessions · 0 messages")
  })
  test("backupsLine", () => {
    expect(backupsLine(result())).toBe("Skipped 1 · Backups written 3 · Backups pruned 2")
    expect(backupsLine(result({ backups: [], backupsPruned: 0, skipped: 0 }))).toBe("Skipped 0 · Backups written 0 · Backups pruned 0")
  })
  test("runToast for both jobs, singular, plural and nothing-to-do", () => {
    expect(runToast("cleanup", result())).toBe("Deleted 3 sessions, 128 messages.")
    expect(runToast("trim", result())).toBe("Trimmed 3 sessions, 128 messages.")
    expect(runToast("trim", result({ sessions: 1, messages: 1 }))).toBe("Trimmed 1 session, 1 message.")
    expect(runToast("cleanup", result({ sessions: 0, messages: 0 }))).toBe("Nothing to do.")
  })
  test("triggerLine", () => {
    expect(triggerLine(result())).toBe("Manual run · took 1.2 s")
    expect(triggerLine(result({ trigger: "schedule", durationMs: 1000 }))).toBe("Scheduled run · took 1 s")
  })
  test("errorMessage handles Error, string, multi-line and empty", () => {
    expect(errorMessage(new Error("boom"))).toBe("boom")
    expect(errorMessage("plain")).toBe("plain")
    expect(errorMessage(new Error("a\n  b\t\tc"))).toBe("a b c")
    expect(errorMessage(new Error("   "))).toBe("Unknown error")
    expect(errorMessage("")).toBe("Unknown error")
  })
  test("shortError truncates at max", () => {
    expect(shortError("a  b\n c")).toBe("a b c")
    const long = "x".repeat(400)
    const cut = shortError(long)
    expect(cut.length).toBe(300)
    expect(cut.endsWith("…")).toBe(true)
    expect(shortError("abcdef", 6)).toBe("abcdef")
    expect(shortError("abcdefg", 6)).toBe("abcde…")
  })
  test("truncateMiddle lengths", () => {
    expect(truncateMiddle("short", 10)).toBe("short")
    const cut = truncateMiddle("/Users/zhuwei/Library/Application Support/opencode/janitor.db", 20)
    expect(cut.length).toBe(20)
    expect(cut.includes("…")).toBe(true)
    expect(truncateMiddle("abcdefghij", 5).length).toBe(5)
    expect(truncateMiddle("abcdefghij", 4)).toBe("abc…")
    expect(truncateMiddle("abcdefghij", 1)).toBe("…")
  })
})

describe("storage", () => {
  const MiB = 1024 * 1024
  const GiB = 1024 * MiB
  test("formatBytes", () => {
    expect(formatBytes(0)).toBe("0 B")
    expect(formatBytes(512)).toBe("512 B")
    expect(formatBytes(1024)).toBe("1.0 KiB")
    expect(formatBytes(1.5 * MiB)).toBe("1.5 MiB")
    expect(formatBytes(1.26 * GiB)).toBe("1.26 GiB")
    expect(formatBytes(-1)).toBe("0 B")
    expect(formatBytes(Number.NaN)).toBe("0 B")
  })
  test("storageLine null is unavailable", () => {
    expect(storageLine(null)).toEqual({ text: "Disk      unavailable" })
  })
  test("storageLine formats and omits hint below 64 MiB", () => {
    const storage = { fileBytes: 1.5 * GiB, walBytes: 512, reclaimableBytes: 10 * MiB, checkedAt: 0 }
    expect(storageLine(storage)).toEqual({ text: "Disk      1.50 GiB database · 512 B WAL · 10.0 MiB reclaimable" })
  })
  test("storageLine adds VACUUM hint at and above 64 MiB reclaimable", () => {
    const at = { fileBytes: 1024, walBytes: 0, reclaimableBytes: 64 * MiB, checkedAt: 0 }
    expect(storageLine(at)).toEqual({
      text: "Disk      1.0 KiB database · 0 B WAL · 64.0 MiB reclaimable",
      hint: " · press V to run VACUUM",
    })
    expect(storageLine({ ...at, reclaimableBytes: 64 * MiB - 1 }).hint).toBeUndefined()
  })
})

describe("vacuum helpers", () => {
  const G = 1073741824
  const M = 1048576
  const run: VacuumRun = { at: 0, durationMs: 15200, beforeBytes: 1.5 * G, afterBytes: G, checkpointPending: false }
  test("vacuumReclaimed", () => {
    expect(vacuumReclaimed(run)).toBe(536870912)
    expect(vacuumReclaimed({ ...run, afterBytes: 2 * G })).toBe(0)
    expect(vacuumReclaimed({ ...run, error: "x" })).toBe(0)
  })
  test("vacuumSizesLine", () => {
    expect(vacuumSizesLine(run)).toBe("1.50 GiB → 1.00 GiB · reclaimed 512.0 MiB")
    expect(vacuumSizesLine({ ...run, afterBytes: 1.5 * G })).toBe("1.50 GiB → 1.50 GiB · nothing reclaimed")
    expect(vacuumSizesLine({ ...run, error: "x" })).toBeNull()
  })
  test("vacuumErrorText", () => {
    expect(vacuumErrorText("checking: database writes detected during the 10 s quiet check")).toBe(
      "VACUUM stopped before compacting: database writes detected during the 10 s quiet check. Nothing was changed.",
    )
    expect(vacuumErrorText("checking: an OpenCode session is busy")).toBe(
      "VACUUM stopped before compacting: an OpenCode session is busy. Nothing was changed.",
    )
    expect(vacuumErrorText("checking: insufficient free space: need at least 2684354560 bytes")).toBe(
      "VACUUM stopped before compacting: insufficient free space: need at least 2.50 GiB. Nothing was changed.",
    )
    expect(vacuumErrorText("vacuuming: database or disk is full")).toBe("VACUUM failed while compacting: database or disk is full.")
    expect(vacuumErrorText("vacuuming: done.")).toBe("VACUUM failed while compacting: done.")
    expect(vacuumErrorText("boom\n  twice")).toBe("VACUUM failed: boom twice.")
  })
  test("vacuumToast", () => {
    expect(vacuumToast(run)).toEqual({ message: "VACUUM reclaimed 512.0 MiB (1.50 GiB → 1.00 GiB).", variant: "success" })
    expect(vacuumToast({ ...run, checkpointPending: true }).message).toMatch(/ The WAL will shrink after a later checkpoint\.$/)
    expect(vacuumToast({ ...run, afterBytes: 1.5 * G })).toEqual({ message: "VACUUM finished; nothing to reclaim.", variant: "success" })
    expect(vacuumToast({ ...run, error: "checking: x" })).toEqual({
      message: "VACUUM stopped before compacting: x. Nothing was changed.",
      variant: "error",
    })
  })
  test("vacuumStage", () => {
    expect(vacuumStage(0)).toBe("checking")
    expect(vacuumStage(9999)).toBe("checking")
    expect(vacuumStage(10000)).toBe("compacting")
    expect(vacuumStage(15000)).toBe("compacting")
    expect(vacuumStage(-5)).toBe("checking")
    expect(vacuumStage(Number.NaN)).toBe("checking")
  })
  test("vacuumProgress", () => {
    expect(vacuumProgress(0)).toBe("◐ Checking for 10 s of inactivity… 0 s")
    expect(vacuumProgress(4600)).toBe("◓ Checking for 10 s of inactivity… 4 s")
    expect(vacuumProgress(500)).toBe("◓ Checking for 10 s of inactivity… 0 s")
    expect(vacuumProgress(13000)).toBe("◑ Compacting… 3 s")
    expect(vacuumProgress(Number.NaN)).toBe("◐ Checking for 10 s of inactivity… 0 s")
  })
  test("vacuumBlockedLine", () => {
    expect(vacuumBlockedLine("an OpenCode session is busy")).toBe("Not available now: an OpenCode session is busy.")
    expect(vacuumBlockedLine("an OpenCode session is busy.")).toBe("Not available now: an OpenCode session is busy.")
    expect(vacuumBlockedLine("  ")).toBe("Not available now.")
  })
  test("vacuumConfirmMessage", () => {
    const base = "Run VACUUM now? OpenCode stays running. First it needs 10 s with no OpenCode activity, and it stops automatically if anything writes to the database. A write arriving in the final moment may be delayed or fail."
    const withStorage = vacuumConfirmMessage({ fileBytes: 1.5 * G, walBytes: 0, reclaimableBytes: 0, checkedAt: 0 })
    expect(withStorage).toBe(`${base} Takes 15 s or more and needs 3.00 GiB of free disk space. Enter to start, Esc to cancel.`)
    expect(vacuumConfirmMessage(null)).toBe(`${base} Takes 15 s or more. Enter to start, Esc to cancel.`)
    for (const text of ["OpenCode stays running", "10 s with no OpenCode activity", "stops automatically", "delayed or fail"]) {
      expect(withStorage).toContain(text)
    }
  })
  test("storageLine VACUUM hint threshold and null", () => {
    expect(storageLine({ fileBytes: 1, walBytes: 0, reclaimableBytes: 64 * M, checkedAt: 0 }).hint).toBe(" · press V to run VACUUM")
    expect(storageLine({ fileBytes: 1, walBytes: 0, reclaimableBytes: 64 * M - 1, checkedAt: 0 }).hint).toBeUndefined()
    expect(storageLine(null)).toEqual({ text: "Disk      unavailable" })
  })
})

describe("help and hints", () => {
  test("helpText per row for cleanup and trim", () => {
    expect(helpText("cleanup", 0, 24)).toBe("How often this job runs. 1–8760 hours. Shared by regular and pinned sessions.")
    expect(helpText("cleanup", 1, 30)).toBe("Sessions not updated for this many days are backed up, then deleted.")
    expect(helpText("trim", 1, 7)).toBe("Messages older than this many days that a completed compaction replaced are backed up, then deleted.")
    expect(helpText("cleanup", 2, 30)).toBe("Backup files older than this many days are removed. 1–36500.")
    expect(helpText("cleanup", 3, 30)).toBe("Same as above, for pinned sessions only. Enter a number, or \"off\" (key O) to exempt pinned sessions.")
    expect(helpText("trim", 4, 30)).toBe("Backup retention for pinned sessions. Enter a number, or \"off\" (key O) to keep them forever.")
  })
  test("helpText shows the off sentence for null pinned values", () => {
    expect(helpText("cleanup", 3, null)).toBe("Pinned sessions are never deleted.")
    expect(helpText("trim", 3, null)).toBe("Pinned sessions are never trimmed.")
    expect(helpText("trim", 4, null)).toBe("Pinned backups are kept forever.")
  })
  test("confirmMessage strings", () => {
    expect(confirmMessage("discard")).toBe("Discard unsaved changes? Enter discards and closes, Esc keeps editing.")
    expect(confirmMessage("run", "cleanup")).toBe("Run Session cleanup now? Idle sessions are backed up, then deleted. Enter to run, Esc to cancel.")
    expect(confirmMessage("run", "trim")).toBe("Run History trim now? Old compacted messages are backed up, then deleted. Enter to run, Esc to cancel.")
  })
  const browse = { phase: "ready" as const, confirming: false, editing: false, saving: false, vacuuming: false, dirty: false }
  test("hintsFor browse wide, clean, row 0 includes V after R", () => {
    expect(hintsFor({ ...browse, wide: true, row: 0 })).toEqual([
      ["↑↓", "move"], ["←→", "job"], ["Enter", "edit"], ["D", "default"], ["R", "run"], ["V", "vacuum"], ["Ctrl+R", "refresh"], ["Esc", "close"],
    ])
  })
  test("hintsFor browse wide, dirty, row 3 includes off and save", () => {
    expect(hintsFor({ ...browse, wide: true, dirty: true, row: 3 })).toEqual([
      ["↑↓", "move"], ["←→", "job"], ["Enter", "edit"], ["O", "off"], ["D", "default"], ["R", "run"], ["V", "vacuum"], ["Ctrl+S", "save"], ["Ctrl+R", "refresh"], ["Esc", "close"],
    ])
  })
  test("hintsFor browse narrow includes V after R", () => {
    expect(hintsFor({ ...browse, wide: false, dirty: false, row: 0 })).toEqual([
      ["↑↓", "move"], ["Enter", "edit"], ["R", "run"], ["V", "vacuum"], ["Esc", "close"],
    ])
    expect(hintsFor({ ...browse, wide: false, dirty: true, row: 4 })).toEqual([
      ["↑↓", "move"], ["Enter", "edit"], ["O", "off"], ["R", "run"], ["V", "vacuum"], ["Ctrl+S", "save"], ["Esc", "close"],
    ])
  })
  test("hintsFor vacuuming omits R, V, Ctrl+S, Ctrl+R", () => {
    expect(hintsFor({ ...browse, wide: true, dirty: true, row: 3, vacuuming: true })).toEqual([
      ["↑↓", "move"], ["←→", "job"], ["Enter", "edit"], ["O", "off"], ["D", "default"], ["Esc", "close"],
    ])
    expect(hintsFor({ ...browse, wide: false, dirty: true, row: 0, vacuuming: true })).toEqual([
      ["↑↓", "move"], ["Enter", "edit"], ["Esc", "close"],
    ])
  })
  test("hintsFor other states", () => {
    const base2 = { phase: "ready" as const, wide: true, dirty: false, row: 0, confirming: false, editing: false, saving: false, vacuuming: false }
    expect(hintsFor({ ...base2, phase: "loading" })).toEqual([["Esc", "close"]])
    expect(hintsFor({ ...base2, phase: "error" })).toEqual([["Enter", "retry"], ["Esc", "close"]])
    expect(hintsFor({ ...base2, confirming: true })).toEqual([["Enter", "confirm"], ["Esc", "cancel"]])
    expect(hintsFor({ ...base2, editing: true })).toEqual([["Enter", "accept"], ["Ctrl+S", "accept & save"], ["Esc", "cancel"]])
    expect(hintsFor({ ...base2, saving: true })).toEqual([])
  })
})
