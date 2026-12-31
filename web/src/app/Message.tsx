// One message in the thread: what you asked, then the reply under it (live while it is being written).
import { useState, type ReactNode } from "react"
import { Clock, Forward, MessagesSquare, RefreshCcw, Square, Volume2, X } from "lucide-react"

import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { askReview, cancelResume, openPermission, overflowReply, stopBackground, startHandover, stopRequest } from "@/shared/actions"
import { ago, duration, fmtTok, local, type Detail, type Request, type Thread } from "@/shared/desk"
import { queuedWhy, shortTool, stepText } from "./lib"
import { AskCards } from "./Ask"
import { Transcript } from "./Transcript"
import { AuthorMark, Markdown, StatusBadge } from "./parts"
import { canSpeak, speakAll } from "./speech"
import Alert25 from "./ui/alert-25"
import Button9 from "./ui/button-9"
import Collapsible1 from "./ui/collapsible-1"
import { LabeledProgressIndicator } from "./ui/labeled-progress-indicator"

export function MessageItem({ t, r, d, now, timeoutSeconds, slots, index, latest, wait = "", codex = null, bar = true }: {
  t: Thread; r: Request; d?: Detail; now: number; timeoutSeconds: number; slots: number; index: number; latest: boolean; wait?: string; codex?: string | null
  bar?: boolean // false: the working reply's progress bar is shown elsewhere (a workbench item's card)
}) {
  return (
    <article data-msg={index} className="relative scroll-mt-4">
      <Rail mark={<AuthorMark />}>
        <div className="mb-1 text-xs text-muted-foreground">You · {local(r.at)}</div>
        {r.sentFrom && (
          <div className="mb-1 text-xs text-muted-foreground">
            Sent from <a href={`#${r.sentFrom.thread}`} className="font-medium text-sky-700 underline dark:text-sky-300">{r.sentFrom.title}</a> {r.sentFrom.auto ? "automatically (hand off mode)" : "with your OK"}
          </div>
        )}
        <div className="w-fit max-w-full rounded-2xl rounded-tl-sm bg-muted px-3.5 py-2.5 text-[14px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">{r.text}</div>
        {r.images?.length ? <Pictures id={r.id} images={r.images} /> : null}
      </Rail>
      <Reply t={t} r={r} d={d} now={now} timeoutSeconds={timeoutSeconds} slots={slots} latest={latest} wait={wait} codex={codex} bar={bar} />
    </article>
  )
}

// Pictures sent with a message, as thumbnails that open full size.
function Pictures({ id, images }: { id: string; images: { name: string }[] }) {
  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {images.map((img, n) => (
        <a key={n} href={`/api/upload/${id}/${n}`} target="_blank" rel="noreferrer" title={img.name}
          className="block overflow-hidden rounded-lg border bg-muted transition-opacity hover:opacity-90">
          <img src={`/api/upload/${id}/${n}`} alt={img.name} loading="lazy" className="h-24 w-auto max-w-[12rem] object-cover" />
          <span className="block px-2 py-1 text-center font-mono text-xs">@img{n + 1}</span>
        </a>
      ))}
    </div>
  )
}

function Rail({ mark, children, line = true }: { mark: ReactNode; children: ReactNode; line?: boolean }) {
  return (
    <div className="relative grid grid-cols-[28px_minmax(0,1fr)] gap-x-3 pb-4">
      {line && <span aria-hidden="true" className="absolute top-8 bottom-0 left-[13.5px] w-px bg-border" />}
      <div className="relative z-10">{mark}</div>
      <div className="min-w-0">{children}</div>
    </div>
  )
}

function metaBits(r: Request): string[] {
  const bits: string[] = []
  if (r.modelLabel || r.model) bits.push(r.modelLabel || r.model)
  if (r.durationMs) bits.push(duration(r.durationMs))
  if (r.turns) bits.push(`${r.turns} turns`)
  if (r.tokens) bits.push(`${fmtTok(r.tokens)} tokens`)
  if (r.contextTokens && r.contextWindow) bits.push(`context ${Math.round((100 * r.contextTokens) / r.contextWindow)}%`)
  if (typeof r.runCostUsd === "number") bits.push(`$${r.runCostUsd.toFixed(2)} equiv.`)
  if (r.browserCalls) bits.push(`browser ×${r.browserCalls}`)
  if (r.subagents) bits.push(`${r.subagents} subagent${r.subagents === 1 ? "" : "s"}`)
  return bits
}

