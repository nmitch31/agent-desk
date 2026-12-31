#!/usr/bin/env node
// Computer use for a "Computer" conversation (the user, 2026-12-30: like ChatGPT's computer use, talk to it while it
// works; Careful mode only; Slow / Medium / Fast). An MCP server started by the run (--mcp-config). It drives
// computer-helper.ps1, the one process that looks at the main screen and moves the mouse and keyboard.
// - Slow: every action waits for Allow on a card in Agent Desk first (looking needs no card).
// - Medium: acts on its own and looks again after every action.
// - Fast: smaller screenshots and a batch tool (several actions, one look).
// Safety, enforced here rather than left to the model: Esc or the person moving the mouse stops the run at once (and
// every later action is refused); never types into a password box; refuses card-number-like text. Screenshots are kept
// only on this computer, in DESK_COMPUTER_DIR, for the conversation's replay.
// No dependencies: MCP over stdio is newline-delimited JSON-RPC.

import { spawn } from "node:child_process"
import { appendFileSync, mkdirSync, readdirSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { createInterface } from "node:readline"
import { fileURLToPath } from "node:url"
import { askDesk, deskCall } from "./ask-client.mjs"

const HERE = dirname(fileURLToPath(import.meta.url))
const URL_BASE = process.env.DESK_ASK_URL || ""
const TOKEN = process.env.DESK_ASK_TOKEN || ""
export const MODES = { slow: { width: 1280, quality: 70 }, medium: { width: 1280, quality: 70 }, fast: { width: 1024, quality: 55 } }
const MODE = Object.hasOwn(MODES, process.env.DESK_COMPUTER_MODE) ? process.env.DESK_COMPUTER_MODE : "medium"
const DIR = process.env.DESK_COMPUTER_DIR || ""
const HELPER = process.env.DESK_COMPUTER_HELPER || join(HERE, "computer-helper.ps1")
const SETTLE_MS = Number(process.env.DESK_COMPUTER_SETTLE_MS || 500)
const TYPING_IDLE_MS = Number(process.env.DESK_COMPUTER_TYPING_IDLE_MS || 2000)

// Never touch (the user, 2026-12-31): windows whose title contains an entry, or whose program is named it. Agent Desk is
// always on it, so a run can never click its own Allow card or type into the page.
export function blockList(raw) {
  let list = []
  try { list = JSON.parse(raw || "[]") } catch { /* none */ }
  return ["Agent Desk", ...(Array.isArray(list) ? list : [])].map((x) => String(x).trim()).filter(Boolean)
}
export function blockedBy(list, title, app) {
  const t = String(title || "").toLowerCase(), a = String(app || "").toLowerCase().replace(/\.exe$/, "")
  return list.find((e) => { const x = e.toLowerCase().replace(/\.exe$/, ""); return t.includes(x) || a === x }) || ""
}
const BLOCK = blockList(process.env.DESK_COMPUTER_BLOCK)

// Key names the model may use in key / batch, as Windows virtual-key codes.
const KEYS = {
  ctrl: 0x11, control: 0x11, shift: 0x10, alt: 0x12, win: 0x5b, windows: 0x5b, super: 0x5b, meta: 0x5b, cmd: 0x5b,
  enter: 0x0d, return: 0x0d, tab: 0x09, escape: 0x1b, esc: 0x1b, space: 0x20, backspace: 0x08, delete: 0x2e, del: 0x2e,
  insert: 0x2d, home: 0x24, end: 0x23, pageup: 0x21, page_up: 0x21, pagedown: 0x22, page_down: 0x22,
  up: 0x26, down: 0x28, left: 0x25, right: 0x27, arrowup: 0x26, arrowdown: 0x28, arrowleft: 0x25, arrowright: 0x27,
  printscreen: 0x2c, capslock: 0x14, menu: 0x5d,
  ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`f${i + 1}`, 0x70 + i])),
  ...Object.fromEntries([..."abcdefghijklmnopqrstuvwxyz"].map((c) => [c, c.toUpperCase().charCodeAt(0)])),
  ...Object.fromEntries([..."0123456789"].map((c) => [c, c.charCodeAt(0)])),
  "-": 0xbd, minus: 0xbd, "=": 0xbb, plus: 0xbb, ",": 0xbc, comma: 0xbc, ".": 0xbe, period: 0xbe, "/": 0xbf, ";": 0xba,
  "'": 0xde, "[": 0xdb, "]": 0xdd, "\\": 0xdc, "`": 0xc0,
}

