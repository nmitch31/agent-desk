// Voice (the user, 2026-12-31): talk to Agent Desk and hear replies. Speech-to-text is the browser's own recognizer
// (in Edge: Microsoft's online speech service, the same family as Copilot and Win+H voice typing); read-aloud is the
// browser's speech synthesis (Edge's "Natural" voices when present). Win+H itself can't be used for computer use: it
// types into whatever window is in front, which is the app Claude is working in.
import { useCallback, useEffect, useRef, useState } from "react"

interface Alt { transcript: string }
interface Result { isFinal: boolean; 0: Alt; length: number }
interface RecEvent { resultIndex: number; results: ArrayLike<Result> }
interface Recognizer {
  continuous: boolean; interimResults: boolean; lang: string
  onresult: ((e: RecEvent) => void) | null; onend: (() => void) | null; onerror: ((e: { error: string }) => void) | null
  start(): void; stop(): void; abort(): void
}
type RecCtor = new () => Recognizer

const Ctor = (): RecCtor | null => {
  const w = window as unknown as { SpeechRecognition?: RecCtor; webkitSpeechRecognition?: RecCtor }
  return w.SpeechRecognition || w.webkitSpeechRecognition || null
}
export const canListen = () => typeof window !== "undefined" && !!Ctor()
export const canSpeak = () => typeof window !== "undefined" && "speechSynthesis" in window

// ---- Read aloud ----
let speaking = 0
const quiet = new Set<() => void>() // recognizers to pause while we speak (so they don't hear us)
const resume = new Set<() => void>()

