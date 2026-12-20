import { readFile } from "node:fs/promises"

export async function pinnedSessions(file: string): Promise<Set<string>> {
  try {
    const value = JSON.parse(await readFile(file, "utf8")) as { pinned?: unknown } | null
    if (value?.pinned === undefined) return new Set()
    if (!Array.isArray(value.pinned) || value.pinned.some(id => typeof id !== "string")) {
      throw new Error(`Invalid pinned session list in ${file}`)
    }
    return new Set(value.pinned)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Set()
    throw error
  }
}
