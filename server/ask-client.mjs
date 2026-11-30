// How a run's helper (the desk's MCP server for Claude and Codex, Codex's permission hook) reaches the person at the
// page: post a question or permission prompt to the desk on this computer with the run's own token, then wait for the
// answer (the desk holds each wait up to ~25 s; repeat until answered).
export async function askDesk(base, token, kind, payload) {
  const call = async (path, body) => {
    const res = await fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json", "X-Desk-Ask": token }, body: JSON.stringify(body) })
    const out = await res.json().catch(() => ({}))
    if (!res.ok || !out.ok) throw new Error(out.message || `the desk answered HTTP ${res.status}`)
    return out
  }
  const { id } = await call("/api/ask", { kind, payload })
  for (;;) {
    const out = await call("/api/ask/wait", { id })
    if (out.done) return out.answer
  }
}
