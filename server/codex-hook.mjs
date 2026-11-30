#!/usr/bin/env node
// Codex's PermissionRequest hook for desk runs in Careful mode: when Codex asks to go beyond its sandbox (network,
// writing outside the project), the request shows in Agent Desk as Allow once / Deny and Codex waits for the answer.
// The desk passes its address and the run's token as arguments: node codex-hook.mjs <desk url> <token>.
// Codex sends { tool_name, tool_input: { command, description }, ... } on stdin and reads the decision on stdout.
import { readFileSync } from "node:fs"

import { askDesk } from "./ask-client.mjs"

const [base = "", token = ""] = process.argv.slice(2)
let input = {}
try { input = JSON.parse(readFileSync(0, "utf8") || "{}") } catch { /* no input: still a decision below */ }
const decide = (decision) => process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision } }))

try {
  if (!base || !token) throw new Error("this run has no way to reach Agent Desk")
  const a = await askDesk(base, token, "permission", { tool: String(input.tool_name || "tool"), input: input.tool_input || {} })
  decide(a?.behavior === "allow" ? { behavior: "allow" } : { behavior: "deny", message: a?.message || "The user denied this in Agent Desk." })
} catch (e) {
  // Careful mode means the person decides: when they can't be asked, the answer is no.
  decide({ behavior: "deny", message: `Could not ask the user in Agent Desk (${e.message}), so this was not allowed.` })
}
