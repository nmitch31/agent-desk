// Data layer: polls the server's /api/state, groups messages into conversations, and loads full replies and live
// steps per message from /api/request/<id>. Writes live in actions.ts.
import DOMPurify from "dompurify"
import { marked } from "marked"
import { useEffect, useMemo, useRef, useState } from "react"

export type Status = "queued" | "running" | "done" | "failed" | "stopped" | "cancelled"

// One entry of a run's transcript: something the agent wrote (say), a message sent into the working run (user), or a
// tool call with what the page shows of its input and the output it gave back.
export interface StepInput {
  command?: string; file_path?: string; old_string?: string; new_string?: string; replace_all?: boolean
  edits?: { old_string?: string; new_string?: string }[]; content?: string; json?: string
  prompt?: string; agent?: string // a subagent's instructions and type
}
// sub: a subagent's own steps, under the Agent step that started it.
export interface Step { tool?: string; detail?: string; say?: string; user?: string; id?: string; input?: StepInput; out?: string; err?: boolean; sub?: Step[] }
export interface Link { url: string; label: string }

export interface Request {
  id: string
  thread: string
  text: string
  model: string
  provider?: "claude" | "openai"
  modelLabel?: string
  at: string
  startedAt?: string
  timeoutSeconds?: number
  finishedAt?: string
  status: Status
  result?: string
  exitCode?: number | null
  durationMs?: number
  turns?: number
  tokens?: number
  outputTokens?: number
  contextTokens?: number
  contextWindow?: number
  runCostUsd?: number
  browserCalls?: number
  subagents?: number
  refused?: { tool: string; what?: string; rule?: string }[]
  needs?: string[]
  links?: Link[]
  lastStep?: Step | null
  stopRequested?: boolean
  steers?: { text: string; at: string; images?: Picture[] }[] // messages sent into the run while it worked
  images?: Picture[] // pictures sent with the message
  asking?: Ask[] // questions or permission prompts the running reply is waiting on
  background?: { since: string | null; count: number; jobs: { what: string; at: string | null }[] } // reply written, background jobs still running
  project?: string // id of the project the conversation belongs to
  style?: "handoff" // sent in hand-off mode (no "style": with me)
  // a Codex second opinion, Codex taking over after Claude's usage limit, or a handover (asked for in the old
  // conversation; in the new one, its first message holds the handover and `from` names the old conversation)
  kind?: "review" | "overflow" | "handover"
  auto?: boolean // an overflow the Auto Codex switch started (no click)
  from?: string
  sentFrom?: { thread: string; request: string; title: string; auto?: boolean; depth?: number } // sent by another conversation (send_to_project): with the user's OK, or at once in hand-off mode (auto)
  limited?: boolean // this reply was stopped by the usage limit
  waitClaude?: string | null // Hand off, both limited: Claude resumes it after this reset time
  suggestion?: string // the follow-up prompt Claude predicts next (Tab in an empty message box fills it in)
  overflowed?: string // id of the Codex message that took this one over
  switched?: { from: string; until: string } // original provider was at its limit until `until`
  hookSkipped?: string[] // a Codex run in Careful mode that got no permission cards: other Codex hooks were found (these)
  run?: { kind?: string; readOnly?: boolean } // a run another program started under its own rules (the workbench's Discuss / Implement / Adjust)
}

export interface Project { id: string; name: string; path: string; maxRunning: number; missing?: boolean; start: string; end: string } // start / end: the Start project and End session texts

// stepFrom is the index of steps[0] in the run's whole transcript.
export interface Detail extends Request { steps?: Step[]; stepFrom?: number; stepCount?: number; draft?: string; stderr?: string }

// Where a running reply's next fetch starts: the first step still waiting for its output, else after the last one.
function nextFrom(d: Detail): number {
  const steps = d.steps || []
  const from = d.stepFrom || 0
  const pending = steps.findIndex((s) => !!s.tool && s.out === undefined)
  return from + (pending < 0 ? steps.length : pending)
}

// Lay newly fetched steps over the ones already held, from the index they start at.
function mergeSteps(had: Detail, next: Detail): Detail {
  const hadFrom = had.stepFrom || 0
  const keep = (had.steps || []).slice(0, Math.max(0, (next.stepFrom || 0) - hadFrom))
  return { ...next, stepFrom: hadFrom, steps: [...keep, ...(next.steps || [])] }
}

