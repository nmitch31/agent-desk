import assert from "node:assert/strict"
import { once } from "node:events"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { loadConfig } from "../server/config.mjs"
import { createDesk } from "../server/index.mjs"
import { Store } from "../server/store.mjs"

test("prompt review drafts only the supplied text and never starts a task", async t => {
  const { desk, server, store } = fixture(t)
  const base = await serve(server)
  const post = async (text, headers = { "X-Desk": "1" }) => fetch(base + "/api/improve-prompt",
    { method: "POST", headers, body: JSON.stringify({ text, images: ["private"], thread: "ignored" }) })
  const original = "Can you explain @img1 without changing anything?"
  let calls = 0
  desk.noTools = async (prompt, input, timeout) => {
    calls++
    assert.equal(input, original)
    assert.match(prompt, /Never invent/)
    assert.equal(timeout, 120000)
    return "Explain @img1. Make no changes."
  }
  assert.equal((await post(original, {})).status, 403)
  assert.equal((await post(" ")).status, 400)
  assert.deepEqual(await (await post(original)).json(), { ok: true, draft: "Explain @img1. Make no changes." })
  assert.equal(calls, 1)
  desk.noTools = async () => ""
  assert.equal((await post(original)).status, 400)
  assert.equal(store.requests.length, 0)
  assert.equal(store.revision, 0)
})

test("prompt switches persist independently and do not intercept normal sends", async t => {
  const { desk, server, store } = fixture(t)
  const base = await serve(server)
  desk.pump = () => {}
  const post = async (path, data) => (await fetch(base + "/api/" + path, {
    method: "POST", headers: { "X-Desk": "1" }, body: JSON.stringify(data)
  })).json()
  const { thread } = await post("send", { text: "Reviewed", improve: true })
  const other = await post("send", { text: "Ordinary" })
  assert.equal(new Store(store.dir).state.meta[thread].improve, true)
  assert.equal(store.state.meta[other.thread].improve, undefined)
  assert.equal((await post("improve-setting", { thread, improve: "false" })).ok, false)
  assert.equal((await post("improve-setting", { thread: "missing", improve: true })).ok, false)
  assert.equal((await post("improve-setting", { thread, improve: false })).ok, true)
  await post("wb-item", { month: "2026-12", item: "P2b", improve: true })
  const saved = new Store(store.dir).state
  assert.equal(saved.meta[thread].improve, false)
  assert.equal(saved.wbItems["2026-12:P2"].improve, true)
  assert.deepEqual(saved.requests.map(r => r.text), ["Reviewed", "Ordinary"])
})

function fixture(t, token = "") {
  const dir = mkdtempSync(join(tmpdir(), "desk-backend-"))
  const config = loadConfig({ DESK_DATA: dir, DESK_WORKDIR: dir, DESK_TOKEN: token, DESK_OPENAI_MODELS: "off" })
  config.dist = join(dir, "dist").replaceAll("\\", "/")
  const made = createDesk(config)
  t.after(async () => {
    if (made.server.listening) await new Promise(resolve => made.server.close(resolve))
    rmSync(dir, { recursive: true, force: true })
  })
  return made
}

test("resuming Codex refreshes question instructions in both directions without opening new sessions", t => {
  const { desk, store } = fixture(t)
  desk.askUrl = "http://127.0.0.1"
  const base = { thread: "conversation", provider: "openai", model: "gpt-test", text: "continue" }
  store.add({ ...base, id: "one", session: "existing", status: "done" })
  const away = store.add({ ...base, id: "two", style: "handoff" })
  const prompt = desk.prompt(away)
  assert.match(prompt, /No user question cards/)
  assert.match(prompt, /Do not stop to wait/)
  assert.doesNotMatch(prompt, /mcp__desk__ask_user|confirms each send/)
  assert.match(desk.codexArgs(away).join(" "), /DESK_TOOLS="send"/)
  store.update("two", { session: "existing", status: "done" })
  const back = store.add({ ...base, id: "three" })
  assert.match(desk.prompt(back), /Careful mode.*mcp__desk__ask_user/)
  assert.doesNotMatch(desk.prompt(back), /No user question cards/)
  assert.match(desk.codexArgs(back).join(" "), /DESK_TOOLS="page"/)
  assert.equal(desk.codexArgs(back).at(-2), "existing")
})

