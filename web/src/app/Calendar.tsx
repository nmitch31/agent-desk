import { useState } from "react"
import { CalendarDays, ChevronDown } from "lucide-react"
import { calendarAction } from "@/shared/actions"
import type { FollowUp, State } from "@/shared/desk"

type Props = { state: State; select: (id: string) => void; pickItem: (id: string) => void }

export function Calendar(props: Props) {
  const { state } = props
  const [open, setOpen] = useState(false)
  const entries = (state.calendar || []).filter(e => !e.closed)
  const today = state.today || ""
  const groups = [
    { name: "Due", items: entries.filter(e => e.due && e.due <= today) },
    { name: "Upcoming", items: entries.filter(e => e.due > today) },
    { name: "Waiting for a date", items: entries.filter(e => !e.due) },
  ]
  const due = groups[0].items.length
  return <section className="border-b">
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
      className="flex w-full items-center gap-2 px-4 py-3 text-sm font-medium hover:bg-muted">
      <CalendarDays className="size-4" /> Calendar
      <span className={due ? "ml-auto rounded-full bg-amber-500/15 px-2 text-xs text-amber-700 dark:text-amber-300" : "ml-auto text-xs text-muted-foreground"}>
        {due ? due + " due" : entries.length + " open"}
      </span>
      <ChevronDown className={open ? "size-4 rotate-180" : "size-4"} />
    </button>
    {open && <div className="space-y-3 px-3 pb-3 text-xs">
      {!entries.length && <p className="text-muted-foreground">Dated follow-ups from conversations and workbench items will appear here.</p>}
      {groups.map(g => g.items.length > 0 && <div key={g.name} className="space-y-2">
        <h3 className="font-semibold text-muted-foreground">{g.name}</h3>
        {g.items.sort((a,b) => a.due.localeCompare(b.due)).map(entry =>
          <Entry key={entry.id} {...props} entry={entry} />)}
      </div>)}
    </div>}
  </section>
}

function Entry({ state, select, pickItem, entry: e }: Props & { entry: FollowUp }) {
  const wb = state.meta[e.thread]?.workbench
  const project = state.requests.find(r => r.thread === e.thread)?.project
  const label = state.projects.find(p => p.id === project)?.name || "Conversation"
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const act = async (action: string, day?: string) => {
    setBusy(true)
    const res = await calendarAction(e.id, action, day)
    setError(res?.ok ? "" : res?.message || "Could not reach Agent Desk.")
    setBusy(false)
  }
  const anchor = e.min != null && !e.due
  const available = !wb || (state.workbench.online && state.workbench.month === wb.month && state.workbench.project === project)
  return <article className="space-y-2 rounded-lg border bg-background p-3 [overflow-wrap:anywhere]">
    <button className="text-left font-medium text-violet-700 hover:underline disabled:text-muted-foreground dark:text-violet-300"
      disabled={!available} onClick={() => wb ? pickItem(wb.item.replace(/[a-z]+$/, "")) : select(e.thread)}>
      {label} · {wb ? wb.month + " / " + wb.item : state.titles[e.thread] || "Open conversation"}
    </button>
    <p className="text-[13px] leading-5">{e.task}</p>
    {e.end && e.end !== e.due && <p>Window ends {e.end}</p>}
    {!available && <p>Open the matching workbench to run this check.</p>}
    <label className="flex flex-wrap items-center gap-2 text-muted-foreground">
      {anchor ? "Merge date" : "Due"}
      <input type="date" className="min-w-0 rounded border bg-background p-1 text-foreground" disabled={busy}
        value={e.due} max={anchor ? state.today : undefined} onChange={ev => {
          if (ev.target.value && ev.target.validity.valid) void act(anchor ? "anchor" : "date", ev.target.value)
        }} />
    </label>
    {(error || e.error) && <p role="alert" className="text-amber-700 dark:text-amber-300">{error || e.error}</p>}
    <div className="flex flex-wrap gap-3">
      {e.due && <button disabled={busy || !available} className="font-semibold hover:underline disabled:opacity-50" onClick={() => void act("run")}>Run now</button>}
      <button disabled={busy} className="text-muted-foreground hover:underline" onClick={() => void act("close")}>Dismiss</button>
    </div>
  </article>
}
