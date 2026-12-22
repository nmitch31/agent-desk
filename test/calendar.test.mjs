import assert from "node:assert/strict"
import test from "node:test"
import { calendarAction, capture } from "../server/calendar.mjs"

function fixture(wb = false) {
  const run = { id: "r", thread: "t", project: "p", ...(wb && { profile: {} }) }
  const state = { meta: { t: wb ? { workbench: { month: "2026-10", item: "P2b" } } : {} } }
  const sent = []
  const desk = { store: { state, find: () => run, save() {} }, send(b) { sent.push(b); return { ok: true } } }
  const workbench = { summary: () => ({ online: true, month: "2026-10", project: "p" }),
    async choose(b) { sent.push(b); return { ok: true } } }
  const act = (action, day) => calendarAction(desk, workbench, { id: state.calendar[0].id, action, day })
  return { state, run, sent, act, workbench, desk }
}

test("calendar waits for a verified merge and preserves both ends across DST", async () => {
  const { state, run, act } = fixture()
  const line = "Calendar | 4–6 weeks after merging | Check query clicks above zero"
  capture(state, run, "Calendar | 2026-02-30 | Invalid date\n" + line)
  capture(state, run, "4-6 weeks after merging: Check query clicks above zero")
  assert.equal(state.calendar.length, 1)
  const e = state.calendar[0]
  assert.equal(e.due, "")
  assert.equal((await act("run")).ok, false)
  await act("anchor", "2025-02-20")
  assert.equal(e.due, "2025-03-20")
  assert.equal(e.end, "2025-04-03")
  await act("date", "2025-03-25")
  assert.equal(e.due, "2025-03-25")
  await act("close")
  assert.equal((await act("run")).ok, false)
})

test("calendar skips quoted and example lines, including longer and tilde fences", () => {
  const { state, run } = fixture()
  const sample = "Calendar | pending | Do not schedule"
  capture(state, run, [
    "> " + sample, "    " + sample, "\t" + sample,
    "````md", "```", sample, "```", sample, "````",
    "~~~md", sample, "~~~", "<!--", sample, "-->",
    "Calendar | pending |   ", "Calendar | pending | " + "x".repeat(1201),
    "- Calendar | pending | Check after sign-off",
  ].join("\r\n"))
  assert.deepEqual(state.calendar.map(e => e.task), ["Check after sign-off"])
})

test("calendar deduplicates each unresolved window independently and anchors only the matching one", () => {
  const { state, run } = fixture()
  const lines = [
    "Calendar | pending | Check traffic",
    "4–6 weeks after merge: Check traffic",
    "4—6 weeks after merge: Check traffic",
    "Calendar | 3-5 days after merge | Check traffic",
    "Calendar | 4-6 weeks after merge on 2025-02-20 | check traffic",
    "Calendar | 4-6 weeks after merge on 2025-03-20 | Check traffic",
  ].join("\n")
  capture(state, run, lines)
  capture(state, run, lines)
  assert.deepEqual(state.calendar.map(e => [e.min, e.max, e.due]), [
    [undefined, undefined, ""], [28, 42, "2025-03-20"], [3, 5, ""], [28, 42, "2025-04-17"],
  ])
})

test("a calendar check queues once without steering a working conversation", async () => {
  const { state, run, act, sent } = fixture()
  capture(state, run, "Calendar | 2027-01-10 | Check the result")
  await Promise.all([act("run"), act("run")])
  assert.equal(sent.length, 1)
  assert.equal(sent[0].thread, "t")
  assert.ok(sent[0].noSteer)
})

test("workbench follow-ups require the same month and project and use say", async () => {
  const { state, run, act, sent, workbench } = fixture(true)
  capture(state, run, "Calendar | 4-6 weeks after merge on 2025-02-20 | Check the result")
  const active = workbench.summary()
  workbench.summary = () => active
  active.month = "2026-11"
  assert.equal((await act("run")).ok, false)
  active.month = "2026-10"
  active.project = "other"
  assert.equal((await act("run")).ok, false)
  active.project = "p"
  await Promise.all([act("run"), act("run")])
  assert.equal(sent.length, 1)
  assert.equal(sent[0].action, "say")
  assert.equal(sent[0].id, "P2b")
})
