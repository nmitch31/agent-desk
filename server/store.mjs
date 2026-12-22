// All state lives in one JSON file, written atomically (temp file, then rename) after every change.
// Each run's raw event stream goes to runs/<id>.jsonl and its error output to runs/<id>.err.
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { randomUUID } from "node:crypto"
import { join } from "node:path"

// meta: thread id -> what else the desk knows about that conversation (e.g. { workbench: { month, item } }).
const EMPTY = () => ({ requests: [], titles: {}, needsDone: {}, archived: {}, meta: {}, model: "" })

export class Store {
  #byId = new Map()
  #byThread = new Map()

  constructor(dir) {
    this.dir = dir
    this.revision = 0
    this.runs = join(dir, "runs")
    mkdirSync(this.runs, { recursive: true })
    this.file = join(dir, "state.json")
    this.state = EMPTY()
    let raw
    try { raw = readFileSync(this.file, "utf8") }
    catch (err) { if (err.code !== "ENOENT") throw err }
    if (raw !== undefined) {
      const saved = JSON.parse(raw)
      // Never let a damaged file look like a fresh desk and get overwritten at startup.
      if (!Array.isArray(saved?.requests)) throw new Error("Invalid state.json: expected a requests array")
      this.state = { ...EMPTY(), ...saved }
    }
    this.#reindex()
  }

  save() {
    // Invalidate snapshots even if persistence fails after an in-memory edit.
    this.revision++
    const data = JSON.stringify(this.state)
    // A stale temp file or another writer must never share this write's file descriptor.
    const tmp = `${this.file}.${randomUUID()}.tmp`
    const fd = openSync(tmp, "wx", 0o600)
    try {
      try { writeFileSync(fd, data) } finally { closeSync(fd) }
      renameSync(tmp, this.file)
    } catch (err) {
      try { unlinkSync(tmp) } catch { /* preserve the original write error */ }
      throw err
    }
  }

  // Snapshots ask for each thread's model and mode. Keep references in request order so
  // those lookups together visit O(requests) rows instead of O(threads * requests).
  #index(r) {
    if (!this.#byId.has(r.id)) this.#byId.set(r.id, r)
    if (!this.#byThread.has(r.thread)) this.#byThread.set(r.thread, [])
    this.#byThread.get(r.thread).push(r)
  }
  #reindex() {
    this.#byId.clear()
    this.#byThread.clear()
    for (const r of this.requests) this.#index(r)
  }
  get requests() { return this.state.requests } // oldest first
  find(id) { return this.#byId.get(id) }
  thread(id) { return this.#byThread.get(id)?.slice() || [] }

  add(request) {
    this.requests.push(request)
    // A rejected send must not remain in the queue and run on the next pump.
    try { this.save() } catch (err) { this.requests.pop(); throw err }
    this.#index(request)
    return request
  }
  // Right after another message (a takeover must run before messages queued behind the one it takes over).
  insertAfter(id, request) {
    const at = this.state.requests.findIndex((r) => r.id === id)
    if (at < 0 || at === this.requests.length - 1) return this.add(request)
    this.requests.splice(at + 1, 0, request)
    try { this.save() } catch (err) { this.requests.splice(at + 1, 1); throw err }
    this.#reindex()
    return request
  }
  update(id, patch) {
    const r = this.find(id)
    if (r) {
      const thread = r.thread
      Object.assign(r, patch)
      if (r.id !== id || r.thread !== thread) this.#reindex()
      this.save()
    }
    return r
  }

  runFile(id) { return join(this.runs, `${id}.jsonl`) }
  errFile(id) { return join(this.runs, `${id}.err`) }
}
