#!/usr/bin/env node
// Stands in for the `claude` CLI in tests. Like a real run with --input-format stream-json, it reads messages from stdin
// one JSON line at a time, echoes each back (--replay-user-messages), prints stream-json events, and exits when its
// input closes. The first message steers it: "sleep" keeps it running until killed, "fail" ends with an error result,
// "die" exits with no result, and "steer" waits for a second message and answers both. "askme" and "permitme" act as
// the CLI does with the desk's MCP server (--mcp-config): they start it and call ask_user or approve, then answer with
// what came back. "/compact" answers as the built-in command does (a summary, then its own output, no model reply).
import { spawn } from "node:child_process"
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
// Which desk tools a run was given (DESK_TOOLS; none = all), and whether it has permission prompts.
const deskTools = () => {
  const only = JSON.parse(flag("--mcp-config") || "{}").mcpServers?.desk?.env?.DESK_TOOLS
  return `${only ? ` (${only})` : ""}${args.includes("--permission-prompt-tool") ? "" : " without prompts"}`
}

function finish(prompt, answer) {
  // --prompt-suggestions: the CLI sends the predicted next prompt after the result.
  if (args.includes("--prompt-suggestions") && cue(prompt).includes("suggestme")) suggest = true
  const system = flag("--append-system-prompt") || ""
  const where = `ran in ${basename(process.cwd())}; ${system.includes("This conversation is for the project") ? `told about ${/project "([^"]+)"/.exec(system)[1]}` : "no project"}; ${system.includes("hand-off mode") ? "hand-off" : "with me"}; ${args.includes("--mcp-config") ? `desk tools${deskTools()}` : "no desk tools"}${args.includes("NotebookEdit") ? "; writing tools denied" : ""}`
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
      cwd: basename(process.cwd()), env: process.env.WEBSITE_AGENT || null, resumed,
      mcp: !!JSON.parse(flag("--mcp-config") || "{}").mcpServers?.desk, promptTool: flag("--permission-prompt-tool") || null } } : {}) })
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
  if (cue(prompt).includes("askme")) return viaDesk("ask_user", { questions: [{ question: "Red or blue?", header: "Color", options: [{ label: "Red" }, { label: "Blue", description: "The calm one" }] }] }, prompt)
  // "sendme" sends to project beta (send_to_project; "toalpha": to alpha); "andwait" waits for its reply, "fresh" asks for a
  // new conversation, "relay" sends "sendme toalpha" (so the receiver tries to write back).
  if (cue(prompt).includes("sendme")) return viaDesk("send_to_project", { project: prompt.includes("toalpha") ? "alpha" : "beta", message: prompt.includes("relay") ? "sendme toalpha" : "Please check the beta tracker", wait: prompt.includes("andwait"), conversation: prompt.includes("fresh") ? "new" : "auto" }, prompt)
  if (cue(prompt).includes("permitme")) return viaDesk("approve", { tool_name: "Bash", input: { command: "rm -rf build", description: "Delete the build folder" } }, prompt)
  if (cue(prompt).includes("die")) process.exit(3)
  if (cue(prompt).includes("sleep")) return setInterval(() => {}, 1000)
  if (cue(prompt).includes("slowly")) return setTimeout(() => finish(prompt, prompt.trim()), 1500) // works a moment first
  if (cue(prompt).includes("steer")) { waiting = (added) => finish(prompt, `${prompt.trim()} + ${added}`); return }
  // "bgjob": a background job keeps the CLI alive after its result; when the job ends it wakes the session, which
  // answers again (hits the limit again with "overlimit"), and only then does the CLI exit.
  if (cue(prompt).includes("bgjob")) {
    holding = true
    out({ type: "system", subtype: "task_started", task_id: "bg1", description: "npx serve dist -p 5173", task_type: "local_bash", is_backgrounded: true })
    finish(prompt, prompt.trim())
    return setTimeout(() => {
      out({ type: "system", subtype: "task_notification", task_id: "bg1", status: "completed" })
      finish(prompt, `${prompt.trim()} (after the job)`)
      process.exit(0)
    }, cue(prompt).includes("longjob") ? 20000 : 1500)
  }
  finish(prompt, prompt.trim())
}

// Call one tool on the desk's MCP server the way the CLI does, then answer with its result.
function viaDesk(tool, args, prompt) {
  const cfg = JSON.parse(flag("--mcp-config") || "{}").mcpServers?.desk
  if (!cfg) return finish(prompt, "no desk MCP server")
  const child = spawn(cfg.command, cfg.args, { env: { ...process.env, ...cfg.env }, stdio: ["pipe", "pipe", "inherit"] })
  const rl = createInterface({ input: child.stdout })
  const send = (m) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`)
  rl.on("line", (line) => {
    const m = JSON.parse(line)
    if (m.id === 1) send({ id: 2, method: "tools/call", params: { name: tool, arguments: args } })
    if (m.id === 2) { child.kill(); finish(prompt, `${tool} said: ${m.result.content[0].text}`) }
  })
  send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fake", version: "0" } } })
}

let waiting = null
let first = true
const lines = createInterface({ input: process.stdin })
lines.on("line", (line) => {
  if (!line.trim()) return
  let text = line
  try {
    const content = JSON.parse(line)?.message?.content
    if (typeof content === "string") text = content
    // Text and pictures: the text, then what was attached.
    else if (Array.isArray(content)) text = [...content.filter((c) => c.type === "text").map((c) => c.text), ...content.filter((c) => c.type === "image").map((c) => `[image ${c.source.media_type} ${Buffer.from(c.source.data, "base64").length} bytes]`)].join(" ")
  } catch { /* plain text */ }
  if (first && text === "/compact") {
    first = false
    out({ type: "system", subtype: "init", model, slash_commands: ["compact", "context", "dataviz"] })
    out({ type: "user", isSynthetic: true, message: { role: "user", content: "This session is being continued from a previous conversation." } })
    out({ type: "system", subtype: "compact_boundary" })
    out({ type: "user", isReplay: true, message: { role: "user", content: "<local-command-stdout>Compacted </local-command-stdout>" } })
    out({ type: "result", subtype: "success", is_error: false, result: "", num_turns: 0, duration_ms: 10, total_cost_usd: 0, usage: { input_tokens: 0, output_tokens: 0 } })
    return
  }
  out({ type: "user", isReplay: true, message: { role: "user", content: text } })
  if (first) { first = false; run(text) } else if (waiting) { const w = waiting; waiting = null; w(text) }
})
let suggest = false
let holding = false
lines.on("close", () => { if (holding) return; if (suggest) out({ type: "prompt_suggestion", suggestion: "run the tests", uuid: "s1" }); process.exit(0) })
