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

test("project draft can skip the rewrite or revise an edited draft keeping setup word for word", async () => {
  const desk = Object.create(Desk.prototype)
  desk.config = { projectsFile: "custom/registry.json" }
  const summary = "Plan a garden"
  let calls = 0
  desk.noTools = async () => { calls++; return "# Garden planner" }
  const raw = await desk.projectDraft({ summary, raw: true })
  assert.equal(calls, 0)
  assert.ok(raw.draft.startsWith(summary) && raw.draft.includes("## Project setup and execution") && raw.draft.includes("custom/registry.json"))

  const { draft } = await desk.projectDraft({ summary })
  const edited = draft.replace("# Garden planner", "# Garden planner\n\nOwner edit: keep it tiny.").replace("PRIVATE repository", "PRIVATE repository (my edit)")
  desk.noTools = async (prompt, input) => {
    assert.match(prompt, /Revise/)
    assert.match(input, /<original_idea>\nPlan a garden\n<\/original_idea>/)
    assert.match(input, /Owner edit: keep it tiny\./)
    assert.match(input, /<requested_changes>\nAdd watering reminders\n/)
    assert.doesNotMatch(input, /Project setup and execution/)
    return "# Garden planner v2\n\nOwner edit: keep it tiny. Watering reminders."
  }
  const revised = await desk.projectDraft({ summary, draft: edited, changes: "Add watering reminders" })
  assert.ok(revised.draft.startsWith("# Garden planner v2"))
  assert.ok(revised.draft.includes("## Original idea\n\nPlan a garden\n\nAdded later:\nAdd watering reminders"))
  assert.ok(revised.draft.includes("PRIVATE repository (my edit)"))
})

test("prompt drafter reads the conversation's project and latest turns, and revises a draft", async () => {
  const desk = Object.create(Desk.prototype)
  desk.config = { projects: [{ id: "garden", name: "Garden Planner", path: "C:/p/garden" }] }
  const items = [
    { thread: "t1", project: "garden", text: "x".repeat(30000), status: "done", result: "old" },
    { thread: "t1", project: "garden", text: "Full prompt", shown: "Add the watering page", status: "done", result: "Built the watering page in src/water.tsx.\n## What you need to do\n- check it" },
  ]
  desk.store = { thread: (id) => (id === "t1" ? items : []), state: { titles: { t1: "Watering page" } } }
  let seen
  desk.noTools = async (prompt, input) => { seen = { prompt, input }; return "Commit the watering page." }
  assert.equal((await desk.improvePrompt({ text: "commit it", thread: "t1" })).draft, "Commit the watering page.")
  assert.match(seen.prompt, /never add steps asking the agent to confirm/i)
  assert.match(seen.input, /^<context>\nProject: Garden Planner \(id garden, folder C:\/p\/garden\)/)
  assert.match(seen.input, /Conversation title: Watering page/)
  assert.match(seen.input, /User:\nAdd the watering page\n\nReply:\nBuilt the watering page in src\/water\.tsx\./)
  assert.match(seen.input, /\[earlier turns left out\]|\[…\]/)
  assert.ok(seen.input.endsWith("<message>\ncommit it\n</message>"))
  assert.ok(seen.input.length < 20000)

  await desk.improvePrompt({ text: "do it", project: "garden" })
  assert.match(seen.input, /^<context>\nProject: Garden Planner/)
  assert.doesNotMatch(seen.input, /Latest turns/)

  await desk.improvePrompt({ text: "commit it", thread: "t1", draft: "Commit the watering page.", changes: "also push" })
  assert.match(seen.prompt, /<requested_changes>/)
  assert.match(seen.input, /<current_draft>\nCommit the watering page\.\n<\/current_draft>\n\n<requested_changes>\nalso push\n/)

  await desk.improvePrompt({ text: "plain" })
  assert.equal(seen.input, "plain")
})
