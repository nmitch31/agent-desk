// send_to_project: one conversation sends a message to another project's conversation, once the person says Send.
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import test from "node:test"

import { loadConfig } from "../server/config.mjs"
import { createDesk } from "../server/index.mjs"

test("a conversation sends to another project's conversation with the person's OK, and can wait for the reply", { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "desk-send-"))
  for (const p of ["alpha", "beta"]) mkdirSync(join(dir, p))
  writeFileSync(join(dir, "projects.json"), JSON.stringify([
    { id: "alpha", name: "Alpha", path: join(dir, "alpha") },
    { id: "beta", name: "Beta", path: join(dir, "beta"), start: "Connect to Beta and pull." },
  ]))
  const config = loadConfig({ DESK_DATA: dir, DESK_CLAUDE: join(import.meta.dirname, "fake-claude.mjs"), DESK_WORKDIR: dir,
    DESK_CODEX: join(dir, "no-codex"), DESK_AUTO_TITLE: "0", DESK_PROJECTS: join(dir, "projects.json"), DESK_TOKEN: "" })
  const { server, desk } = createDesk(config)
  try {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
    const base = `http://127.0.0.1:${server.address().port}`
    const post = async (path, body) => (await fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json", "X-Desk": "1" }, body: JSON.stringify(body) })).json()
    const state = async () => (await fetch(`${base}/api/state`)).json()
    const until = async (check) => {
      for (let i = 0; i < 300; i++) { const s = await state(); if (check(s)) return s; await delay(50) }
      assert.fail("timed out")
    }
    const card = async (id) => (await until((s) => s.requests.find((r) => r.id === id)?.asking?.length)).requests.find((r) => r.id === id).asking[0]
    const reply = async (id) => { await until((s) => s.requests.find((r) => r.id === id)?.status === "done"); return (await (await fetch(`${base}/api/request/${id}`)).json()).result }
    const beta = (s) => s.requests.filter((r) => r.project === "beta").reverse() // oldest first

    // 1. No Beta conversation yet: a new one, opened with Beta's Start text; the sender waits and gets its reply.
    const a = await post("/api/send", { text: "sendme andwait", model: "sonnet", project: "alpha" })
    const c1 = await card(a.id)
    assert.deepEqual([c1.kind, c1.payload.projectName, c1.payload.target, c1.payload.wait, c1.payload.message], ["send", "Beta", null, true, "Please check the beta tracker"])
    assert.equal((await post("/api/answer", { id: c1.id, allow: true })).ok, true)
    const said1 = await reply(a.id)
    let s = await state()
    const [first] = beta(s)
    assert.ok(first.text.startsWith("Connect to Beta and pull.\n\n---\n\nMessage from another Agent Desk conversation"), first.text)
    assert.ok(first.text.endsWith("project Alpha), sent with the user's OK. Answer in your reply as usual: it goes back to that conversation by itself when you finish, so don't send it a message:\n\nPlease check the beta tracker"), first.text)
    assert.deepEqual([first.sentFrom.thread, first.sentFrom.request], [a.thread, a.id])
    assert.match(said1, new RegExp(`send_to_project said: Sent with the user's OK to \\[new conversation\\]\\(#${first.thread}\\) \\(Beta, a new conversation\\)\\. Its reply \\(done\\):\\n\\nDone \\(new\\): Connect to Beta`))

    // 2. That Beta conversation is idle and recent, so the next message continues it (no Start text this time).
    const b = await post("/api/send", { text: "sendme again", model: "sonnet", project: "alpha" })
    const c2 = await card(b.id)
    assert.equal(c2.payload.target.thread, first.thread)
    await post("/api/answer", { id: c2.id, allow: true })
    assert.match(await reply(b.id), /\(Beta, continued an existing conversation\)\. It starts there now/)
    s = await until((x) => beta(x).length === 2)
    assert.equal(beta(s)[1].thread, first.thread)
    assert.ok(beta(s)[1].text.startsWith("Message from another Agent Desk conversation"))

    // 3. "Start a new conversation instead" on the card.
    const c = await post("/api/send", { text: "sendme once more", model: "sonnet", project: "alpha" })
    await post("/api/answer", { id: (await card(c.id)).id, allow: true, fresh: true })
    await reply(c.id)
    s = await until((x) => beta(x).length === 3)
    assert.notEqual(beta(s)[2].thread, first.thread)

    // 4. Don't send: nothing reaches Beta, and the run hears why.
    const d = await post("/api/send", { text: "sendme please", model: "sonnet", project: "alpha" })
    await post("/api/answer", { id: (await card(d.id)).id, allow: false, reason: "not now" })
    assert.match(await reply(d.id), /send_to_project said: The user chose not to send it: not now/)
    assert.equal(beta(await state()).length, 3)

    // 5. Waiting on its own project would wait behind itself: refused without a card.
    const e = await post("/api/send", { text: "sendme andwait", model: "sonnet", project: "beta" })
    assert.match(await reply(e.id), /wait is not possible within this conversation's own project/)

    // 7. The receiver tries to write back while the sender waits for it: refused (its reply goes back by itself).
    const g = await post("/api/send", { text: "sendme andwait relay", model: "sonnet", project: "alpha" })
    await post("/api/answer", { id: (await card(g.id)).id, allow: true })
    assert.match(await reply(g.id), /Its reply \(done\):\n\nDone \(\w+\): send_to_project said: "another conversation" is waiting for this reply and gets it as soon as you finish/)

    // 8. Later (the sender no longer waits), writing back to Alpha goes to the conversation that wrote, not a new one.
    s = await state()
    const got = s.requests.find((r) => r.sentFrom?.request === g.id)
    const h = await post("/api/send", { text: "sendme toalpha", model: "sonnet", thread: got.thread })
    const hc = await card(h.id)
    assert.equal(hc.payload.target.thread, g.thread)
    await post("/api/answer", { id: hc.id, allow: false })
    await reply(h.id)

    // 6. Hand off mode has no desk tools at all.
    await post("/api/style", { style: "handoff" })
    const f = await post("/api/send", { text: "sendme while away", model: "sonnet", project: "alpha" })
    assert.match(await reply(f.id), /no desk MCP server/)
  } finally {
    desk.stopAll()
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
    rmSync(dir, { force: true, recursive: true, maxRetries: 12, retryDelay: 250 })
  }
})
