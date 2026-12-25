// Parses one run's events into what the page shows: the steps taken, the reply being written, the final result and
// token usage. Claude runs print `claude -p --output-format stream-json` events, OpenAI runs `codex exec --json` events. Files are read incrementally, so polling a running reply
// every second only parses the lines added since the last read.
import { closeSync, fstatSync, openSync, readdirSync, readSync, statSync } from "node:fs"
import { join } from "node:path"

const DRAFT_KEEP = 30000 // characters of the reply being written that the page is sent
const STREAM_PREFIX = '{"type":"stream_event"'

export function short(value, limit = 160) {
  // Stop after the visible prefix, even for commands containing a large pasted file.
  let text = ""
  for (const [word] of String(value ?? "").matchAll(/\S+/g)) {
    if (text) text += " "
    text += word.slice(0, Math.max(0, limit + 1 - text.length))
    if (text.length > limit) break
  }
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`
}

// One readable line for a tool call: what it is doing, never the full payload.
export function toolDetail(input) {
  const data = input && typeof input === "object" ? input : {}
  for (const key of ["description", "file_path", "path", "pattern", "query", "url", "skill", "prompt", "command"]) {
    if (data[key]) return short(data[key])
  }
  return ""
}

// "claude-opus-5-5" -> "Opus 5.5", "claude-haiku-4-5-20251001" -> "Haiku 4.5"; anything else is returned as given.
export function modelLabel(id) {
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(?:\[.*\])?$/.exec(String(id || ""))
  if (!m) return String(id || "")
  return `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ""}`
}

const CODEX_EVENTS = new Set(["thread.started", "turn.started", "turn.completed", "turn.failed", "item.started", "item.updated", "item.completed", "error"])

// The permission rule that would allow a refused action, offered on the page as a starting point for "Add permission":
// the exact shell command for a plain Bash call, the tool's name for an MCP or web tool. File edits get none (the mode covers them).
export function ruleFor(tool, input) {
  const name = String(tool || "")
  if (name === "Bash") {
    const command = String(input?.command || "").trim()
    // Only a single plain command: a pipe, chain, redirect or substitution would not match one allow rule anyway.
    return command && command.length <= 200 && !/[\n()|;&<>`$]/.test(command) ? `Bash(${command})` : ""
  }
  return /^(mcp__[A-Za-z0-9_.-]+|WebFetch|WebSearch)$/.test(name) ? name : ""
}

// The transcript keeps what the terminal shows, within limits so a long run stays quick to send to the page.
const SAY_KEEP = 20000 // characters of each message the agent writes between steps
const OUT_KEEP = 6000 // characters of a tool's output
const ARG_KEEP = 8000 // characters of each field of a tool's input (a command, an edit's old and new text)
const SUB_KEEP = 400 // steps kept for one subagent

function clip(value, limit) {
  const text = String(value ?? "")
  return text.length <= limit ? text : `${text.slice(0, limit)}\n… (${(text.length - limit).toLocaleString("en-US")} more characters)`
}

// The parts of a tool call's input the page shows in full: a command, an edit (as a diff), a new file. Other tools show
// their one-line detail, plus their input as JSON when there is more to it.
function toolInput(name, input) {
  const data = input && typeof input === "object" ? input : {}
  if (name === "Bash") return { command: clip(data.command, ARG_KEEP) }
  if (name === "Edit") return { file_path: data.file_path, old_string: clip(data.old_string, ARG_KEEP), new_string: clip(data.new_string, ARG_KEEP), replace_all: !!data.replace_all }
  if (name === "MultiEdit") return { file_path: data.file_path, edits: (Array.isArray(data.edits) ? data.edits : []).slice(0, 20).map((e) => ({ old_string: clip(e?.old_string, ARG_KEEP), new_string: clip(e?.new_string, ARG_KEEP) })) }
  if (name === "Write") return { file_path: data.file_path, content: clip(data.content, ARG_KEEP) }
  if ((name === "Agent" || name === "Task") && data.prompt) return { prompt: clip(data.prompt, ARG_KEEP), agent: data.subagent_type || undefined }
  const json = JSON.stringify(data)
  return json && json !== "{}" ? { json: clip(json, 2000) } : undefined
}