function StopButton({ r }: { r: Request }) {
  const [sent, setSent] = useState(false)
  if (r.status !== "queued" && r.status !== "running") return null
  const queued = r.status === "queued"
  return (
    <Button type="button" size="xs" variant="outline" disabled={sent || !!r.stopRequested}
      onClick={() => { setSent(true); void stopRequest(r.id) }} className="ml-auto gap-1 rounded-full">
      {queued ? <X className="size-3" /> : <Square className="size-3" />} {queued ? "Cancel" : "Stop"}
    </Button>
  )
}

function Reply({ t, r, d, now, timeoutSeconds, slots, latest, wait, codex, bar }: {
  t: Thread; r: Request; d?: Detail; now: number; timeoutSeconds: number; slots: number; latest: boolean; wait: string; codex: string | null; bar: boolean
}) {
  const result = d?.result || r.result || ""
  // The list row carries only the first 600 characters; until the full reply arrives, say so.
  const partial = !d?.result && (r.result || "").length >= 600
  const [full, setFull] = useState(false)
  const clamp = !latest && r.status === "done" && result.length > 1800 && !full
  let body: ReactNode = null
  if (r.status === "queued") body = <p className="flex items-center gap-2 text-sm text-muted-foreground"><Clock className="size-4" />{queuedWhy(t, r, slots, wait)}</p>
  else if (r.status === "running") body = <Live r={r} d={d} now={now} timeoutSeconds={r.timeoutSeconds ?? timeoutSeconds} bar={bar} />
  else if (r.status === "cancelled") body = <p className="text-sm text-muted-foreground">Cancelled before it started.</p>
  else if (result) body = r.status === "done"
    ? (
      <div className="relative">
        <div className={cn(clamp && "max-h-80 overflow-hidden")}><Markdown text={result} /></div>
        {partial && <p className="mt-1 text-xs text-muted-foreground italic">Loading the rest of this reply...</p>}
        {canSpeak() && (
          <button type="button" onClick={() => void speakAll(r.id, result)} title="Hear this reply: a short summary, then every detail, written for listening (file paths and code are left out)"
            className="relative mt-1 mr-3 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
            <Volume2 className="size-3.5" /> Listen
          </button>
        )}
        {clamp && <div className="pointer-events-none absolute inset-x-0 bottom-0 h-20 bg-linear-to-t from-card to-transparent" />}
        {!latest && result.length > 1800 && (
          <button type="button" onClick={() => setFull(!full)} className="relative mt-2 text-xs font-medium text-sky-700 hover:underline dark:text-sky-300">
            {full ? "Collapse this reply" : "Show the full reply"}
          </button>
        )}
      </div>
    )
    : <pre className="max-h-96 overflow-auto rounded-lg bg-muted p-3 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">{result}</pre>

  const steps = d?.steps || []
  const refused = d?.refused || r.refused || []
  return (
    <Rail mark={<AuthorMark reply />} line={false}>
      <div className={cn(
        "rounded-2xl border bg-card px-4 py-3 shadow-xs",
        r.status === "failed" && "border-red-500/40",
        r.status === "running" && "border-sky-500/40 ring-4 ring-sky-500/5",
      )}>
        <div className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          <StatusBadge r={r} />
          <span className="font-medium text-foreground">{r.provider === "openai" ? "Codex" : "Claude"}</span>
          {r.style === "handoff" && <span className="rounded-full bg-amber-500/10 px-2 py-0.5 font-medium text-amber-700 dark:text-amber-300" title="Sent in hand-off mode: it did not wait for answers">hand off mode</span>}
          {r.kind === "review" && <span className="rounded-full bg-violet-500/10 px-2 py-0.5 font-medium text-violet-700 dark:text-violet-300">second opinion · read-only</span>}
          {r.kind === "overflow" && <span className="rounded-full bg-amber-500/10 px-2 py-0.5 font-medium text-amber-700 dark:text-amber-300">took over from {r.provider === "openai" ? "Claude" : "Codex"}{r.auto ? " automatically" : ""}</span>}
          {r.switched && <span className="rounded-full bg-amber-500/10 px-2 py-0.5 font-medium text-amber-700 dark:text-amber-300" title={`Sent to ${r.switched.from}; ${r.provider === "openai" ? "Claude" : "Codex"} was at its usage limit until ${local(r.switched.until)}`}>{r.provider === "openai" ? "Claude at its limit: Codex answered" : "Codex at its limit: Claude answered"}</span>}
          {r.hookSkipped?.length ? <span className="rounded-full bg-muted px-2 py-0.5 font-medium" title={`Codex's automatic review decided instead, because other Codex hooks were found (the desk's hook needs the trust check skipped, which would skip it for them too):\n${r.hookSkipped.join("\n")}`}>no permission cards: other Codex hooks found</span> : null}
          {r.kind === "handover" && <span className="rounded-full bg-sky-500/10 px-2 py-0.5 font-medium text-sky-700 dark:text-sky-300">{r.from ? "handover from the earlier conversation" : "handover · nothing changed"}</span>}
          {r.startedAt && <span>started {local(r.startedAt)}</span>}
          {metaBits(r).length > 0 && <span className="text-muted-foreground/90">· {metaBits(r).join(" · ")}</span>}
          <StopButton r={r} />
        </div>
        <div key={r.status} className="animate-in fade-in slide-in-from-bottom-1 duration-500 motion-reduce:animate-none">{body}</div>
        {refused.length > 0 && (
          <Alert25 className="mt-3" title={`${refused.length} action${refused.length === 1 ? " was" : "s were"} refused by ${r.run ? "this turn's rules" : "the permission mode"}`}>
            <ul className="mt-1 space-y-1">
              {refused.map((x, i) => (
                <li key={i} className="flex flex-wrap items-center gap-x-2 gap-y-1 [overflow-wrap:anywhere]">
                  <span><span className="font-mono">{shortTool(x.tool)}</span> {x.what}</span>
                  {x.rule && !r.run && (
                    <Button type="button" size="xs" variant="outline" className="rounded-full" title={`Open Add permission with ${x.rule}`}
                      onClick={() => openPermission(x.rule)}>Allow this</Button>
                  )}
                </li>
              ))}
            </ul>
            <p className="mt-1">{r.run
              ? "This turn ran under the rules of the program that started it (the workbench's allowlist in implement.py), not the desk's, so Add permission does not change them."
              : "To allow one, use Add permission under the message box, then send the message again."}</p>
          </Alert25>
        )}
        {d?.stderr && r.status === "failed" && (
          <Collapsible1 className="mt-3" title="Error output" contentClassName="max-h-72 overflow-auto font-mono text-xs whitespace-pre-wrap text-red-700 dark:text-red-300">{d.stderr}</Collapsible1>
        )}
        {latest && <ReplyActions t={t} r={r} codex={codex} />}
        {steps.length > 0 && r.status !== "running" && (
          <Collapsible1 className="mt-3" title={`How it got there: ${d?.stepCount ?? steps.length} step${(d?.stepCount ?? steps.length) === 1 ? "" : "s"}`} contentClassName="max-h-[36rem] overflow-auto py-3">
            <Transcript steps={steps} from={d?.stepFrom || 0} />
          </Collapsible1>
        )}
      </div>
    </Rail>
  )
}

