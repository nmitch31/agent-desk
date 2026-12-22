import test from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Store } from "../server/store.mjs"

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "desk-store-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return new Store(dir)
}

test("request indexes preserve takeover order, independent thread lists and restart state", (t) => {
  const store = fixture(t)
  assert.equal(store.revision, 0)
  store.add({ id: "first", thread: "a" })
  assert.equal(store.revision, 1)
  store.add({ id: "other", thread: "b" })
  store.add({ id: "queued", thread: "a" })
  store.insertAfter("first", { id: "retry", thread: "a" })
  store.insertAfter("missing", { id: "last", thread: "a" })
  store.update("retry", { status: "done" })
  for (const s of [store, new Store(store.dir)]) {
    s.thread("a").reverse().pop()
    assert.deepEqual(s.thread("a").map(r => r.id), ["first", "retry", "queued", "last"])
    assert.equal(s.thread("a")[1], s.find("retry"))
    assert.equal(s.find("retry").status, "done")
    assert.deepEqual(s.thread("missing"), [])
    assert.equal(s.find("missing"), undefined)
  }
  store.update("retry", { id: "changed", thread: "b" })
  assert.equal(store.find("retry"), undefined)
  assert.deepEqual(store.thread("b").map(r => r.id), ["changed", "other"])
})

test("failed persistence cannot enqueue an unacknowledged send or leave a temp copy", (t) => {
  const store = fixture(t)
  store.add({ id: "first", thread: "a" })
  store.add({ id: "second", thread: "a" })
  const original = readFileSync(store.file, "utf8")
  store.file = join(store.dir, "blocked")
  mkdirSync(store.file)
  const before = readdirSync(store.dir)
  const request = { id: "new", thread: "a" }
  assert.throws(() => store.add(request))
  assert.throws(() => store.insertAfter("first", request))
  assert.equal(store.revision, 4)
  assert.deepEqual(readdirSync(store.dir), before)
  assert.equal(store.find("new"), undefined)
  assert.deepEqual(store.requests.map(r => r.id), ["first", "second"])
  assert.deepEqual(store.thread("a"), store.requests)
  assert.equal(readFileSync(join(store.dir, "state.json"), "utf8"), original)
})

test("invalid existing state never silently becomes an empty desk", (t) => {
  const store = fixture(t)
  for (const raw of ["null", "{}", "[]", '{"requests":false}', '{"requests":']) {
    writeFileSync(store.file, raw)
    assert.throws(() => new Store(store.dir))
    assert.equal(readFileSync(store.file, "utf8"), raw)
  }
})
