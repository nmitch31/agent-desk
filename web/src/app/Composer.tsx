// The message box, the model picker and the conversation's actions next to Send.
import { useEffect, useMemo, useRef, useState, type Ref, type RefObject } from "react"
import { Archive, ArchiveRestore, ArrowUp, Flag, ImagePlus, Keyboard, Play, ShieldPlus, X } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import { local, type State, type Thread } from "@/shared/desk"
import { archive, flash as showFlash, saveAutoCodex, saveModel, saveStyle } from "@/shared/actions"
import { cn } from "@/lib/utils"
import { commandList, matchCommands, PIC_COUNT, PIC_TYPES, readPics, type Pic } from "./attach"
import { endOf, lastModelRun, modelName, modelOptions, projectName, projectOptions, startOf } from "./lib"
import { PermissionPanel } from "./Permission"
import Select10 from "./ui/select-10"
import Textarea14 from "./ui/textarea-14"
import Tooltip8 from "./ui/tooltip-8"

// Careful mode: it checks in when a decision is yours (question cards, live permission prompts). Hand off mode: it carries on without
// waiting and lists what needs you, for when you are away. Each conversation has its own (saved on the server, so the phone and
// the computer share it); a new one starts in Careful mode, and one another conversation opens takes that conversation's mode.
function ModeSwitch({ t, newStyle, setNewStyle }: { t: Thread | null; newStyle: "careful" | "handoff"; setNewStyle: (v: "careful" | "handoff") => void }) {
  const who = t ? "This conversation" : "The new conversation"
  return (
    <ModeToggle mode={t ? t.style : newStyle} resetKey={t?.id || ""}
      save={t ? (m) => saveStyle(m, t.id).then((res) => !!res?.ok) : (m) => { setNewStyle(m); return Promise.resolve(true) }}
      careful={`${who} in Careful mode: it reads the rules first and asks you (question cards, live permission prompts) when a decision is yours`}
      handoff={`${who} in Hand off mode: same care and safety rules, but it never waits for you; it makes the cautious choice, skips anything that needs your yes, and lists both at the end. Conversations it opens are in Hand off mode too`} />
  )
}

// The Careful / Hand off switch itself: shows the saved mode, or the one just picked until the save is answered.
export function ModeToggle({ mode: saved, resetKey, save, careful, handoff }: {
  mode: "careful" | "handoff"; resetKey: string; save: (m: "careful" | "handoff") => Promise<boolean>; careful: string; handoff: string
}) {
  const [pending, setPending] = useState<"careful" | "handoff" | null>(null)
  const mode = pending ?? saved
  useEffect(() => { setPending(null) }, [resetKey, saved])
  const pick = (m: "careful" | "handoff") => {
    if (m === mode) return
    setPending(m)
    void save(m).then((ok) => { if (!ok) setPending(null) })
  }
  const opt = (m: "careful" | "handoff", label: string, title: string) => (
    <button type="button" role="radio" aria-checked={mode === m} title={title} onClick={() => pick(m)}
      className={cn("rounded-full px-2.5 py-1 text-xs font-medium transition-colors",
        mode === m ? (m === "handoff" ? "bg-amber-500/15 text-amber-800 dark:text-amber-300" : "bg-background text-foreground shadow-xs") : "text-muted-foreground hover:text-foreground")}>
      {label}
    </button>
  )
  return (
    <div role="radiogroup" aria-label="How it works with you" className="inline-flex items-center gap-0.5 rounded-full border bg-muted/60 p-0.5">
      {opt("careful", "Careful mode", careful)}
      {opt("handoff", "Hand off mode", handoff)}
    </div>
  )
}

