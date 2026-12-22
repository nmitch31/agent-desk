import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { loadConfig } from "../server/config.mjs"

test("picker discovers new versions without changing defaults or trusting disabled entries", () => {
  const home = mkdtempSync(join(tmpdir(), "desk-models-"))
  const dir = join(home, "cache", "model-catalog")
  mkdirSync(dir, { recursive: true })
  const save = models => writeFileSync(join(dir, "local-cc.json"), JSON.stringify({
    fetchedAt: Date.now(), catalog: { surface: "cc", config: { models } }
  }))
  const codex = slug => writeFileSync(join(home, "models_cache.json"), JSON.stringify({models: [{slug, visibility:"list"}]}))
  codex("gpt-test")
  const config = loadConfig({ DESK_CLAUDE_HOME: home, DESK_MODEL: "opus", CODEX_HOME: home, DESK_CODEX: process.execPath })
  assert.equal(config.models["claude-opus-5-6"].label, "Opus 5.6")
  save([{id:"claude-opus-6-1",section:"main"}, {id:"claude-old-4",section:"overflow",disabled:true},
    {id:"claude-old-3",section:"deprecated"}, {id:"--bad",section:"main"}])
  codex("gpt-next")
  const now = Date.now() + 61000
  assert.equal(config.refreshModels(now), true)
  assert.equal(config.models["claude-opus-6-1"].label, "Opus 6.1")
  assert.equal(config.models["gpt-next"].provider, "openai")
  assert.equal(config.defaultModel, "opus")
  assert.equal(config.codexModel, "gpt-test")
  for (const key of ["claude-old-4","claude-old-3","--bad"]) assert.equal(config.models[key], undefined)
  assert.equal(config.refreshModels(now + 61000), false)
})

test("sidebar keeps distinct versions and puts the running model first", {skip: !process.features.typescript}, async () => {
  const {threadModels} = await import("../web/src/app/threadModels.ts")
  assert.deepEqual(threadModels([
    {model:"opus",modelLabel:"Opus 5.5",status:"done"},
    {model:"claude-opus-5-6",modelLabel:"Opus 5.6",status:"done"},
    {model:"gpt-test",modelLabel:"GPT Test",status:"done"},
    {model:"claude-opus-5-6",status:"running"},
    {model:"haiku",status:"queued"}
  ]), [{label:"Opus 5.6",active:true},{label:"GPT Test",active:false},{label:"Opus 5.5",active:false}])
})

test("a catalog update forces a full page poll even without a saved message", async t => {
  const { createDesk } = await import("../server/index.mjs")
  const home = mkdtempSync(join(tmpdir(), "desk-catalog-"))
  const config = loadConfig({ DESK_CLAUDE_HOME: home, DESK_DATA: home, DESK_OPENAI_MODELS: "off" })
  const {server} = createDesk(config)
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve))
  t.after(() => server.close())
  const url = "http://127.0.0.1:" + server.address().port + "/api/state"
  const first = await (await fetch(url)).json()
  const dir = join(home, "cache", "model-catalog")
  mkdirSync(dir, {recursive:true})
  writeFileSync(join(dir, "test-cc.json"), JSON.stringify({catalog:{surface:"cc",config:{models:[{id:"claude-sonnet-8-2",section:"main"}]}}}))
  const refresh = config.refreshModels
  config.refreshModels = () => refresh(Date.now() + 61000)
  const next = await (await fetch(url,{headers:{"X-Desk-Revision":first.revision}})).json()
  assert.equal(next.delta, false)
  assert.equal(next.models["claude-sonnet-8-2"], "Sonnet 8.2")
  assert.equal(next.providers["claude-sonnet-8-2"], "claude")
})