export interface Picture { name: string; type: string; file: string }

export interface AskOption { label: string; description?: string }
export interface AskQuestion { question: string; header?: string; multiSelect?: boolean; options: AskOption[] }
// A running reply waiting on the person: multiple-choice questions, or a permission prompt.
export type Ask =
  | { id: string; at: string; kind: "question"; payload: { questions: AskQuestion[] } }
  | { id: string; at: string; kind: "permission"; payload: { tool: string; what: string; description?: string; rule?: string } }
  | { id: string; at: string; kind: "send"; payload: { project: string; projectName: string; message: string; wait: boolean; pinned: boolean; start: string;
      target: { thread: string; title: string; at: string; busy: boolean; style?: "careful" | "handoff" } | null; mismatch?: "careful" | "handoff" } }

export interface FollowUp {
  id: string
  thread: string
  task: string
  due: string
  min?: number
  max?: number
  anchor?: string
  end?: string
  closed?: string
  error?: string
}

export interface State {
  revision?: string
  delta?: boolean
  calendar?: FollowUp[]
  today?: string
  generatedAt: string
  requests: Request[] // newest first
  titles: Record<string, string>
  archived: Record<string, string>
  models: Record<string, string> // alias -> label, e.g. opus -> "Opus 5.5"
  providers: Record<string, "claude" | "openai"> // alias -> which CLI runs it
  threadModels: Record<string, string>
  chosenModel: string
  styles: Record<string, "careful" | "handoff"> // each conversation's Careful / Hand off mode
  wbItems: Record<string, { improve?: boolean; style?: "careful" | "handoff"; model?: string }> // each workbench item's own mode and model, by "<month>:<item>"
  computerBlock?: string[] // computer use never touches these windows (title words or program names)
  autoCodex: boolean // automatic switching in either direction
  codexLimit: string | null
  claudeLimit: string | null // when Claude's usage limit resets, while it is known and still ahead
  permission: { confirm: "dialog" | "none" | "unavailable"; scopes: { id: string; label: string; path: string }[] }
  timeoutSeconds: number
  maxParallel: number
  workdir: string
  permissionMode: string
  commands: Record<string, string[]> // the slash commands Claude offered, per project ("" = none)
  codex: string | null // the Codex model for second opinions and taking over (null: Codex is not set up)
  projects: Project[]
  endText: string // End session's standard closer, for a conversation without a project
  meta: Record<string, { improve?: boolean; workbench?: { month: string; item: string }; handoverFrom?: string; handoverTo?: string; style?: "careful" | "handoff"; computer?: { mode: ComputerMode } }> // per conversation
  workbench: { online: boolean; month?: string; label?: string; project?: string }
}

export interface Usage { tokens: number; output: number; cost: number; ms: number; model: string; ctx: number; window: number; pct: number | null }

export interface Thread {
  id: string
  title: string
  items: Request[] // oldest first
  first: Request
  last: Request
  chip: Request // the running reply, else the newest message
  active: boolean
  archived: boolean
  needs: { id: string; items: string[]; asking?: boolean } | null // asking: a running reply waits on a question or permission
  refused: number
  usage: Usage
  when: string
  project: string // "" when the conversation has none
  workbench: boolean // a workbench item's conversation (it takes new turns only from the item's card)
  style: "careful" | "handoff" // this conversation's mode (its next messages are sent in it)
  handoverFrom: string // the conversation this one was started from with a handover ("" if none)
  handoverTo: string // the conversation this one was handed over to ("" if none)
  computer: ComputerMode | "" // a Computer conversation (it sees and drives the screen) and its mode
}

// Computer use (the user, 2026-12-30): Slow asks before each action, Medium acts and looks after each, Fast batches.
export type ComputerMode = "slow" | "medium" | "fast"

const ACTIVE = new Set<Status>(["queued", "running"])
export const isActive = (r: Request) => ACTIVE.has(r.status)