// "ctrl+shift+s" -> virtual keys, or an error naming the unknown key.
export function parseKeys(text) {
  const parts = String(text || "").toLowerCase().split("+").map((p) => p.trim()).filter(Boolean)
  if (!parts.length || parts.length > 4) return { error: "Give one key or a chord of up to 4 keys, like \"enter\" or \"ctrl+s\"." }
  const keys = []
  for (const p of parts) {
    if (!Object.hasOwn(KEYS, p)) return { error: `Unknown key "${p}".` }
    keys.push(KEYS[p])
  }
  return { keys }
}

// A run of 13 to 19 digits (spaces or dashes allowed) that passes the Luhn check looks like a payment card number.
export function looksLikeCard(text) {
  for (const m of String(text || "").matchAll(/\d(?:[ -]?\d){12,18}/g)) {
    const digits = m[0].replace(/\D/g, "")
    let sum = 0
    for (let i = 0; i < digits.length; i++) {
      let d = Number(digits[digits.length - 1 - i])
      if (i % 2) { d *= 2; if (d > 9) d -= 9 }
      sum += d
    }
    if (sum % 10 === 0) return true
  }
  return false
}

const POINT = { x: { type: "integer", description: "X in screenshot pixels." }, y: { type: "integer", description: "Y in screenshot pixels." } }
// Every action says what it is for in plain words: Slow-mode cards show it and voice mode reads it out.
const WHY = { why: { type: "string", description: "A few plain words saying what this step does, like \"Open the File menu\" or \"Search for DaVinci Resolve\". Always give it." } }
const ACTION_SCHEMA = {
  type: "object",
  properties: {
    action: { type: "string", enum: ["click", "double_click", "right_click", "move", "drag", "scroll", "type", "key", "wait"] },
    ...POINT,
    to_x: { type: "integer" }, to_y: { type: "integer" },
    direction: { type: "string", enum: ["up", "down", "left", "right"] },
    amount: { type: "integer", minimum: 1, maximum: 15 },
    text: { type: "string" }, keys: { type: "string" }, seconds: { type: "number" }, ...WHY,
  },
  required: ["action"],
}

export const TOOLS = [
  { name: "screenshot", description: "Look at the screen you work on. Returns a screenshot; every x/y you give other tools is in this screenshot's pixels.", inputSchema: { type: "object", properties: {} } },
  { name: "click", description: "Click at a point (left button unless given). Returns a new screenshot.", inputSchema: { type: "object", properties: { ...POINT, button: { type: "string", enum: ["left", "right", "middle"] }, double: { type: "boolean" }, ...WHY }, required: ["x", "y"] } },
  { name: "move", description: "Move the mouse to a point (hover). Returns a new screenshot.", inputSchema: { type: "object", properties: { ...POINT, ...WHY }, required: ["x", "y"] } },
  { name: "drag", description: "Drag with the left button from (x, y) to (to_x, to_y). Returns a new screenshot.", inputSchema: { type: "object", properties: { ...POINT, to_x: { type: "integer" }, to_y: { type: "integer" }, ...WHY }, required: ["x", "y", "to_x", "to_y"] } },
  { name: "scroll", description: "Scroll the mouse wheel over a point; amount is notches (about 3 lines each). Returns a new screenshot.", inputSchema: { type: "object", properties: { ...POINT, direction: { type: "string", enum: ["up", "down", "left", "right"] }, amount: { type: "integer", minimum: 1, maximum: 15 }, ...WHY }, required: ["x", "y", "direction"] } },
  { name: "type", description: "Type text where the keyboard focus is (\\n presses Enter). Refused in a password box. Returns a new screenshot.", inputSchema: { type: "object", properties: { text: { type: "string" }, ...WHY }, required: ["text"] } },
  { name: "key", description: "Press a key or chord, like \"enter\", \"tab\", \"ctrl+s\", \"alt+f4\", \"win+r\". Returns a new screenshot.", inputSchema: { type: "object", properties: { keys: { type: "string" }, ...WHY }, required: ["keys"] } },
  { name: "wait", description: "Wait 1 to 10 seconds for something to load, then look again.", inputSchema: { type: "object", properties: { seconds: { type: "number" }, ...WHY }, required: ["seconds"] } },
  ...(MODE === "fast" ? [{
    name: "batch",
    description: "Fast mode: do up to 8 actions in a row (each like the single tools: click, double_click, right_click, move, drag, scroll, type, key, wait) and look once at the end. Use it only when you are sure of every step without looking in between.",
    inputSchema: { type: "object", properties: { actions: { type: "array", minItems: 1, maxItems: 8, items: ACTION_SCHEMA } }, required: ["actions"] },
  }] : []),
]

