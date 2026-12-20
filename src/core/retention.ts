import { readdir, stat, unlink } from "node:fs/promises"
import path from "node:path"
import type { Job, JobSettings, RunResult } from "../contract.ts"
import { day } from "./db.ts"

export async function pruneBackups(root: string, job: Job, now: number, policy: JobSettings, result: Pick<RunResult, "backupsPruned">) {
  for (const [kind, days] of [["regular", policy.backupRetentionDays], ["pinned", policy.pinned.backupRetentionDays]] as const) {
    if (days === null) continue
    const dir = path.join(root, job, kind)
    try {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith(".json.gz")) continue
        const file = path.join(dir, entry.name)
        if ((await stat(file)).mtimeMs >= now - days * day) continue
        await unlink(file)
        result.backupsPruned++
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    }
  }
}
