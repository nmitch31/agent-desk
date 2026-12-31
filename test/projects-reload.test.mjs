import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { loadConfig } from "../server/config.mjs"

// 2026-12-31: a project added to projects.json shows up without restarting the desk; a broken file keeps the old list.
test("projects.json is reloaded when it changes", () => {
  const dir = mkdtempSync(join(tmpdir(), "desk-projects-reload-"))
  try {
    mkdirSync(join(dir, "a"))
    mkdirSync(join(dir, "b"))
    const file = join(dir, "projects.json")
    writeFileSync(file, JSON.stringify({ projects: [{ id: "a", path: join(dir, "a") }] }))
    const config = loadConfig({ DESK_DATA: dir, DESK_WORKDIR: dir, DESK_PROJECTS: file, DESK_OPENAI_MODELS: "off" })
    assert.deepEqual(config.projects.map((p) => p.id), ["a"])
    const later = Date.now() + 6000
    assert.equal(config.refreshProjects(later), false) // unchanged
    writeFileSync(file, JSON.stringify({ projects: [{ id: "a", path: join(dir, "a") }, { id: "b", path: join(dir, "b"), maxRunning: 2 }] }))
    assert.equal(config.refreshProjects(later + 6000), true)
    assert.deepEqual(config.projects.map((p) => [p.id, p.maxRunning]), [["a", 1], ["b", 2]])
    writeFileSync(file, "{ not json")
    assert.equal(config.refreshProjects(later + 12000), false)
    assert.equal(config.projects.length, 2)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