// ---- The helper process ----
let helper = null, ready = null, size = null, next = 1, stopped = "", shotNo = 0, banner = false
const waiting = new Map()

function startHelper() {
  if (ready) return ready
  ready = new Promise((resolve, reject) => {
    // DESK_COMPUTER_SHELL: tests run a stand-in helper with node instead.
    const shell = process.env.DESK_COMPUTER_SHELL
    helper = spawn(shell || "powershell.exe", shell ? [HELPER] : ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", HELPER],
      { stdio: ["pipe", "pipe", "ignore"], windowsHide: true })
    helper.on("error", (e) => reject(new Error(`The screen helper could not start: ${e.message}`)))
    helper.on("exit", () => {
      for (const w of waiting.values()) w.reject(new Error("The screen helper stopped."))
      waiting.clear()
      helper = null; ready = null
    })
    createInterface({ input: helper.stdout, crlfDelay: Infinity }).on("line", (line) => {
      let m
      try { m = JSON.parse(line) } catch { return }
      if (m.event === "ready") { size = { width: m.width, height: m.height }; resolve(size); return }
      if (m.event === "stop") { halt(m.why === "esc" ? "you pressed Esc" : "you moved the mouse"); return }
      const w = waiting.get(m.id)
      if (!w) return
      waiting.delete(m.id)
      if (m.ok) w.resolve(m); else w.reject(new Error(m.error || "The screen helper failed."))
    })
  })
  return ready
}

async function call(op, args = {}) {
  await startHelper()
  const id = next++
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject })
    helper.stdin.write(`${JSON.stringify({ id, op, ...args })}\n`)
  })
}

// The person took over: refuse everything from now on, and tell the desk to stop this run.
function halt(why) {
  if (stopped) return
  stopped = why
  log({ action: "stopped", why })
  if (URL_BASE && TOKEN) deskCall(URL_BASE, TOKEN, "/api/ask", { kind: "stop", payload: { why } }).catch(() => {})
}

function log(entry) {
  if (!DIR) return
  try { mkdirSync(DIR, { recursive: true }); appendFileSync(join(DIR, "log.jsonl"), `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`) } catch { /* the replay is a nicety */ }
}

// Screenshot pixels -> screen pixels (the main screen), kept on the screen.
function toScreen(x, y) {
  const shotW = MODES[MODE].width, scale = size.width / shotW
  const shotH = Math.round(size.height / scale)
  if (!Number.isFinite(Number(x)) || !Number.isFinite(Number(y))) throw new Error("x and y must be numbers.")
  if (x < 0 || y < 0 || x >= shotW || y >= shotH) throw new Error(`(${x}, ${y}) is outside the ${shotW}x${shotH} screenshot.`)
  return { x: Math.round(x * scale), y: Math.round(y * scale) }
}

async function shot(note) {
  const { jpeg, window } = await call("shot", { w: MODES[MODE].width, q: MODES[MODE].quality })
  if (DIR) {
    try {
      mkdirSync(DIR, { recursive: true })
      if (!shotNo) shotNo = readdirSync(DIR).filter((f) => /^\d{5}\.jpg$/.test(f)).length
      shotNo++
      writeFileSync(join(DIR, `${String(shotNo).padStart(5, "0")}.jpg`), Buffer.from(jpeg, "base64"))
      log({ shot: shotNo, note, window })
    } catch { /* keep going without the replay */ }
  }
  return { jpeg, window }
}

const text = (t, isError = false) => ({ content: [{ type: "text", text: t }], ...(isError ? { isError: true } : {}) })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// One action, checked. Returns a short description of what was done.
async function guardAt(p) {
  const w = await call("at", p)
  const hit = blockedBy(BLOCK, w.atTitle, w.atApp)
  if (hit) throw new Error(`Refused: that point is on "${w.atTitle || w.atApp}", which is on the never-touch list ("${hit}").`)
}
async function guardFocus(keys = []) {
  if (keys[0] === 0x5b) return // Win+... goes to Windows itself, whatever is in front
  const w = await call("window")
  const hit = blockedBy(BLOCK, w.window, w.app)
  if (hit) throw new Error(`Refused: the window in front is "${w.window || w.app}", which is on the never-touch list ("${hit}"). Click into the window you are working in first.`)
}

