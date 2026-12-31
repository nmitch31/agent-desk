// The voice controls under the message box (the user, 2026-12-31): Talk (speech-to-text), Read aloud, and in a Computer
// conversation hands-free use: what you say is sent when you pause, "stop" stops it, and a Slow-mode card is read out and
// answered with "yes" / "no" (anything after the yes or no goes along: "no, use the other button").
import { useEffect, useRef, useState } from "react"
import { Mic, MicOff, Volume2, VolumeX } from "lucide-react"

import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import type { Ask, Thread } from "@/shared/desk"
import { answerPermission, flash, stopRequest } from "@/shared/actions"
import { canSpeak, meaning, speak, speakMore, speakSummary, stopSpeaking, useListen, useReadAloud } from "./speech"
import { sentSound } from "./sound"

const PAUSE_MS = 1600 // a pause this long ends a spoken message (hands-free)

// The Slow-mode card a Computer conversation is waiting on, if any.
function computerCard(t: Thread | null): (Ask & { kind: "permission" }) | null {
  const running = t?.items.find((r) => r.status === "running")
  const a = running?.asking?.find((x) => x.kind === "permission" && x.payload.tool === "Computer")
  return (a as Ask & { kind: "permission" }) || null
}

async function fullReply(id: string, cut: string) {
  if (cut.length < 600) return cut
  try { return ((await (await fetch(`/api/request/${id}`, { cache: "no-store" })).json()) as { result?: string }).result || cut } catch { return cut }
}