// A tool result's text: a string, or a list of text (and image) blocks.
function resultText(content) {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content.map((c) => (c?.type === "text" ? c.text : c?.type === "image" ? "[image]" : "")).filter(Boolean).join("\n")
}

const sumTokens = (u) => ["input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens", "output_tokens"]
  .reduce((a, k) => a + (Number(u?.[k]) || 0), 0)
const addMetric = (total, next) => next == null ? total ?? null : (total ?? 0) + (Number(next) || 0)

export class Progress {
  constructor() {
    this.steps = []
    this.result = null
    this.session = null
    this.draft = ""
    this.modelId = null
    this.contextTokens = null
    this.contextWindow = null
    this.browserCalls = 0
    this.subagents = 0
    this.messages = new Map() // message id -> [tokens held, output tokens]; a message streams as several events
    this.liveTokens = 0
    this.liveOutput = 0
    this.final = null
    this.codex = null // set by the first Codex event: { said, error, done, tokens, output }
    this.toolAt = new Map() // Codex item id -> index in steps, so its output lands on its step
    this.byId = new Map() // Claude tool_use id -> its step (main or subagent), for its output and a subagent's steps
    this.echoes = 0 // user messages the run has read (--replay-user-messages), the first one included
    this.resultAfterEcho = false // the newest event of note is a result, not a message still being answered
    this.localOut = "" // a built-in command's own output (/compact, /context...), which has no model reply
    this.commands = null // the slash commands this run offers (its init event)
    this.suggestion = "" // the predicted next prompt Claude sent after its last turn (--prompt-suggestions)
    this.tasks = new Map() // task_id -> { what, at }: background jobs still running
  }