export function threadUsage(items: Request[]): Usage {
  const u: Usage = { tokens: 0, output: 0, cost: 0, ms: 0, model: "", ctx: 0, window: 0, pct: null }
  for (const r of items) { u.tokens += r.tokens || 0; u.output += r.outputTokens || 0; u.cost += r.runCostUsd || 0; u.ms += r.durationMs || 0 }
  const rev = [...items].reverse()
  u.model = rev.find((r) => r.modelLabel)?.modelLabel || ""
  const withCtx = rev.find((r) => r.contextTokens)
  if (withCtx) { u.ctx = withCtx.contextTokens || 0; u.window = rev.find((r) => r.contextWindow)?.contextWindow || 0 }
  u.pct = u.ctx && u.window ? Math.round((100 * u.ctx) / u.window) : null
  return u
}

// Conversations newest first, messages oldest first inside one.
type ConversationData = Pick<State, "requests" | "titles" | "archived" | "meta" | "styles">
export function group(state: ConversationData): Thread[] {
  const map = new Map<string, Request[]>()
  for (const r of [...state.requests].reverse()) {
    if (!map.has(r.thread)) map.set(r.thread, [])
    map.get(r.thread)!.push(r)
  }
  return [...map.entries()].map(([id, items]) => {
    const last = items[items.length - 1]
    const chip = items.find((r) => r.status === "running") || last
    let finished: Request | undefined
    for (let i = items.length - 1; i >= 0; i--) {
      if (items[i].status === "done" || items[i].status === "failed") { finished = items[i]; break }
    }
    // A reply waiting on a question or a permission prompt needs you before anything else.
    const waiting = items.find((r) => r.asking?.length)
    const needs = waiting
      ? { id: waiting.id, asking: true, items: waiting.asking!.map((a) => (a.kind === "permission" ? `Allow ${a.payload.tool}: ${a.payload.what || "this action"}?` : a.kind === "send" ? `Send a message to ${a.payload.projectName}?` : a.payload.questions.map((q) => q.question).join(" / "))) }
      : finished?.needs?.length ? { id: finished.id, items: finished.needs } : null
    return {
      id, items, first: items[0], last, chip, needs,
      title: state.titles[id] || items[0].text,
      active: items.some(isActive),
      archived: !!state.archived[id],
      refused: finished?.refused?.length || 0,
      usage: threadUsage(items),
      when: last.finishedAt || last.startedAt || last.at,
      project: items[0].project || "",
      workbench: !!state.meta?.[id]?.workbench,
      style: (state.styles?.[id] === "handoff" ? "handoff" : "careful") as Thread["style"],
      handoverFrom: state.meta?.[id]?.handoverFrom || "",
      handoverTo: state.meta?.[id]?.handoverTo || "",
      computer: (state.meta?.[id]?.computer?.mode || "") as Thread["computer"],
    }
  }).sort((a, b) => String(b.when).localeCompare(String(a.when)))
}

export function statusLabel(r: Request): string {
  return ({ queued: "queued", running: "working", done: "done", failed: "failed", stopped: "stopped", cancelled: "cancelled" } as Record<string, string>)[r.status] || r.status
}

export const fmtTok = (n: number) => n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n || 0)

export function ago(iso?: string, now = Date.now()): string {
  if (!iso) return ""
  const s = Math.max(0, (now - Date.parse(iso)) / 1000)
  if (s < 60) return "just now"
  if (s < 3600) return `${Math.round(s / 60)} min ago`
  if (s < 86400) return `${Math.round(s / 3600)} h ago`
  return `${Math.round(s / 86400)} d ago`
}

export const local = (iso?: string) => iso ? new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : ""

export function duration(ms?: number): string {
  if (!ms) return ""
  return ms >= 120000 ? `${Math.round(ms / 60000)} min` : `${Math.max(1, Math.round(ms / 1000))} s`
}

// Replies are Markdown written by the agent; render and sanitise them. Finished replies never change, so the HTML is
// cached by text and a poll does not re-parse every visible reply.
const MD_CACHE = new Map<string, string>()
let cachedChars = 0
function cached(key: string, make: () => string): string {
  let html = MD_CACHE.get(key)
  if (html === undefined) {
    html = make()
    const size = key.length + html.length
    if (size > 4_000_000) return html
    while (MD_CACHE.size >= 600 || cachedChars + size > 4_000_000) {
      const oldest = MD_CACHE.keys().next().value as string
      cachedChars -= oldest.length + MD_CACHE.get(oldest)!.length
      MD_CACHE.delete(oldest)
    }
    cachedChars += size
    MD_CACHE.set(key, html)
  }
  return html
}

