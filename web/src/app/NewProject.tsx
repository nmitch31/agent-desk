import { useRef, useState } from "react"
import { createPortal } from "react-dom"
import { FolderPlus } from "lucide-react"
import { Button } from "@/components/ui/button"
import { draftProject } from "@/shared/actions"

export function NewProject({ disabled, start }: { disabled: boolean; start: (prompt: string) => Promise<boolean> }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [summary, setSummary] = useState("")
  const [draft, setDraft] = useState("")
  const [review, setReview] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  async function proceed() {
    setError("")
    setBusy(true)
    try {
      if (review) {
        if (await start(draft.trim())) dialog.current?.close()
        else setError("Could not confirm the send. Check conversations before retrying.")
      } else {
        const result = await draftProject(summary)
        if (!result?.draft) return setError(result?.message || "No draft received. Restart Agent Desk and try again.")
        setDraft(result.draft)
        setReview(true)
      }
    } finally { setBusy(false) }
  }
  return <>
    <Button type="button" size="xs" variant="outline" disabled={disabled} className="gap-1 rounded-full"
      onClick={() => dialog.current?.showModal()}><FolderPlus className="size-3.5" /> New project</Button>
    {createPortal(<dialog ref={dialog} aria-labelledby="project-heading" onKeyDown={e => e.stopPropagation()}
      onCancel={e => { if (busy && review) e.preventDefault() }}
      className="m-auto max-h-[92dvh] w-[min(42rem,94vw)] rounded-2xl border bg-background p-5 text-foreground shadow-xl backdrop:bg-black/50">
      <h2 id="project-heading" className="text-lg font-semibold">{review ? "Review your opening prompt" : "New project"}</h2>
      <label className="my-3 block text-sm">
        {review ? "Edit any assumptions or setup steps before sending." : "Give me a brief summary of the project"}
        <textarea key={String(review)} autoFocus value={review ? draft : summary} disabled={busy}
          className="mt-2 block w-full resize-y rounded-lg border bg-transparent p-3 text-base"
          style={{ height: review ? "46dvh" : "22dvh" }}
          placeholder="What should it do, who is it for, and what matters most?"
          onChange={e => (review ? setDraft : setSummary)(e.target.value)} />
      </label>
      <p className="text-sm text-muted-foreground">{review
        ? "Sends in a new conversation outside the selected project. Setup includes local files, Agent Desk registration, a private GitHub repo and its first push."
        : "Claude Haiku will write an editable prompt. Nothing is created until you send it."}</p>
      {error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <Button type="button" variant="ghost" disabled={busy && review} onClick={() => dialog.current?.close()}>Close</Button>
        {review && <Button type="button" variant="outline" disabled={busy} onClick={() => setReview(false)}>Edit summary</Button>}
        <Button type="button" disabled={busy || disabled || !(review ? draft : summary).trim()} onClick={() => void proceed()}>
          {review ? busy ? "Sending…" : "Send & start project" : busy ? "Drafting…" : "Draft prompt"}
        </Button>
      </div>
    </dialog>, document.body)}
  </>
}
