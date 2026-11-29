// The run as the terminal shows it: what the agent writes between steps, each tool call with its input, and what the
// tool gave back. Edits show as diffs and commands with their output, so a wrong assumption is easy to spot mid-run.
import { useContext, useState, type ReactNode } from "react"
import { ChevronRight, CornerDownRight } from "lucide-react"

import { cn } from "@/lib/utils"
import type { Step } from "@/shared/desk"
import { relPath, shortTool, WorkdirContext } from "./lib"
import { Markdown } from "./parts"

const OPEN_BY_DEFAULT = new Set(["Bash", "Edit", "MultiEdit", "Write"])
const EDITS = new Set(["Edit", "MultiEdit", "Write"])
const AGENTS = new Set(["Agent", "Task"])
const OUT_LINES = 8 // lines of a tool's output shown before "Show all"

export function Transcript({ steps, from = 0, live = false }: { steps: Step[]; from?: number; live?: boolean }) {
  // A subagent's steps appear under its Agent step; several can run at once, so each one still working shows as running.
  // The newest tool call without output is the one running now.
  let runningAt = -1
  if (live) for (let i = steps.length - 1; i >= 0; i--) if (steps[i].tool) { runningAt = i; break }
  return (
    <ol className="flex flex-col gap-2.5">
      {from > 0 && <li className="text-xs text-muted-foreground italic">…{from} earlier steps not shown</li>}
      {steps.map((s, i) => (
        <li key={from + i} className="min-w-0">
          {s.user ? <Added text={s.user} />
            : s.tool ? <ToolCall s={s} live={live} running={live && s.out === undefined && (i === runningAt || AGENTS.has(s.tool))} />
              : s.say ? <Said text={s.say} /> : null}
        </li>
      ))}
    </ol>
  )
}

function Said({ text }: { text: string }) {
  return (
    <div className="flex gap-2">
      <span aria-hidden="true" className="mt-[0.55em] size-1.5 shrink-0 rounded-full bg-foreground/70" />
      <Markdown text={text} className="min-w-0 text-[13.5px] leading-relaxed" />
    </div>
  )
}

function Added({ text }: { text: string }) {
  return (
    <div className="flex gap-2 rounded-lg border-l-[3px] border-sky-500 bg-sky-500/8 px-2.5 py-1.5 text-[13px]">
      <CornerDownRight className="mt-0.5 size-3.5 shrink-0 text-sky-700 dark:text-sky-300" />
      <div className="min-w-0">
        <div className="text-xs font-medium text-sky-800 dark:text-sky-200">You, while it worked</div>
        <div className="whitespace-pre-wrap [overflow-wrap:anywhere]">{text}</div>
      </div>
    </div>
  )
}

function ToolCall({ s, running, live }: { s: Step; running: boolean; live: boolean }) {
  const tool = s.tool || "tool"
  const workdir = useContext(WorkdirContext)
  const [open, setOpen] = useState(OPEN_BY_DEFAULT.has(tool) || AGENTS.has(tool))
  const body = AGENTS.has(tool) ? <Subagent s={s} live={live && s.out === undefined} /> : toolBody(s)
  // An edit's diff says it all; its "file updated" result is shown only when it failed, as in the terminal.
  const out = EDITS.has(tool) && !s.err ? undefined : s.out
  const expandable = !!body || out !== undefined
  return (
    <div className="min-w-0 text-xs">
      <button type="button" disabled={!expandable} onClick={() => setOpen(!open)} aria-expanded={expandable ? open : undefined}
        className="group flex w-full min-w-0 items-start gap-1 rounded-md px-1 py-0.5 text-left hover:bg-muted disabled:hover:bg-transparent">
        <ChevronRight className={cn("mt-px size-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-90", !expandable && "opacity-0")} />
        <span className="shrink-0 font-mono font-medium text-sky-700 dark:text-sky-300">{shortTool(tool)}</span>
        <span className="min-w-0 text-muted-foreground [overflow-wrap:anywhere]">{relPath(s.detail, workdir)}</span>
        {s.err && <span className="ml-auto shrink-0 rounded bg-red-500/12 px-1.5 font-medium text-red-700 dark:text-red-300">error</span>}
        {running && <span className="ml-auto shrink-0 text-sky-700 italic dark:text-sky-300">running…</span>}
      </button>
      {open && expandable && (
        <div className="mt-1 ml-[18px] flex min-w-0 flex-col gap-1.5">
          {body}
          {out !== undefined && (AGENTS.has(tool) && !s.err ? <Report text={out} /> : <Output text={out} err={!!s.err} />)}
        </div>
      )}
    </div>
  )
}