// Links in replies. Web links open in a new tab. A link to a file on this computer ("C:/.../sheet.xlsx",
// "web/src/app/Message.tsx:204") keeps its path in data-path (the sanitiser would drop a "C:" href as an unknown
// scheme) and a click asks the desk to open it (openFileLinks).
const WEB_LINK = /^(?:https?:|mailto:|tel:|\/\/)/i
// file:, a drive letter, or a relative path, optionally ending in a line (":12", ":12:3", "#L12")
const LOCAL_LINK = /^(?:file:|[a-z]:[\\/]|[^:#?]+(?::\d+(?::\d+)?|#L\d+(?:-L?\d+)?)?$)/i
DOMPurify.addHook("beforeSanitizeAttributes", (node) => {
  if (node.nodeName !== "A") return
  const el = node as Element
  const href = (el.getAttribute("href") || "").trim()
  if (!href || href.startsWith("#") || WEB_LINK.test(href) || !LOCAL_LINK.test(href)) return
  el.setAttribute("data-path", href)
  el.setAttribute("href", "#")
  el.setAttribute("title", `Open ${href}`)
})
DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.nodeName !== "A") return
  const el = node as Element
  if (WEB_LINK.test(el.getAttribute("href") || "")) { el.setAttribute("target", "_blank"); el.setAttribute("rel", "noopener noreferrer") }
})

export function markdownHtml(text: string): string {
  return cached(`b:${text || ""}`, () =>
    DOMPurify.sanitize(marked.parse(text || "", { async: false, gfm: true, breaks: false }) as string, { ADD_ATTR: ["target"] }))
}

export function inlineMarkdownHtml(text: string): string {
  return cached(`i:${text || ""}`, () => DOMPurify.sanitize(marked.parseInline(text || "", { async: false, gfm: true }) as string))
}

// Keep the previous object for every message that did not change, so components (and React.memo) skip their work.
function sameJson(a: unknown, b: unknown) { return a === b || JSON.stringify(a) === JSON.stringify(b) }

// Missing fields clear earlier values, e.g. a permission card just answered.
function liveFields({ lastStep, modelLabel, contextTokens, asking, timeoutSeconds, background }: Request) {
  return { lastStep, modelLabel, contextTokens, asking, timeoutSeconds, background }
}

function shareRequests(prev: State | null, next: State): State {
  if (!prev) return next
  const old = new Map(prev.requests.map((r) => [r.id, r]))
  return { ...next, requests: next.requests.map((r) => { const o = old.get(r.id); return o && sameJson(o, r) ? o : r }) }
}

function shareThreads(prev: Thread[], next: Thread[]): Thread[] {
  const old = new Map(prev.map((t) => [t.id, t]))
  return next.map((t) => {
    const o = old.get(t.id)
    if (!o || o.title !== t.title || o.archived !== t.archived || o.style !== t.style || o.workbench !== t.workbench ||
      o.handoverFrom !== t.handoverFrom || o.handoverTo !== t.handoverTo || o.computer !== t.computer ||
      o.items.length !== t.items.length || o.items.some((r, i) => r !== t.items[i])) return t
    return o
  })
}

