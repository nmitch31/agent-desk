// The review workbench (website-monthly-tracking's agent/review.py) as part of the desk: its state comes through the
// desk's /api/workbench proxy and its buttons go back through /api/workbench/choose. Every agent turn an item gets
// (Discuss, Implement, Adjust) runs as a message in that item's own desk conversation, state.threads[item root].
import { useEffect, useState } from "react"

import { flash, refresh, type Result } from "./actions"
import type { Picture } from "./desk"

export const WB_STATUSES = ["Open", "In progress", "Ongoing", "Done", "Dropped"] as const

export interface WbIndex {
  id: string; root: string; title: string; status: string; part_of: string; now: boolean; open: boolean; paused: boolean
  group: "open" | "ongoing" | "done"; own_group: "open" | "ongoing" | "done"; family: string; family_title: string; step: number; steps: number
}
export interface WbShot { path: string; device: string; live?: string; preview?: string; error?: string }
export interface WbPaused { kind: "fix" | "implement" | "log";feedback: string; at: string; resets: string; reason: string; stopped?: boolean }
export interface WbLater { when: string; what: string }
export interface WbBuilt {
  steps: { sha: string; subject: string; feedback: string; note: string }[]
  shots: WbShot[]; visual: boolean; reopenable: boolean; tested: string | null; later: boolean
}
export interface WbCurrent {
  id: string; root: string; source: string; title: string; decision: string
  what?: string; why?: string; back_check?: string; check?: string; check_later?: WbLater[]; risk?: string; effect?: string; draft?: string; technical?: string
  discussion?: string | null; waiting: boolean; paused: WbPaused | null; plan_updated?: number | null; part: string; skipped: boolean
  actionable: boolean; needs_plan?: boolean; planning?: boolean; status: string; built: WbBuilt | null; row: { row: number; title: string; shared: string[] } | null
  steps_of: { id: string; title: string; status: string }[]
}
export interface WbWaiting {
  id: string; root: string; title: string; later: boolean; check: string; check_later: WbLater[]; pushed_at: number; preview: string
  self: { state: "running" | "passed" | "failed"; results: string[] } | null; fixes: { feedback: string; note: string }[]
  visual: boolean; paused: WbPaused | null; shots_state?: "waiting" | "running" | "done" | null; shots: WbShot[]
}
export interface WbLog { id: string; skipped: boolean; title: string; outcome: string; tested?: string | null; later: boolean; note: string }
export interface WbState {
  month: string; summary: string; total: number; current: WbCurrent | null; waiting: WbWaiting[]; discussing: string[]; planning?: string[] /* steps whose plan the workbench started by itself */
  busy: string | null; error: string | null; finished: boolean; log: WbLog[]; index: WbIndex[]
  notice?: string | null; error_note?: string | null; pause_note?: string | null; stale?: boolean; desk_error?: string | null
  threads: Record<string, string> // item root -> its desk conversation
  say_routes?: boolean // the workbench decides what a typed message means (plan, implement, adjust): one Send button
}

// Polls the workbench while the desk says one is running: every 2 s (busy or not; its own runs show in the desk's
// conversations, which poll on their own).
export function useWorkbench(online: boolean) {
  const [wb, setWb] = useState<WbState | null>(null)
  const [message, setMessage] = useState("")
  useEffect(() => {
    if (!online) { setWb(null); return }
    let stop = false
    let timer: ReturnType<typeof setTimeout>
    const tick = async () => {
      clearTimeout(timer)
      try {
        const got = (await (await fetch("/api/workbench", { cache: "no-store" })).json()) as { ok: boolean; state?: WbState; message?: string }
        if (!stop) { if (got.ok && got.state) { setWb(got.state); setMessage("") } else setMessage(got.message || "The workbench did not answer.") }
      } catch (e) {
        if (!stop) setMessage(e instanceof Error ? e.message : String(e))
      }
      if (!stop) timer = setTimeout(tick, document.hidden ? 10000 : 2000)
    }
    const now = () => { if (!stop) void tick() }
    void tick()
    window.addEventListener("desk-refresh", now)
    return () => { stop = true; clearTimeout(timer); window.removeEventListener("desk-refresh", now) }
  }, [online])
  return { wb, message }
}

// A button on an item's card, or a Discuss / Adjust message (`text`).
// images: pictures already uploaded to the desk (uploadImages), passed on to the item's next turn.
export async function wbChoose(id: string, action: string, text = "", images: Picture[] = []): Promise<Result | null> {
  try {
    const res = await fetch("/api/workbench/choose", { method: "POST", headers: { "Content-Type": "application/json", "X-Desk": "1" }, body: JSON.stringify({ id, action, text, ...(images.length ? { images } : {}) }) })
    const body = (await res.json().catch(() => ({ ok: false, message: `The desk refused that (HTTP ${res.status}).` }))) as Result
    if (!body.ok && body.message) flash(body.message)
    return body
  } catch {
    flash("The desk did not answer; try again.")
    return null
  } finally {
    refresh()
  }
}

// One entry per item (P4 with all its steps), in the workbench's own order.
export interface WbFamily { root: string; name: string; steps: WbIndex[]; group: WbIndex["group"]; waiting: boolean; paused: boolean; now: boolean; done: number }
export function families(wb: WbState): WbFamily[] {
  const map = new Map<string, WbIndex[]>()
  for (const i of wb.index) { if (!map.has(i.root)) map.set(i.root, []); map.get(i.root)!.push(i) }
  return [...map.entries()].map(([root, steps]) => {
    steps.sort((a, b) => (a.step || 0) - (b.step || 0))
    const waitingIds = new Set(wb.waiting.map((w) => w.id))
    return {
      root, steps, name: steps[0].family_title || steps[0].title, group: steps[0].group,
      waiting: steps.some((s) => waitingIds.has(s.id)), paused: steps.some((s) => s.paused), now: steps.some((s) => s.now),
      done: steps.filter((s) => s.own_group === "done").length,
    }
  })
}

// A step's title without its item's name ("Upsells: smart Related Products" -> "smart Related Products").
export function stepTitle(i: { title: string; family_title?: string }, family = i.family_title || ""): string {
  return family && i.title.toLowerCase().startsWith(`${family.toLowerCase()}: `) ? i.title.slice(family.length + 2) : i.title
}
