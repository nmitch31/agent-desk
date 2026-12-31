// A stand-in for computer-helper.ps1 in tests: answers like it does, records every command in FAKE_COMPUTER_LOG,
// says the focus is a password box after the command { op: "type", text: "<password box>" }, and sends the stop
// event (as if the person pressed Esc) when told to type "PRESS ESC".
import { appendFileSync } from "node:fs"
import { createInterface } from "node:readline"

const out = (m) => process.stdout.write(`${JSON.stringify(m)}\n`)
// A 1x1 JPEG is enough: the server only passes it on.
const JPEG = "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA="
let password = false
out({ event: "ready", width: 1920, height: 1080 })
createInterface({ input: process.stdin }).on("line", (line) => {
  const c = JSON.parse(line)
  if (process.env.FAKE_COMPUTER_LOG) appendFileSync(process.env.FAKE_COMPUTER_LOG, `${line}\n`)
  const r = { id: c.id, ok: true, window: "Test window", app: "testapp" }
  if (c.op === "at") { r.atTitle = process.env.FAKE_AT_TITLE || "Test window"; r.atApp = "testapp" }
  if (c.op === "shot") r.jpeg = JPEG
  if (c.op === "password") r.password = password
  if (c.op === "type" && c.text === "<password box>") password = true
  out(r)
  if (c.op === "type" && c.text === "PRESS ESC") out({ event: "stop", why: "esc" })
})
