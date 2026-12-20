import path from "node:path"
import { homedir } from "node:os"

export function dataDirectory(options: Record<string, unknown> = {}) {
  if (typeof options.dataDir === "string") return options.dataDir
  return path.join(process.env.XDG_DATA_HOME || path.join(homedir(), ".local/share"), "opencode")
}

export function databasePath(options: Record<string, unknown> = {}) {
  if (typeof options.database === "string") return options.database
  const configured = process.env.OPENCODE_DB
  if (configured && path.isAbsolute(configured)) return configured
  return path.join(dataDirectory(options), "opencode.db")
}

export function statePath(options: Record<string, unknown> = {}) {
  if (typeof options.stateFile === "string") return options.stateFile
  return path.join(process.env.XDG_STATE_HOME || path.join(homedir(), ".local/state"), "opencode/session.json")
}

export function backupPath(options: Record<string, unknown> = {}) {
  if (typeof options.backupDir === "string") return options.backupDir
  return path.join(pluginDirectory(options), "backups")
}

export function pluginDirectory(options: Record<string, unknown> = {}) {
  return path.join(dataDirectory(options), "plugin-data/opencode-session-janitor")
}
