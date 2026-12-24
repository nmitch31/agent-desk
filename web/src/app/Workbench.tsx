// The review workbench woven into the desk: its items in the conversation list, and for the open item its card (plan,
// steps, status, screenshots, self-checks and buttons) above the item's own desk conversation, where every Discuss,
// Implement and Adjust turn shows live. The message box under it discusses the step (no changes), adjusts a change
// that is waiting for your check, or, while a turn is working, adds to it.
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react"
import { useFollowBottom } from "./useFollowBottom"
import { ArrowLeft, ChevronDown, ChevronRight, ChevronUp, ExternalLink, ImagePlus } from "lucide-react"

import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { flash, saveWbItem, sendMessage, uploadImages } from "@/shared/actions"
import { useDetails, type Detail, type Request, type State, type Thread } from "@/shared/desk"
import {
  families, stepTitle, wbChoose, WB_STATUSES,
  type WbCurrent, type WbFamily, type WbLater, type WbPaused, type WbShot, type WbState, type WbWaiting,
} from "@/shared/workbench"
import { PIC_COUNT, PIC_TYPES, readPics, type Pic } from "./attach"
import { WorkdirContext } from "./lib"
import { usePromptReview } from "./usePromptReview"
import { AutoCodexSwitch, ModeToggle } from "./Composer"
import { LiveBar, MessageItem } from "./Message"
import Select10 from "./ui/select-10"
import Badge12 from "./ui/badge-12"
import { useImageMentions } from "./ImageMentions"
import Textarea14 from "./ui/textarea-14"

const SOURCE: Record<string, string> = { priority: "Your priority", data: "From the numbers", carried: "Carried over" }
const SYNC_SECONDS = 120

// ── the list ────────────────────────────────────────────────────────────────────────────────────
export function WorkbenchList({ wb, label, message, selected, onPick }: {
  wb: WbState | null; label: string; message: string; selected: string | null; onPick: (root: string) => void
}) {
  const [showDone, setShowDone] = useState(false)
  if (!wb) {
    return <div className="border-b px-4 py-3 text-xs text-muted-foreground"><b className="text-foreground">Workbench</b> · {message || "Loading…"}</div>
  }
  const fams = families(wb)
  const waiting = fams.filter((f) => f.waiting && f.group !== "done")
  const open = fams.filter((f) => !f.waiting && f.group === "open")
  const ongoing = fams.filter((f) => !f.waiting && f.group === "ongoing")
  const done = fams.filter((f) => f.group === "done")
  const section = (title: string, list: WbFamily[]) => list.length > 0 && (
    <div>
      <div className="px-4 pt-2 pb-1 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">{title} ({list.length})</div>
      {list.map((f) => <FamilyRow key={f.root} f={f} selected={f.root === selected} onPick={onPick} />)}
    </div>
  )
  return (
    <div className="border-b pb-2">
      <div className="flex items-center gap-2 px-4 pt-3 pb-1">
        <h2 className="text-sm font-semibold tracking-tight">Workbench</h2>
        <span className="text-xs text-muted-foreground">{label || wb.month}</span>
        {wb.busy && <Badge12 tone="sky" live className="ml-auto">working</Badge12>}
      </div>
      {section("Waiting for you", waiting)}
      {section("Open", open)}
      {section("Ongoing", ongoing)}
      {done.length > 0 && (
        <button type="button" onClick={() => setShowDone(!showDone)} className="flex w-full items-center gap-1 px-4 pt-2 pb-1 text-left text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
          {showDone ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />} Completed ({done.length})
        </button>
      )}
      {showDone && done.map((f) => <FamilyRow key={f.root} f={f} selected={f.root === selected} onPick={onPick} />)}
    </div>
  )
}

function FamilyRow({ f, selected, onPick }: { f: WbFamily; selected: boolean; onPick: (root: string) => void }) {
  return (
    <button type="button" aria-current={selected} onClick={() => onPick(f.root)}
      className={cn("relative flex w-full items-start gap-2 px-4 py-1.5 text-left text-[13px] outline-none hover:bg-muted/60 focus-visible:bg-muted/60", selected && "bg-muted")}>
      <span aria-hidden="true" className={cn("absolute inset-y-0 left-0 w-[3px]", f.waiting ? "bg-amber-500" : f.now ? "bg-sky-500" : "bg-transparent")} />
      <span className="w-9 shrink-0 font-mono text-[11.5px] text-muted-foreground">{f.root}</span>
      <span className="min-w-0 flex-1 leading-snug [overflow-wrap:anywhere]">{f.name}</span>
      <span className="shrink-0 text-[11px] text-muted-foreground">
        {f.paused ? <Badge12 tone="amber">paused</Badge12> : f.steps.length > 1 ? `${f.done}/${f.steps.length}` : f.group === "done" ? "done" : ""}
      </span>
    </button>
  )
}

// ── the item ────────────────────────────────────────────────────────────────────────────────────

const TURN: Record<string, string> = { implement: "Implementing", adjust: "Adjusting", discuss: "Discussing", log: "Writing the log entry", review: "Second opinion" }