  feed(line) {
    // Thinking, signature and tool-input deltas carry nothing the page shows; skip them without decoding.
    if (line.startsWith(STREAM_PREFIX) && !line.includes('"text_delta"') && !line.includes('"message_start"')
      && !line.includes('"content_block_start"')) return
    let event
    try { event = JSON.parse(line) } catch { return }
    if (!event || typeof event !== "object") return
    const kind = event.type
    if (CODEX_EVENTS.has(kind)) return this.feedCodex(kind, event)
    this.session = event.session_id || this.session
    if (kind === "stream_event") {
      if (!event.parent_tool_use_id) this.stream(event.event || {})
      return
    }
    if (kind === "system" && event.subtype === "init") {
      this.modelId = event.model || this.modelId
      if (Array.isArray(event.slash_commands)) this.commands = event.slash_commands.map(String)
    }
    // Background jobs Claude Code is running for this session (Bash with run_in_background, etc.): started minus ended.
    if (kind === "system" && event.subtype === "task_started" && event.task_id) {
      this.tasks.set(event.task_id, { what: clip(String(event.description || "background job"), 300), at: event.written_at || null })
    }
    if (kind === "system" && event.subtype === "task_notification" && event.task_id) this.tasks.delete(event.task_id)
    if (kind === "system" && event.subtype === "compact_boundary") this.steps.push({ say: "(The conversation was compacted: earlier turns are now a summary.)" })
    if (kind === "assistant") {
      const message = event.message || {}
      const content = Array.isArray(message.content) ? message.content : []
      if (!event.parent_tool_use_id) {
        const held = sumTokens(message.usage)
        if (held) {
          this.contextTokens = held
          const output = Number(message.usage?.output_tokens) || 0
          const previous = this.messages.get(message.id)
          this.liveTokens += held - (previous?.[0] || 0)
          this.liveOutput += output - (previous?.[1] || 0)
          this.messages.set(message.id, [held, output])
        }
        this.modelId = message.model || this.modelId
        for (const item of content) {
          const name = item?.type === "tool_use" ? String(item.name || "") : ""
          if (name.startsWith("mcp__claude-in-chrome__") || name.startsWith("mcp__computer-use__")) this.browserCalls++
          else if (name === "Agent" || name === "Task") this.subagents++
        }
      }
      // The main agent's steps go in the transcript; a subagent's go under the Agent step that started it (sub).
      const list = this.listFor(event.parent_tool_use_id)
      if (list) {
        for (const item of content) {
          if (event.parent_tool_use_id && list.length >= SUB_KEEP) break
          if (!item || typeof item !== "object") continue
          if (item.type === "tool_use") {
            const name = String(item.name || "tool")
            const step = { tool: name, detail: toolDetail(item.input), id: item.id, input: toolInput(name, item.input) }
            if (item.id) this.byId.set(item.id, step)
            list.push(step)
          } else if (item.type === "text" && String(item.text || "").trim()) {
            list.push({ say: clip(String(item.text).trim(), SAY_KEEP) })
            if (!event.parent_tool_use_id) this.draft = "" // the text being written is now a finished step; don't show it twice
          }
        }
      }
    } else if (kind === "prompt_suggestion") {
      this.suggestion = String(event.suggestion || "").trim().slice(0, 500)
    } else if (kind === "user" && event.parent_tool_use_id) {
      // Inside a subagent: only its tool results matter (its opening message is the Agent step's prompt).
      this.attachResults(event.message?.content)
    } else if (kind === "user" && event.isSynthetic) {
      // Written by Claude Code itself (the summary after /compact), not by the person.
    } else if (kind === "user") {
      const content = event.message?.content
      const local = typeof content === "string" && /^<local-command-(stdout|stderr)>([\s\S]*?)<\/local-command-(stdout|stderr)>/.exec(content.trim())
      if (local) this.localOut = local[2].trim() || this.localOut
      if (typeof content === "string" || event.isReplay) {
        // A message from the person: the first is the request itself, later ones were sent into the running reply.
        this.echoes++
        this.resultAfterEcho = false
        this.suggestion = "" // a suggestion answers the turn before this message
        const text = typeof content === "string" ? content : resultText(content)
        if (this.echoes > 1 && text.trim()) this.steps.push({ user: clip(text.trim(), SAY_KEEP) })
      } else this.attachResults(content)
    } else if (kind === "result") {
      this.resultAfterEcho = true
      // Mid-run messages can start more turns. Fold each result once instead of retaining
      // every provider payload and rebuilding the entire run from the beginning.
      const previous = this.result
      const turns = addMetric(previous?.turns, event.num_turns)
      const denials = Array.isArray(event.permission_denials)
        ? event.permission_denials.filter((d) => d && typeof d === "object") : []
      const refused = denials.map((d) => ({ tool: d.tool_name || "tool", what: toolDetail(d.tool_input), rule: ruleFor(d.tool_name, d.tool_input) }))
      this.result = {
        // Each turn answers one message; a reply that took two turns shows both answers in order.
        text: [previous?.text, event.result].filter(Boolean).join("\n\n---\n\n"),
        isError: !!event.is_error,
        subtype: event.subtype,
        turns,
        durationMs: addMetric(previous?.durationMs, event.duration_ms),
        costUsd: event.total_cost_usd ?? null, // already a running total for the run
        refused: (previous?.refused || []).concat(refused),
        // The last turn's own result fields, for a program that started the run (/api/run): its structured answer
        // (--json-schema), why it stopped, and any API error such as a usage limit.
        raw: {
          is_error: !!event.is_error, subtype: event.subtype, terminal_reason: event.terminal_reason, api_error_status: event.api_error_status, api_error: event.api_error,
          result: event.result, structured_output: event.structured_output, session_id: event.session_id,
          total_cost_usd: event.total_cost_usd, num_turns: turns, permission_denials: (previous?.raw?.permission_denials || []).concat(denials),
        },
      }
      const windows = event.modelUsage || {}
      const main = windows[this.modelId] || Object.values(windows)[0]
      this.contextWindow = main?.contextWindow || this.contextWindow
      // This run's own totals (modelUsage is cumulative for the session; usage is per turn).
      if (event.usage) this.final = [(this.final?.[0] || 0) + sumTokens(event.usage), (this.final?.[1] || 0) + (Number(event.usage.output_tokens) || 0)]
    }
  }

