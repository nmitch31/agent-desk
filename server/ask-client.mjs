// How a run's helper (the desk's MCP server for Claude and Codex, Codex's permission hook) reaches the person at the
// page: post a question or permission prompt to the desk on this computer with the run's own token, then wait for the
// answer (the desk holds each wait up to ~25 s; repeat until answered).
export async function deskCall(base, token, path, body) {
  // A desk hold lasts about 25 s. Bound each transport attempt, never the
  // person's response time. A redirect must not forward the run credential.
  const res = await fetch(base + path, { method: "POST", redirect: "error", signal: AbortSignal.timeout(60_000),
    headers: { "Content-Type": "application/json", "X-Desk-Ask": token }, body: JSON.stringify(body) })
  const out = await res.json().catch(() => ({}))
  if (!res.ok || !out.ok) throw new Error(out.message || `the desk answered HTTP ${res.status}`)
  return out
}

export async function askDesk(base, token, kind, payload) {
  const { id } = await deskCall(base, token, "/api/ask", { kind, payload })
  for (;;) {
    const out = await deskCall(base, token, "/api/ask/wait", { id })
    if (out.done) return out.answer
  }
}

// After send_to_project with wait: the other conversation's reply, once it has finished (each call held up to ~25 s).
export async function replyOf(base, token, id) {
  for (;;) {
    const out = await deskCall(base, token, "/api/ask/reply", { id })
    if (out.done) return out
  }
}
