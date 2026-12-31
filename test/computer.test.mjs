import test from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { createServer } from "node:http"
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { blockList, blockedBy, looksLikeCard, parseKeys } from "../server/computer-mcp.mjs"
import { loadConfig } from "../server/config.mjs"
import { createDesk } from "../server/index.mjs"
import { splitSpoken } from "../server/desk.mjs"

const HERE = import.meta.dirname

test("keys and card numbers", () => {
  assert.deepEqual(parseKeys("ctrl+shift+s"), { keys: [0x11, 0x10, 0x53] })
  assert.deepEqual(parseKeys("Enter"), { keys: [0x0d] })
  assert.match(parseKeys("ctrl+banana").error, /Unknown key "banana"/)
  assert.ok(parseKeys("").error)
  assert.equal(looksLikeCard("4111 1111 1111 1111"), true)
  assert.equal(looksLikeCard("card 4111-1111-1111-1111 ok"), true)
  assert.equal(looksLikeCard("call 800-613-7174"), false)
  assert.equal(looksLikeCard("order 1234567890123"), false) // 13 digits, fails Luhn
})

// The MCP server with the stand-in helper, and a stand-in desk that records prompts and answers permission cards.
async function harness(t, mode, allow = true, { at = "Test window", typing = () => null, block = "[]" } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "desk-computer-"))
  const asks = []
  const desk = createServer(async (req, res) => {
    let body = ""
    for await (const chunk of req) body += chunk
    const b = JSON.parse(body || "{}")
    res.setHeader("Content-Type", "application/json")
    if (req.url === "/api/ask") { asks.push(b); return res.end(JSON.stringify({ ok: true, id: String(asks.length) })) }
    if (req.url === "/api/ask/typing") return res.end(JSON.stringify({ ok: true, idleMs: typing() }))
    if (req.url === "/api/ask/wait") return res.end(JSON.stringify({ ok: true, done: true, answer: allow ? { behavior: "allow" } : { behavior: "deny", message: "No thanks." } }))
    res.statusCode = 404
    res.end("{}")
  })
  desk.listen(0, "127.0.0.1")
  await once(desk, "listening")
  const child = spawn(process.execPath, [join(HERE, "..", "server", "computer-mcp.mjs")], {
    stdio: ["pipe", "pipe", "inherit"],
    env: { ...process.env, DESK_ASK_URL: `http://127.0.0.1:${desk.address().port}`, DESK_ASK_TOKEN: "tok", DESK_COMPUTER_MODE: mode,
      DESK_COMPUTER_DIR: join(dir, "shots"), DESK_COMPUTER_SHELL: process.execPath, DESK_COMPUTER_HELPER: join(HERE, "fake-computer-helper.mjs"),
      DESK_COMPUTER_SETTLE_MS: "0", FAKE_COMPUTER_LOG: join(dir, "ops.log"), FAKE_AT_TITLE: at, DESK_COMPUTER_BLOCK: block, DESK_COMPUTER_TYPING_IDLE_MS: "300" },
  })
  t.after(() => { child.kill(); desk.close(); rmSync(dir, { recursive: true, force: true }) })
  const waiting = new Map()
  createInterface({ input: child.stdout }).on("line", (l) => { const m = JSON.parse(l); waiting.get(m.id)?.(m.result); waiting.delete(m.id) })
  let n = 0
  const rpc = (method, params) => new Promise((resolve) => { const id = ++n; waiting.set(id, resolve); child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`) })
  await rpc("initialize", {})
  const call = (name, args = {}) => rpc("tools/call", { name, arguments: args })
  const ops = () => existsSync(join(dir, "ops.log")) ? readFileSync(join(dir, "ops.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []
  return { call, rpc, asks, ops, shots: join(dir, "shots") }
}

const said = (r) => r.content.filter((c) => c.type === "text").map((c) => c.text).join(" ")

test("Medium acts at once, scales to the screen and looks again", async (t) => {
  const h = await harness(t, "medium")
  const tools = (await h.rpc("tools/list", {})).tools.map((x) => x.name)
  assert.ok(tools.includes("click") && !tools.includes("batch"))
  const r = await h.call("click", { x: 640, y: 360 })
  assert.equal(r.isError, undefined)
  assert.match(said(r), /Done: clicked at \(640, 360\)/)
  assert.equal(r.content.find((c) => c.type === "image").mimeType, "image/jpeg")
  const click = h.ops().find((o) => o.op === "click")
  assert.deepEqual([click.x, click.y, click.button, click.count], [960, 540, "left", 1]) // 1280 wide shot -> 1920 screen
  assert.ok(h.ops().some((o) => o.op === "banner"))
  assert.equal(h.asks.length, 0) // no cards in Medium
  assert.match(said(await h.call("click", { x: 5000, y: 10 })), /outside the 1280x720 screenshot/)
  const files = readdirSync(h.shots)
  assert.ok(files.includes("00001.jpg") && files.includes("log.jsonl"))
})

test("the never-touch list: Agent Desk always, then the person's words and programs", async (t) => {
  const list = blockList('["Bank", "KeePass.exe"]')
  assert.equal(blockedBy(list, "(3) Agent Desk and 2 more pages - Microsoft Edge", "msedge"), "Agent Desk")
  assert.equal(blockedBy(list, "My Bank - Online", "chrome"), "Bank")
  assert.equal(blockedBy(list, "Database.kdbx", "KeePass"), "KeePass.exe")
  assert.equal(blockedBy(list, "DaVinci Resolve", "Resolve"), "")
  const h = await harness(t, "medium", true, { at: "(2) Agent Desk - Microsoft Edge" })
  const r = await h.call("click", { x: 10, y: 10, why: "Press Allow" })
  assert.equal(r.isError, true)
  assert.match(said(r), /never-touch list \("Agent Desk"\)/)
  assert.equal(h.ops().some((o) => o.op === "click"), false)
})

test("it waits while the person is typing in Agent Desk", async (t) => {
  const start = Date.now()
  const h = await harness(t, "medium", true, { typing: () => Math.max(0, Date.now() - start - 400) }) // typing for the first ~0.4 s
  await h.call("click", { x: 10, y: 10 })
  assert.ok(Date.now() - start >= 600, "the click waited for the typing to stop")
  assert.ok(h.ops().some((o) => o.op === "click"))
})

test("never types into a password box or types a card number", async (t) => {
  const h = await harness(t, "medium")
  await h.call("type", { text: "<password box>" })
  const r = await h.call("type", { text: "hunter2" })
  assert.equal(r.isError, true)
  assert.match(said(r), /password box/)
  assert.equal(h.ops().filter((o) => o.op === "type").length, 1)
  assert.match(said(await h.call("key", { keys: "ctrl+v" })), /password box/)
  const card = await h.call("type", { text: "4111 1111 1111 1111" })
  assert.match(said(card), /payment card/)
})

test("Esc stops it: the desk is told, and every later action is refused", async (t) => {
  const h = await harness(t, "fast")
  assert.ok((await h.rpc("tools/list", {})).tools.some((x) => x.name === "batch"))
  await h.call("type", { text: "PRESS ESC" })
  await new Promise((r) => setTimeout(r, 200))
  assert.deepEqual(h.asks.find((a) => a.kind === "stop")?.payload, { why: "you pressed Esc" })
  const before = h.ops().length
  const r = await h.call("batch", { actions: [{ action: "click", x: 10, y: 10 }, { action: "key", keys: "enter" }] })
  assert.equal(r.isError, true)
  assert.match(said(r), /Stopped: you pressed Esc/)
  assert.equal(h.ops().length, before)
})

test("Slow asks on a card before each action and does nothing when denied", async (t) => {
  const denied = await harness(t, "slow", false)
  await denied.call("screenshot") // looking needs no card
  assert.equal(denied.asks.length, 0)
  const r = await denied.call("click", { x: 10, y: 10, why: "Open the File menu" })
  assert.equal(denied.asks[0].kind, "permission")
  assert.equal(denied.asks[0].payload.input.description, "Open the File menu?") // the card's headline, read out in voice mode
  assert.equal(denied.asks[0].payload.tool, "Computer")
  assert.match(denied.asks[0].payload.input.command, /Open the File menu \(click at \(10, 10\)\)/)
  assert.match(said(r), /Not done: No thanks/)
  assert.equal(denied.ops().some((o) => o.op === "click"), false)
  const allowed = await harness(t, "slow", true)
  await allowed.call("click", { x: 10, y: 10 })
  assert.ok(allowed.ops().some((o) => o.op === "click"))
})

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "desk-computer-desk-"))
  const config = loadConfig({ DESK_DATA: dir, DESK_WORKDIR: dir, DESK_OPENAI_MODELS: "off" })
  const made = createDesk(config)
  t.after(() => { made.desk.stopAll(); rmSync(dir, { recursive: true, force: true }) })
  made.desk.askUrl = "http://127.0.0.1"
  made.desk.pump = () => {} // nothing actually starts
  return made
}

test("a Computer conversation: Careful only, Claude only, its own tools", (t) => {
  const { desk, store } = fixture(t)
  assert.equal(desk.send({ text: "hi", computer: "turbo" }).ok, false)
  const out = desk.send({ text: "Open Notepad", computer: "fast", style: "handoff" })
  assert.ok(out.ok)
  const r = store.find(out.id)
  assert.equal(desk.computerMode(r.thread), "fast")
  assert.equal(r.model, "sonnet") // Fast runs on Sonnet
  assert.equal(desk.threadStyle(r.thread), "careful") // Hand off was refused for computer use
  assert.equal(r.style, undefined)
  assert.equal(desk.setStyle({ thread: r.thread, style: "handoff" }).ok, false)
  assert.equal(desk.fallback(r), null) // no Codex takeover
  const args = desk.args(r)
  const config = JSON.parse(args[args.indexOf("--mcp-config") + 1])
  assert.equal(config.mcpServers.computer.env.DESK_COMPUTER_MODE, "fast")
  assert.ok(config.mcpServers.computer.env.DESK_COMPUTER_DIR.endsWith(r.thread))
  assert.equal(args[args.indexOf("--tools") + 1], "") // no files, no shell
  assert.ok(args.includes("mcp__computer"))
  assert.match(args[args.indexOf("--append-system-prompt") + 1], /Never type, paste or read out passwords/)
  assert.ok(desk.setComputerMode({ thread: r.thread, mode: "slow" }).ok)
  assert.equal(desk.computerMode(r.thread), "slow")
  assert.equal(desk.setComputerMode({ thread: r.thread, mode: "warp" }).ok, false)

  // A normal conversation gets none of it.
  const plain = store.find(desk.send({ text: "hello" }).id)
  assert.equal(desk.args(plain).includes("--tools"), false)
  assert.doesNotMatch(JSON.stringify(desk.args(plain)), /computer-mcp/)
  assert.equal(desk.computerShots(plain.thread), null)
  assert.deepEqual(desk.computerShots(r.thread), { mode: "slow", screen: 0, steps: [], shots: 0, last: 0, video: false })

  // The screen it works on, the never-touch list and typing pings reach the run.
  assert.ok(desk.setComputerMode({ thread: r.thread, screen: 1 }).ok)
  assert.equal(desk.setComputerMode({ thread: r.thread, screen: -1 }).ok, false)
  assert.equal(desk.computerMode(r.thread), "slow") // a screen change keeps the mode
  assert.ok(desk.setComputerBlock({ list: [" Bank ", "keepass", "Bank", ""] }).ok)
  assert.deepEqual(desk.computerBlock(), ["Bank", "keepass"])
  const env = JSON.parse(desk.args(r)[desk.args(r).indexOf("--mcp-config") + 1]).mcpServers.computer.env
  assert.equal(env.DESK_COMPUTER_SCREEN, "1")
  assert.deepEqual(JSON.parse(env.DESK_COMPUTER_BLOCK), ["Bank", "keepass"])
  assert.equal(desk.computerTyping({ thread: plain.thread }).ok, false)
  assert.ok(desk.computerTyping({ thread: r.thread }).ok)
  assert.ok(desk.askTyping(desk.askToken(r)).idleMs < 1000)
  assert.equal(desk.askTyping(desk.askToken(plain)).ok, false)
})

test("the stop prompt stops only a computer run, with the reason", (t) => {
  const { desk, store } = fixture(t)
  const pc = store.find(desk.send({ text: "go", computer: "medium" }).id)
  const plain = store.find(desk.send({ text: "go" }).id)
  const stopped = []
  for (const r of [pc, plain]) { store.update(r.id, { status: "running" }); desk.jobs.set(r.id, { child: { pid: 0, stdin: null } }) }
  desk.stopJob = (id) => stopped.push(id)
  const tokenOf = (r) => desk.askToken(r)
  assert.equal(desk.askOpen(tokenOf(plain), { kind: "stop", payload: { why: "you pressed Esc" } }).ok, false)
  assert.ok(desk.askOpen(tokenOf(pc), { kind: "stop", payload: { why: "you pressed Esc" } }).ok)
  assert.deepEqual(stopped, [pc.id])
  assert.equal(store.find(pc.id).stopRequested, true)
  assert.match(store.find(pc.id).stopNote, /You pressed Esc/)
  desk.jobs.clear()
})

test("read aloud: a reply's spoken version is made once and kept", async (t) => {
  const { desk, store } = fixture(t)
  assert.deepEqual(splitSpoken("SUMMARY: Done. Restart it.\nDETAILS: I changed desk.mjs in the server folder."), { summary: "Done. Restart it.", details: "I changed desk.mjs in the server folder." })
  assert.deepEqual(splitSpoken("SUMMARY: All good.\nDETAILS: none"), { summary: "All good.", details: "" })
  assert.equal(splitSpoken("no format"), null)
  const r = store.find(desk.send({ text: "go" }).id)
  store.update(r.id, { status: "done", result: "I changed `C:/x/desk.mjs` and pushed abc1234." })
  let calls = 0
  desk.noTools = async (prompt, input) => { calls++; assert.match(prompt, /Write for the ear/); assert.match(input, /<reply>\n[\s\S]*desk\.mjs/); return "SUMMARY: I changed one file and pushed it.\nDETAILS: The file is desk.mjs." }
  assert.deepEqual(await desk.spoken({ id: r.id }), { ok: true, summary: "I changed one file and pushed it.", details: "The file is desk.mjs." })
  await desk.spoken({ id: r.id })
  assert.equal(calls, 1)
  assert.equal(desk.shown(store.find(r.id)).spoken, undefined) // not sent with every poll
  const running = store.find(desk.send({ text: "again" }).id)
  assert.equal((await desk.spoken({ id: running.id })).ok, false)
})
