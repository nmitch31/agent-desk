// Computer use (the user, 2026-12-30): the strip above a Computer conversation. It shows the mode switch, a red "in
// control" bar with a big Stop while a reply is working, the latest screenshot, and a step-by-step replay of every
// screenshot saved on this computer (with a video export and a delete button).
import { useEffect, useState } from "react"
import { Ban, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Download, Film, MonitorPlay, Pause, Play, Square, Trash2 } from "lucide-react"

import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import type { ComputerMode, Thread } from "@/shared/desk"
import { clearComputer, makeComputerVideo, saveComputerBlock, saveComputerMode, saveComputerScreen, stopRequest } from "@/shared/actions"

interface Step { at: string; shot?: number; note?: string; window?: string; action?: string; error?: string; why?: string }
interface Info { mode: ComputerMode; screen: number; steps: Step[]; shots: number; last: number; video: boolean }
interface ScreenInfo { index: number; width: number; height: number; x: number; y: number; primary: boolean }

// The screens on this computer, fetched once per page load.
let screensOnce: Promise<ScreenInfo[]> | null = null
const loadScreens = () => (screensOnce ||= fetch("/api/computer/screens", { method: "POST", headers: { "Content-Type": "application/json", "X-Desk": "1" }, body: "{}" })
  .then((r) => r.json()).then((b: { screens?: ScreenInfo[] }) => b.screens || []).catch(() => []))

// Where each screen sits, in words ("above the main screen").
function place(s: ScreenInfo, main: ScreenInfo | undefined) {
  if (s.primary || !main) return "main screen"
  if (s.y + s.height <= main.y) return "above"
  if (s.y >= main.y + main.height) return "below"
  return s.x < main.x ? "left" : "right"
}

// The never-touch list: one window title word or program name per line. Agent Desk itself is always on it.
function NeverTouch({ list }: { list: string[] }) {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState(list.join("\n"))
  useEffect(() => { if (!open) setDraft(list.join("\n")) }, [list, open])
  return (
    <span className="relative">
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground"
        title="Windows that computer use never clicks or types into">
        <Ban className="size-3.5" /> Never touch{list.length ? ` (${list.length})` : ""}
      </button>
      {open && (
        <div className="absolute top-full left-0 z-30 mt-1 w-80 max-w-[85vw] rounded-xl border bg-popover p-3 shadow-lg">
          <p className="mb-2 text-xs text-muted-foreground">One per line: a word in a window's title (a site's page title counts, like "Bank of") or a program name (like "keepass"). It refuses to click, scroll or type on those windows. Agent Desk itself is always on the list. Applies from its next message.</p>
          <textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={5} className="w-full rounded-lg border bg-background p-2 font-mono text-xs" placeholder="(empty)" />
          <div className="mt-2 flex justify-end gap-2">
            <Button type="button" size="xs" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="button" size="xs" onClick={async () => { const res = await saveComputerBlock(draft.split("\n").map((x) => x.trim()).filter(Boolean)); if (res?.ok) setOpen(false) }}>Save</Button>
          </div>
        </div>
      )}
    </span>
  )
}

const COMPUTER_MODES: { mode: ComputerMode; label: string; about: string }[] = [
  { mode: "slow", label: "Slow", about: "Asks you on a card before every click or keystroke" },
  { mode: "medium", label: "Medium", about: "Acts on its own and looks at the screen after every step" },
  { mode: "fast", label: "Fast", about: "Sonnet, smaller screenshots, several actions per look" },
]

// Slow / Medium / Fast (and Off, for a new conversation).
export function ComputerModes({ mode, pick, off }: { mode: ComputerMode | ""; pick: (m: ComputerMode | "") => void; off?: boolean }) {
  const opt = (m: ComputerMode | "", label: string, title: string) => (
    <button key={m || "off"} type="button" role="radio" aria-checked={mode === m} title={title} onClick={() => pick(m)}
      className={cn("rounded-full px-2.5 py-1 text-xs font-medium transition-colors",
        mode === m ? (m ? "bg-rose-500/15 text-rose-800 dark:text-rose-300" : "bg-background text-foreground shadow-xs") : "text-muted-foreground hover:text-foreground")}>
      {label}
    </button>
  )
  return (
    <div role="radiogroup" aria-label="Computer use" className="inline-flex items-center gap-0.5 rounded-full border bg-muted/60 p-0.5">
      <span className="ml-1.5 mr-0.5 inline-flex items-center gap-1 text-xs text-muted-foreground"><MonitorPlay aria-hidden="true" className="size-3.5" />{off && "Computer use"}</span>
      {off && opt("", "Off", "A normal conversation: no screen control")}
      {COMPUTER_MODES.map((m) => opt(m.mode, m.label, `Computer use, ${m.label}: ${m.about}. Careful mode only; press Esc or move the mouse to stop it.`))}
    </div>
  )
}