function ReplyActions({ t, r, codex }: { t: Thread; r: Request; codex: string | null }) {
  const [sent, setSent] = useState("")
  const claude = r.provider !== "openai"
  const review = !!codex && claude && r.status === "done" && r.kind !== "handover"
  const takeover = !!codex && !r.kind && !r.switched && r.status === "failed" && !!r.limited && !t.workbench && !r.overflowed
  const handover = r.status === "done" && r.kind !== "handover" && !t.workbench && !t.handoverTo && !t.active
  // Both providers at their limits in Hand off: the desk hands this reply to Claude after its reset time.
  const waiting = r.waitClaude && r.status === "failed" && !r.overflowed
    ? <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-amber-700 dark:text-amber-400">
        <span>Paused at the usage limit. Claude picks this up again by itself after its limit resets ({new Date(r.waitClaude).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}), unless you send something first.</span>
        <Button type="button" size="xs" variant="outline" disabled={sent === "noresume"} className="rounded-full"
          onClick={() => { setSent("noresume"); void cancelResume(r.id) }}>Do not resume</Button>
      </div>
    : null
  if (!review && !takeover && !handover) return waiting
  const row = (key: string, icon: ReactNode, label: string, act: () => void, note: string) => (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <Button type="button" size="xs" variant="outline" disabled={!!sent && sent !== "noresume"} className="gap-1 rounded-full" onClick={() => { setSent(key); act() }}>
        {icon} {label}
      </Button>
      <span className="text-xs text-muted-foreground">{note}</span>
    </div>
  )
  return (
    <div className="mt-3 flex flex-col gap-2">
      {waiting}
      {review && row("review", <MessagesSquare className="size-3" />, "Second opinion from Codex", () => void askReview(t.id),
        `Codex reviews this reply and its changes in a read-only sandbox${t.workbench ? "; the item's next turn sees what it said" : ""}.`)}
      {takeover && row("overflow", <Forward className="size-3" />, claude ? "Continue with Codex" : "Continue with Claude", () => void overflowReply(r.id),
        "The other model gets this conversation and checks what is already done before continuing.")}
      {handover && row("handover", <RefreshCcw className="size-3" />, "Start fresh with a handover", () => void startHandover(t.id),
        "Writes a short handover (goal, what's done, decisions, open items, next step) and starts a new conversation from it; this one is archived. For when the context is getting full.")}
    </div>
  )
}

