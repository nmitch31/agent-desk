import assert from "node:assert/strict"
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { Progress, codexContext, readProgress, short } from "../server/progress.mjs"

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "desk-progress-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test("progress preserves partial UTF-8 and multi-block events across polls and truncation", (t) => {
  const path = join(scratch(t), "output.jsonl")
  const line = Buffer.from(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "🍎" } }) + "\r\n")
  const cut = line.indexOf("🍎") + 2
  writeFileSync(path, line.subarray(0, cut))
  assert.equal(readProgress(path).stepCount, 0)
  appendFileSync(path, line.subarray(cut))
  assert.deepEqual(readProgress(path).steps, [{ say: "🍎" }])
  appendFileSync(path, JSON.stringify({ type: "result", result: "語".repeat(150000) }) + "\n")
  assert.equal(readProgress(path).result.text.length, 150000)
  assert.equal(readProgress(path).stepCount, 1)
  writeFileSync(path, '{"type":"thread.started","thread_id":"new"}\n')
  assert.equal(readProgress(path).session, "new")
  assert.equal(readProgress(path).stepCount, 0)
})

test("Codex context scans backwards across blocks and ignores a torn last event", (t) => {
  const home = scratch(t)
  const session = "abcd1234-abcd1234"
  const dir = join(home, "sessions", "2026", "01", "02")
  mkdirSync(dir, { recursive: true })
  const file = join(dir, session + ".jsonl")
  const count = (n) => JSON.stringify({ payload: { type: "token_count",
    info: { last_token_usage: { total_tokens: n }, model_context_window: 500 }, padding: "x".repeat(300000) } })
  writeFileSync(file, count(10))
  const read = () => codexContext(home, session, new Date(2026, 0, 3, 12))
  assert.deepEqual(read(), { tokens: 10, window: 500 })
  appendFileSync(file, "\n" + count(25) + "\n" + "x".repeat(270000) + '\n{"payload":{"type":"token_count",')
  assert.deepEqual(read(), { tokens: 25, window: 500 })
})

test("live token totals replace streamed usage and final totals take precedence", () => {
  const p = new Progress()
  for (const [id, output_tokens] of [["a", 1], ["b", 2], ["a", 5]]) {
    p.feed(JSON.stringify({ type: "assistant", message: { id, usage: { input_tokens: 10, output_tokens }, content: {} } }))
  }
  assert.equal(p.out().usage.tokens, 27)
  assert.equal(p.out().usage.outputTokens, 7)
  p.feed(JSON.stringify({ type: "result", permission_denials: [null], usage: { output_tokens: 19 } }))
  assert.equal(p.out().usage.tokens, 19)
  assert.deepEqual(p.out().result.refused, [])
})

test("Codex handles standalone completions and paired items without merging anonymous calls", () => {
  const p = new Progress()
  const item = { type: "command_execution", command: "a" }
  p.feed(JSON.stringify({ type: "item.started", item: { ...item, id: "one" } }))
  for (const id of ["one", undefined, undefined]) {
    p.feed(JSON.stringify({ type: "item.completed", item: { ...item, id, exit_code: 1, aggregated_output: "failed" } }))
  }
  assert.deepEqual(p.out().steps.map((s) => [s.err, s.out]), Array(3).fill([true, "failed"]))
})

test("multi-turn totals preserve previous replies, denials and final structured fields", () => {
  const p = new Progress()
  const feed = (fields) => p.feed(JSON.stringify({ type: "result", ...fields }))
  const denial = { tool_name: "Bash", tool_input: { command: "date" } }
  feed({ result: "first", num_turns: 2, permission_denials: [denial], usage: { input_tokens: 3 }, total_cost_usd: 1 })
  const first = p.out().result
  assert.equal(first.durationMs, null)
  feed({ result: "", duration_ms: 5 })
  feed({ result: "last", num_turns: 1, duration_ms: 10, total_cost_usd: 2, usage: { output_tokens: 4 }, structured_output: { ok: true } })
  const { result, usage } = p.out()
  assert.equal(first.text, "first")
  assert.equal(result.text, "first\n\n---\n\nlast")
  assert.equal(result.durationMs, 15)
  assert.equal(result.turns, 3)
  assert.equal(result.costUsd, 2)
  assert.equal(result.raw.result, "last")
  assert.deepEqual(result.raw.structured_output, { ok: true })
  assert.deepEqual(result.raw.permission_denials, [denial])
  assert.equal(result.refused[0].rule, "Bash(date)")
  assert.equal(usage.tokens, 7)
  assert.equal(usage.outputTokens, 4)
})

test("long tool summaries keep exact whitespace normalization at the clipping boundary", () => {
  assert.equal(short("  a\nb\tc    ", 5), "a b c")
  assert.equal(short("  a\nb\tc    " + "d ".repeat(100000), 5), "a b …")
  assert.equal(short("x".repeat(100000), 5), "xxxx…")
})
