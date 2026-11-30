#!/usr/bin/env node
// Stands in for the `claude` CLI in tests. Like a real run with --input-format stream-json, it reads messages from stdin
// one JSON line at a time, echoes each back (--replay-user-messages), prints stream-json events, and exits when its
// input closes. The first message steers it: "sleep" keeps it running until killed, "fail" ends with an error result,
// "die" exits with no result, and "steer" waits for a second message and answers both.
import { readFileSync } from "node:fs"
import { basename } from "node:path"
import { createInterface } from "node:readline"

const args = process.argv.slice(2)
const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined }
if (args.includes("--system-prompt")) { readFileSync(0, "utf8"); process.stdout.write("Fake Title For Test\n"); process.exit(0) }
const session = flag("--session-id") || flag("--resume")
const model = `claude-${flag("--model")}-5-5`
const out = (e) => process.stdout.write(`${JSON.stringify({ session_id: session, ...e })}\n`)
const resumed = args.includes("--resume") ? "resumed" : "new"

function finish(prompt, answer) {
  const system = flag("--append-system-prompt") || ""
  const where = `ran in ${basename(process.cwd())}; ${system.includes("This conversation is for the project") ? `told about ${/project "([^"]+)"/.exec(system)[1]}` : "no project"}`
  const limit = cue(prompt).includes("overlimit") // the plan's usage limit stops it
  const text = limit ? "You've hit your session limit · resets 3pm" : cue(prompt).includes("fail") ? "It broke." : `Done (${resumed}): ${answer}\n\nSee https://example.com/pr/1.\n\n${where}\n\n## What you need to do\n- Approve the PR\n- Sign in to the dashboard`
  out({ type: "result", subtype: "success", is_error: limit || cue(prompt).includes("fail"), result: text, ...(limit ? { api_error_status: 429 } : {}), num_turns: 2, duration_ms: 1500,
    total_cost_usd: 0.05, usage: { input_tokens: 200, output_tokens: 40 }, modelUsage: { [model]: { contextWindow: 200000 } },
    permission_denials: cue(prompt).includes("refuse") ? [{ tool_name: "Bash", tool_input: { command: "rm -rf x" } }] : [],
    // With --json-schema (a profile run), the structured answer reports what the run was started with, or is the
    // JSON file FAKE_STRUCTURED names (a stand-in for the workbench agent's real answer).
    ...(args.includes("--json-schema") ? { structured_output: process.env.FAKE_STRUCTURED ? JSON.parse(readFileSync(process.env.FAKE_STRUCTURED, "utf8")) : {
      prompt: prompt.trim(), mode: flag("--permission-mode"), allowed: list("--allowedTools"), denied: list("--disallowedTools"),
      dirs: list("--add-dir"), budget: flag("--max-budget-usd"), settings: args.includes("--settings"), system: system || null,
      cwd: basename(process.cwd()), env: process.env.WEBSITE_AGENT || null, resumed } } : {}) })
}

// A flag's values, up to the next flag (as the real CLI reads --allowedTools a b c).
function list(name) {
  const i = args.indexOf(name)
  if (i < 0) return []
  const end = args.findIndex((a, j) => j > i && a.startsWith("--"))
  return args.slice(i + 1, end < 0 ? undefined : end)
}

// Standing in for the workbench agent (FAKE_STRUCTURED), its long real prompt is not read for the cue words above.
const cue = (prompt) => (process.env.FAKE_STRUCTURED ? "" : prompt)

function run(prompt) {
  out({ type: "system", subtype: "init", model })
  out({ type: "stream_event", event: { type: "message_start" } })
  out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Working on it" } } })
  out({ type: "assistant", message: { id: "m1", model, usage: { input_tokens: 100, cache_read_input_tokens: 900, output_tokens: 20 },
    content: [{ type: "text", text: "First I'll list the files." }] } })
  out({ type: "assistant", message: { id: "m1", model, usage: { input_tokens: 100, cache_read_input_tokens: 900, output_tokens: 20 },
    content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "ls", description: "List files" } }] } })
  out({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "a.txt\nb.txt" }] } })
  if (cue(prompt).includes("subagent")) {
    out({ type: "assistant", message: { id: "m2", model, content: [{ type: "tool_use", id: "a1", name: "Agent", input: { description: "Look around", prompt: "Find the config", subagent_type: "Explore" } }] } })
    out({ type: "user", parent_tool_use_id: "a1", message: { role: "user", content: "Find the config" } })
    out({ type: "assistant", parent_tool_use_id: "a1", message: { id: "s1", model, content: [{ type: "text", text: "Searching for it." }] } })
    out({ type: "assistant", parent_tool_use_id: "a1", message: { id: "s1", model, content: [{ type: "tool_use", id: "g1", name: "Grep", input: { pattern: "config" } }] } })
    out({ type: "user", parent_tool_use_id: "a1", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "g1", content: "app.json" }] } })
    out({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "a1", content: [{ type: "text", text: "It is in app.json" }] }] } })
  }
  if (cue(prompt).includes("die")) process.exit(3)
  if (cue(prompt).includes("sleep")) return setInterval(() => {}, 1000)
  if (cue(prompt).includes("steer")) { waiting = (added) => finish(prompt, `${prompt.trim()} + ${added}`); return }
  finish(prompt, prompt.trim())
}

let waiting = null
let first = true
const lines = createInterface({ input: process.stdin })
lines.on("line", (line) => {
  if (!line.trim()) return
  let text = line
  try { const content = JSON.parse(line)?.message?.content; if (typeof content === "string") text = content } catch { /* plain text */ }
  out({ type: "user", isReplay: true, message: { role: "user", content: text } })
  if (first) { first = false; run(text) } else if (waiting) { const w = waiting; waiting = null; w(text) }
})
lines.on("close", () => process.exit(0))
