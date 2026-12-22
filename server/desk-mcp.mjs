#!/usr/bin/env node
// The desk's own MCP server, started by each desk Claude run (--mcp-config). It gives the run two tools that reach the
// person at the page, the way the terminal does:
// - ask_user: multiple-choice questions (headless runs have no AskUserQuestion); the run waits for the answer.
// - approve: Claude Code's permission prompt (--permission-prompt-tool); the run waits for Allow or Deny.
// - send_to_project: a message to another project's conversation (the person confirms each one on a card); with
//   wait, the run gets that conversation's reply back.
// It talks only to the desk on this computer, with a token made for this one run (DESK_ASK_URL, DESK_ASK_TOKEN).
// DESK_TOOLS picks what a run sees: "ask" = ask_user only (workbench Discuss); "page" = ask_user + send_to_project (Codex
// in Careful mode; its permission prompts come through its hook); "send" = send_to_project only (Hand off mode, which never
// waits for the person: the desk sends at once, no card); unset = everything (Claude in Careful mode).
// No dependencies: MCP over stdio is newline-delimited JSON-RPC.

import { askDesk, replyOf } from "./ask-client.mjs"
import { createInterface } from "node:readline"

// Only Workbench sessions need the file and command runner.
const workbench = process.env.DESK_TOOLS === "workbench" ? await import("./workbench-tools.mjs") : null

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
    name: "send_to_project",
    description: "Send a message to a conversation in another Agent Desk project, instead of asking the person to copy and paste a prompt there. The person confirms each send on a card first. By default (conversation \"auto\") the desk continues that project's most recent conversation when it is idle and recent, and otherwise starts a new one that opens with the project's Start text. Use wait to get its reply back here when you need it to carry on; leave it off to hand the work over and finish." +
      (process.env.DESK_PROJECT_LIST ? ` Projects: ${process.env.DESK_PROJECT_LIST}.` : ""),
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string", description: "The project's id or name." },
        message: { type: "string", description: "The full message for the other conversation, written so it stands on its own." },
        conversation: { type: "string", description: "\"auto\" (the default), \"new\" for a new conversation, or the id of a conversation to continue." },
        wait: { type: "boolean", description: "Wait for the other conversation's reply and return it (not possible within your own project)." },
      },
      required: ["message"],
    },
  },
  {
    name: "approve",
    description: "Permission prompt for Agent Desk (called by Claude Code itself, not by the model).",
    inputSchema: { type: "object", properties: { tool_name: { type: "string" }, input: { type: "object" }, tool_use_id: { type: "string" } }, required: ["tool_name"] },
  },
]

const MODE = process.env.DESK_TOOLS || ""
const MODES = { ask: ["ask_user"], page: ["ask_user", "send_to_project"], send: ["send_to_project"] }
const LISTED = workbench ? workbench.workbenchTools : !MODE ? TOOLS
  : TOOLS.filter((t) => Object.hasOwn(MODES, MODE) && MODES[MODE].includes(t.name))

const send = (m) => process.stdout.write(`${JSON.stringify(m)}\n`)
const text = (t, isError = false) => ({ content: [{ type: "text", text: t }], ...(isError ? { isError: true } : {}) })

const ask = (kind, payload) => askDesk(URL_BASE, TOKEN, kind, payload)

async function tool(name, args) {
  if (!URL_BASE || !TOKEN) return text("Agent Desk is not reachable from this run.", true)
  if (!LISTED.some((t) => t.name === name)) return text(`Unknown tool ${name}.`, true)
  if (workbench) return text(await workbench.runWorkbenchTool(name, args))
  if (name === "ask_user") {
    const answer = await ask("question", { questions: args?.questions || [] })
    return text(answer)
  }
  if (name === "send_to_project") {
    // A plan the desk refuses (unknown project, waiting on its own project...) comes back as the tool's error, as said.
    let a
    try { a = await ask("send", { project: args?.project, message: args?.message, conversation: args?.conversation, wait: !!args?.wait }) }
    catch (e) { return text(e.message, true) }
    if (!a?.sent) return text(a?.message || "Not sent.", !a?.sent && !a?.declined)
    const where = `[${a.title}](#${a.thread}) (${a.projectName}, ${a.fresh ? "a new conversation" : "continued an existing conversation"}${a.auto ? "; sent at once in hand-off mode" : ""}${a.passed ? `; "${a.passed.title}" is in Careful mode, so a new Hand off conversation took it` : ""})`
    const how = a.auto ? "Sent" : "Sent with the user's OK"
    if (!a.wait) return text(`${how} to ${where}. It ${a.queued ? "waits its turn there" : "starts there now"}; its reply shows in that conversation.`)
    const r = await replyOf(URL_BASE, TOKEN, a.id)
    return text(`${how} to ${where}. Its reply (${r.status}):

${r.result || "(no reply text)"}`, r.status !== "done")
  }
  if (name === "approve") {
    const a = await ask("permission", { tool: String(args?.tool_name || "tool"), input: args?.input || {} })
    return text(JSON.stringify(a.behavior === "allow"
      ? { behavior: "allow", updatedInput: args?.input || {} }
      : { behavior: "deny", message: a.message || "The person denied this in Agent Desk." }))
  }
  return text(`Unknown tool ${name}.`, true)
}

// readline scans each incoming chunk once, including large multipart edits.
createInterface({ input: process.stdin, crlfDelay: Infinity }).on("line", (line) => {
  let m
  try { m = JSON.parse(line) } catch { return }
  if (!m || typeof m !== "object" || Array.isArray(m)) return
  if (m.method === "initialize") {
    send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: m.params?.protocolVersion || "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "desk", version: "1.0.0" } } })
  } else if (m.method === "tools/list") {
    send({ jsonrpc: "2.0", id: m.id, result: { tools: LISTED } })
  } else if (m.method === "tools/call") {
    tool(m.params?.name, m.params?.arguments)
      .then((result) => send({ jsonrpc: "2.0", id: m.id, result }))
      .catch((e) => send({ jsonrpc: "2.0", id: m.id, result: text(`Could not reach the person: ${e.message}`, true) }))
  } else if (m.id !== undefined) {
    send({ jsonrpc: "2.0", id: m.id, result: {} })
  }
})
process.stdin.on("end", () => process.exit(0))