// A running reply: its steps and the text being written, then the progress card and any question/permission cards
// last, so they sit at the bottom of the conversation where the reader already is.
function Live({ r, d, now, timeoutSeconds, bar }: { r: Request; d?: Detail; now: number; timeoutSeconds: number; bar: boolean }) {
  const steps = d?.steps || []
  const draft = d?.draft || ""
  return (
    <div className="flex flex-col gap-3">
      {steps.length > 0 && <Transcript steps={steps} from={d?.stepFrom || 0} live />}
      {draft && <div aria-live="off"><Markdown text={draft} draft /></div>}
      {bar && <LiveBar r={r} d={d} now={now} timeoutSeconds={timeoutSeconds} />}
      {r.background && <BackgroundJobs r={r} now={now} />}
      {r.asking?.length ? <AskCards asks={r.asking} /> : null}
    </div>
  )
}

// The reply is written, but Claude Code is still alive for background jobs it started (renders, servers). They may
// wake it again when they end; Stop background jobs ends them and settles the reply as it is.
function BackgroundJobs({ r, now }: { r: Request; now: number }) {
  const [sent, setSent] = useState(false)
  const bg = r.background!
  return (
    <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 px-3 py-2.5 text-sm">
      <p className="font-medium text-amber-800 dark:text-amber-300">
        Waiting on {bg.count} background job{bg.count === 1 ? "" : "s"}{bg.since ? ` since ${ago(bg.since, now).replace("just now", "under a minute ago")}` : ""}
      </p>
      <p className="mt-0.5 text-xs text-muted-foreground">The reply is written. Claude may carry on when a job ends.</p>
      <ul className="mt-1.5 flex flex-col gap-1 text-xs">
        {bg.jobs.map((j, i) => <li key={i} className="truncate font-mono" title={j.what}>{j.what}</li>)}
        {bg.count > bg.jobs.length && <li className="text-muted-foreground">and {bg.count - bg.jobs.length} more</li>}
      </ul>
      <Button type="button" size="xs" variant="outline" disabled={sent} className="mt-2 rounded-full"
        onClick={() => { setSent(true); void stopBackground(r.id) }}>{sent ? "Stopping…" : "Stop background jobs"}</Button>
    </div>
  )
}

// A working reply's progress: its latest step, how long it has run, its time left and step count. `label` names
// the turn and `stop` adds its Stop button (a workbench item's card shows the bar this way).
export function LiveBar({ r, d, now, timeoutSeconds, label = "Working", stop = false }: {
  r: Request; d?: Detail; now: number; timeoutSeconds: number; label?: string; stop?: boolean
}) {
  const steps = d?.steps || []
  const last = steps.length ? steps[steps.length - 1] : r.lastStep
  const startMs = r.startedAt ? Date.parse(r.startedAt) : now
  const used = Math.max(0, (now - startMs) / 1000)
  const left = Math.round((timeoutSeconds - used) / 60)
  return (
    <div className="rounded-xl bg-muted/60 px-3 py-2.5">
      <LabeledProgressIndicator label={stepText(last)} progress={timeoutSeconds > 0 ? used / timeoutSeconds : undefined} warn={timeoutSeconds > 0 && left <= 10} />
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <Button9 label={label} className="font-medium text-sky-700 dark:text-sky-300" />
        <span>{r.startedAt ? `${ago(r.startedAt, now).replace(" ago", "").replace("just now", "under a minute")} so far` : "starting"}</span>
        {timeoutSeconds > 0 && <span className={cn(left <= 10 && "font-medium text-amber-700 dark:text-amber-400")}>{left > 0 ? `${left} min left before it is stopped` : "at its time limit"}</span>}
        {d?.stepCount ? <span>{d.stepCount} steps</span> : null}
        {stop && <StopButton r={r} />}
      </div>
    </div>
  )
}