  // Where a step goes: the transcript itself, or the sub-list of the Agent step a subagent event belongs to (null when
  // that step is unknown, or its list is full).
  listFor(parent) {
    if (!parent) return this.steps
    const owner = this.byId.get(parent)
    if (!owner) return null
    owner.sub ||= []
    return owner.sub.length < SUB_KEEP ? owner.sub : null
  }

  attachResults(content) {
    if (!Array.isArray(content)) return
    for (const c of content) {
      const step = c?.type === "tool_result" ? this.byId.get(c.tool_use_id) : null
      if (!step) continue
      step.out = clip(resultText(c.content), OUT_KEEP)
      if (c.is_error) step.err = true
    }
  }

  // One `codex exec --json` event. Codex reports tokens but no dollar cost, turn count or refused actions; the sandbox
  // and its own approval policy decide what a Codex run may do.
  feedCodex(kind, event) {
    const c = this.codex ||= { said: "", error: "", done: "", tokens: 0, output: 0 }
    const item = event.item && typeof event.item === "object" ? event.item : {}
    if (kind === "thread.started") this.session = event.thread_id || this.session
    else if (kind === "item.started" || kind === "item.completed") {
      if (item.type === "agent_message") {
        if (kind === "item.completed" && String(item.text || "").trim()) {
          c.said = item.text
          this.draft = item.text
          this.steps.push({ say: clip(String(item.text).trim(), SAY_KEEP) })
        }
      } else if (["command_execution", "mcp_tool_call", "web_search", "file_change"].includes(item.type)) {
        let step = this.steps[this.toolAt.get(item.id)]
        if (!step) {
          step = this.codexStep(item)
          if (item.id != null) this.toolAt.set(item.id, this.steps.length)
          this.steps.push(step)
        }
        if (kind === "item.completed" && item.type === "command_execution") {
          step.out = clip(item.aggregated_output ?? "", OUT_KEEP)
          if (item.exit_code != null && item.exit_code !== 0) step.err = true
        }
      }
    } else if (kind === "turn.completed") {
      const u = event.usage || {}
      const held = (Number(u.input_tokens) || 0) + (Number(u.output_tokens) || 0) // input_tokens already includes cached
      c.tokens += held
      c.output += Number(u.output_tokens) || 0
      c.done = "completed"
    } else if (kind === "turn.failed" || kind === "error") {
      const err = event.error && typeof event.error === "object" ? event.error : {}
      c.limit = (err.code || event.code) === "usage_limit_reached"
      c.error = String(err.message || event.message || "Codex reported an error")
      if (kind === "turn.failed") c.done = "failed"
    }
    if (c.done) {
      const failed = c.done === "failed"
      this.result = { text: (failed ? c.error : c.said) || "", isError: failed, subtype: failed ? "error" : "success", turns: null, durationMs: null, costUsd: null, refused: [] }
      this.final = [c.tokens, c.output]
    }
  }

  codexStep(item) {
    if (item.type === "command_execution") {
      const command = String(item.command || "").replace(/^\S*sh -lc /, "")
      return { tool: "Bash", detail: short(command), input: { command: clip(command, ARG_KEEP) } }
    }
    if (item.type === "mcp_tool_call") return { tool: `mcp__${item.server || "server"}__${item.tool || "tool"}`, detail: toolDetail(item.arguments) }
    if (item.type === "web_search") return { tool: "WebSearch", detail: short(item.query) }
    const changes = Array.isArray(item.changes) ? item.changes : []
    return { tool: "Edit", detail: short(changes.map((x) => x?.path || "").filter(Boolean).join(", ")) }
  }

