// Every write the page makes. The X-Desk header forces a CORS preflight the server never approves, so other
// websites cannot post to it.

import type { ComputerMode, Picture } from "./desk"

export interface Result { ok: boolean; message?: string; thread?: string; id?: string }

// The app shows `flash` messages under the message box and re-polls after every action.
export const flash = (text: string) => window.dispatchEvent(new CustomEvent("desk-flash", { detail: text }))
export const refresh = () => window.dispatchEvent(new Event("desk-refresh"))

async function act(url: string, payload: Record<string, unknown>): Promise<Result | null> {
  try {
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "X-Desk": "1" }, body: JSON.stringify(payload) })
    const body = (await res.json().catch(() => ({ ok: false, message: `The server refused that (HTTP ${res.status}).` }))) as Result
    if (body.message) flash(body.message)
    return body
  } catch {
    flash("The server did not answer; try again.")
    return null
  } finally {
    refresh()
  }
}

// where: the conversation (or, for a new one, the picked project) whose latest turns the drafter reads.
// revise: the current draft and what to change in it (Adjust further).
export const improvePrompt = (text: string, where: { thread?: string; project?: string } = {}, revise?: { draft: string; changes: string }) =>
  act("/api/improve-prompt", { text, ...where, ...revise }) as Promise<(Result & { draft?: string }) | null>
export const saveImprove = (thread: string, improve: boolean) => act("/api/improve-setting", { thread, improve })
// raw: no drafting, just the summary plus the setup section. revise: change an edited draft as asked.
export const draftProject = (summary: string, opts: { raw?: boolean; draft?: string; changes?: string } = {}) =>
  act("/api/project-draft", { summary, ...opts }) as Promise<(Result & { draft?: string }) | null>

export interface Attachment { name: string; type: string; data: string } // data: base64, no "data:" prefix
// interrupt: Stop and send now (stop the conversation's working reply and send this next).
// computer: a new Computer conversation in that mode ("" = a normal one).
export const sendMessage = (text: string, model: string, thread: string | null, project = "", images: Attachment[] = [], style: "careful" | "handoff" = "careful", improve = false, interrupt = false, computer: ComputerMode | "" = "") =>
  act("/api/send", { text, model, thread, project: thread ? undefined : project, ...(thread ? {} : { style, improve, ...(computer ? { computer } : {}) }), ...(images.length ? { images } : {}), ...(interrupt && thread ? { interrupt } : {}) })
export const saveComputerMode = (thread: string, mode: ComputerMode) => act("/api/computer/mode", { thread, mode })
export const clearComputer = (thread: string) => act("/api/computer/clear", { thread })
export const makeComputerVideo = (thread: string) => act("/api/computer/video", { thread })
export const saveComputerScreen = (thread: string, screen: number) => act("/api/computer/mode", { thread, screen })
export const saveComputerBlock = (list: string[]) => act("/api/computer/block", { list })
// Quiet, at most once a second: the person is typing in a Computer conversation's box.
let typedAt = 0
export function computerTyping(thread: string) {
  if (Date.now() - typedAt < 1000) return
  typedAt = Date.now()
  void fetch("/api/computer/typing", { method: "POST", headers: { "Content-Type": "application/json", "X-Desk": "1" }, body: JSON.stringify({ thread }) }).catch(() => {})
}
// Pictures saved on the desk first, for a turn another program starts (the workbench's Discuss and Adjust).
export async function uploadImages(images: Attachment[]): Promise<Picture[] | null> {
  const res = await act("/api/upload", { images })
  return res?.ok ? ((res as Result & { images?: Picture[] }).images || []) : null
}
export const calendarAction = (id: string, action: string, day?: string) => act("/api/calendar", { id, action, day })
export const answerQuestion = (id: string, answers: { picked: string[]; other: string }[]) => act("/api/answer", { id, answers })
export const answerSend = (id: string, allow: boolean, reason = "", fresh = false) => act("/api/answer", { id, allow, reason, fresh })
export const answerPermission = (id: string, allow: boolean, reason = "") => act("/api/answer", { id, allow, reason })
export const saveStyle = (style: "careful" | "handoff", thread: string) => act("/api/style", { style, thread })
// A workbench item's own mode or model (its next turns use them; model "" = the workbench's default).
export const saveWbItem = (month: string, item: string, patch: { improve?: boolean; style?: "careful" | "handoff"; model?: string }) => act("/api/wb-item", { month, item, ...patch })
export const saveModel = (thread: string, model: string) => act("/api/model", { thread, model })
export const saveTitle = (thread: string, title: string) => act("/api/title", { thread, title })
export const openFile = (path: string, base: string) => act("/api/open", { path, base })
export const markNeedsDone =(id: string) => act("/api/needs-done", { id })
export const archive = (thread: string, archived: boolean) => act("/api/archive", { thread, archived })
// Quiet: the Add permission panel shows the server's answer itself (it can take two minutes to arrive).
export async function addPermissions(rules: string[], autoMode: string[], kind: string, scope: string): Promise<Result | null> {
  try {
    const res = await fetch("/api/permissions", { method: "POST", headers: { "Content-Type": "application/json", "X-Desk": "1" }, body: JSON.stringify({ rules, autoMode, kind, scope }) })
    return (await res.json().catch(() => ({ ok: false, message: `The server refused that (HTTP ${res.status}).` }))) as Result
  } catch {
    return { ok: false, message: "The server did not answer; try again." }
  }
}
// Opens the Add permission panel, optionally with a rule already filled in (from a refused action).
export const openPermission = (rule = "") => window.dispatchEvent(new CustomEvent("desk-permission", { detail: rule }))
export const askReview = (thread: string) => act("/api/review", { thread })
export const overflowReply = (id: string) => act("/api/overflow", { id })
export const saveAutoCodex = (on: boolean) => act("/api/autocodex", { on })
export const stopBackground = (id: string) => act("/api/stop-background", { id })
export const cancelResume =(id: string) => act("/api/cancel-resume", { id })
export const clearLimit =(provider: "claude" | "openai") => act("/api/clear-limit", { provider })
export const startHandover = (thread: string) => act("/api/handover", { thread })
export const stopRequest = (id: string) => act("/api/stop", { id })
