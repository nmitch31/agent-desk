// The review workbench (website-monthly-tracking's agent/review.py) as part of the desk. The workbench is a Python
// program that keeps the month's items, their rules and side effects (git, the Priorities sheet, screenshots); it no
// longer has a page of its own. While it runs it registers here every few seconds with its local address and token,
// the desk's page reads its state and sends its button clicks through these proxies, and its agent runs come back to
// the desk through /api/run, so each item's turns show up in one desk conversation.
import { randomBytes } from "node:crypto"
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const FRESH_MS = 45000 // a workbench that has not checked in for this long is shown as closed

// The secret a local program shows to start runs (/api/run). It lives in the desk's data folder, which only this
// computer's user can read; the page never sees it.
export function runnerToken(config) {
  const file = join(config.data, "runner-token")
  if (!existsSync(file)) {
    writeFileSync(file, randomBytes(24).toString("hex"), { flag: "wx", mode: 0o600 })
    try { chmodSync(file, 0o600) } catch { /* Windows: the user's profile folder is private already */ }
  }
  return readFileSync(file, "utf8").trim()
}

export class Workbench {
  constructor() { this.info = null; this.at = 0 }

  register(b) {
    const url = String(b.url || "").replace(/\/+$/, "")
    if (!/^http:\/\/127\.0\.0\.1:\d{2,5}$/.test(url)) return { ok: false, message: "A workbench must listen on 127.0.0.1." }
    this.info = { url, token: String(b.token || ""), month: String(b.month || ""), label: String(b.label || ""), project: String(b.project || "") }
    this.at = Date.now()
    return { ok: true }
  }

  online() { return !!this.info && Date.now() - this.at < FRESH_MS }

  // What the snapshot tells the page: whether a workbench is open, and for which month and project.
  summary() { return this.online() ? { online: true, month: this.info.month, label: this.info.label, project: this.info.project } : { online: false } }

  link(path) { return `${this.info.url}${path}${path.includes("?") ? "&" : "?"}t=${encodeURIComponent(this.info.token)}` }

  async state() {
    if (!this.online()) return { ok: false, online: false, message: "The workbench is not running. Double-click agent_desk.cmd to start it." }
    try {
      const r = await fetch(this.link("/state"), { redirect: "error", signal: AbortSignal.timeout(8000) })
      if (!r.ok) {
        await r.body?.cancel()
        return { ok: false, online: true, message: `The workbench answered ${r.status}.` }
      }
      return { ok: true, online: true, state: await r.json() }
    } catch (e) {
      return { ok: false, online: false, message: `The workbench did not answer: ${e.message}` }
    }
  }

  async choose(b) {
    if (!this.online()) return { ok: false, message: "The workbench is not running. Double-click agent_desk.cmd to start it." }
    // Pictures are uploaded to the desk first; the workbench passes on only their references.
    const images = Array.isArray(b.images) ? b.images.slice(0, 6).map((i) => ({ name: String(i?.name || "image").slice(0, 80), type: String(i?.type || ""), file: String(i?.file || "") })) : []
    const body = JSON.stringify({ id: String(b.id || ""), action: String(b.action || ""), text: String(b.text || ""), ...(images.length ? { images } : {}) })
    try {
      const r = await fetch(this.link("/choose"), { method: "POST", body, redirect: "error", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(15000) })
      await r.body?.cancel().catch(() => {})
      return r.ok ? { ok: true } : { ok: false, message: r.status === 409 ? "The workbench is busy or that button no longer applies. Wait a moment and try again." : `The workbench answered ${r.status}.` }
    } catch (e) {
      return { ok: false, message: `The workbench did not answer: ${e.message}` }
    }
  }

  // A screenshot or the report, passed through as it comes.
  async file(path) {
    if (!this.online()) return null
    try {
      const r = await fetch(this.link(path), { redirect: "error", signal: AbortSignal.timeout(15000) })
      if (!r.ok) { await r.body?.cancel(); return null }
      return { type: r.headers.get("content-type") || "application/octet-stream", body: Buffer.from(await r.arrayBuffer()) }
    } catch { return null }
  }
}
