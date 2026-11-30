#!/usr/bin/env node
// Stands in for the `codex` CLI in tests: answers `--version`, and for `exec` prints `codex exec --json` events and
// writes the session file the real CLI keeps, so the desk can read the context size from it.
// Like the real CLI with the desk's settings: "askme" starts the MCP server given as -c mcp_servers.desk.* and calls
// its ask_user tool; "permitme" runs the PermissionRequest hook given as -c hooks.PermissionRequest=[...] with a
// network request, as Codex does when it wants to go beyond its sandbox.
import { spawn } from "node:child_process"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createInterface } from "node:readline"

const args = process.argv.slice(2)
if (args[0] === "--version") { process.stdout.write("codex-cli 0.0.0-fake\n"); process.exit(0) }
const prompt = readFileSync(0, "utf8")
const resume = args[1] === "resume"
const session = resume ? args[args.length - 2] : "0a1b2c3d-0000-7000-8000-00000000c0de"
const out = (e) => process.stdout.write(`${JSON.stringify(e)}\n`)

// A -c key=value override's raw value.
const setting = (key) => { const a = args.find((x) => x.startsWith(`${key}=`)); return a === undefined ? undefined : a.slice(key.length + 1) }
const tomlString = (s) => JSON.parse(s) // the desk writes TOML basic strings, which read as JSON strings

function askViaMcp() {
  const command = setting("mcp_servers.desk.command")
  if (!command) return Promise.resolve("no desk MCP server")
  const env = {}
  for (const m of (setting("mcp_servers.desk.env") || "").matchAll(/(\w+)=("(?:[^"\\]|\\.)*")/g)) env[m[1]] = tomlString(m[2])
  const child = spawn(tomlString(command), JSON.parse(setting("mcp_servers.desk.args")), { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "inherit"] })
  const send = (m) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`)
  return new Promise((resolve) => {
    let tools = ""
    createInterface({ input: child.stdout }).on("line", (line) => {
      const m = JSON.parse(line)
      if (m.id === 1) send({ id: 2, method: "tools/list" })
      if (m.id === 2) {
        tools = m.result.tools.map((t) => t.name).join(",")
        send({ id: 3, method: "tools/call", params: { name: "ask_user", arguments: { questions: [{ question: "Red or blue?", options: [{ label: "Red" }, { label: "Blue" }] }] } } })
      }
      if (m.id === 3) { child.kill(); resolve(`ask_user said: ${m.result.content[0].text} (tools: ${tools}; approval ${setting("mcp_servers.desk.default_tools_approval_mode")})`) }
    })
    send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fake-codex", version: "0" } } })
  })
}

function askViaHook() {
  const hooks = setting("hooks.PermissionRequest")
  if (!hooks) return Promise.resolve("no permission hook")
  const command = tomlString(/command=("(?:[^"\\]|\\.)*")/.exec(hooks)[1])
  const child = spawn(command, { shell: true, stdio: ["pipe", "pipe", "inherit"] })
  let said = ""
  child.stdout.on("data", (b) => { said += b })
  child.stdin.end(JSON.stringify({ hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input: { command: "curl -s https://example.com", description: "Fetch example.com outside the sandbox?" } }))
  return new Promise((resolve) => child.on("close", () => resolve(`hook said: ${said.trim()} (trust skipped: ${args.includes("--dangerously-bypass-hook-trust")})`)))
}

out({ type: "thread.started", thread_id: session })
out({ type: "turn.started" })
out({ type: "item.completed", item: { id: "item_0", type: "error", message: "A notice that is not a failure." } })
out({ type: "item.started", item: { id: "item_1", type: "command_execution", command: "/bin/zsh -lc 'ls'", status: "in_progress" } })
out({ type: "item.completed", item: { id: "item_1", type: "command_execution", command: "/bin/zsh -lc 'ls'", exit_code: 0, status: "completed" } })
if (prompt.includes("codexfail")) { out({ type: "turn.failed", error: { message: "The model refused." } }); process.exit(1) }
const answer = prompt.includes("askme") ? await askViaMcp() : prompt.includes("permitme") ? await askViaHook() : ""
out({ type: "item.completed", item: { id: "item_2", type: "agent_message", text: answer || `Codex ${resume ? "resumed" : "new"} [${args.join(" ")}] saw: ${prompt}` } })
out({ type: "turn.completed", usage: { input_tokens: 5000, cached_input_tokens: 4000, output_tokens: 50 } })

const now = new Date()
const dir = join(process.env.CODEX_HOME, "sessions", String(now.getFullYear()), String(now.getMonth() + 1).padStart(2, "0"), String(now.getDate()).padStart(2, "0"))
mkdirSync(dir, { recursive: true })
writeFileSync(join(dir, `rollout-x-${session}.jsonl`), `${JSON.stringify({ type: "session_meta", payload: {} })}\n${JSON.stringify({ type: "event_msg", payload: { type: "token_count", info: { last_token_usage: { total_tokens: 2600 }, model_context_window: 260000 } } }).replace('"type":"token_count"', '"type":"token_count"')}\n`)
