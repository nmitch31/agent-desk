// Pictures for a message (pasted, dropped or picked) and the "/" command menu's list.
import type { Attachment } from "@/shared/actions"

export interface Pic extends Attachment { url: string } // url: a preview (object URL), freed when removed or sent

export const PIC_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"]
export const PIC_MAX = 5 * 1024 * 1024
export const PIC_COUNT = 6

// Read image files into attachments; problems come back as one message.
export async function readPics(files: File[], have: number): Promise<{ pics: Pic[]; problem: string }> {
  const pics: Pic[] = []
  const problems = new Set<string>()
  for (const f of files) {
    if (!PIC_TYPES.includes(f.type)) { problems.add("Only PNG, JPEG, GIF and WebP images can be attached."); continue }
    if (f.size > PIC_MAX) { problems.add("Each image must be under 5 MB."); continue }
    if (have + pics.length >= PIC_COUNT) { problems.add(`At most ${PIC_COUNT} images per message.`); break }
    const data = await new Promise<string>((resolve, reject) => {
      const r = new FileReader()
      r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ""))
      r.onerror = () => reject(r.error)
      r.readAsDataURL(f)
    })
    pics.push({ name: f.name || "pasted image", type: f.type, data, url: URL.createObjectURL(f) })
  }
  return { pics, problem: [...problems].join(" ") }
}

// Commands the desk itself handles (they change the page, as in the terminal); the rest go to Claude as typed.
export const PAGE_COMMANDS: Record<string, string> = {
  start: "Start the project: read its memory and pull from origin (the project's starter)",
  end: "End the session: update the memory files and prepare to close (the project's closer)",
  clear: "Start a new conversation (the page's /clear)",
  new: "Start a new conversation",
  model: "Switch the model, e.g. /model opus",
  rename: "Rename this conversation, e.g. /rename Fix the header",
}

const KNOWN: Record<string, string> = {
  compact: "Summarize the conversation so far to free up context",
  context: "Show what is using the context window",
  usage: "Show your plan usage and limits",
  "code-review": "Review the current changes for bugs",
  simplify: "Review changed code for reuse and simplification, then fix",
  "security-review": "Security review of the pending changes",
  init: "Write a CLAUDE.md for this folder",
  recap: "Recap the conversation",
}

// Before any run has reported its list, these are offered.
const FALLBACK = ["compact", "context", "usage", "code-review", "simplify", "security-review", "init"]

// Commands the terminal offers that only make sense in its own window.
const TERMINAL_ONLY = new Set(["clear", "model", "rename", "config", "color", "output-style", "fast", "focus", "heapdump", "doctor", "reload-plugins", "reload-skills", "mcp", "agents", "auto-mode-setup", "autocompact", "effort", "import", "__remote-workflow", "workflow-launch-exec", "design-consent", "design-revoke", "usage-credits", "extra-usage"])

export interface Cmd { name: string; about: string; page: boolean }

// Claude's own commands (built-ins, skills, plugins) mean nothing to Codex, so a Codex model gets only the page's.
export function commandList(lists: Record<string, string[]>, project: string, codex = false): Cmd[] {
  if (codex) return Object.entries(PAGE_COMMANDS).map(([name, about]) => ({ name, about, page: true }))
  const fromRuns = lists[project]?.length ? lists[project] : Object.values(lists).flat()
  const names = [...new Set(fromRuns.length ? fromRuns : FALLBACK)].filter((n) => !TERMINAL_ONLY.has(n))
  return [
    ...Object.entries(PAGE_COMMANDS).map(([name, about]) => ({ name, about, page: true })),
    ...names.map((name) => ({ name, about: KNOWN[name] || "", page: false })),
  ]
}

// The menu's entries for what is typed so far ("/" then a partial name, no space yet).
export function matchCommands(all: Cmd[], text: string): Cmd[] {
  const m = /^\/([\w:.-]*)$/.exec(text)
  if (!m) return []
  const q = m[1].toLowerCase()
  // Everyday commands (described ones) first, then shorter names before long plugin ones.
  const rank = (a: Cmd, b: Cmd) => Number(!a.about) - Number(!b.about) || a.name.length - b.name.length
  const starts = all.filter((c) => c.name.toLowerCase().startsWith(q)).sort(rank)
  const inside = q ? all.filter((c) => !c.name.toLowerCase().startsWith(q) && c.name.toLowerCase().includes(q)).sort(rank) : []
  return [...starts, ...inside].slice(0, 8)
}
