import { useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { Button } from "@/components/ui/button"
import { improvePrompt } from "@/shared/actions"
import { cn } from "@/lib/utils"

// The original stays in the composer until the normal send path confirms success.
// where: the conversation (or a new one's project) whose latest turns Haiku reads to name what "it" means.
export function usePromptReview(saved: boolean, save: (on: boolean) => Promise<boolean>, text: string, sending: boolean,
  where: { thread?: string; project?: string } = {}) {
  const [pending, setPending] = useState<boolean | null>(null)
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<string | null>(null)
  const [changes, setChanges] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const attempt = useRef(0)
  const on = pending ?? saved
  const active = on && !!text.trim() && !text.trimStart().startsWith("/")
  useEffect(() => { if (saved === pending) setPending(null) }, [saved, pending])
  useEffect(() => { if (open) dialog.current?.showModal() }, [open])

  async function generate(revise?: { draft: string; changes: string }) {
    const id = ++attempt.current
    setOpen(true)
    setBusy(true)
    setError("")
    const result = await improvePrompt(text, where, revise)
    if (attempt.current !== id) return
    if (result?.draft) {
      setDraft(result.draft)
      if (revise) setChanges("")
    } else setError(result?.message || "Draft unavailable. Check that Agent Desk has restarted.")
    setBusy(false)
  }
  function close() {
    attempt.current++
    dialog.current?.close()
    setOpen(false)
    setDraft(null)
    setChanges("")
    setError("")
    setBusy(false)
  }
  const toggle = (
    <button type="button" role="switch" aria-label="Improve prompt" aria-checked={on} disabled={sending || pending !== null}
      title="Review an editable rewrite by Claude Haiku before sending. Haiku reads your text plus this conversation's project and latest turns."
      onClick={async () => { setPending(!on); if (!await save(!on)) setPending(null) }}
      className={cn("inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors",
        on ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300" : "bg-muted/60 text-muted-foreground hover:text-foreground")}>
      <span aria-hidden="true" className={cn("size-2 rounded-full", on ? "bg-emerald-500" : "bg-muted-foreground/40")} />
      Improve prompt {on ? "on" : "off"}
    </button>
  )
  function review(submit: (body: string) => Promise<boolean>, label = "Send") {
    async function confirm(body: string) {
      setError("")
      if (await submit(body)) close()
      else setError("Could not confirm the send. Check the conversation before retrying.")
    }
    const canRevise = !busy && !sending && !!draft?.trim() && !!changes.trim()
    const revise = () => { if (canRevise) void generate({ draft: draft!.trim(), changes: changes.trim() }) }
    return open && createPortal(
      <dialog ref={dialog} aria-labelledby="prompt-heading" onKeyDown={e => e.stopPropagation()}
        onCancel={e => { e.preventDefault(); if (!sending) close() }}
        className="m-auto max-h-[92dvh] w-[min(42rem,94vw)] overflow-y-auto rounded-2xl border bg-background p-5 text-foreground shadow-xl backdrop:bg-black/50">
        <h2 id="prompt-heading" className="text-lg font-semibold">Review your prompt</h2>
        <details className="my-3 text-sm" open={!draft}>
          <summary className="cursor-pointer text-muted-foreground">Original message</summary>
          <p className="mt-2 max-h-[20dvh] overflow-auto whitespace-pre-wrap break-words">{text}</p>
        </details>
        {busy && <p role="status" className="my-3 text-sm">Claude Haiku is {draft === null ? "drafting" : "revising"} your prompt…</p>}
        {draft !== null ? <textarea aria-label="Improved prompt" value={draft}
          disabled={sending || busy} onChange={e => setDraft(e.target.value)}
          className="h-[40dvh] w-full resize-y rounded-lg border bg-transparent p-3 text-base" /> : null}
        {draft !== null && (
          <div className="mt-2 flex flex-wrap items-end gap-2">
            <label className="min-w-0 flex-1 basis-60 text-sm">
              <span className="text-muted-foreground">Adjust further (keeps this draft and your edits)</span>
              <textarea aria-label="What to change in the draft" value={changes} rows={2} disabled={sending || busy}
                placeholder="e.g. make it shorter, also ask for a mobile check"
                onChange={e => setChanges(e.target.value)}
                onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); revise() } }}
                className="mt-1 block w-full resize-y rounded-lg border bg-transparent p-2 text-base" />
            </label>
            <Button type="button" variant="outline" disabled={!canRevise} onClick={revise}>Revise</Button>
          </div>
        )}
        <p className="mt-2 text-sm text-muted-foreground">Haiku reads your text and this conversation's project and latest turns, to name what "it" means. Images stay attached for the final message.</p>
        {error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <Button type="button" variant="ghost" disabled={sending} onClick={close}>Back</Button>
          <Button type="button" variant="outline" disabled={sending} onClick={() => void confirm(text)}>Send original</Button>
          {!busy && draft === null && error ? <Button type="button" disabled={sending} onClick={() => void generate()}>Retry</Button> :
            <Button type="button" disabled={busy || sending || !draft?.trim()} onClick={() => void confirm(draft?.trim() || "")}>
              {sending ? "Sending…" : label}
            </Button>}
        </div>
      </dialog>, document.body)
  }
  return { toggle, active, generate: () => generate(), review, on }
}