async function act(a) {
  const name = a.action
  if (name === "click" || name === "double_click" || name === "right_click") {
    const p = toScreen(a.x, a.y)
    await guardAt(p)
    const button = name === "right_click" ? "right" : ["left", "right", "middle"].includes(a.button) ? a.button : "left"
    const count = name === "double_click" || a.double ? 2 : 1
    await call("click", { ...p, button, count })
    return `${count === 2 ? "double-" : ""}${button === "left" ? "" : `${button} `}clicked at (${a.x}, ${a.y})`
  }
  if (name === "move") { const p = toScreen(a.x, a.y); await guardAt(p); await call("move", p); return `moved to (${a.x}, ${a.y})` }
  if (name === "drag") {
    const p = toScreen(a.x, a.y), q = toScreen(a.to_x, a.to_y)
    await guardAt(p)
    await guardAt(q)
    await call("drag", { ...p, x2: q.x, y2: q.y })
    return `dragged (${a.x}, ${a.y}) to (${a.to_x}, ${a.to_y})`
  }
  if (name === "scroll") {
    const dir = ["up", "down", "left", "right"].includes(a.direction) ? a.direction : "down"
    const n = Math.max(1, Math.min(15, Math.round(Number(a.amount) || 3)))
    const p = toScreen(a.x, a.y)
    await guardAt(p)
    await call("scroll", { ...p, n: dir === "up" || dir === "left" ? -n : n, horizontal: dir === "left" || dir === "right" })
    return `scrolled ${dir} ${n} at (${a.x}, ${a.y})`
  }
  if (name === "type") {
    const t = String(a.text ?? "")
    if (!t) throw new Error("Nothing to type.")
    if (t.length > 5000) throw new Error("Type at most 5000 characters at a time.")
    if (looksLikeCard(t)) throw new Error("Refused: that looks like a payment card number. Never type payment details; ask the person to type them.")
    await guardFocus()
    if ((await call("password")).password) throw new Error("Refused: the keyboard focus is in a password box. Never type passwords; ask the person to type it themselves.")
    await call("type", { text: t })
    return `typed ${JSON.stringify(t.length > 60 ? `${t.slice(0, 60)}…` : t)}`
  }
  if (name === "key") {
    const k = parseKeys(a.keys)
    if (k.error) throw new Error(k.error)
    await guardFocus(k.keys)
    // Pasting into a password box is typing a password.
    if (k.keys.includes(0x11) && k.keys.includes(0x56) && (await call("password")).password) throw new Error("Refused: the keyboard focus is in a password box.")
    await call("keys", { keys: k.keys })
    return `pressed ${a.keys}`
  }
  if (name === "wait") {
    const s = Math.max(0.2, Math.min(10, Number(a.seconds) || 1))
    await sleep(s * 1000)
    return `waited ${s}s`
  }
  throw new Error(`Unknown action ${name}.`)
}

function describe(a) {
  const how = mechanics(a)
  const why = String(a.why || "").trim().slice(0, 200)
  return why ? `${why} (${how.replace(/^./, (c) => c.toLowerCase())})` : how
}

function mechanics(a) {
  const at = a.x !== undefined ? ` at (${a.x}, ${a.y})` : ""
  if (a.action === "type") return `Type ${JSON.stringify(String(a.text ?? "").slice(0, 300))}`
  if (a.action === "key") return `Press ${a.keys}`
  if (a.action === "drag") return `Drag from (${a.x}, ${a.y}) to (${a.to_x}, ${a.to_y})`
  if (a.action === "scroll") return `Scroll ${a.direction || "down"}${at}`
  if (a.action === "wait") return `Wait ${a.seconds}s`
  return `${a.action.replace("_", " ")}${at}`.replace(/^./, (c) => c.toUpperCase())
}

// The person is typing in Agent Desk (the page pings while they type): wait until they stop, so a click here does not
// pull their keystrokes into another window. At most a minute.
async function waitForTyping() {
  if (!URL_BASE || !TOKEN) return
  for (let waited = 0; waited < 60000 && !stopped;) {
    let idle = Infinity
    try { idle = (await deskCall(URL_BASE, TOKEN, "/api/ask/typing", {})).idleMs ?? Infinity } catch { return }
    if (idle >= TYPING_IDLE_MS) return
    const pause = Math.max(250, TYPING_IDLE_MS - idle)
    await sleep(pause)
    waited += pause
  }
}

