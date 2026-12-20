import { closeSync, fstatSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs"
import path from "node:path"

const maxAge = 6 * 60 * 60 * 1000
let held = false

function dead(pid: number) {
  try { process.kill(pid, 0); return false } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH"
  }
}

function unchanged(file: string, identity: { ino: number; dev: number }) {
  const current = statSync(file)
  return current.ino === identity.ino && current.dev === identity.dev
}

export function acquireLock(dir: string, now = Date.now()): (() => void) | undefined {
  if (held) return
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const file = path.join(dir, ".lock")
  for (let attempt = 0; attempt < 2; attempt++) {
    let fd: number
    try {
      fd = openSync(file, "wx", 0o600)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
      try {
        const identity = statSync(file)
        const contents = readFileSync(file, "utf8")
        let owner: { at?: number; pid?: number } = {}
        try { owner = JSON.parse(contents) ?? {} } catch { /* Use mtime for incomplete lock files. */ }
        if (now - (typeof owner.at === "number" ? owner.at : identity.mtimeMs) <= maxAge &&
            !(Number.isSafeInteger(owner.pid) && owner.pid! > 0 && dead(owner.pid!))) return
        if (unchanged(file, identity)) unlinkSync(file)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
      }
      continue
    }

    const identity = fstatSync(fd)
    try {
      writeFileSync(fd, JSON.stringify({ pid: process.pid, at: now }))
    } catch (error) {
      if (unchanged(file, identity)) unlinkSync(file)
      throw error
    } finally {
      closeSync(fd)
    }
    held = true
    return () => {
      try {
        if (unchanged(file, identity)) unlinkSync(file)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
      } finally {
        held = false
      }
    }
  }
}
