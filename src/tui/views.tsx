import { Show, For, untrack } from "solid-js"
import { TextAttributes, type InputRenderable } from "@opentui/core"
import type { Job, RunResult, VacuumRun } from "../contract.ts"
import { backupsLine, confirmMessage, countsLine, formatDuration, formatValue, formatWhen, helpText, shortError, triggerLine, vacuumBlockedLine, vacuumConfirmMessage, vacuumErrorText, vacuumProgress, vacuumSizesLine, vacuumThreshold } from "./format.ts"
import { descriptions, rowID, settingRows, titles } from "./types.ts"
import type { State } from "./state.ts"

export function Header(props: { s: State }) {
  const s = props.s
  const theme = s.theme
  return (
    <box flexDirection="row" justifyContent="space-between">
      <text fg={theme.text.base} attributes={TextAttributes.BOLD} wrapMode="none">Session janitor</text>
      <text fg={theme.hue.accent[500]} wrapMode="none" onMouseUp={(event) => {
        event.stopPropagation()
        s.pressBadge()
      }}>{s.badge()}</text>
    </box>
  )
}

export function JobCard(props: { s: State, job: Job, wide: boolean }) {
  const s = props.s
  const theme = s.theme
  const job = props.job
  return (
    <box flexDirection="column" flexGrow={props.wide ? 1 : 0} flexBasis={props.wide ? 0 : undefined}>
      <box flexDirection="row" gap={2}>
        <text fg={theme.text.base} attributes={TextAttributes.BOLD} wrapMode="none">{titles[job]}</text>
        <Show when={s.running() === job || s.pending() === job}>
          <text fg={theme.hue.accent[500]} wrapMode="none">● running…</text>
        </Show>
        <box flexGrow={1} flexDirection="row" justifyContent="flex-end">
          <text fg={theme.hue.accent[500]} wrapMode="none" onMouseUp={(event) => {
            event.stopPropagation()
            s.pressRun(job)
          }}>[ Run now ]</text>
        </box>
      </box>
      <text fg={theme.text.muted} wrapMode="word">{descriptions[job]}</text>
      <box height={1} />
      <For each={settingRows}>{(_, index) => <SettingRow s={s} job={job} row={index()} />}</For>
      <box height={1} />
      <LastRun s={s} job={job} />
    </box>
  )
}

function SettingRow(props: { s: State, job: Job, row: number }) {
  const s = props.s
  const theme = s.theme
  const def = settingRows[props.row]!
  const active = () => s.cursor().job === props.job && s.cursor().row === props.row
  const editing = () => active() && s.editing()
  const dirty = () => s.rowDirty(props.job, props.row)
  const off = () => s.rowValue(props.job, props.row) === null
  const ink = () => (active() ? theme.text.action.primary.focused : theme.text.base)
  const marker = () => `${active() ? "▸" : " "}${dirty() ? "●" : " "} `
  return (
    <box
      id={rowID(props.job, props.row)}
      flexDirection="row"
      paddingRight={1}
      backgroundColor={active() && !s.editing() ? theme.background.action.primary.focused : undefined}
      onMouseUp={(event) => {
        event.stopPropagation()
        s.pressRow(props.job, props.row)
      }}
    >
      <text fg={ink()} wrapMode="none" flexShrink={0}>
        <span style={{ fg: dirty() && !active() ? theme.hue.accent[500] : ink() }}>{marker()}</span>
        {def.label[props.job]}
      </text>
      <Show when={editing()} fallback={
        <text fg={active() ? ink() : off() ? theme.text.muted : theme.text.base} wrapMode="none" truncate flexGrow={1} textAlign="right">
          {formatValue(def.key, s.rowValue(props.job, props.row) ?? null)}
        </text>
      }>
        <box flexGrow={1} flexDirection="row" justifyContent="flex-end">
          <input
            ref={(element: InputRenderable) => (s.refs.input = element)}
            focused
            width={12}
            value={untrack(s.buffer)}
            onInput={(value: string) => s.setBuffer(value)}
            focusedBackgroundColor={theme.background.formfield.focused}
            focusedTextColor={theme.text.formfield.base}
            cursorColor={theme.text.formfield.base}
          />
          <text fg={theme.text.muted} wrapMode="none">{` ${def.unit}`}</text>
        </box>
      </Show>
    </box>
  )
}

function LastRun(props: { s: State, job: Job }) {
  const s = props.s
  const theme = s.theme
  return (
    <box flexDirection="column">
      <text fg={theme.text.muted} attributes={TextAttributes.BOLD} wrapMode="none">Last run</text>
      <Show when={s.status()?.last[props.job]} fallback={<text fg={theme.text.muted} wrapMode="word">Never run</text>}>
        {(result) => <RunLines s={s} job={props.job} result={result()} />}
      </Show>
    </box>
  )
}

function RunLines(props: { s: State, job: Job, result: RunResult }) {
  const s = props.s
  const theme = s.theme
  const ok = () => !props.result.error
  return (
    <box flexDirection="column">
      <text wrapMode="word">
        <span style={{ fg: ok() ? theme.text.feedback.success.base : theme.text.feedback.error.base }}>{ok() ? "✓ Succeeded" : "✕ Failed"}</span>
        <span style={{ fg: theme.text.muted }}>{`  ${formatWhen(props.result.at, s.now())}`}</span>
      </text>
      <text fg={theme.text.muted} wrapMode="word">{triggerLine(props.result)}</text>
      <text fg={theme.text.muted} wrapMode="word">{countsLine(props.job, props.result)}</text>
      <text fg={theme.text.muted} wrapMode="word">{backupsLine(props.result)}</text>
      <Show when={props.result.error}>
        {(error) => <text fg={theme.text.feedback.error.base} wrapMode="word">{shortError(error())}</text>}
      </Show>
    </box>
  )
}