// Polls every second while anything is queued or running, else every 10 s, and at once after an action
// (the "desk-refresh" event from actions.ts). A hidden tab polls every 10 s.
export function useDesk() {
  const [state, setState] = useState<State | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let stop = false
    let timer: ReturnType<typeof setTimeout>
    let busy = true
    let polling = false, pending = false
    let current: State | null = null
    const controller = new AbortController()
    const tick = async () => {
      clearTimeout(timer)
      if (polling) { pending = true; return }
      polling = true
      try {
        const headers = new Headers()
        if (current?.revision) headers.set("X-Desk-Revision", current.revision)
        const res = await fetch("/api/state", { cache: "no-store", headers, signal: controller.signal })
        if (!res.ok) throw new Error(`the server answered ${res.status}`)
        const body = (await res.json()) as State
        if (body.delta && current && current.revision === body.revision) {
          let requests = current.requests
          for (const patch of body.requests) {
            const i = requests.findIndex(r => r.id === patch.id)
            if (i < 0) continue
            const prior = requests[i]
            if (sameJson(liveFields(prior), liveFields(patch))) continue
            if (requests === current.requests) requests = requests.slice()
            requests[i] = { ...prior, ...liveFields(patch) }
          }
          current = { ...current, ...body, requests }
        } else {
          if (body.delta) { current = null; throw new Error("Refreshing conversation history") }
          current = shareRequests(current, body)
          busy = current.requests.some(isActive)
        }
        if (!stop) { setState(current); setError(null) }
      } catch (e) {
        if (!stop) setError(e instanceof Error ? e.message : String(e))
      }
      polling = false
      if (!stop) timer = setTimeout(tick, pending ? 0 : document.hidden || !busy ? 10000 : 1000)
      pending = false
    }
    const now = () => { if (!stop) void tick() }
    void tick()
    window.addEventListener("desk-refresh", now)
    document.addEventListener("visibilitychange", now)
    return () => { stop = true; controller.abort(); clearTimeout(timer); window.removeEventListener("desk-refresh", now); document.removeEventListener("visibilitychange", now) }
  }, [])
  const last = useRef<Thread[]>([])
  const { requests, titles, archived, meta, styles } = state || {}
  const threads = useMemo(() => {
    const next = requests && titles && archived && meta && styles ?
      shareThreads(last.current, group({ requests, titles, archived, meta, styles })) : []
    last.current = next
    return next
  }, [requests, meta, styles, titles, archived])
  return { state, threads, error }
}

// Full detail (steps, live draft) for a conversation's newest `recent` messages and any still running; running ones
// refresh every second. Older messages fall back to their list row.
export function useDetails(thread: Thread | undefined, recent = 40) {
  const [details, setDetails] = useState<Record<string, Detail>>({})
  const cache = useRef<Record<string, Detail>>({})
  const threadRef = useRef(thread)
  threadRef.current = thread
  // Restart only when a message is added or changes status, not on every poll, so slow fetches are not dropped.
  const sig = thread ? `${thread.id}|${thread.items.filter((r, i) => i >= thread.items.length - recent || isActive(r)).map((r) => `${r.id}:${r.status}:${!!r.needs?.length}`).join(",")}` : ""
  useEffect(() => {
    const t = threadRef.current
    if (!t) { cache.current = {}; setDetails({}); return }
    let alive = true
    const controller = new AbortController()
    const ids = new Set(t.items.filter((r, i) => i >= t.items.length - recent || isActive(r)).map(r => r.id))
    for (const id of Object.keys(cache.current)) if (!ids.has(id)) delete cache.current[id]
    let timer: ReturnType<typeof setTimeout>
    const load = async () => {
      const now = threadRef.current || t
      const wanted = now.items.filter((r, i) => i >= now.items.length - recent || isActive(r))
      await Promise.all(wanted.map(async (r) => {
        const had = cache.current[r.id]
        if (had && had.status === r.status && !isActive(r) && sameJson(had.needs, r.needs)) return
        try {
          // A running reply already held asks only for the steps it does not have yet; anything else is fetched whole.
          const more = had && r.status === "running" && had.status === "running"
          const url = more ? `/api/request/${r.id}?from=${nextFrom(had)}` : `/api/request/${r.id}`
          const response = await fetch(url, { cache: "no-store", signal: controller.signal })
          if (!response.ok) return
          const got = (await response.json()) as Detail
          if (!alive || got.id !== r.id) return
          const d = more ? mergeSteps(had, got) : got
          cache.current[r.id] = d
          if (alive) setDetails((prev) => ({ ...prev, [r.id]: d }))
        } catch { /* keep the list row; the next load tries again */ }
      }))
      if (alive && (threadRef.current || t).items.some((r) => r.status === "running")) timer = setTimeout(load, 1000)
    }
    setDetails({ ...cache.current })
    void load()
    return () => { alive = false; controller.abort(); clearTimeout(timer) }
  }, [sig, recent])
  return details
}

export type Filter = "all" | "active" | "needs" | "archived"
// project: "all", "none" (conversations without one) or a project id.
export function filterThreads(threads: Thread[], filter: Filter, project = "all"): Thread[] {
  if (project !== "all") threads = threads.filter((t) => t.project === (project === "none" ? "" : project))
  if (filter === "archived") return threads.filter((t) => t.archived)
  const open = threads.filter((t) => !t.archived)
  if (filter === "active") return open.filter((t) => t.active)
  if (filter === "needs") return open.filter((t) => !!t.needs)
  return open
}