// Slow mode: the person allows each action on a card first.
async function allowed(actions) {
  if (MODE !== "slow") return { ok: true }
  if (!URL_BASE || !TOKEN) return { ok: false, message: "Agent Desk is not reachable, so Slow mode can't ask." }
  const lines = actions.map(describe)
  // description = the plain-words step(s): the card's headline, and what voice mode reads out.
  const why = actions.map((x) => String(x.why || "").trim()).filter(Boolean).join(", then ")
  const a = await askDesk(URL_BASE, TOKEN, "permission", { tool: "Computer", input: { command: lines.join("\n"), description: why ? `${why.slice(0, 280)}?` : "Allow this step on your computer?" } })
  return a?.behavior === "allow" ? { ok: true } : { ok: false, message: a?.message || "The person said no to this step." }
}

const STOPPED = () => text(`Stopped: ${stopped}. The person has taken over the computer. Do not try again; end your reply now with a one-line summary of where you got to.`, true)

async function look(prefix, note) {
  await sleep(SETTLE_MS)
  if (stopped) return STOPPED()
  const s = await shot(note)
  return { content: [{ type: "text", text: `${prefix}${prefix ? " " : ""}Active window: ${s.window || "(none)"}.` }, { type: "image", data: s.jpeg, mimeType: "image/jpeg" }] }
}

async function tool(name, args = {}) {
  if (stopped) return STOPPED()
  if (!TOOLS.some((t) => t.name === name)) return text(`Unknown tool ${name}.`, true)
  if (process.platform !== "win32" && !process.env.DESK_COMPUTER_SHELL) return text("Computer use works only on Windows.", true)
  try {
    if (name === "screenshot") return await look("", "look")
    const actions = name === "batch" ? (Array.isArray(args.actions) ? args.actions.slice(0, 8) : [])
      : [{ ...args, action: name === "click" && args.button === "right" ? "right_click" : name === "click" && args.double ? "double_click" : name, keys: args.keys }]
    if (!actions.length) return text("No actions given.", true)
    const ok = await allowed(actions)
    if (stopped) return STOPPED()
    await waitForTyping()
    if (stopped) return STOPPED()
    if (!ok.ok) return text(`Not done: ${ok.message}`, true)
    if (!banner) {
      banner = true
      await call("banner", { text: `Agent Desk is using this computer (${MODE[0].toUpperCase()}${MODE.slice(1)}). Press Esc, or move the mouse on this screen, to stop it.` })
    }
    const done = []
    for (const a of actions) {
      if (stopped) return STOPPED()
      try { done.push(await act(a)) } catch (e) {
        log({ action: describe(a), error: e.message })
        const r = await look(`${done.length ? `Done: ${done.join("; ")}. ` : ""}Not done: ${describe(a)}: ${e.message}`, e.message)
        return { ...r, isError: true }
      }
      log({ action: describe(a) })
    }
    return await look(`Done: ${done.join("; ")}.`, done.join("; "))
  } catch (e) {
    return text(`Computer use failed: ${e.message}`, true)
  }
}

const send = (m) => process.stdout.write(`${JSON.stringify(m)}\n`)
// Started as a program (not imported by a test): serve MCP on stdin.
const main = !!process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()
if (main) createInterface({ input: process.stdin, crlfDelay: Infinity }).on("line", (line) => {
  let m
  try { m = JSON.parse(line) } catch { return }
  if (!m || typeof m !== "object" || Array.isArray(m)) return
  if (m.method === "initialize") {
    send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: m.params?.protocolVersion || "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "computer", version: "1.0.0" } } })
  } else if (m.method === "tools/list") {
    send({ jsonrpc: "2.0", id: m.id, result: { tools: TOOLS } })
  } else if (m.method === "tools/call") {
    tool(m.params?.name, m.params?.arguments || {})
      .then((result) => send({ jsonrpc: "2.0", id: m.id, result }))
      .catch((e) => send({ jsonrpc: "2.0", id: m.id, result: text(`Computer use failed: ${e.message}`, true) }))
  } else if (m.id !== undefined) {
    send({ jsonrpc: "2.0", id: m.id, result: {} })
  }
})
if (main) process.stdin.on("end", () => { helper?.kill(); process.exit(0) })
