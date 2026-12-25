import test from "node:test"
import assert from "node:assert/strict"
import { Desk } from "../server/desk.mjs"

// The user, 2026-12-24: in Hand off, a Codex takeover that hits its own limit goes back to Claude once Claude's limit
// has reset. Only once, never in Careful, never when Claude's reset time is unknown or still ahead.
test("a takeover is handed back once in Hand off after the other limit has reset", () => {
  const desk = Object.create(Desk.prototype)
  const past = new Date(Date.now() - 60000).toISOString()
  const ahead = new Date(Date.now() + 3600000).toISOString()
  desk.config = { defaultModel: "opus", codexModel: "gpt-test" }
  desk.models = { opus: { provider: "claude" }, "gpt-test": { provider: "openai" } }
  desk.store = { state: { meta: {}, claudeLimit: { at: past, until: past } } }
  const codexTakeover = { thread: "t", kind: "overflow", auto: true, hops: 1, model: "gpt-test", provider: "openai", style: "handoff" }

  assert.deepEqual(desk.fallback(codexTakeover), { model: "opus", provider: "claude" })
  assert.equal(desk.fallback({ ...codexTakeover, style: undefined }), null) // Careful keeps pausing
  assert.equal(desk.fallback({ ...codexTakeover, hops: 2 }), null) // already handed back once
  desk.store.state.claudeLimit.until = ahead
  assert.equal(desk.fallback(codexTakeover), null) // Claude still limited
  desk.store.state.claudeLimit.until = null
  assert.equal(desk.fallback(codexTakeover), null) // reset time unknown
  delete desk.store.state.claudeLimit
  assert.deepEqual(desk.fallback(codexTakeover), { model: "opus", provider: "claude" })

  // A message rerouted to Codex while Claude was limited counts as one switch too.
  assert.deepEqual(desk.fallback({ thread: "t", model: "gpt-test", provider: "openai", style: "handoff", switched: { from: "opus" } }), { model: "opus", provider: "claude" })
  assert.equal(desk.fallback({ thread: "t", model: "gpt-test", provider: "openai", switched: { from: "opus" } }), null)
  // Read-only actions and other kinds never switch.
  assert.equal(desk.fallback({ ...codexTakeover, kind: "handover" }), null)
  assert.equal(desk.fallback({ ...codexTakeover, readOnly: true }), null)
  // A first switch is unchanged.
  assert.deepEqual(desk.fallback({ thread: "t", model: "opus", provider: "claude" }), { model: "gpt-test", provider: "openai" })
  assert.equal(desk.hops({ kind: "overflow" }), 1)
  assert.equal(desk.hops({}), 0)
})

// The user, 2026-12-24: when both are limited in Hand off, Claude picks the reply up again after its reset time.
test("a paused Hand off reply waits for Claude's reset, then Claude resumes it once", () => {
  const desk = Object.create(Desk.prototype)
  const ahead = new Date(Date.now() + 3600000).toISOString()
  const rows = []
  const update = (id, patch) => Object.assign(rows.find((r) => r.id === id), patch)
  desk.config = { defaultModel: "opus", codexModel: "gpt-test" }
  desk.models = { opus: { provider: "claude" }, "gpt-test": { provider: "openai" } }
  desk.store = { requests: rows, state: { meta: {}, archived: {}, autoCodex: true, claudeLimit: { at: ahead, until: ahead } },
    find: (id) => rows.find((r) => r.id === id), update, thread: (t) => rows.filter((r) => r.thread === t) }
  const took = []
  desk.overflow = (o) => { took.push(o); return { ok: true } }
  const paused = { id: "a", thread: "t", kind: "overflow", hops: 1, model: "gpt-test", provider: "openai", style: "handoff", status: "failed", limited: true }
  rows.push(paused)

  desk.markWaitClaude(paused)
  assert.equal(paused.waitClaude, ahead)
  const base = { ...paused, waitClaude: undefined }
  for (const r of [{ ...base, id: "x", style: undefined }, { ...base, id: "y", hops: 2 }, { ...base, id: "z", kind: "review" }]) {
    desk.markWaitClaude(r)
    assert.equal(r.waitClaude, undefined)
  }
  desk.resumeAfterReset()
  assert.equal(took.length, 0) // reset still ahead
  desk.store.state.claudeLimit.until = new Date(Date.now() - 120000).toISOString()
  desk.resumeAfterReset()
  assert.deepEqual(took, [{ id: "a", auto: true, target: { model: "opus", provider: "claude" }, resumed: true }])
  assert.equal(paused.waitClaude, null)
  desk.resumeAfterReset()
  assert.equal(took.length, 1) // once

  // The user wrote again in the meantime: the wait is dropped, nothing resumes.
  const later = { ...paused, id: "b", waitClaude: ahead }
  rows.push(later, { id: "c", thread: "t", status: "done" })
  desk.resumeAfterReset()
  assert.equal(later.waitClaude, null)
  assert.equal(took.length, 1)
  // Do not resume: the wait is cleared without a message, and nothing resumes.
  desk.onChange = () => {}
  const stay = { ...paused, id: "e", thread: "v", waitClaude: ahead }
  rows.push(stay)
  assert.equal(desk.cancelResume("e").ok, true)
  assert.equal(stay.waitClaude, null)
  assert.equal(desk.cancelResume("e").ok, false)
  desk.resumeAfterReset()
  assert.equal(took.length, 1)
  // Auto switch off: nothing resumes.
  const off = { ...paused, id: "d", thread: "u", waitClaude: ahead }
  rows.push(off)
  desk.store.state.autoCodex = false
  desk.resumeAfterReset()
  assert.equal(took.length, 1)
})