export function ComputerPanel({ t, block }: { t: Thread; block: string[] }) {
  const [info, setInfo] = useState<Info | null>(null)
  const [screens, setScreens] = useState<ScreenInfo[]>([])
  useEffect(() => { void loadScreens().then(setScreens) }, [])
  const [open, setOpen] = useState(true)
  const [at, setAt] = useState<number | null>(null) // the screenshot shown while replaying; null = follow the latest
  const [playing, setPlaying] = useState(false)
  const [busy, setBusy] = useState(false)
  const [tick, setTick] = useState(0) // refetch after an action here (video made)
  const working = t.items.find((r) => r.status === "running")
  const count = t.items.length
  const live = !!working

  // Poll while it works; otherwise fetch once per change of the conversation.
  useEffect(() => {
    let stop = false
    let timer: ReturnType<typeof setTimeout>
    const load = async () => {
      try {
        const res = await fetch(`/api/computer/${encodeURIComponent(t.id)}`, { cache: "no-store" })
        const body = (await res.json()) as Info & { ok: boolean }
        if (!stop && body.ok) setInfo(body)
      } catch { /* the next poll tries again */ }
      if (!stop && live) timer = setTimeout(load, 1500)
    }
    void load()
    return () => { stop = true; clearTimeout(timer) }
  }, [t.id, live, count, tick])

  const shots = (info?.steps || []).filter((s) => s.shot)
  const shownNo = at ?? info?.last ?? 0
  const index = shots.findIndex((s) => s.shot === shownNo)
  const step = index >= 0 ? shots[index] : null
  const go = (d: number) => { const n = shots[Math.max(0, Math.min(shots.length - 1, (index < 0 ? shots.length - 1 : index) + d))]; if (n?.shot) setAt(n.shot) }

  // Play: one step a second, then back to following the latest.
  useEffect(() => {
    if (!playing) return
    const timer = setTimeout(() => {
      if (index < 0 || index >= shots.length - 1) { setPlaying(false); setAt(null); return }
      setAt(shots[index + 1].shot!)
    }, 1000)
    return () => clearTimeout(timer)
  }, [playing, index, shots])

  const mode = t.computer || "medium"
  const latestStop = [...(info?.steps || [])].reverse().find((s) => s.action === "stopped")
  return (
    <div className="shrink-0 border-b bg-muted/20">
      {working && (
        <div role="status" className="flex flex-wrap items-center gap-2 bg-rose-600 px-4 py-2 text-sm font-medium text-white">
          <span className="relative flex size-2.5"><span className="absolute inline-flex size-full animate-ping rounded-full bg-white/70" /><span className="relative inline-flex size-2.5 rounded-full bg-white" /></span>
          Claude can use your computer now. Press Esc, or move the mouse on {screens.length > 1 && info?.screen ? `screen ${info.screen + 1}` : "the main screen"}, to stop it.
          <Button type="button" size="sm" variant="secondary" disabled={!!working.stopRequested}
            onClick={() => void stopRequest(working.id)} className="ml-auto gap-1.5 rounded-full font-semibold">
            <Square className="size-3.5 fill-current" /> {working.stopRequested ? "Stopping..." : "Stop"}
          </Button>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2 px-4 py-2 text-xs">
        <span className="font-medium">Computer use</span>
        <ComputerModes mode={mode} pick={(m) => { if (m && m !== mode) void saveComputerMode(t.id, m) }} />
        {screens.length > 1 && (
          <select aria-label="Screen it works on" value={info?.screen ?? 0} className="rounded-full border bg-muted/60 px-2 py-1 text-xs"
            title="The screen computer use looks at and works on. Moving the mouse on another screen never stops it."
            onChange={(e) => { void saveComputerScreen(t.id, Number(e.target.value)).then(() => setTick((n) => n + 1)) }}>
            {screens.map((s) => <option key={s.index} value={s.index}>Screen {s.index + 1} ({place(s, screens.find((x) => x.primary))}, {s.width}x{s.height})</option>)}
          </select>
        )}
        <NeverTouch list={block} />
        {latestStop && !working && <span className="text-muted-foreground">Last stop: {latestStop.why}.</span>}
        <span className="ml-auto hidden text-muted-foreground sm:inline">{info ? `${info.shots} screenshot${info.shots === 1 ? "" : "s"} on this computer` : ""}</span>
        <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="text-muted-foreground hover:text-foreground" title={open ? "Hide the screen" : "Show the screen"}>
          {open ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}
        </button>
      </div>
      {open && (
        <div className="px-4 pb-3">
          {step ? (
            <figure className="mx-auto max-w-[860px]">
              <img src={`/api/computer/${encodeURIComponent(t.id)}/${step.shot}.jpg`} alt={`Screen after: ${step.note || "a look"}`}
                className="max-h-[38vh] w-full rounded-lg border bg-black object-contain" />
              <figcaption className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <Button type="button" size="icon-xs" variant="ghost" aria-label="Previous step" disabled={index <= 0} onClick={() => { setPlaying(false); go(-1) }}><ChevronLeft className="size-4" /></Button>
                <Button type="button" size="icon-xs" variant="ghost" aria-label={playing ? "Pause replay" : "Replay from here"} disabled={shots.length < 2}
                  onClick={() => { if (!playing && (index < 0 || index >= shots.length - 1)) setAt(shots[0].shot!); setPlaying(!playing) }}>
                  {playing ? <Pause className="size-4" /> : <Play className="size-4" />}
                </Button>
                <Button type="button" size="icon-xs" variant="ghost" aria-label="Next step" disabled={index < 0 || index >= shots.length - 1} onClick={() => { setPlaying(false); go(1) }}><ChevronRight className="size-4" /></Button>
                <span className="tabular-nums">Step {index + 1} of {shots.length}</span>
                <span className="min-w-0 truncate text-foreground">{step.note === "look" ? "Looked at the screen" : step.note}</span>
                {at !== null && <button type="button" className="underline underline-offset-2" onClick={() => { setPlaying(false); setAt(null) }}>Latest</button>}
                <span className="ml-auto flex flex-wrap items-center gap-1.5">
                  {info?.video && !working && <a href={`/api/computer/${encodeURIComponent(t.id)}/replay.mp4`} className="inline-flex items-center gap-1 underline underline-offset-2"><Download className="size-3.5" /> Video</a>}
                  <Button type="button" size="xs" variant="outline" className="gap-1 rounded-full" disabled={busy || !!working}
                    title="Make an MP4 of the saved screenshots (one second per step), kept on this computer"
                    onClick={async () => { setBusy(true); try { await makeComputerVideo(t.id) } finally { setBusy(false); setTick((n) => n + 1) } }}>
                    <Film className="size-3.5" /> {busy ? "Making..." : info?.video ? "Remake video" : "Save as video"}
                  </Button>
                  <Button type="button" size="xs" variant="ghost" className="gap-1 rounded-full text-muted-foreground" disabled={!!working}
                    title="Delete this conversation's screenshots and replay from this computer"
                    onClick={async () => { if (!confirm("Delete this conversation's screenshots and replay video from this computer?")) return; const res = await clearComputer(t.id); if (res?.ok) { setAt(null); setInfo(null) } }}>
                    <Trash2 className="size-3.5" /> Delete
                  </Button>
                </span>
              </figcaption>
            </figure>
          ) : (
            <p className="rounded-lg border border-dashed p-3 text-xs text-muted-foreground">
              No screenshots yet. Tell it what to do on your computer; it looks at your main screen first. It never types passwords or payment details, asks before buying, sending, posting or deleting, and stops the moment you press Esc or move the mouse.
            </p>
          )}
        </div>
      )}
    </div>
  )
}