export function HelpLine(props: { s: State }) {
  const s = props.s
  const theme = s.theme
  const message = () => {
    const confirm = s.confirming()
    if (confirm?.kind === "discard") return { text: confirmMessage("discard"), color: theme.hue.accent[500] }
    if (confirm?.kind === "run") return { text: confirmMessage("run", confirm.job), color: theme.hue.accent[500] }
    if (confirm?.kind === "vacuum") return { text: vacuumConfirmMessage(s.status()?.storage ?? null), color: theme.hue.accent[500] }
    if (s.editing()) {
      const error = s.editError()
      if (error) return { text: error, color: theme.text.feedback.error.base }
      return { text: "Enter to accept · Esc to cancel", color: theme.text.muted }
    }
    const value = s.rowValue(s.cursor().job, s.cursor().row) ?? null
    return { text: helpText(s.cursor().job, s.cursor().row, value), color: theme.text.muted }
  }
  return <text fg={message().color} wrapMode="word">{message().text}</text>
}

export function DiskCard(props: { s: State }) {
  const s = props.s
  const theme = s.theme
  return (
    <box id="janitor-disk" flexDirection="column" paddingTop={1}>
      <box flexDirection="row" gap={2}>
        <text fg={theme.text.base} attributes={TextAttributes.BOLD} wrapMode="none">Disk space</text>
        <Show when={s.vacuumBusy()}>
          <text fg={theme.hue.accent[500]} wrapMode="none">● vacuuming…</text>
        </Show>
        <box flexGrow={1} flexDirection="row" justifyContent="flex-end">
          <text fg={s.canVacuum() ? theme.hue.accent[500] : theme.text.muted} wrapMode="none" onMouseUp={(event) => {
            event.stopPropagation()
            s.pressVacuum()
          }}>[ VACUUM ]</text>
        </box>
      </box>
      <text fg={theme.text.muted} wrapMode="word">Rewrites the database file to give unused space back to the disk. OpenCode stays running.</text>
      <StatusLine s={s} />
      <box height={1} />
      <LastVacuum s={s} />
    </box>
  )
}

function StatusLine(props: { s: State }) {
  const s = props.s
  const theme = s.theme
  const line = () => {
    const status = s.status()
    if (s.pending() === "vacuum") return { text: vacuumProgress(s.vacuumElapsed()), color: theme.hue.accent[500], second: undefined }
    if (status?.running === "vacuum") return { text: "VACUUM is running…", color: theme.hue.accent[500], second: undefined }
    const jobRunning = (status?.running === "cleanup" || status?.running === "trim") || (s.pending() === "cleanup" || s.pending() === "trim")
    if (jobRunning) {
      return { text: "Not available now: a janitor job is running.", color: theme.text.muted, second: undefined }
    }
    const reason = status?.vacuum.blockedBy
    if (reason !== null && reason !== undefined) {
      return {
        text: vacuumBlockedLine(reason),
        color: theme.hue.accent[500],
        second: "Stop all OpenCode sessions, including replies being generated in this one, then press Ctrl+R to check again.",
      }
    }
    if (!status || status.storage === null) return { text: "Database size could not be read.", color: theme.text.muted, second: undefined }
    const small = status.storage.reclaimableBytes < vacuumThreshold
    return {
      text: small ? "Ready. Press V to compact the database. Little to reclaim right now." : "Ready. Press V to compact the database.",
      color: theme.text.muted,
      second: undefined,
    }
  }
  return (
    <box flexDirection="column">
      <text fg={line().color} wrapMode="word">{line().text}</text>
      <Show when={line().second}>
        {(second) => <text fg={theme.text.muted} wrapMode="word">{second()}</text>}
      </Show>
    </box>
  )
}

function LastVacuum(props: { s: State }) {
  const s = props.s
  const theme = s.theme
  return (
    <box flexDirection="column">
      <text fg={theme.text.muted} attributes={TextAttributes.BOLD} wrapMode="none">Last VACUUM</text>
      <Show when={s.status()?.vacuum.last} fallback={<text fg={theme.text.muted} wrapMode="word">Never run</text>}>
        {(run) => <VacuumLines s={s} run={run()} />}
      </Show>
    </box>
  )
}

function VacuumLines(props: { s: State, run: VacuumRun }) {
  const s = props.s
  const theme = s.theme
  const failed = () => Boolean(props.run.error)
  const sizes = () => vacuumSizesLine(props.run)
  return (
    <box flexDirection="column">
      <text wrapMode="word">
        <span style={{ fg: failed() ? theme.text.feedback.error.base : theme.text.feedback.success.base }}>{failed() ? "✕ Failed" : "✓ Succeeded"}</span>
        <span style={{ fg: theme.text.muted }}>{`  ${formatWhen(props.run.at, s.now())}`}</span>
      </text>
      <text fg={theme.text.muted} wrapMode="word">{`Took ${formatDuration(props.run.durationMs)}`}</text>
      <Show when={!failed() && sizes()}>
        {(line) => <text fg={theme.text.muted} wrapMode="word">{line()}</text>}
      </Show>
      <Show when={!failed() && props.run.checkpointPending}>
        <text fg={theme.hue.accent[500]} wrapMode="word">The WAL is still held by an open reader; the file shrinks after a later checkpoint.</text>
      </Show>
      <Show when={failed()}>
        <text fg={theme.text.feedback.error.base} wrapMode="word">{vacuumErrorText(props.run.error ?? "")}</text>
      </Show>
    </box>
  )
}
