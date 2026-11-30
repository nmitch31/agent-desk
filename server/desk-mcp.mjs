#!/usr/bin/env node
// The desk's own MCP server, started by each desk Claude run (--mcp-config). It gives the run two tools that reach the
// person at the page, the way the terminal does:
// - ask_user: multiple-choice questions (headless runs have no AskUserQuestion); the run waits for the answer.
// - approve: Claude Code's permission prompt (--permission-prompt-tool); the run waits for Allow or Deny.
// It talks only to the desk on this computer, with a token made for this one run (DESK_ASK_URL, DESK_ASK_TOKEN).
// No dependencies: MCP over stdio is newline-delimited JSON-RPC.

const URL_BASE = process.env.DESK_ASK_URL || ""
const TOKEN = process.env.DESK_ASK_TOKEN || ""

const QUESTION_SCHEMA = {
  type: "object",
  properties: {
    questions: {
      type: "array", minItems: 1, maxItems: 4,
      description: "1 to 4 questions, shown together.",
      items: {
        type: "object",
        properties: {
          question: { type: "string", description: "The full question, ending with a question mark." },
          header: { type: "string", description: "A very short label (max 12 characters)." },
          options: {
            type: "array", minItems: 2, maxItems: 4,
            items: { type: "object", properties: { label: { type: "string" }, description: { type: "string" } }, required: ["label"] },
            description: "2 to 4 choices. Put a recommended one first and add \"(Recommended)\" to its label. The person can always type their own answer instead.",
          },
          multiSelect: { type: "boolean", description: "True when several choices may be picked." },
        },
        required: ["question", "options"],
      },
    },
  },
  required: ["questions"],
}

const TOOLS = [
  {
    name: "ask_user",
    description: "Ask the person multiple-choice questions in Agent Desk and wait for their answer (this replaces AskUserQuestion, which is not available here). Use it only when you are blocked on a decision that is genuinely theirs to make. Each option has a label and an optional description; the person may also type their own answer.",
    inputSchema: QUESTION_SCHEMA,
  },
  {
    name: "approve",
    description: "Permission prompt for Agent Desk (called by Claude Code itself, not by the model).",
    inputSchema: { type: "object", properties: { tool_name: { type: "string" }, input: { type: "object" }, tool_use_id: { type: "string" } }, required: ["tool_name"] },
  },
]

const send = (m) => process.stdout.write(`${JSON.stringify(m)}\n`)
const text = (t, isError = false) => ({ content: [{ type: "text", text: t }], ...(isError ? { isError: true } : {}) })

async function call(path, body) {
  const res = await fetch(URL_BASE + path, { method: "POST", headers: { "Content-Type": "application/json", "X-Desk-Ask": TOKEN }, body: JSON.stringify(body) })
  const out = await res.json().catch(() => ({}))
  if (!res.ok || !out.ok) throw new Error(out.message || `the desk answered HTTP ${res.status}`)
  return out
}

// Post the prompt, then wait for the person (the desk holds each wait up to ~25 s; repeat until answered).
async function ask(kind, payload) {
  const { id } = await call("/api/ask", { kind, payload })
  for (;;) {
    const out = await call("/api/ask/wait", { id })
    if (out.done) return out.answer
  }
}

async function tool(name, args) {
  if (!URL_BASE || !TOKEN) return text("Agent Desk is not reachable from this run.", true)
  if (name === "ask_user") {
    const answer = await ask("question", { questions: args?.questions || [] })
    return text(answer)
  }
  if (name === "approve") {
    const a = await ask("permission", { tool: String(args?.tool_name || "tool"), input: args?.input || {} })
    return text(JSON.stringify(a.behavior === "allow"
      ? { behavior: "allow", updatedInput: args?.input || {} }
      : { behavior: "deny", message: a.message || "The person denied this in Agent Desk." }))
  }
  return text(`Unknown tool ${name}.`, true)
}

let buf = ""
process.stdin.setEncoding("utf8")
process.stdin.on("data", (chunk) => {
  buf += chunk
  let i
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i).trim()
    buf = buf.slice(i + 1)
    if (!line) continue
    let m
    try { m = JSON.parse(line) } catch { continue }
    if (m.method === "initialize") {
      send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: m.params?.protocolVersion || "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "desk", version: "1.0.0" } } })
    } else if (m.method === "tools/list") {
      send({ jsonrpc: "2.0", id: m.id, result: { tools: TOOLS } })
    } else if (m.method === "tools/call") {
      tool(m.params?.name, m.params?.arguments)
        .then((result) => send({ jsonrpc: "2.0", id: m.id, result }))
        .catch((e) => send({ jsonrpc: "2.0", id: m.id, result: text(`Could not reach the person: ${e.message}`, true) }))
    } else if (m.id !== undefined) {
      send({ jsonrpc: "2.0", id: m.id, result: {} })
    }
  }
})
process.stdin.on("end", () => process.exit(0))
