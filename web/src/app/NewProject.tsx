import { useRef, useState } from "react"
import { createPortal } from "react-dom"
import { FolderPlus } from "lucide-react"
import { Button } from "@/components/ui/button"
import { draftProject } from "@/shared/actions"

export function NewProject({ disabled, start }: { disabled: boolean; start: (prompt: string) => Promise<boolean> }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [summary, setSummary] = useState("")
  const [draft, setDraft] = useState("")
  const [changes, setChanges] = useState("")
  const [review, setReview] = useState(false)
  const [busy, setBusy] = useState<"" | "draft" | "raw" | "revise" | "send">("")
  const [error, setError] = useState("")
  // Every draft step keeps the current draft until a new one arrives, so going back to the summary loses nothing.
  async function make(kind: "draft" | "raw" | "revise") {
    setError("")
    setBusy(kind)
    try {
      const result = await draftProject(summary, kind === "raw" ? { raw: true } : kind === "revise" ? { draft: draft.trim(), changes: changes.trim() } : {})
      if (!result?.draft) return setError(result?.message || "No draft received. Restart Agent Desk and try again.")
      setDraft(result.draft)
      if (kind === "revise") setChanges("")
      setReview(true)
    } finally { setBusy("") }
  }
  async function send() {
    setError("")
    setBusy("send")
    try {
      if (await start(draft.trim())) dialog.current?.close()
      else setError("Could not confirm the send. Check conversations before retrying.")
    } finally { setBusy("") }
  }
  const canRevise = !busy && !!draft.trim() && !!changes.trim()
  return <>
    <Button type="button" size="xs" variant="outline" disabled={disabled} className="gap-1 rounded-full"
      onClick={() => dialog.current?.showModal()}><FolderPlus className="size-3.5" /> New project</Button>
    {createPortal(<dialog ref={dialog} aria-labelledby="project-heading" onKeyDown={e => e.stopPropagation()}
      onCancel={e => { if (busy === "send") e.preventDefault() }}
      className="m-auto max-h-[92dvh] w-[min(42rem,94vw)] overflow-y-auto rounded-2xl border bg-background p-5 text-foreground shadow-xl backdrop:bg-black/50">
      <h2 id="project-heading" className="text-lg font-semibold">{review ? "Review your opening prompt" : "New project"}</h2>
      <label className="my-3 block text-sm">
        {review ? "Edit any assumptions or setup steps before sending." : "Give me a brief summary of the project"}
        <textarea key={String(review)} autoFocus value={review ? draft : summary} disabled={!!busy}
          className="mt-2 block w-full resize-y rounded-lg border bg-transparent p-3 text-base"
          style={{ height: review ? "42dvh" : "22dvh" }}
          placeholder="What should it do, who is it for, and what matters most?"
          onChange={e => (review ? setDraft : setSummary)(e.target.value)} />
      </label>
      {review && (
        <div className="mb-3 flex flex-wrap items-end gap-2">
          <label className="min-w-0 flex-1 basis-60 text-sm">
            <span className="text-muted-foreground">Adjust further (keeps this draft and your edits)</span>
            <textarea aria-label="What to change in the draft" value={changes} rows={2} disabled={!!busy}
              placeholder="e.g. it should also work offline; drop the login part"
              onChange={e => setChanges(e.target.value)}
              onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); if (canRevise) void make("revise") } }}
              className="mt-1 block w-full resize-y rounded-lg border bg-transparent p-2 text-base" />
          </label>
          <Button type="button" variant="outline" disabled={!canRevise} onClick={() => void make("revise")}>
            {busy === "revise" ? "Revising…" : "Revise"}
          </Button>
        </div>
      )}
      <p className="text-sm text-muted-foreground">{review
        ? "Sends in a new conversation outside the selected project. Setup includes local files, Agent Desk registration, a private GitHub repo and its first push."
        : draft
          ? "You have a draft: Back to draft keeps it. Draft again and Use as is replace it (Use as is = your summary plus the setup steps, no rewrite)."
          : "Claude Haiku will write an editable prompt, or Use as is adds only the setup steps to your summary. Nothing is created until you send it."}</p>
      {error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <Button type="button" variant="ghost" disabled={busy === "send"} onClick={() => dialog.current?.close()}>Close</Button>
        {review ? <>
          <Button type="button" variant="outline" disabled={!!busy} onClick={() => setReview(false)}>Edit summary</Button>
          <Button type="button" disabled={!!busy || disabled || !draft.trim()} onClick={() => void send()}>
            {busy === "send" ? "Sending…" : "Send & start project"}
          </Button>
        </> : <>
          {draft && <Button type="button" variant="outline" disabled={!!busy} onClick={() => setReview(true)}>Back to draft</Button>}
          <Button type="button" variant="outline" disabled={!!busy || !summary.trim()} onClick={() => void make("raw")}
            title="Skip the rewrite: your summary as typed, plus the setup steps, ready to review">
            {busy === "raw" ? "Preparing…" : "Use as is"}
          </Button>
          <Button type="button" disabled={!!busy || disabled || !summary.trim()} onClick={() => void make("draft")}>
            {busy === "draft" ? "Drafting…" : draft ? "Draft again" : "Draft prompt"}
          </Button>
        </>}
      </div>
    </dialog>, document.body)}
  </>
}
