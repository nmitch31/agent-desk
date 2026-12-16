// What a working reply is waiting on: multiple-choice questions (the desk's ask_user tool, as the terminal's
// AskUserQuestion) or a permission prompt (Claude Code asking before an action). The run carries on once answered.
import { useState } from "react"
import { Check, MessageCircleQuestion, Send, ShieldAlert } from "lucide-react"

import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { answerPermission, answerQuestion, answerSend, openPermission } from "@/shared/actions"
import { ago, type Ask, type AskQuestion } from "@/shared/desk"

export function AskCards({ asks }: { asks: Ask[] }) {
  return (
    <div className="flex flex-col gap-3">
      {asks.map((a) => (a.kind === "permission" ? <PermissionCard key={a.id} a={a} /> : a.kind === "send" ? <SendCard key={a.id} a={a} /> : <QuestionCard key={a.id} a={a} />))}
    </div>
  )
}

function Frame({ icon, title, children }: { icon: React.ReactNode; title: string; children: React.ReactNode }) {
  return (
    <section aria-live="polite" className="rounded-xl border border-amber-500/50 bg-amber-500/5 px-3.5 py-3 ring-4 ring-amber-500/5">
      <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-amber-800 dark:text-amber-300">{icon}{title}</div>
      {children}
    </section>
  )
}

function QuestionCard({ a }: { a: Extract<Ask, { kind: "question" }> }) {
  const qs = a.payload.questions
  const [picked, setPicked] = useState<string[][]>(() => qs.map(() => []))
  const [other, setOther] = useState<string[]>(() => qs.map(() => ""))
  const [sent, setSent] = useState(false)
  const toggle = (qi: number, q: AskQuestion, label: string) => setPicked((all) => all.map((p, i) => {
    if (i !== qi) return p
    if (q.multiSelect) return p.includes(label) ? p.filter((x) => x !== label) : [...p, label]
    return p[0] === label ? [] : [label]
  }))
  const ready = qs.every((_, i) => picked[i].length || other[i].trim())
  const submit = async () => {
    setSent(true)
    const res = await answerQuestion(a.id, qs.map((_, i) => ({ picked: picked[i], other: other[i] })))
    if (!res?.ok) setSent(false)
  }
  return (
    <Frame icon={<MessageCircleQuestion className="size-4" />} title={qs.length === 1 ? "It is asking you" : `It is asking you ${qs.length} questions`}>
      <div className="flex flex-col gap-4">
        {qs.map((q, qi) => (
          <fieldset key={qi} className="min-w-0">
            <legend className="mb-2 text-[14px] leading-snug font-medium [overflow-wrap:anywhere]">
              {q.header && <span className="mr-2 rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">{q.header}</span>}
              {q.question}
            </legend>
            {q.multiSelect && <p className="-mt-1 mb-2 text-xs text-muted-foreground">Pick any that apply.</p>}
            <div className="flex flex-col gap-1.5">
              {q.options.map((o) => {
                const on = picked[qi].includes(o.label)
                return (
                  <button key={o.label} type="button" disabled={sent} aria-pressed={on} onClick={() => toggle(qi, q, o.label)}
                    className={cn("flex w-full items-start gap-2.5 rounded-lg border bg-background px-3 py-2 text-left text-[14px] transition-colors hover:bg-muted/60 disabled:opacity-60",
                      on && "border-sky-500 bg-sky-500/5 ring-1 ring-sky-500/40")}>
                    <span className={cn("mt-0.5 flex size-4 shrink-0 items-center justify-center border", q.multiSelect ? "rounded" : "rounded-full", on && "border-sky-600 bg-sky-600 text-white")}>
                      {on && <Check className="size-3" />}
                    </span>
                    <span className="min-w-0 [overflow-wrap:anywhere]">
                      <span className="font-medium">{o.label}</span>
                      {o.description && <span className="block text-xs leading-snug text-muted-foreground">{o.description}</span>}
                    </span>
                  </button>
                )
              })}
              <input type="text" disabled={sent} value={other[qi]} placeholder="Or type your own answer"
                aria-label={`Your own answer to: ${q.question}`}
                onChange={(e) => setOther((all) => all.map((x, i) => (i === qi ? e.target.value : x)))}
                onKeyDown={(e) => { if (e.key === "Enter" && ready && !sent) { e.preventDefault(); void submit() } }}
                className="w-full rounded-lg border bg-background px-3 py-2 text-[14px] outline-none focus-visible:ring-2 focus-visible:ring-sky-500/40" />
            </div>
          </fieldset>
        ))}
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" className="rounded-full px-4" disabled={!ready || sent} onClick={() => void submit()}>{sent ? "Sending..." : "Answer"}</Button>
          {!ready && <span className="text-xs text-muted-foreground">Pick an option or type an answer{qs.length > 1 ? " for each question" : ""}.</span>}
        </div>
      </div>
    </Frame>
  )
}