test("a finished Hand off reply cannot leave a phantom question card unexplained", t => {
  const { desk, store } = fixture(t)
  const result = "I’ve sent these choices through the question tool. I’ll wait for your answers."
  const row = store.add({ id: "abc123", thread: "t", style: "handoff", status: "done", result })
  assert.match(desk.snapshot().requests[0].result, /No question card was sent/)
  assert.match(desk.detail(row.id).result, /Reply in this conversation/)
  assert.equal(row.result, result)
  assert.equal(desk.shown({ ...row, style: "careful" }).result, result)
  const ordinary = "No questions were sent through the question tool."
  assert.equal(desk.shown({ ...row, result: ordinary }).result, ordinary)
})

async function serve(server) {
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  return "http://127.0.0.1:" + server.address().port
}

test("polls transfer only live fields until a save, then refresh all history", async t => {
  const { desk, server, store } = fixture(t)
  const base = await serve(server)
  const poll = async revision => (await fetch(base + "/api/state", {
    headers: revision ? { "X-Desk-Revision": revision } : {}
  })).json()
  const row = { id: "abc123", thread: "example", model: "opus", text: "a".repeat(400000), status: "running" }
  store.add(row)
  desk.jobs.set(row.id, {})
  const first = await poll()
  assert.equal(first.requests[0].text, row.text)
  const delta = await poll(first.revision)
  assert.equal(delta.delta, true)
  assert.equal(delta.requests[0].id, row.id)
  assert.equal(delta.requests[0].lastStep, null)
  assert.ok(JSON.stringify(delta).length < 5000)
  writeFileSync(store.runFile(row.id), JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "live update" }] } }) + "\n")
  assert.equal((await poll(first.revision)).requests[0].lastStep.say, "live update")
  desk.jobs.delete(row.id)
  store.update(row.id, { status: "done", result: "finished" })
  const finished = await poll(first.revision)
  assert.equal(finished.delta, false)
  assert.equal(finished.requests[0].result, "finished")
  assert.deepEqual((await poll(finished.revision)).requests, [])
  assert.equal((await poll("prior-instance.2")).delta, false)
  assert.equal((await poll()).delta, false)
})

test("static asset caching, fallback and safe authentication errors", async t => {
  const { server, config } = fixture(t, "abcd")
  mkdirSync(join(config.dist, "assets"), { recursive: true })
  writeFileSync(join(config.dist, "assets", "bundle.js"), "/* built */")
  writeFileSync(join(config.dist, "index.html"), "home")
  const base = await serve(server)
  const get = (path, cookie = "abcd") => fetch(base + path, { headers: { cookie: "desk_token=" + cookie } })
  assert.equal((await get("/", "%ZZ")).status, 401)
  assert.equal((await get("/", "%C3%A9bcd")).status, 401)
  const asset = await get("/assets/bundle.js")
  assert.match(asset.headers.get("cache-control"), /immutable/)
  assert.equal(await asset.text(), "/* built */")
  const fallback = await get("/assets/missing.js")
  assert.equal(await fallback.text(), "home")
  assert.equal(fallback.headers.get("cache-control"), "no-store")
  assert.equal((await get("/%2e%2e%5cother")).status, 400)
})

