// Helpers for the page. Pure functions only (no components), so the component files stay Fast Refresh friendly.
import { createContext } from "react"

import { statusLabel, type Link, type Request, type Thread } from "@/shared/desk"

// The folder runs start in, so the transcript can show paths inside it the way the terminal does (relative).
export const WorkdirContext = createContext("")
export function relPath(text: string | undefined, workdir: string): string {
  if (!text || !workdir) return text || ""
  const norm = (p: string) => p.split("\\").join("/")
  const base = norm(workdir).replace(/\/+$/, "")
  const t = norm(text)
  if (t.replace(/\/+$/, "").toLowerCase() === base.toLowerCase()) return "."
  const at = t.toLowerCase().indexOf(base.toLowerCase() + "/")
  return at < 0 ? text : t.slice(0, at) + t.slice(at + base.length + 1)
}

export type Tone = "sky" | "amber" | "pink" | "violet" | "neutral" | "green" | "red"

// Colour of a status label: "working" reads blue, "done" green, "failed" red.
export function statusTone(r: Request): { tone: Tone; live: boolean } {
  switch (statusLabel(r)) {
    case "working": return { tone: "sky", live: true }
    case "done": return { tone: "green", live: false }
    case "failed": case "stopped": return { tone: "red", live: false }
    default: return { tone: "neutral", live: false }
  }
}

export const ctxTone = (pct: number | null) => (pct ?? 0) >= 90 ? "text-red-600 dark:text-red-400 font-semibold" : (pct ?? 0) >= 70 ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground"
export const ctxBar = (pct: number | null) => (pct ?? 0) >= 90 ? "bg-red-500" : (pct ?? 0) >= 70 ? "bg-amber-500" : "bg-sky-500"

// "mcp__claude-in-chrome__navigate" reads better as "claude-in-chrome / navigate".
export function shortTool(tool: string): string {
  const m = /^mcp__(.+?)__(.+)$/.exec(tool)
  return m ? `${m[1].replace(/^claude_ai_/, "")} / ${m[2]}` : tool
}

export function stepText(s?: { tool?: string; detail?: string; say?: string; user?: string } | null): string {
  if (!s) return "Starting up..."
  if (s.user) return "Reading the message you added..."
  return s.tool ? `${shortTool(s.tool)}${s.detail ? `: ${s.detail}` : ""}` : s.say || "Thinking..."
}

// Why a queued message has not started: the earlier reply it waits for, else a free run slot.
export function queuedWhy(t: Thread, r: Request, slots: number, projectWait = ""): string {
  const before = t.items.slice(0, t.items.findIndex((x) => x.id === r.id))
  if (before.some((x) => x.status === "running" || x.status === "queued")) return "Starts when the reply above finishes; a conversation answers one message at a time."
  if (projectWait) return projectWait
  return `Waiting its turn; it starts when one of the ${slots} run slots frees up.`
}

export function runTime(ms: number): string {
  const mins = Math.round(ms / 60000)
  return mins >= 60 ? `${Math.floor(mins / 60)} h ${mins % 60} min` : `${Math.max(1, mins)} min`
}

export function sumOf(t: Thread, key: "turns" | "browserCalls" | "subagents") {
  return t.items.reduce((a, r) => a + (r[key] || 0), 0)
}

const HINTS: Record<string, string> = { opus: "deepest", sonnet: "balanced", haiku: "quick" }
export function modelOptions(models: Record<string, string>, providers: Record<string, string> = {}) {
  const of = (provider: string) => Object.entries(models).filter(([value]) => (providers[value] || "claude") === provider)
    .map(([value, label]) => ({ value, label: `${label}${HINTS[value] ? ` (${HINTS[value]})` : ""}` }))
  return [{ label: "Claude (Claude Code)", options: of("claude") }, { label: "OpenAI (Codex)", options: of("openai") }].filter((g) => g.options.length)
}
export const modelName = (models: Record<string, string>, key: string) => models[key] || key

// The project's starter text (Start project, /start), or "" without a project.
export const startOf = (state: { projects: { id: string; missing?: boolean; start: string }[] }, project: string) => state.projects.find((p) => p.id === project && !p.missing)?.start || ""

// The closer End session (and /end) sends in a conversation: its project's own end text, else the standard one.
export const endOf = (state: { projects: { id: string; end: string }[]; endText: string }, project: string) => state.projects.find((p) => p.id === project)?.end || state.endText || ""

export const projectName = (projects: { id: string; name: string }[], id: string) => projects.find((p) => p.id === id)?.name || ""

// The project picker's choices: no project, then every project (a missing folder is marked).
export function projectOptions(projects: { id: string; name: string; missing?: boolean }[]) {
  return [{ label: "Project", options: [{ value: "none", label: "No project" }, ...projects.map((p) => ({ value: p.id, label: p.missing ? `${p.name} (folder missing)` : p.name }))] }]
}

// Why a queued message in a project waits although a run slot is free: the project's other conversations fill its limit.
export function projectWait(state: { requests: Request[]; projects: { id: string; name: string; maxRunning: number }[] }, t: Thread): string {
  const p = state.projects.find((x) => x.id === t.project)
  if (!p) return ""
  const others = state.requests.filter((r) => r.status === "running" && r.project === p.id && r.thread !== t.id).length
  return others >= p.maxRunning ? `Waits for the other ${p.name} conversation to finish; one runs in a project at a time, so two never edit the same files.` : ""
}

// The newest reply that ran on a model, for "your next message uses another model".
export const lastModelRun = (t: Thread) => [...t.items].reverse().find((r) => r.finishedAt && r.model)

export const IDEAS = [
  "Summarise what changed in my projects' git history this week, with links.",
  "Find every TODO in this folder and group them by how urgent they look.",
  "Review the open pull request on my main repo and list anything risky.",
  "Draft a short status update from my last few days of commits.",
]

// Every link the replies mentioned, newest first, each once.
export function allLinks(t: Thread): Link[] {
  const seen = new Set<string>()
  const out: Link[] = []
  for (const r of [...t.items].reverse()) for (const l of r.links || []) if (!seen.has(l.url)) { seen.add(l.url); out.push(l) }
  return out
}