// A subagent: the instructions it was given (folded), then its own steps as a nested transcript.
function Subagent({ s, live }: { s: Step; live: boolean }) {
  const [brief, setBrief] = useState(false)
  const [steps, setSteps] = useState(true)
  const sub = s.sub || []
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      {s.input?.prompt && (
        <div>
          <button type="button" onClick={() => setBrief(!brief)} className="text-[11px] font-medium text-sky-700 hover:underline dark:text-sky-300">
            {brief ? "Hide" : "Show"} the instructions it was given{s.input.agent ? ` (${s.input.agent})` : ""}
          </button>
          {brief && <Block className="mt-1 text-muted-foreground">{s.input.prompt}</Block>}
        </div>
      )}
      {sub.length > 0 && (
        <div className="min-w-0 border-l-2 border-violet-500/40 pl-3">
          <button type="button" onClick={() => setSteps(!steps)} className="mb-1.5 text-[11px] font-medium text-violet-700 hover:underline dark:text-violet-300">
            {steps ? "Hide" : "Show"} the subagent's {sub.length} step{sub.length === 1 ? "" : "s"}
          </button>
          {steps && <Transcript steps={sub} live={live} />}
        </div>
      )}
      {live && !sub.length && <p className="text-muted-foreground italic">The subagent is starting…</p>}
    </div>
  )
}

// A subagent's final report, as the Markdown it wrote.
function Report({ text }: { text: string }) {
  return (
    <div className="rounded-md border-l-2 border-violet-500/40 bg-violet-500/5 px-2.5 py-1.5">
      <div className="mb-1 text-[11px] font-medium text-violet-700 dark:text-violet-300">What it reported back</div>
      <Markdown text={text} className="text-[13px]" />
    </div>
  )
}

function toolBody(s: Step): ReactNode {
  const input = s.input
  if (!input) return null
  if (s.tool === "Bash" && input.command) return <Block className="text-foreground">$ {input.command}</Block>
  if (s.tool === "Edit") return <Diff edits={[{ old_string: input.old_string || "", new_string: input.new_string || "" }]} all={input.replace_all} />
  if (s.tool === "MultiEdit") return <Diff edits={input.edits || []} />
  if (s.tool === "Write") return <Diff edits={[{ old_string: "", new_string: input.content || "" }]} isNew />
  if (input.json) return <Block className="text-muted-foreground">{input.json}</Block>
  return null
}

function Block({ children, className }: { children: ReactNode; className?: string }) {
  return <pre className={cn("max-h-80 overflow-auto rounded-md bg-muted px-2.5 py-1.5 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]", className)}>{children}</pre>
}

function Output({ text, err }: { text: string; err: boolean }) {
  const lines = text.replace(/\n+$/, "").split("\n")
  const [all, setAll] = useState(false)
  if (!text.trim()) return <p className="text-muted-foreground italic">(no output)</p>
  const shown = all ? lines : lines.slice(0, OUT_LINES)
  return (
    <div className={cn("rounded-md border-l-2 pl-2", err ? "border-red-500" : "border-border")}>
      <pre className={cn("max-h-96 overflow-auto font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]", err ? "text-red-700 dark:text-red-300" : "text-muted-foreground")}>
        {shown.join("\n")}
      </pre>
      {lines.length > OUT_LINES && (
        <button type="button" onClick={() => setAll(!all)} className="mt-0.5 text-[11px] font-medium text-sky-700 hover:underline dark:text-sky-300">
          {all ? "Show less" : `Show all ${lines.length} lines`}
        </button>
      )}
    </div>
  )
}

// An edit as removed (red) and added (green) lines, the way a terminal diff reads.
// The file's path is on the step's own line above, so only a note about the kind of change is repeated here.
function Diff({ edits, all, isNew }: { edits: { old_string?: string; new_string?: string }[]; all?: boolean; isNew?: boolean }) {
  return (
    <div className="min-w-0 overflow-hidden rounded-md border">
      {(isNew || all) && (
        <div className="border-b bg-muted px-2.5 py-1 text-[11px] text-muted-foreground">{isNew ? "Whole file written" : "Every match replaced"}</div>
      )}
      <div className="max-h-96 overflow-auto font-mono text-[11.5px] leading-relaxed">
        {edits.map((e, i) => (
          <div key={i} className={cn(i > 0 && "border-t border-dashed")}>
            {lines(e.old_string).map((l, j) => <div key={`o${j}`} className="bg-red-500/10 px-2.5 whitespace-pre-wrap text-red-800 [overflow-wrap:anywhere] dark:text-red-200">- {l}</div>)}
            {lines(e.new_string).map((l, j) => <div key={`n${j}`} className="bg-emerald-500/10 px-2.5 whitespace-pre-wrap text-emerald-800 [overflow-wrap:anywhere] dark:text-emerald-200">+ {l}</div>)}
          </div>
        ))}
      </div>
    </div>
  )
}

const lines = (text?: string) => (text ? text.replace(/\n$/, "").split("\n") : [])