// Auto Codex: while Claude is at its usage limit, Codex takes over the stopped reply and answers new messages (not
// workbench items). On by default; saved on the server. Shown only when Codex is set up.
export function AutoCodexSwitch({ state }: { state: State }) {
  const [pending, setPending] = useState<boolean | null>(null)
  const on = pending ?? state.autoCodex
  useEffect(() => { setPending(null) }, [state.autoCodex])
  if (!state.codex) return null
  return (
    <button type="button" role="switch" aria-checked={on} onClick={() => { setPending(!on); void saveAutoCodex(!on) }}
      title={on ? "Auto Codex is on: when Claude hits its usage limit, Codex takes over the stopped reply and answers new messages until the limit resets (workbench items still wait for Claude). Click to turn it off."
        : "Auto Codex is off: a reply stopped by Claude's usage limit waits for your Continue with Codex click. Click to turn it on."}
      className={cn("inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors",
        on ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300" : "bg-muted/60 text-muted-foreground hover:text-foreground")}>
      <span aria-hidden="true" className={cn("size-2 rounded-full", on ? "bg-emerald-500" : "bg-muted-foreground/40")} />
      Auto Codex {on ? "on" : "off"}
    </button>
  )
}

export function Composer({ t, state, text, setText, model, setModel, project, setProject, newStyle, setNewStyle, flash, boxRef, onSend, sending, onArchived, pics, setPics, onStart, onEnd }: {
  t: Thread | null
  state: State
  text: string
  setText: (v: string) => void
  model: string
  setModel: (v: string) => void
  project: string
  setProject: (v: string) => void
  newStyle: "careful" | "handoff" // the mode a new conversation starts in
  setNewStyle: (v: "careful" | "handoff") => void
  flash: string | null
  boxRef: RefObject<HTMLTextAreaElement | null>
  onSend: () => void
  sending: boolean
  onArchived: () => void
  pics: Pic[]
  setPics: (p: Pic[]) => void
  onStart: () => void // sends the project's starter (Start project, /start)
  onEnd: () => void // sends the conversation's closer (End session, /end)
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
  // Claude's suggested follow-up for the conversation's finished latest reply, as in the terminal: shown in the empty
  // box, Tab fills it in (then edit or send it). Gone once you type, or once anything newer is sent.
  const suggestion = t && !t.workbench && !t.active && t.last.status === "done" ? t.last.suggestion || "" : ""
  const useSuggestion = () => { setText(suggestion); boxRef.current?.focus() }
  const send = () => { if ((text.trim() || pics.length) && !sending) onSend() }
  const canSend = (!!text.trim() || pics.length > 0) && !sending

  // Pictures: pasted into the box, dropped on it, or picked with the button.
  const fileRef = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)
  const addFiles = async (files: File[]) => {
    const images = files.filter((f) => f.type.startsWith("image/"))
    if (!images.length) return
    const { pics: more, problem } = await readPics(images, pics.length)
    if (more.length) setPics([...pics, ...more])
    if (problem) showFlash(problem)
  }
  const removePic = (i: number) => { URL.revokeObjectURL(pics[i].url); setPics(pics.filter((_, n) => n !== i)) }

  // The "/" menu: Claude's slash commands for this project, and the few the page handles itself.
  const codexPicked = state.providers[model] === "openai"
  const commands = useMemo(() => commandList(state.commands || {}, t ? t.project : project, codexPicked), [state.commands, t, project, codexPicked])
  const [menuOff, setMenuOff] = useState("")
  const [pick, setPick] = useState(0)
  const matches = menuOff === text ? [] : matchCommands(commands, text)
  const choose = (name: string) => { setText(`/${name} `); setPick(0); boxRef.current?.focus() }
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
        {suggestion && !text && (
          <button type="button" onClick={useSuggestion} title="Fill the box with Claude's suggested follow-up (or press Tab)"
            className="max-w-full truncate rounded-full border bg-muted/60 px-2 py-0.5 text-left text-muted-foreground hover:text-foreground">
            Suggested: <span className="font-medium text-foreground">{suggestion}</span> <kbd className="ml-1 rounded border px-1 font-mono text-[10px]">Tab</kbd>
          </button>
        )}
        {state.claudeLimit && (
          <span className="text-amber-700 dark:text-amber-400">
            Claude is at its usage limit until {local(state.claudeLimit)}{state.autoCodex && state.codex && (state.providers[model] || "claude") === "claude" && !t?.workbench ? ": this goes to Codex." : "."}
          </span>
        )}
      </div>
      {pics.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-2">
          {pics.map((p, i) => (
            <div key={p.url} className="relative">
              <img src={p.url} alt={p.name} className="h-16 w-auto max-w-[8rem] rounded-lg border object-cover" />
              <button type="button" onClick={() => removePic(i)} aria-label={`Remove ${p.name}`}
                className="absolute -top-1.5 -right-1.5 flex size-5 items-center justify-center rounded-full border bg-background text-muted-foreground shadow-sm hover:text-foreground">
                <X className="size-3" />
              </button>
            </div>
          ))}
        </div>
      )}
      <div className={cn("relative rounded-xl", dragging && "ring-2 ring-sky-500/60")}
        onDragOver={(e) => { if ([...e.dataTransfer.items].some((x) => x.kind === "file")) { e.preventDefault(); setDragging(true) } }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => { if (e.dataTransfer.files.length) { e.preventDefault(); setDragging(false); void addFiles([...e.dataTransfer.files]) } }}>
        {matches.length > 0 && (
          <div role="listbox" aria-label="Commands" className="absolute bottom-full left-0 z-20 mb-1.5 w-full max-w-md overflow-hidden rounded-xl border bg-popover py-1 shadow-lg">
            {matches.map((c, i) => (
              <button key={c.name} type="button" role="option" aria-selected={i === pick % matches.length}
                onMouseDown={(e) => { e.preventDefault(); choose(c.name) }}
                className={cn("flex w-full items-baseline gap-2 px-3 py-1.5 text-left text-[13px]", i === pick % matches.length ? "bg-muted" : "hover:bg-muted/60")}>
                <span className="shrink-0 font-mono font-medium">/{c.name}</span>
                <span className="min-w-0 truncate text-xs text-muted-foreground">{c.about}{c.page ? (c.about ? " · " : "") + "on this page" : ""}</span>
              </button>
            ))}
          </div>
        )}
        <Textarea14
          id="desk-text"
          ref={boxRef as Ref<HTMLTextAreaElement>}
          value={text}
          maxLength={20000}
          onChange={(e) => setText(e.target.value)}
          placeholder={steer ? "Correct it, add a detail, or change the plan while it works." : suggestion ? `${suggestion}   (Tab to use)` : "Hand off a task or ask a question. It keeps working after you close this page."}
          onPaste={(e) => { const files = [...e.clipboardData.files]; if (files.some((f) => f.type.startsWith("image/"))) { e.preventDefault(); void addFiles(files) } }}
          onKeyDown={(e) => {
            if (e.key === "Tab" && !e.shiftKey && !text && suggestion) { e.preventDefault(); setText(suggestion); return }
            if (matches.length && !e.nativeEvent.isComposing) {
              if (e.key === "ArrowDown") { e.preventDefault(); setPick((pick + 1) % matches.length); return }
              if (e.key === "ArrowUp") { e.preventDefault(); setPick((pick - 1 + matches.length) % matches.length); return }
              if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) { e.preventDefault(); choose(matches[pick % matches.length].name); return }
              if (e.key === "Escape") { e.preventDefault(); setMenuOff(text); return }
            }
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send() }
          }}
          className="pr-12"
        />
        <Button type="submit" size="icon-sm" disabled={!canSend} aria-label="Send" title="Send (Enter)"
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
        {!t && startOf(state, project) && (
          <Button type="button" variant="outline" size="xs" className="gap-1 rounded-full" disabled={sending}
            title={`Sends: "${startOf(state, project)}"`} onClick={onStart}>
            <Play className="size-3.5" /> Start project
          </Button>
        )}
        {t && !t.workbench && endOf(state, t.project) && (
          <Button type="button" variant="outline" size="xs" className="gap-1 rounded-full" disabled={sending || t.active}
            title={t.active ? "Wait for the working reply to finish first." : `Sends: "${endOf(state, t.project)}"`} onClick={onEnd}>
            <Flag className="size-3.5" /> End session
          </Button>
        )}
        {!t?.workbench && <ModeSwitch t={t} newStyle={newStyle} setNewStyle={setNewStyle} />}
        <AutoCodexSwitch state={state} />
        <Select10 label="Model" value={model} onValueChange={(v) => { setModel(v); void saveModel(v) }}
          groups={modelOptions(state.models, state.providers)} title="Saved on the server, so every browser sends the same model. You can change it between messages of one conversation." />
        <input ref={fileRef} type="file" accept={PIC_TYPES.join(",")} multiple hidden
          onChange={(e) => { void addFiles([...(e.target.files || [])]); e.target.value = "" }} />
        <Button type="button" variant="outline" size="xs" className="gap-1 rounded-full" disabled={pics.length >= PIC_COUNT}
          title="Attach images (or paste or drop them into the box)" onClick={() => fileRef.current?.click()}>
          <ImagePlus className="size-3.5" /> Image
        </Button>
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
            <div><Kbd>/</Kbd> commands and skills · paste or drop images into the box</div>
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
          <Button type="submit" disabled={!canSend} className="rounded-full px-4">{sending ? "Sending..." : steer ? "Send now" : "Send"}</Button>
        </div>
      </div>
    </form>
  )
}