  // The main agent's message being written: its text so far (a new model call starts it over).
  stream(inner) {
    if (inner.type === "message_start") this.draft = ""
    else if (inner.type === "content_block_start" && inner.content_block?.type === "text" && this.draft) this.draft += "\n\n"
    else if (inner.type === "content_block_delta" && inner.delta?.type === "text_delta") this.draft += inner.delta.text || ""
    if (this.draft.length > 2 * DRAFT_KEEP) this.draft = this.draft.slice(-DRAFT_KEEP)
  }

  out(limit) {
    const [tokens, outputTokens] = this.final || [this.liveTokens, this.liveOutput]
    return {
      steps: limit ? this.steps.slice(-limit) : [...this.steps],
      stepCount: this.steps.length,
      result: this.result,
      codexError: this.codex?.error,
      codexLimited: this.codex?.limit,
      session: this.session,
      draft: this.result && this.resultAfterEcho ? "" : this.draft.slice(-DRAFT_KEEP),
      echoes: this.echoes,
      answered: this.resultAfterEcho,
      background: [...this.tasks.values()],
      localOut: this.localOut,
      commands: this.commands,
      suggestion: this.suggestion,
      usage: {
        modelId: this.modelId, contextTokens: this.contextTokens, contextWindow: this.contextWindow,
        tokens, outputTokens, browserCalls: this.browserCalls, subagents: this.subagents,
      },
    }
  }
}

// path -> { offset, carry, progress }; the parsed state of recent runs is kept so each read parses only new lines.
const CACHE = new Map()
const CACHE_SIZE = 64
const BLOCK_SIZE = 128 * 1024

export function readProgress(path, limit = null) {
  let entry = CACHE.get(path)
  let stat
  try { stat = statSync(path) } catch { CACHE.delete(path); return new Progress().out(limit) }
  const { size, ino, dev } = stat
  if (!entry || size < entry.offset || entry.ino !== ino || entry.dev !== dev) {
    entry = { ino, dev, offset: 0, carry: [], progress: new Progress() }
  }
  if (size > entry.offset) {
    let fd
    try {
      fd = openSync(path, "r")
      const buf = Buffer.allocUnsafe(Math.min(size - entry.offset, BLOCK_SIZE))
      while (entry.offset < size) {
        const n = readSync(fd, buf, 0, Math.min(buf.length, size - entry.offset), entry.offset)
        if (!n) break
        // Keep partial lines as bytes. The writer can stop even halfway through a UTF-8 character.
        const block = buf.subarray(0, n)
        let start = 0
        for (let end; (end = block.indexOf(10, start)) !== -1; start = end + 1) {
          const part = block.subarray(start, end)
          const line = entry.carry.length ? Buffer.concat([...entry.carry, part]) : part
          entry.carry.length = 0
          if (line.length) entry.progress.feed(line.toString("utf8"))
        }
        if (start < n) entry.carry.push(Buffer.from(block.subarray(start)))
        entry.offset += n
      }
    } catch (err) {
      if (err.code !== "ENOENT") throw err
      CACHE.delete(path)
      return new Progress().out(limit)
    } finally { if (fd !== undefined) closeSync(fd) }
  }
  CACHE.delete(path)
  CACHE.set(path, entry)
  if (CACHE.size > CACHE_SIZE) CACHE.delete(CACHE.keys().next().value)
  return entry.progress.out(limit)
}