function PermissionCard({ a }: { a: Extract<Ask, { kind: "permission" }> }) {
  const { tool, what, description, rule } = a.payload
  const [reason, setReason] = useState("")
  const [sent, setSent] = useState(false)
  const go = async (allow: boolean, always = false) => {
    setSent(true)
    const res = await answerPermission(a.id, allow, reason)
    if (!res?.ok) { setSent(false); return }
    // "Always": this one goes ahead now, and Add permission opens with the rule so later runs don't ask.
    if (always && rule) openPermission(rule)
  }
  return (
    <Frame icon={<ShieldAlert className="size-4" />} title={`Allow ${tool}?`}>
      {description && <p className="mb-1.5 text-[14px] leading-snug">{description}</p>}
      {what && <pre className="mb-2 max-h-48 overflow-auto rounded-lg bg-muted px-3 py-2 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">{what}</pre>}
      <input type="text" disabled={sent} value={reason} placeholder="Optional: why not, or what to do instead (sent with Deny)"
        aria-label="Reason sent with Deny" onChange={(e) => setReason(e.target.value)}
        className="mb-2 w-full rounded-lg border bg-background px-3 py-2 text-[14px] outline-none focus-visible:ring-2 focus-visible:ring-sky-500/40" />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" className="rounded-full px-4" disabled={sent} onClick={() => void go(true)}>Allow once</Button>
        {rule && (
          <Button type="button" size="sm" variant="outline" className="rounded-full" disabled={sent} title={`Allow now, and open Add permission with ${rule} so it is not asked again`}
            onClick={() => void go(true, true)}>Always allow…</Button>
        )}
        <Button type="button" size="sm" variant="outline" className="rounded-full border-red-500/40 text-red-700 dark:text-red-300" disabled={sent} onClick={() => void go(false)}>Deny</Button>
      </div>
    </Frame>
  )
}

// send_to_project: a message for another project's conversation, sent only once the person says so. The desk picked
// where it goes (the project's idle recent conversation, or a new one); the person can choose a new one instead.
function SendCard({ a }: { a: Extract<Ask, { kind: "send" }> }) {
  const { projectName, message, wait, target, pinned, mismatch } = a.payload
  const [fresh, setFresh] = useState(false)
  const [reason, setReason] = useState("")
  const [sent, setSent] = useState(false)
  const go = async (allow: boolean) => {
    setSent(true)
    const res = await answerSend(a.id, allow, reason, fresh)
    if (!res?.ok) setSent(false)
  }
  const continuing = target && !fresh
  return (
    <Frame icon={<Send className="size-4" />} title={`Send this to ${projectName}?`}>
      <p className="mb-1.5 text-[14px] leading-snug [overflow-wrap:anywhere]">
        {continuing
          ? <>Continues <a href={`#${target.thread}`} className="font-medium text-sky-700 underline dark:text-sky-300">{target.title}</a> ({target.busy ? "working now: it waits its turn" : `idle, last active ${ago(target.at)}`}).</>
          : <>Starts a new {projectName} conversation{mismatch ? " in Careful mode" : ""}, opened with the project's Start text.</>}
        {wait && " This reply waits for theirs and reads it."}
      </p>
      {/* This conversation is in Careful mode and the one picked is in Hand off mode: ask which (the user, 2026-12-16). */}
      {target && mismatch === "handoff" && (
        <div className="mb-2 rounded-lg bg-amber-500/10 px-3 py-2 text-[13px] text-amber-950 dark:text-amber-100">
          <b>{target.title}</b> is in Hand off mode: it carries on without stopping to ask you. Send it there anyway, or to a new conversation in Careful mode?
          <div className="mt-1.5 flex flex-wrap gap-3 text-xs">
            <label className="flex items-center gap-1.5"><input type="radio" name={`fresh-${a.id}`} disabled={sent} checked={!fresh} onChange={() => setFresh(false)} /> Send to it (Hand off)</label>
            <label className="flex items-center gap-1.5"><input type="radio" name={`fresh-${a.id}`} disabled={sent} checked={fresh} onChange={() => setFresh(true)} /> A new conversation (Careful)</label>
          </div>
        </div>
      )}
      {target && !pinned && !mismatch && (
        <label className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
          <input type="checkbox" disabled={sent} checked={fresh} onChange={(e) => setFresh(e.target.checked)} /> Start a new conversation instead
        </label>
      )}
      <pre className="mb-2 max-h-64 overflow-auto rounded-lg bg-muted px-3 py-2 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">{message}</pre>
      <input type="text" disabled={sent} value={reason} placeholder="Why not? (optional, sent with Don't send)"
        aria-label="Reason sent with Don't send" onChange={(e) => setReason(e.target.value)}
        className="mb-2 w-full rounded-lg border bg-background px-3 py-2 text-[14px] outline-none focus-visible:ring-2 focus-visible:ring-sky-500/40" />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" className="rounded-full px-4" disabled={sent} onClick={() => void go(true)}>Send</Button>
        <Button type="button" size="sm" variant="outline" className="rounded-full" disabled={sent} onClick={() => void go(false)}>Don't send</Button>
      </div>
    </Frame>
  )
}