export function WorkbenchItem({ wb, root, thread, threads, state, now, onBack }: {
  wb: WbState; root: string; thread: Thread | undefined; threads: Thread[]; state: State; now: number; onBack: () => void
}) {
  const fam = families(wb).find((f) => f.root === root)
  const month = state.workbench.month || "" // "2026-11", as conversations are tagged (wb.month is "November 2026")
  const parts = itemParts(fam, month, thread, threads, state)
  // The card shows the workbench's current item when it is this one; otherwise ask the workbench to open it (its
  // first unfinished step, else the last step), as clicking it in the old side list did.
  const cur = wb.current?.root === root ? wb.current : null
  const want = fam ? (fam.steps.find((s) => wb.waiting.some((w) => w.id === s.id)) || fam.steps.find((s) => s.own_group !== "done") || fam.steps[fam.steps.length - 1]) : null
  // Also move on when the current step is finished and a later one is still open (2026-12-18: P16g was approved in its
  // conversation, the workbench kept it current, so P16h's Implement never showed). Once per step, so picking a done
  // step from the card's step list stays put.
  const isDone = (id: string) => fam?.steps.find((s) => s.id === id)?.own_group === "done" && !wb.waiting.some((w) => w.id === id)
  const moveOn = !!cur && !!want && cur.id !== want.id && isDone(cur.id) && !isDone(want.id)
  const asked = useRef("")
  useEffect(() => {
    if ((!cur || moveOn) && want && !wb.busy && asked.current !== want.id) { asked.current = want.id; void wbChoose(want.id, "select") }
  }, [cur, want, moveOn, wb.busy])
  const waiting = cur ? wb.waiting.find((w) => w.id === cur.id) : undefined

  // One list across the item's parts (each message keeps its own part's conversation), loaded and paged as one.
  const joined = parts.length > 1 ? { ...parts[parts.length - 1], items: parts.flatMap((p) => p.items) } : parts[0]
  const [count, setCount] = useState(12)
  const details = useDetails(joined, count)
  const working = joined?.items.find((r) => r.status === "running")
  // The card folds to its one line while a turn works (its progress shows there) and opens again when it's done.
  const [cardOpen, setCardOpen] = useState(!working)
  const workingId = working?.id || ""
  useEffect(() => { setCardOpen(!workingId) }, [workingId])

  if (!fam) {
    return <Empty onBack={onBack}>That item is not in this month's workbench.</Empty>
  }
  const card = cur
    ? (cur.waiting && waiting ? <WaitingCard w={waiting} cur={cur} wb={wb} /> : <ItemCard i={cur} wb={wb} />)
    : <p className="text-sm text-muted-foreground">{wb.busy ? `The workbench is busy (${wb.busy}). This item's card opens when it's done.` : "Opening it…"}</p>
  const step = cur?.id || want?.id || root
  const shell = (
    <CardShell cur={cur} waiting={!!(cur?.waiting && waiting)} working={working} d={working ? details[working.id] : undefined} now={now}
      timeoutSeconds={working?.timeoutSeconds ?? state.timeoutSeconds} open={cardOpen} setOpen={setCardOpen}>
      {card}
    </CardShell>
  )
  return (
    <section aria-label={`Workbench item ${root}`} className="flex min-h-0 min-w-0 flex-1">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="shrink-0 border-b px-3 py-2.5 sm:px-5">
          <div className="flex items-start gap-2">
            <Button variant="ghost" size="icon-sm" className="-ml-1 md:hidden" onClick={onBack} aria-label="Back to the list"><ArrowLeft className="size-4" /></Button>
            <h1 className="min-w-0 flex-1 text-[17px] leading-snug font-semibold tracking-tight [overflow-wrap:anywhere]">
              <span className="mr-2 font-mono text-[14px] text-muted-foreground">{root}</span>{fam.name}
            </h1>
            <a href="/api/workbench/report" target="_blank" rel="noopener" className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground underline">Report <ExternalLink className="size-3" /></a>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span>Workbench · {wb.month}</span>
            {fam.steps.length > 1 && <span>{fam.steps.length} steps · {fam.done} done</span>}
            {thread && thread.usage.ctx > 0 && <span title="How much the item's conversation holds; past 150k tokens its next turn starts a new conversation (part 2)">conversation {Math.round(thread.usage.ctx / 1000)}k tokens</span>}
            {thread && thread.usage.cost > 0 && <span title="At API list prices; on a subscription nothing is billed per token">usage ${thread.usage.cost.toFixed(2)}</span>}
          </div>
        </header>
        <Notes wb={wb} />
        <ItemThread parts={parts} joined={joined} details={details} count={count} setCount={setCount} state={state} now={now}
          bottom={shell} />
        <ItemComposer key={month + ":" + root} root={root} month={month} state={state} step={step} routes={!!wb.say_routes} waiting={!!(cur?.waiting && waiting)} visual={!!waiting?.visual} busy={!!wb.busy} thread={thread} discussing={wb.discussing.includes(step)} planning={!!wb.planning?.includes(step)} />
      </div>
    </section>
  )
}

// The card's frame, at the end of the conversation under the newest turn (it scrolls with it): one line naming the
// step (click to fold or open), the working turn's progress bar with its Stop button, then the card itself.
function CardShell({ cur, waiting, working, d, now, timeoutSeconds, open, setOpen, children }: {
  cur: WbCurrent | null; waiting: boolean; working: Request | undefined; d: Detail | undefined; now: number; timeoutSeconds: number
  open: boolean; setOpen: (v: boolean) => void; children: ReactNode
}) {
  const turn = working ? `${TURN[working.run?.kind || ""] || "Working"}${working.provider === "openai" ? " (Codex)" : ""}` : ""
  return (
    <div className={"mt-1 mb-4 rounded-2xl border bg-card shadow-xs"}>
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open}
        className="flex w-full items-center gap-2 px-4 py-2 text-left text-[13px]">
        {open ? <ChevronDown className="size-4 shrink-0 text-muted-foreground" /> : <ChevronUp className="size-4 shrink-0 text-muted-foreground" />}
        <span className="min-w-0 flex-1 truncate">
          {cur ? <><span className="mr-1.5 font-mono text-xs text-muted-foreground">{cur.id}</span><span className="font-medium">{cur.title}</span></> : <span className="text-muted-foreground">The item's card</span>}
        </span>
        {working ? <Badge12 tone="sky" live>{turn}</Badge12>
          : waiting ? <Badge12 tone="amber">Waiting for you</Badge12>
          : cur?.paused ? <Badge12 tone="amber">Paused</Badge12> : null}
        <span className="hidden shrink-0 text-xs text-muted-foreground sm:inline">{open ? "Fold" : "Open the card"}</span>
      </button>
      {working && <div className="px-3 pb-2"><LiveBar r={working} d={d} now={now} timeoutSeconds={timeoutSeconds} label={turn} stop /></div>}
      {open && <div className="px-4 pb-4">{children}</div>}
    </div>
  )
}