// Markdown to plain speech: no code blocks, links read as their text, no symbols.
// A path is read as its last name ("C:\Users\x\desk.mjs:40" -> "desk.mjs line 40"), never slash by slash.
const lastName = (p: string) => p.replace(/[\\/]+$/, "").split(/[\\/]/).filter(Boolean).pop() || p
const SEG = String.raw`[\w.@<>-]*[A-Za-z][\w.@<>-]*`
const PATH = new RegExp(String.raw`\b[A-Za-z]:[\\/][^\s"'()|]*|(?:~|\.{1,2})?[\\/]?(?:${SEG}[\\/])+${SEG}[\\/]?`, "g")
export function speakable(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, " (code left out) ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "a link")
    .replace(PATH, (p) => lastName(p))
    .replace(/(\.\w{1,6}):(\d+)(?:-(\d+))?\b/g, (_, ext, a, b) => `${ext} line ${a}${b ? ` to ${b}` : ""}`)
    .replace(/\b[0-9a-f]{7,40}\b/g, (h) => (/\d/.test(h) && /[a-f]/.test(h) ? "" : h))
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/[*_~>|#]/g, "")
    .replace(/\s+/g, " ")
    .trim()
}

function pickVoice(): SpeechSynthesisVoice | undefined {
  const voices = speechSynthesis.getVoices()
  const lang = (navigator.language || "en-US").toLowerCase()
  const same = voices.filter((v) => v.lang.toLowerCase().startsWith(lang.slice(0, 2)))
  return same.find((v) => /natural/i.test(v.name) && v.lang.toLowerCase() === lang) || same.find((v) => /natural/i.test(v.name))
    || same.find((v) => /online/i.test(v.name)) || same.find((v) => v.default) || same[0]
}

// Long text is cut into sentences: one very long utterance stops early in Chromium.
export function speak(text: string, { interrupt = true } = {}) {
  if (!canSpeak()) return
  const plain = speakable(text)
  if (!plain) return
  if (interrupt) stopSpeaking()
  const parts = plain.match(/[^.!?]+[.!?]*\s*/g)?.reduce<string[]>((out, s) => {
    if (out.length && (out[out.length - 1] + s).length < 220) out[out.length - 1] += s
    else out.push(s)
    return out
  }, []) || [plain]
  const voice = pickVoice()
  for (const part of parts) {
    const u = new SpeechSynthesisUtterance(part)
    if (voice) u.voice = voice
    u.onstart = () => { if (speaking++ === 0) for (const q of quiet) q() }
    u.onend = u.onerror = () => { if (--speaking <= 0) { speaking = 0; for (const r of resume) r() } }
    speechSynthesis.speak(u)
  }
}

export function stopSpeaking() {
  if (!canSpeak()) return
  speechSynthesis.cancel()
  if (speaking) { speaking = 0; for (const r of resume) r() }
}

// ---- A reply's spoken version (server: Haiku writes a summary + the rest of the facts for the ear) ----
export interface Spoken2 { summary: string; details: string }
const spokenCache = new Map<string, Promise<Spoken2>>()
export function spokenOf(id: string, written: string): Promise<Spoken2> {
  let got = spokenCache.get(id)
  if (!got) {
    got = fetch("/api/spoken", { method: "POST", headers: { "Content-Type": "application/json", "X-Desk": "1" }, body: JSON.stringify({ id }) })
      .then((r) => r.json())
      .then((b: { ok?: boolean; summary?: string; details?: string }) => (b.ok && b.summary ? { summary: b.summary, details: b.details || "" } : { summary: written, details: "" }))
      .catch(() => ({ summary: written, details: "" }))
    spokenCache.set(id, got)
  }
  return got
}
// The details of the reply read most recently, for "more".
let lastDetails = ""
export const moreToSay = () => lastDetails
export async function speakSummary(id: string, written: string, more: string) {
  const s = await spokenOf(id, written)
  lastDetails = s.details
  speak(s.details ? `${s.summary} ${more}` : s.summary)
}
export async function speakAll(id: string, written: string) {
  const s = await spokenOf(id, written)
  lastDetails = ""
  speak(`${s.summary} ${s.details}`)
}
export function speakMore() {
  const d = lastDetails
  lastDetails = ""
  if (d) speak(d)
  return !!d
}

// "Read replies aloud", remembered per browser.
export function useReadAloud() {
  const [on, setOn] = useState(() => { try { return localStorage.getItem("desk-read-aloud") === "on" } catch { return false } })
  const set = (next: boolean) => {
    setOn(next)
    if (!next) stopSpeaking()
    try { localStorage.setItem("desk-read-aloud", next ? "on" : "off") } catch { /* not remembered */ }
  }
  return [on, set] as const
}

// ---- Listening ----
// One recognizer while `on`: final phrases go to onFinal, the phrase in progress to `interim`. Chromium ends a session
// after a silence or about a minute, so it restarts itself until turned off. Paused while read-aloud is speaking.
export function useListen(onFinal: (text: string) => void) {
  const [on, setOn] = useState(false)
  const [interim, setInterim] = useState("")
  const [error, setError] = useState("")
  const rec = useRef<Recognizer | null>(null)
  const want = useRef(false)
  const paused = useRef(false)
  const final = useRef(onFinal)
  useEffect(() => { final.current = onFinal }, [onFinal])

  const begin = useCallback(() => {
    const C = Ctor()
    if (!C || !want.current || paused.current || rec.current) return
    const r = new C()
    r.continuous = true
    r.interimResults = true
    r.lang = navigator.language || "en-US"
    r.onresult = (e) => {
      let live = ""
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i]
        const said = res[0]?.transcript || ""
        if (res.isFinal) { if (said.trim()) final.current(said.trim()) } else live += said
      }
      setInterim(live.trim())
    }
    r.onerror = (e) => {
      if (e.error === "not-allowed" || e.error === "service-not-allowed" || e.error === "audio-capture") {
        want.current = false
        setOn(false)
        setError(e.error === "audio-capture" ? "No microphone found." : "The microphone is blocked for this page. Allow it in the address bar, then try again.")
      } else if (e.error === "network") setError("Speech recognition needs the internet (it uses the browser's online speech service).")
    }
    r.onend = () => {
      rec.current = null
      setInterim("")
      if (want.current && !paused.current) setTimeout(begin, 250)
    }
    rec.current = r
    try { r.start() } catch { rec.current = null }
  }, [])

  useEffect(() => {
    const hush = () => { paused.current = true; rec.current?.abort() }
    const back = () => { paused.current = false; begin() }
    quiet.add(hush)
    resume.add(back)
    return () => { quiet.delete(hush); resume.delete(back); want.current = false; rec.current?.abort() }
  }, [begin])

  const start = () => { setError(""); want.current = true; setOn(true); begin() }
  const stop = () => { want.current = false; setOn(false); setInterim(""); rec.current?.stop() }
  return { on, interim, error, start, stop, supported: canListen() }
}

// ---- What a spoken phrase means ----
const YES = /^(yes|yeah|yep|yup|sure|allow|allow it|approve|approved|ok|okay|go ahead|do it|continue|confirm)\b[\s,.!]*/i
const NO = /^(no|nope|deny|don't|do not|skip|cancel|stop that)\b[\s,.!]*/i
const STOP = /^(stop|stop stop|stop it|stop now|halt|pause)[.!]*$/i

const MORE = /^(more|tell me more|more details|details|read more|go on|keep going)[.!]*$/i

export type Spoken = { kind: "stop" } | { kind: "more" } | { kind: "allow"; rest: string } | { kind: "deny"; rest: string } | { kind: "say"; text: string }

// card: a Slow-mode card is waiting for this conversation.
export function meaning(text: string, card: boolean): Spoken {
  const t = text.trim()
  if (STOP.test(t)) return { kind: "stop" }
  if (MORE.test(t) && moreToSay()) return { kind: "more" }
  if (card) {
    const yes = YES.exec(t)
    if (yes) return { kind: "allow", rest: t.slice(yes[0].length).trim() }
    const no = NO.exec(t)
    if (no) return { kind: "deny", rest: t.slice(no[0].length).trim() }
  }
  return { kind: "say", text: t }
}