test("a blocked writer holds its place and shutdown starts no queued work", t => {
  const { desk, store, config } = fixture(t)
  config.projects = [{ id: "p", maxRunning: 1 }]
  config.maxParallel = 4
  const starts = []
  desk.start = r => starts.push(r.id)
  store.add({ id: "busy", thread: "other", project: "p", status: "running" })
  store.add({ id: "writer", thread: "t", project: "p", status: "queued" })
  store.add({ id: "read", thread: "t", project: "p", status: "queued", readOnly: true })
  store.add({ id: "independent", thread: "else", project: "p", status: "queued", readOnly: true })
  desk.pump()
  assert.deepEqual(starts, ["independent"])
  desk.stopAll()
  store.update("busy", { status: "done" })
  desk.pump()
  assert.deepEqual(starts, ["independent"])
})

test("handover keeps the exact suffix and stderr retains multibyte diagnostics", t => {
  const { desk, store } = fixture(t)
  const base = { model: "opus", thread: "t", status: "done" }
  const previous = ["early".repeat(9000), "middle".repeat(800), "recent"].map((result, i) =>
    store.add({ ...base, id: String(i), text: "question " + i, result }))
  const current = store.add({ ...base, id: "cafe12", status: "queued", text: "continue" })
  const story = previous.map(r => "User:\n" + r.text + "\n\nReply (opus):\n" + r.result).join("\n\n---\n\n")
  assert.ok(desk.prompt(current).endsWith("[earlier messages left out]\n" + story.slice(-24000) + "\n\n---\n\nThe user's new message:\ncontinue"))
  const error = "界".repeat(12000) + "final"
  writeFileSync(store.errFile(current.id), error)
  assert.equal(desk.detail(current.id).stderr, error.slice(-8000))
})

test("takeover includes the original brief once and waiters follow the final answer", async t => {
  const { desk, store } = fixture(t)
  desk.askUrl = "http://127.0.0.1"
  desk.tokens = new Map([["fixture", "sender"]])
  store.state.meta.t = { workbench: { month: "2026-01", item: "P1" } }
  const base = { thread: "t", profile: { jsonSchema: {}, kind: "implement" }, sentFrom: { request: "sender" } }
  const text = "UNIQUE_BRIEF_" + "z".repeat(30000)
  store.add({ ...base, id: "original", text, status: "failed", result: "limit hit", overflowed: "next" })
  const next = store.add({ ...base, id: "next", provider: "openai", text, status: "queued" })
  const prompt = desk.prompt(next)
  assert.ok(prompt.includes("limit hit"))
  assert.ok(prompt.endsWith(text))
  assert.ok(prompt.length < text.length + 3000)
  const wait = desk.askReply("fixture", { id: "original" })
  store.update("next", { status: "done", result: "completed" })
  assert.equal((await wait).result, "completed")
  assert.equal((await desk.askReply("other", { id: "original" })).ok, false)
})

test("a failed handover save restores the original thread and archive state", t => {
  const { desk, store } = fixture(t)
  const row = store.add({ id: "original", text: "request", thread: "source", model: "opus" })
  const before = JSON.stringify(store.state)
  store.save = () => { throw new Error("disk full") }
  assert.throws(() => desk.startFromHandover(row, "handover"), /disk full/)
  assert.equal(JSON.stringify(store.state), before)
})

test("profile helpers accept only the prompt type assigned to that run", t => {
  const { desk, store } = fixture(t)
  const row = store.add({ id: "profile", thread: "t", model: "opus", profile: { ask: true } })
  desk.jobs.set(row.id, {})
  desk.tokens = new Map([["fixture", row.id]])
  for (const kind of ["send", "permission"]) {
    assert.match(desk.askOpen("fixture", { kind, payload: {} }).message, /unavailable/)
  }
})

test("malformed decisions cannot approve a permission or send", t => {
  const { desk } = fixture(t)
  desk.asks = new Map()
  for (const kind of ["permission", "send"]) {
    const card = { kind, id: kind, done: false, waiters: [] }
    desk.asks.set(kind, card)
    for (const allow of ["false", 1, {}, undefined]) {
      assert.equal(desk.answer({ id: kind, allow }).ok, false)
      assert.equal(card.done, false)
    }
    assert.equal(desk.answer({ id: kind, allow: false }).ok, true)
    assert.equal(card.done, true)
  }
})
