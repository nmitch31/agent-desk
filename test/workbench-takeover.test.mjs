import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import test from "node:test"
import { loadConfig } from "../server/config.mjs"
import { createDesk } from "../server/index.mjs"
import { clsOnBombshell, readPart, workbenchCommand, workbenchFile } from "../server/workbench-tools.mjs"

test("Workbench profile commands preserve explicit denies and ask for Python or HTTPS outside the allowlist", () => {
  const policy = { allowedTools: ["Bash(git status:*)", "Bash(python -c:*)", "Bash(curl:*)"],
    disallowedTools: ["Bash(git push:*)"], approvedUrls: ["https://example.invalid/read"] }
  assert.equal(workbenchCommand(policy, { program: "git", args: ["status"] }).approval, false)
  assert.equal(workbenchCommand(policy, { program: "python", args: ["-c", "print(1)"] }).approval, true)
  assert.equal(workbenchCommand(policy, { program: "curl", args: ["https://example.invalid/read"] }).approval, false)
  assert.equal(workbenchCommand(policy, { program: "curl", args: ["https://example.invalid/other"] }).approval, true)
  assert.throws(() => workbenchCommand(policy, { program: "git", args: ["push"] }), /explicitly denies/)
  assert.throws(() => workbenchCommand(policy, { program: "curl", args: ["-X", "POST", "https://example.invalid"] }), /one URL/)
})

test("The layout-shift check runs on its own only for bombshellwax.com pages", () => {
  for (const ok of [["/"], ["/products/x", "--preview"], ["https://bombshellwax.com/blogs/news?a=1", "--desktop", "--runs", "3"],
    ["https://www.bombshellwax.com/"], ["collections/all"], ["--preview", "/pages/faq"]]) assert.equal(clsOnBombshell(ok), true, ok.join(" "))
  for (const bad of [[], ["https://evil.example/"], ["http://bombshellwax.com/"], ["https://bombshellwax.com.evil.example/"],
    ["https://user@bombshellwax.com/"], ["https://bombshellwax.com:8443/"], ["/a", "/b"], ["/a", "--runs", "9"], ["--runs", "3", "/a"],
    ["/a", "--headful"], ["httpx://bombshellwax.com/"]]) assert.equal(clsOnBombshell(bad), false, bad.join(" "))
  const script = "C:/Users/thenm/Projects/dev/website-monthly-tracking/agent/shots/cls.mjs"
  const policy = { allowedTools: [`Bash(node ${script}:*)`], disallowedTools: [] }
  const ok = workbenchCommand(policy, { program: "node", args: [script, "/products/x", "--preview"] })
  assert.equal(ok.browser, true)
  assert.equal(ok.approval, false)
  assert.throws(() => workbenchCommand(policy, { program: "node", args: [script, "https://evil.example/"] }), /only on bombshellwax\.com/)
})

test("Workbench file tools read long files in parts, edit in place, and never replace a file they could not read whole", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "desk-workbench-files-"))
  const policy = { cwd, addDirs: [], allowedTools: ["Read", "Write", "Edit", "Glob"], disallowedTools: [] }
  try {
    const big = Array.from({ length: 30000 }, (_, i) => `.rule-${i} { color: red; }`).join("\n") // about 750 KB, like the theme's CSS
    writeFileSync(join(cwd, "big.css"), big)
    const first = await workbenchFile("read_file", { path: "big.css" }, policy)
    const next = Number(/Read on with offset (\d+)/.exec(first)[1])
    assert.match(first, /^\[Lines 1-\d+ of 30000\./)
    assert.ok((await workbenchFile("read_file", { path: "big.css", offset: next }, policy)).startsWith(`[Lines ${next}-`))
    await assert.rejects(workbenchFile("write_file", { path: "big.css", text: first.slice(0, 1000) }, policy), /edit_file/)
    assert.equal(await workbenchFile("edit_file", { path: "big.css", old_text: ".rule-29999 { color: red; }", new_text: ".rule-29999 { color: blue; }" }, policy), "File edited (1 replacement).")
    const after = readFileSync(join(cwd, "big.css"), "utf8")
    assert.equal(after.length, big.length + 1)
    assert.ok(after.endsWith(".rule-29999 { color: blue; }"))
    await assert.rejects(workbenchFile("edit_file", { path: "big.css", old_text: "color: red;", new_text: "x" }, policy), /appears 29999 times/)
    await assert.rejects(workbenchFile("edit_file", { path: "big.css", old_text: "nowhere", new_text: "x" }, policy), /not found/)
    await assert.rejects(workbenchFile("edit_file", { path: "big.css", old_text: ".rule-1 ", new_text: "x" }, { ...policy, allowedTools: ["Read"] }), /did not allow this edit/)
    assert.equal(await workbenchFile("write_file", { path: "small.txt", text: "hi" }, policy), "File written.")
    assert.equal(await workbenchFile("read_file", { path: "small.txt" }, policy), "hi")
    assert.equal(readPart("a\nb", 9), "[The file has only 2 lines.]")
  } finally {
    rmSync(cwd, { force: true, recursive: true })
  }
})

