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
