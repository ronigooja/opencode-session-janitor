import { createEffect, Match, onMount, Show, Switch } from "solid-js"
import { TextAttributes, type ScrollBoxRenderable } from "@opentui/core"
import { useTerminalDimensions } from "@opentui/solid"
import type { Plugin } from "@opencode/plugin/tui"
import { createState } from "./state.ts"
import { DiskCard, HelpLine, Header, JobCard } from "./views.tsx"
import { Keys } from "./ui.tsx"
import { storageLine, truncateMiddle } from "./format.ts"
import { jobs, rowID, wideWidth, type Api } from "./types.ts"

export function JanitorDialog(props: { ctx: Plugin.Context, api: Api }) {
  const ctx = props.ctx
  const dimensions = useTerminalDimensions()
  const wide = () => dimensions().width >= wideWidth
  const s = createState(ctx, props.api, wide)
  const theme = s.theme
  const listHeight = () => Math.max(8, dimensions().height - 12)
  const pathWidth = () => Math.max(20, dimensions().width - 20)
  let scroll: ScrollBoxRenderable | undefined

  onMount(() => { void s.load() })
  createEffect(() => {
    const c = s.cursor()
    scroll?.scrollChildIntoView(rowID(c.job, c.row))
  })
  createEffect(() => {
    if (s.reveal() > 0) scroll?.scrollChildIntoView("janitor-disk")
  })

  return (
    <box paddingTop={1} paddingBottom={1} paddingLeft={3} paddingRight={3} flexDirection="column">
      <Header s={s} />
      <Switch>
        <Match when={s.phase() === "loading"}>
          <box height={listHeight()} justifyContent="center" alignItems="center">
            <text fg={theme.text.muted} wrapMode="none">Loading session janitor…</text>
          </box>
        </Match>
        <Match when={s.phase() === "error"}>
          <box height={listHeight()} flexDirection="column" paddingTop={1} gap={1}>
            <text fg={theme.text.feedback.error.base} attributes={TextAttributes.BOLD} wrapMode="word">Could not load session janitor</text>
            <text fg={theme.text.muted} wrapMode="word">{s.loadError()}</text>
          </box>
        </Match>
        <Match when={s.phase() === "ready"}>
          <scrollbox ref={(element: ScrollBoxRenderable) => { scroll = element }} height={listHeight()} contentOptions={{ minHeight: 0 }}>
            <box flexDirection="column" paddingTop={1}>
              <box flexDirection={wide() ? "row" : "column"} gap={wide() ? 2 : 1}>
                {jobs.map((job) => <JobCard s={s} job={job} wide={wide()} />)}
              </box>
              <DiskCard s={s} />
            </box>
          </scrollbox>
          <box minHeight={1} paddingTop={1}>
            <HelpLine s={s} />
          </box>
          <text fg={theme.text.muted} wrapMode="none" truncate>
            {storageLine(s.status()?.storage ?? null).text}
            <Show when={storageLine(s.status()?.storage ?? null).hint}>
              {(hint) => <span style={{ fg: theme.hue.accent[500] }}>{hint()}</span>}
            </Show>
          </text>
          <text fg={theme.text.muted} wrapMode="none" truncate>{`Database  ${truncateMiddle(ctx.ui.format.path(s.status()?.database ?? ""), pathWidth())}`}</text>
          <text fg={theme.text.muted} wrapMode="none" truncate>{`Backups   ${truncateMiddle(ctx.ui.format.path(s.status()?.dataDir ?? ""), pathWidth())}`}</text>
        </Match>
      </Switch>
      <Show when={s.saving()} fallback={<Keys theme={theme} items={s.hints()} />}>
        <text fg={theme.text.muted} wrapMode="none">Saving…</text>
      </Show>
    </box>
  )
}
