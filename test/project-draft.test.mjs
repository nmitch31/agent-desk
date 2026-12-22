import test from "node:test"
import assert from "node:assert/strict"
import { Desk } from "../server/desk.mjs"

test("project draft preserves the idea and setup without starting a run", async () => {
  const desk = Object.create(Desk.prototype)
  desk.config = { projectsFile: "custom/registry.json" }
  const summary = "Plan a garden 🌱\nNo accounts."
  desk.noTools = async (prompt, input) => {
    assert.equal(input, summary)
    assert.match(prompt, /acceptance criteria/)
    return "# Garden planner"
  }
  const { draft } = await desk.projectDraft({ summary })
  for (const term of [summary, "# Garden planner", "AGENTS.md", "CLAUDE.md", "MEMORY.md", "custom/registry.json", "PRIVATE", "push main once"]) assert.ok(draft.includes(term))
  assert.equal((await desk.projectDraft({ summary: " " })).ok, false)
  desk.noTools = async () => ""
  assert.equal((await desk.projectDraft({ summary })).ok, false)
})