export function VoiceBar({ t, computer, say, text, setText }: {
  t: Thread | null
  computer: boolean // a Computer conversation (or a new one about to be): hands-free by default
  say: (text: string) => Promise<boolean> // send as the next message (or into the working reply)
  text: string
  setText: (v: string) => void
}) {
  const [readAloud, setReadAloud] = useReadAloud()
  const [handsFree, setHandsFree] = useState(computer)
  useEffect(() => { setHandsFree(computer) }, [computer])
  const [pending, setPending] = useState("") // heard, waiting for the pause before it is sent
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const live = useRef({ t, text, pending: "", handsFree })
  useEffect(() => { live.current = { t, text, pending, handsFree } })

  const sendPending = () => {
    clearTimeout(timer.current)
    const body = live.current.pending.trim()
    setPending("")
    if (body) void say(body)
  }

  const heard = (phrase: string) => {
    const cur = live.current
    const card = computerCard(cur.t)
    const m = meaning(phrase, !!card)
    const running = cur.t?.items.find((r) => r.status === "running")
    if (m.kind === "more") { speakMore(); return }
    if (m.kind === "stop") {
      stopSpeaking()
      clearTimeout(timer.current)
      setPending("")
      if (running) { void stopRequest(running.id); flash("Stopping (you said stop).") }
      return
    }
    if (m.kind === "allow" && card) {
      stopSpeaking()
      sentSound()
      void answerPermission(card.id, true)
      if (m.rest) { live.current.pending = m.rest; setPending(m.rest); clearTimeout(timer.current); timer.current = setTimeout(sendPending, PAUSE_MS) }
      return
    }
    if (m.kind === "deny" && card) {
      stopSpeaking()
      sentSound()
      void answerPermission(card.id, false, m.rest)
      return
    }
    if (m.kind !== "say") return
    if (!cur.handsFree) { setText(cur.text ? `${cur.text.replace(/\s+$/, "")} ${m.text}` : m.text); return }
    if (/^(cancel|never ?mind|scratch that)[.!]*$/i.test(m.text)) { clearTimeout(timer.current); setPending(""); flash("Dropped what you said."); return }
    const next = cur.pending ? `${cur.pending} ${m.text}` : m.text
    live.current.pending = next
    setPending(next)
    clearTimeout(timer.current)
    timer.current = setTimeout(sendPending, PAUSE_MS)
  }
  const listen = useListen(heard)
  useEffect(() => () => clearTimeout(timer.current), [])
  // Still talking: wait for the pause before sending.
  useEffect(() => {
    if (listen.interim && pending) { clearTimeout(timer.current); timer.current = setTimeout(sendPending, PAUSE_MS) }
  }, [listen.interim]) // eslint-disable-line react-hooks/exhaustive-deps

  // Read aloud: each reply in this conversation as it finishes, and each Slow-mode card as it appears.
  const seen = useRef<{ thread: string; done: Set<string>; cards: Set<string> } | null>(null)
  useEffect(() => {
    if (!t) { seen.current = null; return }
    const doneNow = t.items.filter((r) => r.status !== "queued" && r.status !== "running").map((r) => r.id)
    const card = computerCard(t)
    if (!seen.current || seen.current.thread !== t.id) {
      seen.current = { thread: t.id, done: new Set(doneNow), cards: new Set(card ? [card.id] : []) }
      return
    }
    const s = seen.current
    for (const r of t.items) {
      if (s.done.has(r.id) || r.status === "queued" || r.status === "running") continue
      s.done.add(r.id)
      // The summary only; the rest on "more" (or the reply's Listen link reads it all).
      if (readAloud && r.result) void fullReply(r.id, r.result).then((full) => speakSummary(r.id, full, listen.on ? "Say more for the details." : "Tap Listen on the reply for the details."))
    }
    if (card && !s.cards.has(card.id)) {
      s.cards.add(card.id)
      if (readAloud || listen.on) speak(`${card.payload.description || "Allow this step?"} Say yes or no.`)
    }
  }, [t, readAloud, listen.on])

  return (
    <div className="flex flex-wrap items-center gap-2">
      {listen.supported && (
        <Button type="button" size="xs" variant={listen.on ? "default" : "outline"}
          className={cn("gap-1 rounded-full", listen.on && "bg-rose-600 text-white hover:bg-rose-700")}
          title={listen.on ? "Stop listening" : computer ? "Talk to it: what you say is sent when you pause; say \"stop\" to stop it, \"yes\" or \"no\" to answer a Slow-mode card" : "Talk: what you say is typed into the box"}
          onClick={() => (listen.on ? listen.stop() : listen.start())}>
          {listen.on ? <MicOff className="size-3.5" /> : <Mic className="size-3.5" />} {listen.on ? "Listening" : "Talk"}
        </Button>
      )}
      {listen.on && (
        <label className="flex items-center gap-1 text-xs text-muted-foreground" title="On: what you say is sent when you pause. Off: it is typed into the box for you to send.">
          <input type="checkbox" checked={handsFree} onChange={(e) => setHandsFree(e.target.checked)} /> Send when I pause
        </label>
      )}
      {canSpeak() && (
        <Button type="button" size="xs" variant="outline" aria-pressed={readAloud} className={cn("gap-1 rounded-full", readAloud && "border-sky-500/50 bg-sky-500/10")}
          title={readAloud ? "Stop reading replies aloud" : "Read each finished reply aloud (and Slow-mode cards)"} onClick={() => setReadAloud(!readAloud)}>
          {readAloud ? <Volume2 className="size-3.5" /> : <VolumeX className="size-3.5" />} Read aloud
        </Button>
      )}
      {(listen.interim || pending) && (
        <span className="flex max-w-full min-w-0 items-center gap-2 rounded-full bg-muted px-2.5 py-0.5 text-xs">
          <span className="min-w-0 truncate">{pending}{pending && listen.interim ? " " : ""}<span className="text-muted-foreground">{listen.interim}</span></span>
          {pending && <button type="button" className="shrink-0 underline underline-offset-2" title="Don't send yet: put it in the box"
            onClick={() => { clearTimeout(timer.current); setText(text ? `${text} ${pending}` : pending); setPending("") }}>Hold</button>}
        </span>
      )}
      {listen.error && <span className="text-xs text-amber-700 dark:text-amber-400">{listen.error}</span>}
    </div>
  )
}
