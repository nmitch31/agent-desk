import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"

import { deskCall } from "../server/ask-client.mjs"
import { Desk } from "../server/desk.mjs"
import { isRunProcess, matchesRun } from "../server/platform.mjs"
import { Store } from "../server/store.mjs"

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "desk-runner-"))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10 }))
  return new Desk({ claude: join(dir, "helper.mjs"), workdir: dir, models: {} }, new Store(dir))
}

test("restart ignores recycled PIDs and mismatched CLI metadata", () => {
  const time = Date.now()
  const r = { pid: process.pid, id: "request", startedAt: new Date(time).toISOString(), thread: "abc" }
  assert.equal(isRunProcess(r), false)
  assert.equal(isRunProcess({ ...r, pid: -42 }), false)
  const command = "claude --input-format stream-json --session-id abc"
  assert.equal(matchesRun(r, time, command), true)
  assert.equal(matchesRun(r, time + 60000, command), false)
  assert.equal(matchesRun(r, time, command.replace("abc", "def")), false)
  assert.equal(matchesRun({ ...r, provider: "openai" }, time, "codex exec --json --skip-git-repo-check"), true)
})

test("a failed launch releases its token, logs and slot before starting a CLI", (t) => {
  const desk = fixture(t)
  const r = desk.store.add({ id: "request", thread: "thread", status: "queued", provider: "claude" })
  desk.askUrl = "http://127.0.0.1"
  desk.args = () => { desk.askToken(r); return [] }
  desk.prompt = () => { throw new Error("unavailable attachment") }
  desk.start(r)
  assert.equal(desk.tokens.size, 0)
  assert.equal(desk.jobs.size, 0)
  assert.equal(r.status, "failed")
  assert.match(r.error, /unavailable attachment/)
})

test("helper processes cannot inherit a desk login and are retired on completion", async (t) => {
  const desk = fixture(t)
  writeFileSync(desk.config.claude, 'process.stdin.resume(); process.stdin.on("end", () => console.log(process.env.DESK_TOKEN ? "leaked" : "clean"))')
  const previous = process.env.DESK_TOKEN
  process.env.DESK_TOKEN = "fixture"
  try {
    assert.equal(await desk.noTools("test", "input", 10000), "clean")
  } finally {
    if (previous === undefined) delete process.env.DESK_TOKEN
    else process.env.DESK_TOKEN = previous
  }
  assert.equal(desk.helpers.size, 0)
  desk.stopAll()
  assert.equal(await desk.noTools("test", "input", 10000), "")
})

test("run token requests never follow redirects and have a per-request deadline", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ ok: true }))
  await deskCall("http://127.0.0.1", "fixture", "/api/ask", {})
  const [, options] = fetch.mock.calls[0].arguments
  assert.equal(options.redirect, "error")
  assert.ok(options.signal instanceof AbortSignal)
})

test("MCP ignores malformed frames and unrecognized modes expose no tools", () => {
  const input = 'null\nnot json\n{"id":1,"method":"tools/list"}\n'
  const result = spawnSync(process.execPath, [join(import.meta.dirname, "..", "server", "desk-mcp.mjs")], {
    input, encoding: "utf8", env: { ...process.env, DESK_TOOLS: "unknown" }, windowsHide: true, timeout: 10000,
  })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout).result.tools, [])
})
