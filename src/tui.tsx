import { Plugin } from "@opencode/plugin/tui"
import { Definition } from "./contract.ts"
import { JanitorDialog } from "./tui/dialog.tsx"
import type { Api } from "./tui/types.ts"

export default Plugin.define({
  id: "ronigooja.session-janitor.tui",
  setup(ctx) {
    const rpc = ctx.client.rpc(Definition)
    const api: Api = {
      status: (input) => rpc.status(input),
      update: (input) => rpc.update(input),
      run: (input) => rpc.run(input),
      vacuum: (input) => rpc.vacuum(input),
    }

    function open() {
      ctx.ui.dialog.show(() => <JanitorDialog ctx={ctx} api={api} />)
      ctx.ui.dialog.set({ size: "xlarge", centered: true })
    }

    ctx.keymap.layer(() => ({ mode: "global", commands: [{ id: "ronigooja.session-janitor.open", title: "Session janitor", palette: true, slash: { name: "janitor" }, run: open }] }))
  },
})
