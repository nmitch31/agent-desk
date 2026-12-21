import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react"
import { X } from "lucide-react"
import type { Pic } from "./attach"
import { cn } from "@/lib/utils"

export function useImageMentions(box: RefObject<HTMLTextAreaElement | null>, text: string,
  setText: (v: string) => void, pics: Pic[], setPics: (pics: Pic[]) => void) {
  const list = useId()
  const [caret, setCaret] = useState(-1)
  const [index, setIndex] = useState(0)
  const insertedAt = useRef<number | null>(null)
  useLayoutEffect(() => {
    const pos = insertedAt.current
    if (pos === null) return
    insertedAt.current = null
    box.current?.focus()
    box.current?.setSelectionRange(pos, pos)
  }, [box, text])
  const prefix = pics.length && caret >= 0
    ? text.slice(Math.max(0, caret - 5), caret).match(/(?<![\w@])@(?:i(?:m(?:g)?)?)?$/i)?.[0] : undefined
  const active = index % (pics.length || 1)
  const track = (el: HTMLTextAreaElement) => {
    const next = el.selectionStart === el.selectionEnd ? el.selectionStart : -1
    if (next !== caret) {
      setCaret(next)
      setIndex(0)
    }
  }
  const insert = (i: number) => {
    const el = box.current
    if (!el) return
    const start = prefix ? caret - prefix.length : el.selectionStart
    const left = text.slice(0, start)
    const right = text.slice(el.selectionEnd)
    const before = left + (/[\w@]$/.test(left) ? " " : "") + "@img" + (i + 1) + (!right || /^\w/.test(right) ? " " : "")
    insertedAt.current = before.length
    setText(before + right)
    setCaret(-1)
  }
  const remove = (i: number) => {
    URL.revokeObjectURL(pics[i].url)
    setPics(pics.filter((_, n) => n !== i))
    setCaret(-1)
    const next = text.replace(/(?<![\w@])@img(\d+)\b/gi, (tag, n) => {
      const number = Number(n)
      if (number === i + 1) return ""
      return number > i + 1 && number <= pics.length ? "@img" + (number - 1) : tag
    })
    if (next !== text) setText(next)
  }
  const keyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!prefix || e.nativeEvent.isComposing || e.shiftKey) return false
    if (e.key === "ArrowDown") setIndex((active + 1) % pics.length)
    else if (e.key === "ArrowUp") setIndex((active + pics.length - 1) % pics.length)
    else if (e.key === "Escape") setCaret(-1)
    else if (e.key === "Enter" || e.key === "Tab") insert(active)
    else return false
    e.preventDefault()
    return true
  }
  const previews = pics.length > 0 && (
    <div className="mb-2 flex flex-wrap gap-2">
      {pics.map((p, i) => (
        <div key={p.url} className="relative">
          <button type="button" title={p.name} aria-label={`Insert @img${i + 1} (${p.name})`}
            onMouseDown={e => e.preventDefault()} onClick={() => insert(i)}
            className="flex flex-col items-center overflow-hidden rounded-lg border bg-muted/60 hover:border-violet-500">
            <img src={p.url} alt={p.name} className="h-14 w-16 object-contain" />
            <span className="py-0.5 font-mono text-xs font-medium text-violet-700 dark:text-violet-300">@img{i + 1}</span>
          </button>
          <button type="button" aria-label={`Remove @img${i + 1} (${p.name})`} onClick={() => remove(i)}
            className="absolute -top-1.5 -right-1.5 flex size-5 items-center justify-center rounded-full border bg-background text-muted-foreground shadow-sm hover:text-foreground">
            <X className="size-3" />
          </button>
        </div>
      ))}
    </div>
  )
  const menu = prefix && (
    <div role="listbox" id={list} aria-label="Attached images"
      className="absolute bottom-full left-0 z-30 mb-1.5 max-h-[min(18rem,35dvh)] w-full max-w-sm overflow-y-auto rounded-xl border bg-popover p-1 shadow-lg">
      {pics.map((p, i) => (
        <button key={p.url} type="button" role="option" tabIndex={-1} id={list + i} aria-selected={active === i}
          ref={el => { if (el && active === i) el.scrollIntoView({ block: "nearest" }) }}
          onMouseDown={e => e.preventDefault()} onClick={() => insert(i)}
          className={cn("flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-sm hover:bg-muted", active === i && "bg-violet-500/10")}>
          <img src={p.url} alt="" className="size-9 rounded border object-contain" />
          <span className="font-mono font-medium">@img{i + 1}</span>
          <span className="truncate text-xs text-muted-foreground">{p.name}</span>
        </button>
      ))}
    </div>
  )
  return { previews, menu, keyDown, input: {
    onSelect: (e: React.SyntheticEvent<HTMLTextAreaElement>) => track(e.currentTarget),
    onBlur: () => setCaret(-1),
    onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => { setText(e.currentTarget.value); track(e.currentTarget) },
    "aria-autocomplete": "list" as const,
    "aria-controls": prefix ? list : undefined,
    "aria-activedescendant": prefix ? list + active : undefined,
  } }
}