// "What you need to do" items from a finished reply: the list under a heading or bold line that says so.
const NEEDS_HEADING = /^\s*(?:#{1,6}\s*|\*\*)\s*(what you need to do|needs you|action items for you|your next steps)\b/i

export function needsFromReply(text) {
  const lines = String(text || "").split("\n")
  const at = lines.findIndex((l) => NEEDS_HEADING.test(l))
  if (at < 0) return []
  const items = []
  for (const line of lines.slice(at + 1)) {
    if (/^\s*#{1,6}\s/.test(line) || /^\s*\*\*[^*]+\*\*\s*$/.test(line)) break
    const m = /^\s*(?:[-*+]|\d+[.)])\s+(.*\S)\s*$/.exec(line)
    if (m) items.push(m[1])
    else if (line.trim() && items.length) items[items.length - 1] += ` ${line.trim()}`
  }
  return items.filter((i) => !/^(nothing|none)\b/i.test(i))
}

// Every link a reply mentions, each once, labelled by host and path.
export function linksFrom(text) {
  const seen = new Set()
  const out = []
  for (const m of String(text || "").matchAll(/https?:\/\/[^\s)<>\]"'`]+/g)) {
    const url = m[0].replace(/[.,;:!?]+$/, "")
    if (seen.has(url)) continue
    seen.add(url)
    let label = url
    try { const u = new URL(url); label = `${u.host}${u.pathname === "/" ? "" : u.pathname}` } catch { /* keep the raw text */ }
    out.push({ url, label: short(label, 80) })
  }
  return out
}

// How full a Codex session's context is: the newest token count in the session file the Codex CLI keeps under
// <CODEX_HOME>/sessions (its JSON events only give a turn's total across every model call). Null when it is not found.
export function codexContext(codexHome, session, finishedAt = new Date()) {
  if (!/^[0-9a-f-]{16,64}$/i.test(String(session || ""))) return null
  const day = (d) => [String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")]
  const walk = (dir, depth) => {
    let names = []
    try { names = readdirSync(dir) } catch { return null }
    for (const name of names.sort().reverse()) {
      const path = join(dir, name)
      if (depth === 0) { if (name.endsWith(`${session}.jsonl`)) return path } else { const hit = walk(path, depth - 1); if (hit) return hit }
    }
    return null
  }
  const root = join(codexHome, "sessions")
  // A resumed session keeps the file of the day it started on; today's and yesterday's folders first, then all of them.
  const file = walk(join(root, ...day(finishedAt)), 0) || walk(join(root, ...day(new Date(finishedAt.getTime() - 86400000))), 0) || walk(root, 3)
  if (!file) return null
  // A resumed session can contain months of events. Read backwards only to the newest usable count.
  let fd
  try {
    fd = openSync(file, "r")
    for (const line of reverseLines(fd)) {
      if (!line.includes("token_count")) continue
      let payload
      try { payload = JSON.parse(line.toString("utf8"))?.payload } catch { continue }
      if (payload?.type !== "token_count") continue
      const tokens = Number(payload.info?.last_token_usage?.total_tokens)
      if (tokens > 0) return { tokens, window: Number(payload.info.model_context_window) || null }
    }
  } catch { return null } finally { if (fd !== undefined) closeSync(fd) }
  return null
}

function* reverseLines(fd) {
  let pos = fstatSync(fd).size
  const carry = []
  while (pos > 0) {
    const block = Buffer.allocUnsafe(Math.min(pos, BLOCK_SIZE))
    pos -= block.length
    for (let n = 0; n < block.length;) {
      const count = readSync(fd, block, n, block.length - n, pos + n)
      if (!count) return // truncated during the scan
      n += count
    }
    let end = block.length
    while (end > 0) {
      const newline = block.lastIndexOf(10, end - 1)
      const part = block.subarray(newline + 1, end)
      if (newline < 0 && pos > 0) carry.push(part)
      else {
        yield carry.length ? Buffer.concat([part, ...carry.reverse()]) : part
        carry.length = 0
      }
      end = newline
    }
  }
}
