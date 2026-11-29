// The message box, the model picker and the conversation's actions next to Send.
import { useEffect, useState, type Ref, type RefObject } from "react"
import { Archive, ArchiveRestore, ArrowUp, Keyboard, ShieldPlus } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import { type State, type Thread } from "@/shared/desk"
import { archive, saveModel } from "@/shared/actions"
import { lastModelRun, modelName, modelOptions, projectName, projectOptions } from "./lib"
import { PermissionPanel } from "./Permission"
import Select10 from "./ui/select-10"
import Textarea14 from "./ui/textarea-14"
import Tooltip8 from "./ui/tooltip-8"

export function Composer({ t, state, text, setText, model, setModel, project, setProject, flash, boxRef, onSend, sending, onArchived }: {
  t: Thread | null
  state: State
  text: string
  setText: (v: string) => void
  model: string
  setModel: (v: string) => void
  project: string
  setProject: (v: string) => void
  flash: string | null
  boxRef: RefObject<HTMLTextAreaElement | null>
  onSend: () => void
  sending: boolean
  onArchived: () => void
}) {
  const last = t ? lastModelRun(t) : undefined
  const switched = !!last && (last.provider || "claude") !== (state.providers[model] || "claude")
  const modelNote = last && last.model !== model
    ? `Last reply ran on ${last.modelLabel || last.model}; your next message uses ${modelName(state.models, model)}${switched ? ", which is handed the conversation so far" : ""}.` : ""
  // The Add permission panel: closed until its button is pressed, or opened with a rule by a refused action's button.
  const [perm, setPerm] = useState<{ open: boolean; seed: string; n: number }>({ open: false, seed: "", n: 0 })
  useEffect(() => {
    const on = (e: Event) => setPerm((p) => ({ open: true, seed: (e as CustomEvent<string>).detail || "", n: p.n + 1 }))
    window.addEventListener("desk-permission", on)
    return () => window.removeEventListener("desk-permission", on)
  }, [])
  const send = () => { if (text.trim() && !sending) onSend() }
  // A working Claude reply on the chosen model takes the message at once (the server decides the same way).
  const working = t?.items.find((r) => r.status === "running")
  const steer = !!working && working.provider !== "openai" && working.model === model && !t?.items.some((r) => r.status === "queued")

  return (
    <form
      onSubmit={(e) => { e.preventDefault(); send() }}
      className="shrink-0 border-t bg-background/95 px-3 pt-3 pb-3 backdrop-blur supports-backdrop-filter:bg-background/80 sm:px-5"
    >
      <div className="mb-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        <label htmlFor="desk-text" className={steer ? "font-medium text-sky-700 dark:text-sky-300" : "text-muted-foreground"}>
          {steer ? "Add to the working reply: it reads this after its current step" : t ? "Follow up in this conversation" : "New conversation"}
        </label>
        {t?.project && <span className="rounded-full bg-violet-500/12 px-2 py-0.5 font-medium text-violet-800 dark:text-violet-200">{projectName(state.projects, t.project) || t.project}</span>}
        {modelNote && <span className="text-amber-700 dark:text-amber-400">{modelNote}</span>}
      </div>
      <div className="relative">
        <Textarea14
          id="desk-text"
          ref={boxRef as Ref<HTMLTextAreaElement>}
          value={text}
          maxLength={20000}
          onChange={(e) => setText(e.target.value)}
          placeholder={steer ? "Correct it, add a detail, or change the plan while it works." : "Hand off a task or ask a question. It keeps working after you close this page."}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send() } }}
          className="pr-12"
        />
        <Button type="submit" size="icon-sm" disabled={!text.trim() || sending} aria-label="Send" title="Send (Enter)"
          className="absolute right-2 bottom-2 rounded-full">
          <ArrowUp className="size-4" />
        </Button>
      </div>
      {perm.open && <PermissionPanel key={perm.n} state={state} seed={perm.seed} />}
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2">
        {!t && state.projects.length > 0 && (
          <Select10 label="Project" value={project || "none"} onValueChange={(v) => setProject(v === "none" ? "" : v)}
            groups={projectOptions(state.projects)} title="The folder this conversation runs in. Its follow-ups stay in the same project." />
        )}
        <Select10 label="Model" value={model} onValueChange={(v) => { setModel(v); void saveModel(v) }}
          groups={modelOptions(state.models, state.providers)} title="Saved on the server, so every browser sends the same model. You can change it between messages of one conversation." />
        <Button type="button" variant="outline" size="xs" className="gap-1 rounded-full" aria-expanded={perm.open} aria-controls="desk-perm-panel"
          title="Add a Claude Code permission rule without opening a terminal"
          onClick={() => setPerm((p) => ({ open: !p.open, seed: "", n: p.n + 1 }))}>
          <ShieldPlus className="size-3.5" /> Add permission
        </Button>
        <Tooltip8
          trigger={<Button type="button" variant="ghost" size="xs" className="gap-1 text-muted-foreground"><Keyboard className="size-3.5" /> Shortcuts</Button>}
        >
          <div className="space-y-1">
            <div><Kbd>Enter</Kbd> send · <Kbd>Shift</Kbd>+<Kbd>Enter</Kbd> new line</div>
            <div><Kbd>Shift</Kbd>+<Kbd>↑</Kbd><Kbd>↓</Kbd> switch conversations</div>
            <div><Kbd>Shift</Kbd>+<Kbd>←</Kbd><Kbd>→</Kbd> previous or next message · <Kbd>N</Kbd> new conversation</div>
            <div>Up to {state.maxParallel} conversations run at once, in {state.workdir}.</div>
          </div>
        </Tooltip8>
        {flash && <span role="status" className="text-xs text-muted-foreground">{flash}</span>}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {t && (t.archived
            ? <Button type="button" variant="ghost" size="xs" className="gap-1 text-muted-foreground" onClick={() => void archive(t.id, false)}><ArchiveRestore className="size-3.5" /> Restore</Button>
            : <Button type="button" variant="ghost" size="xs" className="gap-1 text-muted-foreground" disabled={t.active}
                title={t.active ? "Wait for it to finish first" : "Move this conversation to Archived; a follow-up brings it back"}
                onClick={async () => { const res = await archive(t.id, true); if (res?.ok) onArchived() }}><Archive className="size-3.5" /> Archive</Button>)}
          <Button type="submit" disabled={!text.trim() || sending} className="rounded-full px-4">{sending ? "Sending..." : steer ? "Send now" : "Send"}</Button>
        </div>
      </div>
    </form>
  )
}
