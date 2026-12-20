import { createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import type { Plugin } from "@opencode/plugin/tui"
import type { InputRenderable } from "@opentui/core"
import { getField, isFieldDirty, defaultFor, errorMessage, hintsFor, moveCursor, parseSetting, runToast, sameSettings, setField, switchJob, toggleOff, vacuumToast } from "./format.ts"
import { editMode, fieldKeys, jobs, taskTitles, titles, type Api, type Cursor, type FieldKey, type Phase, type Theme } from "./types.ts"
import type { Job, Settings, Status, Task } from "../contract.ts"

type Confirm = { kind: "discard" } | { kind: "run", job: Job } | { kind: "vacuum" }
type Toast = "info" | "success" | "warning" | "error"

export function createState(ctx: Plugin.Context, api: Api, wide: () => boolean) {
  const theme: Theme = ctx.theme.surface("dialog")
  const [phase, setPhase] = createSignal<Phase>("loading")
  const [loadError, setLoadError] = createSignal("")
  const [status, setStatus] = createSignal<Status>()
  const [draft, setDraft] = createSignal<Settings>()
  const [cursor, setCursor] = createSignal<Cursor>({ job: "cleanup", row: 0 })
  const [editing, setEditing] = createSignal(false)
  const [buffer, setBuffer] = createSignal("")
  const [confirming, setConfirming] = createSignal<Confirm>()
  const [saving, setSaving] = createSignal(false)
  const [pending, setPending] = createSignal<Task>()
  const [polling, setPolling] = createSignal(true)
  const [now, setNow] = createSignal(Date.now())
  const [vacuumStartedAt, setVacuumStartedAt] = createSignal<number>()
  const [vacuumTick, setVacuumTick] = createSignal(Date.now())
  const [reveal, setReveal] = createSignal(0)
  const refs: { input?: InputRenderable } = {}
  let disposed = false
  let failures = 0

  const dirty = createMemo(() => {
    const s = status()
    const d = draft()
    return s !== undefined && d !== undefined && !sameSettings(s.settings, d)
  })
  const running = createMemo<Task | undefined>(() => status()?.running ?? undefined)
  const busy = createMemo(() => running() !== undefined || pending() !== undefined)
  const vacuumBusy = createMemo(() => pending() === "vacuum" || running() === "vacuum")
  const blockedBy = createMemo(() => status()?.vacuum.blockedBy ?? null)
  const canVacuum = createMemo(() => phase() === "ready" && !busy() && status()?.storage != null && blockedBy() === null)
  const vacuumElapsed = createMemo(() => {
    const start = vacuumStartedAt()
    return start === undefined ? 0 : Math.max(0, vacuumTick() - start)
  })
  const field = (): FieldKey => fieldKeys[cursor().row]!
  const editError = createMemo(() => {
    if (!editing()) return undefined
    const parsed = parseSetting(buffer(), field())
    return "error" in parsed ? parsed.error : undefined
  })
  const badge = createMemo(() => {
    if (saving()) return "Saving…"
    const job = running() ?? pending()
    if (job) return `Running ${taskTitles[job]}…`
    if (dirty()) return "● Unsaved changes"
    return ""
  })
  const hints = createMemo(() => hintsFor({
    phase: phase(),
    confirming: confirming() !== undefined,
    editing: editing(),
    saving: saving(),
    vacuuming: vacuumBusy(),
    wide: wide(),
    dirty: dirty(),
    row: cursor().row,
  }))

  function toast(message: string, variant: Toast) {
    ctx.ui.toast.show({ message, variant })
  }

  function rowDirty(job: Job, row: number): boolean {
    const s = status()
    const d = draft()
    return s !== undefined && d !== undefined && isFieldDirty(s.settings, d, job, fieldKeys[row]!)
  }

  function rowValue(job: Job, row: number): number | null | undefined {
    const d = draft()
    return d === undefined ? undefined : getField(d, job, fieldKeys[row]!)
  }

  function receive(next: Status) {
    const wasDirty = dirty()
    setStatus(next)
    if (!wasDirty) setDraft(structuredClone(next.settings))
  }

  async function load() {
    setPhase("loading")
    try {
      const next = await api.status({})
      if (disposed) return
      setStatus(next)
      setDraft(structuredClone(next.settings))
      setPhase("ready")
    } catch (error) {
      if (disposed) return
      setLoadError(errorMessage(error))
      setPhase("error")
    }
  }

  async function refresh() {
    try {
      const next = await api.status({})
      if (!disposed) receive(next)
    } catch (error) {
      toast(errorMessage(error), "error")
    }
  }

  async function poll() {
    try {
      const next = await api.status({})
      failures = 0
      if (!disposed) receive(next)
    } catch {
      failures += 1
      if (failures === 3 && !disposed) {
        setPolling(false)
        toast("Lost contact with the janitor service.", "warning")
      }
    }
  }

  function refreshNow() {
    setPolling(true)
    failures = 0
    void refresh()
  }

  async function save() {
    if (saving()) return
    if (vacuumBusy()) {
      toast("Wait for VACUUM to finish before saving.", "warning")
      return
    }
    if (!dirty()) {
      toast("Nothing to save.", "info")
      return
    }
    const sent = structuredClone(draft()!)
    setSaving(true)
    try {
      const next = await api.update({ settings: sent })
      if (!disposed) {
        setStatus(next)
        const current = draft()
        if (current && sameSettings(current, sent)) setDraft(structuredClone(next.settings))
      }
      toast("Settings saved.", "success")
    } catch (error) {
      toast(errorMessage(error), "error")
    } finally {
      if (!disposed) setSaving(false)
    }
  }

  async function execRun(job: Job) {
    setPending(job)
    try {
      const next = await api.run({ jobs: [job] })
      if (!disposed) receive(next)
      const result = next.last[job]
      if (result?.error) toast(`${titles[job]} failed: ${result.error}`, "error")
      else if (result) toast(`${titles[job]}: ${runToast(job, result)}`, "success")
    } catch (error) {
      toast(errorMessage(error), "error")
      if (!disposed) await refresh()
    } finally {
      if (!disposed) setPending(undefined)
    }
  }

  async function execVacuum() {
    const startedAt = Date.now()
    setPending("vacuum")
    setVacuumTick(startedAt)
    setVacuumStartedAt(startedAt)
    try {
      const next = await api.vacuum({})
      if (!disposed) receive(next)
      const last = next.vacuum.last
      if (last && last.at >= startedAt - 1000) {
        const t = vacuumToast(last)
        toast(t.message, t.variant)
      } else {
        toast("VACUUM finished.", "info")
      }
    } catch (error) {
      toast(`VACUUM failed: ${errorMessage(error)}`, "error")
      if (!disposed) await refresh()
    } finally {
      if (!disposed) {
        setPending(undefined)
        setVacuumStartedAt(undefined)
      }
    }
  }

  function requestRun(job: Job) {
    if (dirty()) {
      toast("Save your changes first (Ctrl+S). Runs use saved settings.", "warning")
      return
    }
    if (busy()) {
      toast(vacuumBusy() ? "VACUUM is running." : "A janitor job is already running.", "info")
      return
    }
    setConfirming({ kind: "run", job })
  }

  async function requestVacuum() {
    if (phase() !== "ready" || editing() || saving() || confirming() !== undefined) return
    setReveal(reveal() + 1)
    const refused = () => {
      if (vacuumBusy()) {
        toast("VACUUM is running.", "info")
        return true
      }
      if (busy()) {
        toast("A janitor job is already running.", "info")
        return true
      }
      return false
    }
    if (refused()) return
    let next: Status
    try {
      next = await api.status({})
    } catch (error) {
      toast(errorMessage(error), "error")
      return
    }
    if (disposed) return
    receive(next)
    if (refused()) return
    if (status()?.storage == null) {
      toast("Database size could not be read.", "warning")
      return
    }
    const reason = blockedBy()
    if (reason !== null) {
      toast(`VACUUM unavailable: ${reason.trim().replace(/\.$/, "")}.`, "warning")
      return
    }
    setConfirming({ kind: "vacuum" })
  }

  function pressVacuum() {
    if (phase() !== "ready" || editing() || saving() || confirming() !== undefined) return
    void requestVacuum()
  }

  function confirmYes() {
    const choice = confirming()
    setConfirming(undefined)
    if (!choice) return
    if (choice.kind === "discard") ctx.ui.dialog.clear()
    else if (choice.kind === "vacuum") void execVacuum()
    else void execRun(choice.job)
  }

  function beginEdit() {
    const d = draft()
    if (phase() !== "ready" || !d) return
    const value = getField(d, cursor().job, field())
    setBuffer(value === null ? "off" : String(value))
    setEditing(true)
  }

  function acceptEdit(): boolean {
    const parsed = parseSetting(buffer(), field())
    const d = draft()
    if (!d || "error" in parsed) return false
    setDraft(setField(d, cursor().job, field(), parsed.value))
    setEditing(false)
    return true
  }

  function acceptAndSave() {
    if (acceptEdit()) void save()
  }

  function cancelEdit() {
    setEditing(false)
  }

  function move(delta: number) {
    setCursor(moveCursor(cursor(), delta))
  }

  function page(delta: number) {
    setCursor(moveCursor(cursor(), delta * 5))
  }

  function first() {
    setCursor({ job: jobs[0]!, row: 0 })
  }

  function last() {
    setCursor({ job: jobs[jobs.length - 1]!, row: fieldKeys.length - 1 })
  }

  function otherJob() {
    setCursor(switchJob(cursor()))
  }

  function toggleCursorOff(): false | undefined {
    const d = draft()
    if (!d || !field().startsWith("pinned.")) return false
    setDraft(toggleOff(d, cursor().job, field()))
  }

  function resetCursorRow() {
    const d = draft()
    if (!d) return
    const { job } = cursor()
    const value = defaultFor(job, field())
    if (getField(d, job, field()) === value) return
    setDraft(setField(d, job, field(), value))
  }

  function escape() {
    if (dirty()) setConfirming({ kind: "discard" })
    else ctx.ui.dialog.clear()
  }

  function pressRow(job: Job, row: number) {
    if (phase() !== "ready" || editing() || saving() || confirming()) return
    const c = cursor()
    if (c.job === job && c.row === row) beginEdit()
    else setCursor({ job, row })
  }

  function pressRun(job: Job) {
    if (phase() !== "ready" || editing() || saving() || confirming()) return
    setCursor({ job, row: cursor().row })
    requestRun(job)
  }

  function pressBadge() {
    if (phase() !== "ready" || editing() || saving() || confirming() || !dirty()) return
    void save()
  }

  // Keymap: browse (A), edit (B), confirm (C), phase (D).
  ctx.keymap.layer(() => ({
    mode: "modal",
    priority: 100,
    enabled: () => phase() === "ready" && !editing() && !saving() && confirming() === undefined,
    commands: [
      { bind: "up", run: () => move(-1) },
      { bind: "down", run: () => move(1) },
      { bind: "pageup", run: () => page(-1) },
      { bind: "pagedown", run: () => page(1) },
      { bind: "home", run: first },
      { bind: "end", run: last },
      { bind: "tab", run: otherJob },
      { bind: "shift+tab", run: otherJob },
      { bind: "left", run: () => { if (!wide()) return false; otherJob() } },
      { bind: "right", run: () => { if (!wide()) return false; otherJob() } },
      { bind: "return", run: beginEdit },
      { bind: "o", run: toggleCursorOff },
      { bind: "d", run: resetCursorRow },
      { bind: "ctrl+s", run: () => void save() },
      { bind: "r", run: () => requestRun(cursor().job) },
      { bind: "v", run: () => void requestVacuum() },
      { bind: "ctrl+r", run: refreshNow },
      { bind: "escape", run: escape },
    ],
  }))

  ctx.keymap.layer(() => ({
    mode: editMode,
    priority: 100,
    enabled: editing,
    commands: [
      { bind: "return", run: () => { acceptEdit() } },
      { bind: "escape", run: cancelEdit },
      { bind: "ctrl+s", run: acceptAndSave },
      { bind: "tab", run: () => false },
    ],
  }))

  ctx.keymap.layer(() => ({
    mode: "modal",
    priority: 100,
    enabled: () => confirming() !== undefined,
    commands: [
      { bind: "return", run: confirmYes },
      { bind: "escape", run: () => { setConfirming(undefined) } },
    ],
  }))

  ctx.keymap.layer(() => ({
    mode: "modal",
    priority: 100,
    enabled: () => phase() !== "ready",
    commands: [
      { bind: "escape", run: () => { ctx.ui.dialog.clear() } },
      { bind: "return", run: () => { if (phase() === "error") void load() } },
    ],
  }))

  createEffect(() => {
    if (!editing()) return
    onCleanup(ctx.keymap.mode.push(editMode))
  })

  const busyPolling = createMemo(() => busy() && polling())
  createEffect(() => {
    if (!busyPolling()) return
    const timer = setInterval(() => void poll(), 2000)
    onCleanup(() => clearInterval(timer))
  })

  const blockedPolling = createMemo(() => polling() && phase() === "ready" && blockedBy() !== null && !busy())
  createEffect(() => {
    if (!blockedPolling()) return
    const timer = setInterval(() => void poll(), 5000)
    onCleanup(() => clearInterval(timer))
  })

  createEffect(() => {
    if (vacuumStartedAt() === undefined) return
    const timer = setInterval(() => setVacuumTick(Date.now()), 500)
    onCleanup(() => clearInterval(timer))
  })

  const clock = setInterval(() => setNow(Date.now()), 30_000)
  onCleanup(() => {
    disposed = true
    clearInterval(clock)
  })

  return {
    theme, refs, phase, loadError, status, draft, cursor, editing, buffer, confirming, saving, pending,
    dirty, running, busy, now, hints, editError, badge, field,
    vacuumBusy, canVacuum, vacuumElapsed, reveal, blockedBy,
    rowDirty, rowValue, load, pressRow, pressRun, pressBadge, pressVacuum, requestVacuum, save, refreshNow, escape,
    beginEdit, cancelEdit, acceptAndSave, setBuffer, setConfirming, confirmYes,
  }
}

export type State = ReturnType<typeof createState>
