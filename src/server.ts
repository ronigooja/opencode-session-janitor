import { Plugin } from "@opencode/plugin"
import { Definition, type Settings } from "./contract.ts"
import { backupPath, databasePath, dataDirectory, pluginDirectory, statePath } from "./core/paths.ts"
import { jobs, scheduler } from "./core/scheduler.ts"

export default Plugin.define({
  id: Definition.id,
  async setup(ctx) {
    const options = ctx.options
    const janitor = scheduler({
      dataDir: dataDirectory(options), dbPath: databasePath(options), backupDir: backupPath(options),
      stateFile: statePath(options), lockDir: pluginDirectory(options), initialSettings: options.settings,
      storage: ctx.storage, removeSession: input => ctx.session.remove(input),
      pauseMs: typeof options.pauseMs === "number" && Number.isFinite(options.pauseMs) && options.pauseMs >= 0 ? options.pauseMs : undefined,
    })
    const registration = await ctx.rpc.register(Definition, {
      status: janitor.status,
      update: async (input: { settings: Settings }) => janitor.update(input.settings),
      run: async input => { await janitor.run(input.jobs, "manual"); return janitor.status() },
      vacuum: janitor.vacuum,
    })

    let timer: ReturnType<typeof setTimeout>
    const tick = () => {
      timer = setTimeout(tick, 600_000)
      void janitor.run(jobs, "schedule")
    }
    timer = setTimeout(tick, 60_000)
    return async () => {
      clearTimeout(timer)
      await registration.dispose()
    }
  },
})