function Empty({ children, onBack }: { children: ReactNode; onBack: () => void }) {
  return (
    <section className="flex flex-1 flex-col items-center justify-center p-8 text-center text-sm text-muted-foreground">
      <button type="button" onClick={onBack} className="mb-4 text-xs underline md:hidden">Back to the list</button>
      {children}
    </section>
  )
}

function Notes({ wb }: { wb: WbState }) {
  const notes: { tone: string; text: ReactNode }[] = []
  if (wb.stale) notes.push({ tone: "bad", text: <><b>The workbench is running older code.</b> Close its window (the black one), then double-click agent_desk.cmd. Everything you decided is saved.</> })
  if (wb.error) notes.push({ tone: "bad", text: <><b>The workbench stopped.</b> {wb.error}</> })
  if (wb.finished) notes.push({ tone: "good", text: <><b>This month's review is closed.</b> Double-click agent_desk.cmd for the new month.</> })
  if (wb.busy) notes.push({ tone: "busy", text: wb.busy })
  if (wb.error_note) notes.push({ tone: "bad", text: wb.error_note })
  if (wb.pause_note) notes.push({ tone: "wait", text: wb.pause_note })
  if (wb.notice) notes.push({ tone: "good", text: wb.notice })
  if (!notes.length) return null
  const tones: Record<string, string> = {
    bad: "bg-red-500/10 text-red-800 dark:text-red-200", good: "bg-emerald-500/10 text-emerald-800 dark:text-emerald-200",
    wait: "bg-amber-500/10 text-amber-900 dark:text-amber-200", busy: "bg-sky-500/10 text-sky-900 dark:text-sky-200",
  }
  return (
    <div className="shrink-0 space-y-1 border-b px-3 py-2 sm:px-5">
      {notes.map((n, i) => <div key={i} className={cn("rounded-lg px-3 py-1.5 text-[13px] leading-snug", tones[n.tone])}>{n.text}</div>)}
    </div>
  )
}

// Every desk conversation an item has had, oldest first: past FRESH_AT tokens the workbench starts a new one
// ("part 2") for the item's next turn, and the page shows them all as one stream (the earlier parts were hidden,
// so a step's finished summary vanished once its log entry turn opened part 2). A part is a conversation tagged with
// this month and one of the item's steps; the workbench's current conversation for the item is always the last.
function itemParts(fam: WbFamily | undefined, month: string, current: Thread | undefined, threads: Thread[], state: State): Thread[] {
  if (!fam) return current ? [current] : []
  const ids = new Set([fam.root, ...fam.steps.map((s) => s.id)])
  const earlier = threads.filter((t) => {
    const m = state.meta?.[t.id]?.workbench
    return t.id !== current?.id && !!m && m.month === month && ids.has(m.item)
  }).sort((a, b) => String(a.first.at).localeCompare(String(b.first.at)))
  return current ? [...earlier, current] : earlier
}

// The item's desk conversations (all its parts), newest at the bottom and followed there like any conversation;
// the card comes last, under the newest turn.
function ItemThread({ parts, joined, details, count, setCount, state, now, bottom }: {
  parts: Thread[]; joined: Thread | undefined; details: Record<string, Detail>; count: number; setCount: (n: number) => void
  state: State; now: number; bottom: ReactNode
}) {
  const thread = joined
  const partOf = new Map(parts.flatMap((p, n) => p.items.map((r) => [r.id, { t: p, n }] as const)))
  const { scrollRef, stick, onScroll } = useFollowBottom(true)
  const items = thread ? thread.items.slice(-count) : []
  const startAt = thread ? thread.items.length - items.length : 0
  return (
    <div ref={scrollRef} onScroll={onScroll}
      className="wm-scroll min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[860px] px-3 pt-5 pb-2 sm:px-6">
        {!thread && <p className="mb-4 text-sm text-muted-foreground">No conversation yet. Type below to discuss this step, or use the card's buttons. Every turn for this item (all its steps) lands here.</p>}
        {thread && startAt > 0 && (
          <div className="mb-4 flex items-center justify-center gap-2 text-xs">
            <Button size="xs" variant="outline" className="rounded-full" onClick={() => { stick.current = false; setCount(count + 10) }}>Show {Math.min(10, startAt)} earlier turn{startAt === 1 ? "" : "s"}</Button>
            <span className="text-muted-foreground">{startAt} earlier hidden</span>
          </div>
        )}
        {thread && (
          <WorkdirContext.Provider value={state.projects.find((p) => p.id === thread.project)?.path || state.workdir}>
            {items.map((r, i) => {
              const part = partOf.get(r.id) || { t: thread, n: 0 }
              const starts = part.n > 0 && (i === 0 || partOf.get(items[i - 1].id)?.n !== part.n)
              return (
                <Fragment key={r.id}>
                  {starts && (
                    <div role="separator" className="my-5 flex items-center gap-3 text-xs text-muted-foreground">
                      <span className="h-px flex-1 bg-border" />
                      <span className="max-w-[80%] text-center" title="The conversation before this got past 150k tokens, so the workbench started a fresh one; it began with the item's rules and brief again">
                        Part {part.n + 1}: a fresh conversation from here (the one above got long)
                      </span>
                      <span className="h-px flex-1 bg-border" />
                    </div>
                  )}
                  {/* The working turn's progress bar is in the card (the user, 2026-12-17). */}
                  <MessageItem t={part.t} r={r} d={details[r.id]} now={now} timeoutSeconds={state.timeoutSeconds} codex={state.codex}
                    slots={state.maxParallel} index={startAt + i} latest={startAt + i === thread.items.length - 1} bar={false} />
                </Fragment>
              )
            })}
          </WorkdirContext.Provider>
        )}
        {bottom}
      </div>
    </div>
  )
}

// Discuss (no changes), Adjust (a fix commit on a change waiting for your check), or, while a turn works, add to it.
// Under the box, the item's own settings, as in any conversation: Careful / Hand off, Auto Codex and the model.
function ItemComposer({ root, month, state, step, routes, waiting, visual, busy, thread, discussing, planning }: {
  root: string; month: string; state: State; step: string; routes: boolean; waiting: boolean; visual: boolean; busy: boolean; thread: Thread | undefined; discussing: boolean; planning: boolean
}) {
  const key = `desk-wb-draft:${root}`
  const item = state.wbItems?.[`${month}:${root}`]
  const [text, setTextState] = useState(() => { try { return localStorage.getItem(key) || "" } catch { return "" } })
  const setText = (v: string) => { setTextState(v); try { if (v.trim()) localStorage.setItem(key, v); else localStorage.removeItem(key) } catch { /* private window */ } }
  const [sending, setSending] = useState(false)
  // Pictures: pasted, dropped or picked, as in the main message box.
  const [pics, setPics] = useState<Pic[]>([])
  const fileRef = useRef<HTMLInputElement>(null)
  const addFiles = async (files: File[]) => {
    const images = files.filter((f) => f.type.startsWith("image/"))
    if (!images.length) return
    const { pics: more, problem } = await readPics(images, pics.length)
    if (more.length) setPics([...pics, ...more])
    if (problem) flash(problem)
  }
  const boxRef = useRef<HTMLTextAreaElement>(null)
  const mentions = useImageMentions(boxRef, text, setText, pics, setPics)
  const clearPics = () => { for (const p of pics) URL.revokeObjectURL(p.url); setPics([]) }
  // Only a Claude turn takes messages mid-run; while a Codex second opinion works, Discuss and Adjust queue behind it.
  const working = thread?.items.find((r) => r.status === "running" && r.provider !== "openai")
  const prompt = usePromptReview(!!item?.improve, async improve =>
    !!(await saveWbItem(month, root, { improve }))?.ok, text, sending, thread ? { thread: thread.id } : {})
  const [action, setAction] = useState<"steer" | "say" | "wrong">("say")
  const [target, setTarget] = useState("")
  const destination = [step, thread?.id, working?.id].join(":")
  const go = async (how: typeof action, reviewed?: string) => {
    const body = (reviewed ?? text).trim()
    if (!body || sending) return false
    if (reviewed === undefined && prompt.active) {
      setAction(how)
      setTarget(destination)
      void prompt.generate()
      return false
    }
    if (reviewed !== undefined && (target !== destination || (how === "wrong" && busy))) return false
    setSending(true)
    try {
      const attach = pics.map(({ name, type, data }) => ({ name, type, data }))
      let res
      if (how === "steer") res = await sendMessage(body, working!.model, thread!.id, "", attach)
      else {
        // Discuss and Adjust are started by the workbench: the pictures go to the desk first, then by name.
        const uploaded = attach.length ? await uploadImages(attach) : []
        if (!uploaded) return false
        res = await wbChoose(step, how, body, uploaded)
      }
      if (res?.ok) { setText(""); clearPics() }
      return !!res?.ok
    } finally { setSending(false) }
  }
  const label = working
    ? `Add to the working ${working.run?.kind && working.run.kind !== "chat" ? working.run.kind : "reply"}: it reads this after its current step`
    : routes ? `Message ${step}: ask, plan, or tell it what to do`
    : waiting ? `Discuss ${step}, or describe what to adjust` : `Discuss ${step}: research and plan only, nothing changes`
  return (
    <form onSubmit={(e) => { e.preventDefault(); void go(working ? "steer" : "say") }}
      className="shrink-0 border-t bg-background/95 px-3 pt-3 pb-3 backdrop-blur sm:px-5">
      <label htmlFor="wb-text" className={cn("mb-1.5 block text-xs", working ? "font-medium text-sky-700 dark:text-sky-300" : "text-muted-foreground")}>{label}</label>
      {mentions.previews}
      <div className="relative">
        {mentions.menu}
        <Textarea14 id="wb-text" ref={boxRef} value={text} {...mentions.input}
        onPaste={(e) => { const files = [...e.clipboardData.files]; if (files.some((f) => f.type.startsWith("image/"))) { e.preventDefault(); void addFiles(files) } }}
        onDragOver={(e) => { if ([...e.dataTransfer.items].some((x) => x.kind === "file")) e.preventDefault() }}
        onDrop={(e) => { if (e.dataTransfer.files.length) { e.preventDefault(); void addFiles([...e.dataTransfer.files]) } }}
        placeholder={working ? "Correct it, add a detail, or change the plan while it works."
          : routes ? (waiting ? "Ask about it, or say what should change: it makes the change when you tell it to." : "Ask, plan, or tell it to go ahead: it works out which you mean.")
          : waiting ? (visual ? "Ask about it, or say what should change, e.g. 'Make the buttons smaller on a phone.'" : "Ask about it, or say what's wrong.")
          : "Ask about the plan, change it, or tell it something to remember."}
        onKeyDown={(e) => { if (!mentions.keyDown(e) && e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void go(working ? "steer" : "say") } }} />
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <input ref={fileRef} type="file" accept={PIC_TYPES.join(",")} multiple hidden onChange={(e) => { void addFiles([...(e.target.files || [])]); e.target.value = "" }} />
        <Button type="button" variant="outline" size="xs" className="gap-1 rounded-full" disabled={pics.length >= PIC_COUNT}
          title="Attach screenshots (or paste or drop them into the box)" onClick={() => fileRef.current?.click()}>
          <ImagePlus className="size-3.5" /> Image
        </Button>
        <ModeToggle mode={item?.style === "handoff" ? "handoff" : "careful"} resetKey={key}
          save={(m) => saveWbItem(month, root, { style: m }).then((res) => !!res?.ok)}
          careful={`${root} in Careful mode: its turns can stop and ask you (question cards). Applies from its next turn.`}
          handoff={`${root} in Hand off mode: its turns never stop to ask; they make the cautious choice and list what needs you, with no time limit. Approve, Tested/Confirmed and Undo still wait for you. Applies from its next turn.`} />
        <AutoCodexSwitch state={state} />
        {prompt.toggle}
        {prompt.review(body => go(action, body), action === "wrong" ? "Adjust" : action === "steer" ? "Send now" : routes ? "Send" : "Discuss")}
        <Select10 label="Model" value={item?.model || "default"} onValueChange={(v) => void saveWbItem(month, root, { model: v === "default" ? "" : v })}
          groups={[{ label: "Workbench", options: [{ value: "default", label: "Workbench default" }] },
            { label: "Claude (Claude Code)", options: Object.entries(state.models).filter(([v]) => (state.providers[v] || "claude") === "claude").map(([value, label]) => ({ value, label })) }]}
          title={`The Claude model ${root}'s next turns run on (every step and part). Auto Codex takes over at Claude's usage limit.`} />
        {discussing && !working && <span className="text-xs text-muted-foreground">{planning ? "A plan is being made for this step." : "A discussion turn is queued for this step."}</span>}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {working ? (
            <Button type="submit" disabled={!text.trim() || sending} className="rounded-full px-4">{prompt.active ? "Improve prompt" : "Send now"}</Button>
          ) : routes ? (
            <Button type="submit" disabled={!text.trim() || sending} className="rounded-full px-4"
              title="The agent reads your message like any conversation: a question or plan gets an answer (and an updated plan); telling it to do the work or change it starts that">{prompt.active ? "Improve prompt" : "Send"}</Button>
          ) : (<>
            {waiting && (
              <Button type="button" variant="outline" disabled={!text.trim() || sending || busy} className="rounded-full px-4"
                title="Any change to this step, a fix or not: the agent makes one follow-up commit on dev for what you describe, then it waits for your check again"
                onClick={() => void go("wrong")}>Adjust</Button>
            )}
            <Button type="submit" disabled={!text.trim() || sending} className="rounded-full px-4" title="Research and planning only: it can update the plan and your standing notes, never the theme">Discuss</Button>
          </>)}
        </div>
      </div>
    </form>
  )
}

// ── the card ────────────────────────────────────────────────────────────────────────────────────
function Field({ label, text }: { label: string; text?: string | null }) {
  if (!text) return null
  return (
    <div className="mt-3">
      <div className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">{label}</div>
      <p className="mt-0.5 text-[13.5px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">{text}</p>
    </div>
  )
}

function LaterList({ label, later }: { label: string; later?: WbLater[] }) {
  if (!later?.length) return null
  return (
    <div className="mt-3">
      <div className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">{label}</div>
      <ul className="mt-0.5 list-disc space-y-0.5 pl-5 text-[13.5px]">{later.map((c, i) => <li key={i}><b>{c.when}:</b> {c.what}</li>)}</ul>
    </div>
  )
}

function Tags({ children }: { children: ReactNode }) { return <div className="flex flex-wrap items-center gap-1.5">{children}</div> }

function Btn({ children, onClick, tone = "outline", disabled, title }: { children: ReactNode; onClick: () => void; tone?: "go" | "ok" | "outline" | "ghost"; disabled?: boolean; title?: string }) {
  const cls = tone === "go" ? "bg-sky-600 text-white hover:bg-sky-700" : tone === "ok" ? "bg-emerald-600 text-white hover:bg-emerald-700" : ""
  return <Button type="button" size="sm" variant={tone === "ghost" ? "ghost" : tone === "outline" ? "outline" : "default"} className={cn("rounded-full", cls)} disabled={disabled} title={title} onClick={onClick}>{children}</Button>
}

function Steps({ wb, id }: { wb: WbState; id: string }) {
  const me = wb.index.find((x) => x.id === id)
  if (!me || !me.family) return null
  const steps = wb.index.filter((x) => x.family === me.family).sort((a, b) => a.step - b.step)
  return (
    <div className="mt-3">
      <div className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">Steps of “{me.family_title}”</div>
      <ol className="mt-1 space-y-0.5 text-[13px]">
        {steps.map((x) => {
          const text = <>Step {x.step} · <span className="font-mono">{x.id}</span> · {stepTitle(x)} <span className={cn("text-muted-foreground", x.own_group === "done" && "text-emerald-700 dark:text-emerald-400")}>({x.status.replace(/ · Now$/, "")})</span></>
          return <li key={x.id}>{x.id === id ? <span className="font-semibold">{text}</span>
            : <button type="button" disabled={!!wb.busy} onClick={() => void wbChoose(x.id, "select")} className="text-left underline-offset-2 hover:underline disabled:no-underline">{text}</button>}</li>
        })}
      </ol>
    </div>
  )
}

function StatusPicker({ i, busy }: { i: WbCurrent; busy: boolean }) {
  const row = i.row ? `Changes row ${i.row.row} “${i.row.title}” in your Priorities tab${i.row.shared.length ? ` (shared with ${i.row.shared.join(", ")}, so they change too)` : ""}.`
    : "It has no row in your Priorities tab yet: picking a status adds one."
  return (
    <div className="mt-4 rounded-xl border bg-muted/30 p-3">
      <div className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">Status</div>
      <div className="mt-1.5 flex flex-wrap gap-1">
        {WB_STATUSES.map((x) => (
          <button key={x} type="button" disabled={x === i.status || busy} onClick={() => void wbChoose(i.id, "status", x)}
            className={cn("rounded-full border px-2.5 py-0.5 text-xs", x === i.status ? "border-foreground bg-foreground text-background" : "hover:bg-muted disabled:opacity-50")}>{x}</button>
        ))}
      </div>
      <p className="mt-1.5 text-xs text-muted-foreground">{row}</p>
    </div>
  )
}

function Paused({ p, id, busy }: { p: WbPaused | null; id: string; busy: boolean }) {
  if (!p) return null
  const fix = p.kind === "fix"
  const at = p.at ? new Date(p.at).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" }) : ""
  const why = p.stopped ? "You stopped it in the desk." : p.reason ? `Resuming it didn't work (${p.reason.slice(0, 300)}), so the work is set aside again.`
    : `The Claude usage limit was reached${p.resets ? ` (it resets ${p.resets})` : ""}${at ? `, ${at}` : ""}.`
  if (p.kind === "log") return (
    <div className="mt-3 rounded-xl bg-amber-500/10 p-3 text-[13px] text-amber-950 dark:text-amber-100">
      <b>Approval paused while writing the Full Update Log entry.</b> {why} Nothing was changed: the change is still waiting, with no entry yet.
      <div className="mt-2 flex flex-wrap gap-2">
        <Btn tone="go" disabled={busy} onClick={() => void wbChoose(id, "resume")}>Write the entry again</Btn>
      </div>
      <p className="mt-1.5 text-xs opacity-80">This approves the change once the entry is written. You can also Adjust or Undo it instead.</p>
    </div>
  )
  return (
    <div className="mt-3 rounded-xl bg-amber-500/10 p-3 text-[13px] text-amber-950 dark:text-amber-100">
      <b>{fix ? "Adjustment paused" : "Paused partway through"}.</b> {why} Nothing was pushed: the unfinished work is set aside safely.
      {fix && p.feedback && <Field label="Your request" text={p.feedback} />}
      <div className="mt-2 flex flex-wrap gap-2">
        <Btn tone="go" disabled={busy} onClick={() => void wbChoose(id, "resume")}>Resume</Btn>
        <Btn disabled={busy} onClick={() => void wbChoose(id, "discard")}>Discard and start over</Btn>
      </div>
      <p className="mt-1.5 text-xs opacity-80">Resume puts the unfinished work back and the agent carries on in this conversation. Discard throws that work away and runs {fix ? "your request" : "this change"} again from the beginning.</p>
    </div>
  )
}

function ItemCard({ i, wb }: { i: WbCurrent; wb: WbState }) {
  const busy = !!wb.busy
  if (i.built) return <BuiltCard i={i} wb={wb} />
  const code = i.decision === "code"
  const other = !["code", "draft", "skipped"].includes(i.decision)
  const at = i.plan_updated ? new Date(i.plan_updated * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : ""
  return (
    <div>
      <Tags>
        <Badge12 tone={code || i.needs_plan ? "sky" : other ? "neutral" : "violet"}>{code ? "Website change" : i.needs_plan ? (i.planning ? "Planning…" : "Needs a plan") : other ? "No agent work" : "Recommendation"}</Badge12>
        <span className="font-mono text-xs">{i.id}</span>
        <Badge12 tone="neutral">{SOURCE[i.source] || "Item"}</Badge12>
        {i.part && <Badge12 tone="neutral">{i.part}</Badge12>}
        {i.skipped && <Badge12 tone="amber">Skipped for now</Badge12>}
      </Tags>
      <h2 className="mt-2 text-[16px] leading-snug font-semibold">{i.title}</h2>
      {i.discussion && <div className="mt-2 rounded-lg bg-emerald-500/10 px-3 py-1.5 text-[13px] text-emerald-900 dark:text-emerald-100"><b>Plan updated{at ? ` at ${at}` : ""}</b> from your discussion: {i.discussion}</div>}
      <Paused p={i.paused} id={i.id} busy={busy} />
      <Steps wb={wb} id={i.id} />
      <Field label={code ? "What it will change" : "What to do"} text={i.what} />
      <Field label="Why" text={i.why} />
      <Field label="Likely effect" text={i.effect} />
      <Field label="Risk" text={i.risk} />
      <Field label={code ? "How you'll check it (after it's on dev)" : "How to check it"} text={i.check} />
      {code && <LaterList label="Later checks (go to your Priorities tab)" later={i.check_later} />}
      {i.draft && <div className="mt-3 rounded-lg border-l-2 border-violet-400 bg-violet-500/5 px-3 py-2 text-[13.5px] whitespace-pre-wrap">{i.draft}</div>}
      {(i.back_check || i.technical) && (
        <details className="mt-3 text-[13.5px]"><summary className="cursor-pointer text-xs font-medium text-muted-foreground">More detail</summary>
          <Field label="Has this been done before?" text={i.back_check} /><Field label="Technical" text={i.technical} /></details>
      )}
      <StatusPicker i={i} busy={busy} />
      {!busy && i.actionable && !i.paused && (
        <>
          {/* A step that still needs a plan (the workbench's needs_plan): no "Implemented successfully", which would mark
              it Done before anything was planned or built; Discuss comes first (2026-12-15, P16c). */}
          <div className="mt-4 flex flex-wrap gap-2">
            {!i.needs_plan && <Btn tone="go" onClick={() => void wbChoose(i.id, code ? "go" : "done")}>{code ? "Implement" : "Implemented successfully"}</Btn>}
            {!i.skipped && <Btn onClick={() => void wbChoose(i.id, "skip")}>Skip</Btn>}
          </div>
          <p className="mt-1.5 text-xs text-muted-foreground">
            {i.needs_plan ? (i.planning ? <><b>A plan is being made for this step</b> (started automatically, in the conversation below); Implement appears once the plan is a website change.</>
              : <><b>No plan yet</b>: the workbench plans it by itself when you open it or approve the step before it, or tell the agent below what this step should do. Implement appears once the plan is a website change.</>)
              : code ? "Implement makes the change on dev, in the conversation below (you can add to it while it works); you then approve it here."
              : "Click “Implemented successfully” once you've done it: it's marked Done in your Priorities tab."} Skip = not right now: it stays in your list.{!i.needs_plan && " To change the plan first, discuss it in the box below."}
          </p>
        </>
      )}
    </div>
  )
}

function BuiltCard({ i, wb }: { i: WbCurrent; wb: WbState }) {
  const b = i.built!
  const busy = !!wb.busy
  const commits = b.steps.filter((s) => s.sha).length
  return (
    <div>
      <Tags><Badge12 tone="sky">Website change</Badge12><span className="font-mono text-xs">{i.id}</span><Badge12 tone="neutral">{SOURCE[i.source] || "Item"}</Badge12>{i.part && <Badge12 tone="neutral">{i.part}</Badge12>}</Tags>
      <h2 className="mt-2 text-[16px] leading-snug font-semibold">{i.title}</h2>
      {b.tested ? <div className="mt-2 rounded-lg bg-emerald-500/10 px-3 py-1.5 text-[13px]"><b>Tested/Confirmed</b> {b.tested === "agent" ? "by the agent" : "by you"}</div>
        : b.later ? <div className="mt-2 text-[13px] text-muted-foreground">Check it later: it's in your Priorities tab.</div> : null}
      <Steps wb={wb} id={i.id} />
      <div className="mt-3">
        <div className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">What was built, in order ({commits} commit{commits === 1 ? "" : "s"} on dev)</div>
        <ol className="mt-1 list-decimal space-y-1 pl-5 text-[13.5px]">
          {b.steps.length ? b.steps.map((s, n) => (
            <li key={n}>{n === 0 && !s.feedback ? <><b>First version:</b> {s.subject} <code className="text-xs text-muted-foreground">{s.sha}</code></>
              : <><b>You asked:</b> {s.feedback}<br />{s.sha ? <><b>Changed:</b> {s.subject} <code className="text-xs text-muted-foreground">{s.sha}</code></> : <span className="text-muted-foreground">No change made: {s.note}</span>}</>}</li>
          )) : <li className="text-muted-foreground">No commits recorded.</li>}
        </ol>
      </div>
      {b.visual && b.shots.length > 0 && <Shots shots={b.shots} state="done" />}
      <LaterList label="Later checks (go to your Priorities tab)" later={i.check_later} />
      <details className="mt-3 text-[13.5px]"><summary className="cursor-pointer text-xs font-medium text-muted-foreground">The plan it started from</summary>
        <Field label="What it set out to change" text={i.what} /><Field label="Why" text={i.why} /><Field label="Likely effect" text={i.effect} />
        <Field label="Risk" text={i.risk} /><Field label="How to check it" text={i.check} /><Field label="Has this been done before?" text={i.back_check} /><Field label="Technical" text={i.technical} />
      </details>
      <StatusPicker i={i} busy={busy} />
      {!busy && (
        <>
          <div className="mt-4 flex flex-wrap gap-2">
            {b.reopenable && <Btn onClick={() => void wbChoose(i.id, "reopen")}>Adjust again</Btn>}
            <Btn onClick={() => void wbChoose(i.id, "next")}>Add a step</Btn>
          </div>
          <p className="mt-1.5 text-xs text-muted-foreground">
            {b.reopenable && <><b>Adjust again</b>: more changes to this same change: it goes back to waiting for your check. </>}
            <b>Add a step</b>: new work on this item that isn't listed yet. Steps the agent already named are added for you.
          </p>
        </>
      )}
    </div>
  )
}

function WaitingCard({ w, cur, wb }: { w: WbWaiting; cur: WbCurrent; wb: WbState }) {
  const busy = !!wb.busy
  const t = new Date(w.pushed_at * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
  const synced = w.self?.state === "passed" || w.shots_state === "done" || Date.now() / 1000 - w.pushed_at > SYNC_SECONDS
  return (
    <div>
      <Tags><span className="font-mono text-xs">{w.id}</span><Badge12 tone="amber">{w.later ? "Check later" : `Waiting for your ${w.visual ? "approval" : "check"}`}</Badge12></Tags>
      <h2 className="mt-2 text-[16px] leading-snug font-semibold">{w.title}</h2>
      {w.later && <p className="mt-2 text-[13px] text-muted-foreground">You chose “Check it later”. It's still waiting for you whenever you're ready; Adjust changes the latest version.</p>}
      <Paused p={w.paused} id={w.id} busy={busy} />
      <div className={cn("mt-2 rounded-lg px-3 py-1.5 text-[13px]", synced ? "bg-emerald-500/10" : "bg-sky-500/10")}>
        Pushed to dev at {t}. {synced ? "Ready to check: " : "Shopify is picking it up (usually under 2 minutes), then "}
        <a href={w.preview} target="_blank" rel="noopener" className="font-medium underline">open the preview</a>
      </div>
      <Steps wb={wb} id={w.id} />
      {w.visual && <Shots shots={w.shots} state={w.shots_state || "waiting"} />}
      {w.self && (
        <div className="mt-3">
          <div className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">The agent's own check{w.self.state === "running" ? " (running…)" : ""}</div>
          <ul className="mt-1 space-y-0.5 text-[13px]">
            {w.self.results.length ? w.self.results.map((r, n) => <li key={n} className={/: passed$/.test(r) ? "text-emerald-700 dark:text-emerald-400" : "text-red-700 dark:text-red-400"}>{r}</li>)
              : <li className="text-muted-foreground">Checking the preview…</li>}
          </ul>
        </div>
      )}
      <Field label={w.visual ? "Also check" : "How to check it"} text={w.check} />
      <LaterList label="Later checks (go to your Priorities tab)" later={w.check_later} />
      {w.fixes.length > 0 && (
        <div className="mt-3">
          <div className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">Fixes so far</div>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-[13px]">{w.fixes.map((f, n) => <li key={n}>{f.feedback}{f.note && <span className="text-muted-foreground"> (no change: {f.note})</span>}</li>)}</ul>
        </div>
      )}
      <StatusPicker i={cur} busy={busy} />
      <div className="mt-4 flex flex-wrap gap-2">
        <Btn tone="ok" disabled={busy} onClick={() => void wbChoose(w.id, "confirm")}>{w.visual ? "Approve" : "Tested/Confirmed"}</Btn>
        {w.visual && <Btn disabled={busy} onClick={() => void wbChoose(w.id, "undo")}>Undo</Btn>}
        {!w.later && <Btn tone="ghost" disabled={busy} onClick={() => void wbChoose(w.id, "later")}>Check it later</Btn>}
        <Btn tone="ghost" disabled={busy} onClick={() => void wbChoose(w.id, "next")}>Add a step</Btn>
      </div>
      <p className="mt-1.5 text-xs text-muted-foreground">{wb.say_routes ? <>To change anything about it, say so in the box below: the agent makes one follow-up commit in this conversation. A question just gets an answer.</> : <>To change anything about it (a fix or not), describe it in the box below and click <b>Adjust</b>: the agent makes one follow-up commit in this conversation. Discuss only plans, it never changes the site.</>}</p>
    </div>
  )
}

function Shots({ shots, state }: { shots: WbShot[]; state: string }) {
  if (state !== "done") {
    return <p className="mt-3 text-[13px] text-muted-foreground">{state === "running" ? "Taking screenshots of the live site and the preview (about a minute)…" : "Screenshots come once Shopify has the change…"}</p>
  }
  const src = (f: string) => `/api/workbench/shot?f=${encodeURIComponent(f)}`
  const img = (f: string | undefined, label: string) => f
    ? <a href={src(f)} target="_blank" rel="noopener"><img src={src(f)} alt={label} loading="lazy" className="w-full rounded-lg border" /></a>
    : <div className="rounded-lg border border-dashed p-4 text-center text-xs text-muted-foreground">No {label.toLowerCase()} screenshot</div>
  const adds = shots.length > 0 && shots.every((r) => !("live" in r))
  return (
    <div className="mt-3">
      <div className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">{adds ? "The addition (preview)" : "Before (live site) / after (preview)"}</div>
      {shots.map((r, n) => (
        <div key={n} className="mt-2">
          <div className="mb-1 text-xs text-muted-foreground">{r.device === "mobile" ? "Phone" : "Computer"} · {r.path}{r.error && ` (${r.error.slice(0, 120)})`}</div>
          <div className={cn("grid gap-2", "live" in r ? (r.device === "mobile" ? "grid-cols-2 sm:max-w-md" : "grid-cols-1 sm:grid-cols-2") : r.device === "mobile" ? "max-w-[220px]" : "")}>
            {"live" in r && <figure>{img(r.live, "Live")}<figcaption className="mt-0.5 text-center text-[11px] text-muted-foreground">Live now</figcaption></figure>}
            <figure>{img(r.preview, "Preview")}<figcaption className="mt-0.5 text-center text-[11px] text-muted-foreground">{"live" in r ? "With the change" : "The new part, on the preview"}</figcaption></figure>
          </div>
        </div>
      ))}
      <p className="mt-1 text-[11px] text-muted-foreground">Click a screenshot to open it full size.</p>
    </div>
  )
}