test("Workbench keeps polling its original run through Codex takeover, permission prompts, and budget stops", { timeout: 90_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "desk-workbench-takeover-"))
  const cwd = join(dir, "repo")
  mkdirSync(cwd)
  const config = loadConfig({
    ...process.env, DESK_DATA: dir, DESK_WORKDIR: cwd, DESK_AUTO_TITLE: "0", DESK_TOKEN: "",
    DESK_CLAUDE: join(import.meta.dirname, "fake-claude.mjs"), DESK_CODEX: join(import.meta.dirname, "fake-codex.mjs"),
    CODEX_HOME: join(dir, "codex"), DESK_OPENAI_MODELS: "gpt-test=GPT Test", DESK_PROJECTS: join(dir, "projects.json"),
    DESK_WORKBENCH_READ_URLS: "",
  })
  const { server, desk, runner } = createDesk(config)
  const savedHome = process.env.CODEX_HOME
  process.env.CODEX_HOME = config.codexHome
  try {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
    const base = `http://127.0.0.1:${server.address().port}`
    const post = async (path, body, headers) => (await fetch(base + path, {
      method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
    })).json()
    const state = async () => (await fetch(base + "/api/state")).json()
    const info = async (id) => (await fetch(base + "/api/run/" + id, { headers: { "X-Desk-Runner": runner } })).json()
    const until = async (read, check) => {
      for (let attempt = 0; attempt < 1000; attempt++) {
        const value = await read()
        if (check(value)) return value
        await delay(40)
      }
      assert.fail("Timed out waiting for the Workbench fixture")
    }
    const profile = {
      cwd, kind: "implement", allowedTools: ["Read", "Write", "Bash(python -c:*)", "Bash(curl:*)"],
      disallowedTools: ["Bash(git push:*)"], jsonSchema: {
        type: "object", required: ["summary"], properties: { summary: { type: "string" }, optional: { type: "string" } },
      },
    }
    const run = async (text, kind = "implement", thread) => post("/api/run", {
      model: "opus", text, thread, profile: { ...profile, kind }, workbench: { item: "fixture" },
    }, { "X-Desk-Runner": runner })
    const started = await run("overlimit")
    assert.ok(started.ok, started.message)
    const answered = new Set()
    for (const expected of [/python/, /curl/]) {
      const ask = await until(async () => (await state()).requests.flatMap((row) => row.asking || []).find((a) => !answered.has(a.id)), Boolean)
      assert.match(JSON.stringify(ask.payload), expected)
      assert.equal((await info(started.id)).status, "running")
      assert.equal((await post("/api/answer", { id: ask.id, allow: false }, { "X-Desk": "1" })).ok, true)
      answered.add(ask.id)
    }
    const result = await until(() => info(started.id), (row) => row.status === "done")
    assert.deepEqual(result.raw.structured_output, { summary: "Finished by Codex" })
    assert.equal(readFileSync(join(cwd, "fixture.txt"), "utf8"), "Finished by Codex")
    const rows = (await state()).requests.filter((row) => row.thread === started.thread)
    assert.equal(rows.length, 2)
    assert.equal(rows.find((row) => row.id === started.id).provider, "claude")
    assert.equal(rows.find((row) => row.id !== started.id).provider, "openai")

    desk.store.state.claudeLimit.until = new Date(Date.now() + 60_000).toISOString()
    const adjust = await run("fixture-budget", "adjust", started.thread)
    assert.ok(adjust.ok, adjust.message)
    const paused = await until(() => info(adjust.id), (row) => row.status === "failed")
    // A later Codex turn gets the item's first Implement turn (the rules and brief) in full; the takeover of that
    // very turn already quotes it, so it is not repeated there.
    const takeover = desk.store.find(desk.store.find(started.id).overflowed)
    assert.match(desk.prompt(desk.store.find(adjust.id)), /The rules and brief this item's conversation started with[^]*overlimit/)
    assert.doesNotMatch(desk.prompt(takeover), /The rules and brief this item's conversation started with/)
    assert.match(paused.error, /rollout token budget exhausted/)
    assert.equal(paused.raw.structured_output, undefined)
    assert.equal((await state()).requests.find((row) => row.id === adjust.id).provider, "openai")
    const resume = await run("fixture-resume", "adjust", started.thread)
    assert.ok(resume.ok, resume.message)
    const resumed = await until(() => info(resume.id), (row) => row.status === "done")
    assert.deepEqual(resumed.raw.structured_output, { summary: "Resumed partial work" })
    assert.equal(resumed.thread, started.thread)
  } finally {
    desk.stopAll()
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
    if (savedHome === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = savedHome
    rmSync(dir, { force: true, recursive: true, maxRetries: 12, retryDelay: 250 })
  }
})
