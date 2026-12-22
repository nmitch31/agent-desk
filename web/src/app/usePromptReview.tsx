import { useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { Button } from "@/components/ui/button"
import { improvePrompt } from "@/shared/actions"
import { cn } from "@/lib/utils"

// The original stays in the composer until the normal send path confirms success.
export function usePromptReview(saved: boolean, save: (on: boolean) => Promise<boolean>, text: string, sending: boolean) {
  const [pending, setPending] = useState<boolean | null>(null)
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<string | null>(null)
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const attempt = useRef(0)
  const on = pending ?? saved
  const active = on && !!text.trim() && !text.trimStart().startsWith("/")
  useEffect(() => { if (saved === pending) setPending(null) }, [saved, pending])
  useEffect(() => { if (open) dialog.current?.showModal() }, [open])

  async function generate() {
    const id = ++attempt.current
    setOpen(true)
    setBusy(true)
    setError("")
    const result = await improvePrompt(text)
    if (attempt.current !== id) return
    if (result?.draft) setDraft(result.draft)
    else setError(result?.message || "Draft unavailable. Check that Agent Desk has restarted.")
    setBusy(false)
  }
  function close() {
    attempt.current++
    dialog.current?.close()
    setOpen(false)
    setDraft(null)
    setError("")
    setBusy(false)
  }
  const toggle = (
    <button type="button" role="switch" aria-label="Improve prompt" aria-checked={on} disabled={sending || pending !== null}
      title="Review an editable rewrite by Claude Haiku before sending. Only your typed text goes to the drafting step."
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
    return open && createPortal(
      <dialog ref={dialog} aria-labelledby="prompt-heading" onKeyDown={e => e.stopPropagation()}
        onCancel={e => { e.preventDefault(); if (!sending) close() }}
        className="m-auto max-h-[92dvh] w-[min(42rem,94vw)] overflow-y-auto rounded-2xl border bg-background p-5 text-foreground shadow-xl backdrop:bg-black/50">
        <h2 id="prompt-heading" className="text-lg font-semibold">Review your prompt</h2>
        <details className="my-3 text-sm" open={!draft}>
          <summary className="cursor-pointer text-muted-foreground">Original message</summary>
          <p className="mt-2 max-h-[20dvh] overflow-auto whitespace-pre-wrap break-words">{text}</p>
        </details>
        {busy && <p role="status" className="my-3 text-sm">Claude Haiku is drafting your prompt…</p>}
        {draft !== null ? <textarea aria-label="Improved prompt" value={draft}
          disabled={sending || busy} onChange={e => setDraft(e.target.value)}
          className="h-[40dvh] w-full resize-y rounded-lg border bg-transparent p-3 text-base" /> : null}
        <p className="mt-2 text-sm text-muted-foreground">Only your text goes to Haiku. Images stay attached for the final message.</p>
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
  return { toggle, active, generate, review, on }
}
