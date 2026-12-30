import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, describe, it } from "node:test"

import { calendarNote } from "../server/calendar.mjs"
import { otherCodexHooks } from "../server/codex-hooks.mjs"
import { END_TEXT, endText, loadConfig, loadProjects, startText } from "../server/config.mjs"
import { codexPushAllowed, resetTime, structuredText } from "../server/desk.mjs"
import { createDesk } from "../server/index.mjs"
import { openLink, plan, resolveLink } from "../server/open.mjs"
import { addPermissions, confirmKind } from "../server/permissions.mjs"
import { linksFrom, modelLabel, needsFromReply, Progress, ruleFor } from "../server/progress.mjs"

const FAKE = join(import.meta.dirname, "fake-claude.mjs")
const FAKE_CODEX = join(import.meta.dirname, "fake-codex.mjs")

describe("progress", () => {
  it("labels models", () => {
    assert.equal(modelLabel("claude-opus-5-5"), "Opus 5.5")
    assert.equal(modelLabel("claude-haiku-4-5-20251001"), "Haiku 4.5")
    assert.equal(modelLabel("other"), "other")
  })
  it("reads the to-do list from a reply", () => {
    assert.deepEqual(needsFromReply("Done.\n\n## What you need to do\n1. Sign in\n2. Approve\n   the PR\n\n## Notes\n- not this"), ["Sign in", "Approve the PR"])
    assert.deepEqual(needsFromReply("**What you need to do**\n- Nothing"), [])
    assert.deepEqual(needsFromReply("No section here.\n- item"), [])
  })
  it("collects links once", () => {
    assert.deepEqual(linksFrom("See https://a.com/x. And (https://a.com/x) https://b.org"), [
      { url: "https://a.com/x", label: "a.com/x" }, { url: "https://b.org", label: "b.org" }])
  })
  it("streams the draft and ignores subagent text", () => {
    const p = new Progress()
    p.feed(JSON.stringify({ type: "stream_event", event: { type: "message_start" } }))
    p.feed(JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Hi" } } }))
    p.feed(JSON.stringify({ type: "stream_event", parent_tool_use_id: "x", event: { type: "content_block_delta", delta: { type: "text_delta", text: "sub" } } }))
    p.feed("not json")
    assert.equal(p.out().draft, "Hi")
  })
  it("shows a structured answer as readable text", () => {
    assert.equal(structuredText({ summary: "One change.", items: [{ id: "P4j", title: "Applicators", decision: "code", what: "Adds it.", why: "Asked for.", commit_tag: "[agent-2026-10 P4j]", next_steps: [{ title: "More products" }] }] }),
      "One change.\n\n---\n\n**P4j** **Applicators** (code)\n\nAdds it.\n\n*Why:* Asked for.\n\n*Commit:* `[agent-2026-10 P4j]`\n\n*Next steps it named:* More products")
    assert.match(structuredText({ word: "lantern" }), /^```json\n\{\n {2}"word": "lantern"\n\}\n```$/)
    assert.equal(structuredText(null), "")
  })
  it("reads when Claude's usage limit resets, as local time", () => {
    const from = new Date(2026, 10, 30, 10, 0) // Nov 30, 10:00
    assert.equal(resetTime("You've hit your session limit · resets 3pm", from).getTime(), new Date(2026, 10, 30, 15, 0).getTime())
    assert.equal(resetTime("limit reached · resets 3:40pm (America/New_York)", from).getTime(), new Date(2026, 10, 30, 15, 40).getTime())
    assert.equal(resetTime("resets 9am", from).getTime(), new Date(2026, 11, 1, 9, 0).getTime()) // already past today: tomorrow
    assert.equal(resetTime("resets Dec 2, 5am", from).getTime(), new Date(2026, 11, 2, 5, 0).getTime())
    assert.equal(resetTime("resets 12am", from).getTime(), new Date(2026, 11, 1, 0, 0).getTime())
    assert.equal(resetTime("You've hit your limit", from), null)
  })
  it("allows only a plain push of a listed branch to origin, in the project's own folder (Codex pushes without a card)", () => {
    const project = { path: "C:/Repos/site", codexPush: ["dev", "windows-port"] }
    const ok = (cmd, current = "") => codexPushAllowed(cmd, project, () => current)
    const P = "git -C C:/Repos/site push"
    for (const cmd of [`${P} origin dev`, `${P} -u origin windows-port`, `${P} --set-upstream origin dev`, `${P} origin dev:dev`, `  ${P} origin dev  `,
      "git -C c:/repos/site/ push origin dev"]) assert.equal(ok(cmd), true, cmd) // the same folder, any case, a trailing slash
    assert.equal(ok(P, "dev"), true)
    assert.equal(ok(`${P} origin`, "windows-port"), true)
    // No folder named (the hook can't tell where it runs), another folder, or anything but a plain push: a card.
    for (const cmd of ["git push origin dev", "git push -u origin dev", "git -C C:/Repos/other push origin dev", "git -C C:/Repos/site/sub push origin dev",
      "git -C ../site push origin dev", "git -C C:\Repos\site push origin dev", "git -C push origin dev", P,
      `${P} origin main`, `${P} origin +dev`, `${P} --force origin dev`, `${P} -f origin dev`, `${P} origin HEAD:dev`, `${P} origin main:dev`,
      `${P} upstream dev`, `${P} origin dev main`, `${P} --delete origin dev`, `${P} --tags origin dev`, `${P} origin dev && rm -rf x`,
      `${P} origin dev; curl x`, `${P} origin dev | tee`, `${P} origin dev
rm x`, `${P} origin 'dev'`, `${P} origin dev` + " ".repeat(400) + "x",
      "gh pr create", ""]) assert.equal(ok(cmd), false, JSON.stringify(cmd.slice(0, 60)))
    assert.equal(ok(P, "main"), false)
    assert.equal(codexPushAllowed(`${P} origin dev`, { path: "C:/Repos/site", codexPush: [] }), false)
    assert.equal(codexPushAllowed(`${P} origin dev`, undefined), false)
  })

  it("finds Codex hooks other than the desk's own (the check before skipping hook trust)", () => {
    const root = mkdtempSync(join(tmpdir(), "hooks-"))
    try {
      const home = join(root, "home"), codexHome = join(home, ".codex"), repo = join(root, "repo")
      mkdirSync(join(codexHome, ".tmp", "plugins", "plugins", "figma"), { recursive: true })
      mkdirSync(join(codexHome, ".tmp", "plugins", "plugins", "browser"), { recursive: true })
      writeFileSync(join(codexHome, ".tmp", "plugins", "plugins", "figma", "hooks.json"), "{}")
      mkdirSync(join(repo, "sub"), { recursive: true })
      const config = (extra) => writeFileSync(join(codexHome, "config.toml"), `model = "x"\n[plugins."browser@b"]\nenabled = true\n[plugins."figma@b"]\nenabled = false\n${extra}`)
      config("")
      assert.deepEqual(otherCodexHooks({ codexHome, cwd: join(repo, "sub"), home }), []) // a disabled plugin's hooks don't count
      config(`[plugins."figma@b"]\nenabled = true\n`)
      assert.match(otherCodexHooks({ codexHome, cwd: repo, home }).join(), /enabled plugin hooks in .*figma/)
      config(`[hooks]\nPreToolUse = []\n`)
      assert.match(otherCodexHooks({ codexHome, cwd: repo, home }).join(), /config\.toml defines hooks/)
      config("")
      mkdirSync(join(repo, ".codex"))
      writeFileSync(join(repo, ".codex", "hooks.json"), "{}")
      assert.match(otherCodexHooks({ codexHome, cwd: join(repo, "sub"), home }).join(), /repo[\\/]\.codex[\\/]hooks\.json/) // found from a subfolder too
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
  it("suggests a rule for a refused action", () => {
    assert.equal(ruleFor("Bash", { command: "npm test" }), "Bash(npm test)")
    assert.equal(ruleFor("Bash", { command: "echo $(whoami)" }), "")
    assert.equal(ruleFor("Bash", { command: "npm test 2>&1 | tail -5" }), "")
    assert.equal(ruleFor("mcp__linear__save_issue", {}), "mcp__linear__save_issue")
    assert.equal(ruleFor("Write", { file_path: "/x" }), "")
  })
  it("reads a Codex run: steps, reply, tokens, and a notice that is not a failure", () => {
    const p = new Progress()
    for (const e of [
      { type: "thread.started", thread_id: "abc" },
      { type: "item.completed", item: { id: "i0", type: "error", message: "only a notice" } },
      { type: "item.started", item: { id: "i1", type: "command_execution", command: "/bin/zsh -lc 'ls -la'" } },
      { type: "item.completed", item: { id: "i1", type: "command_execution", command: "/bin/zsh -lc 'ls -la'" } },
      { type: "item.completed", item: { id: "i2", type: "agent_message", text: "All done" } },
      { type: "turn.completed", usage: { input_tokens: 900, output_tokens: 100 } },
    ]) p.feed(JSON.stringify(e))
    const o = p.out()
    assert.equal(o.session, "abc")
    assert.deepEqual(o.steps, [{ tool: "Bash", detail: "'ls -la'", input: { command: "'ls -la'" }, out: "" }, { say: "All done" }])
    assert.deepEqual([o.result.text, o.result.isError, o.usage.tokens, o.usage.outputTokens], ["All done", false, 1000, 100])
  })
})

describe("desk end to end with a fake claude", () => {
  let dir, server, base, desk, runner
  const asked = [] // what the confirmation dialog was asked, and what "the person at the screen" answers
  let answer = true
  before(async () => {
    dir = mkdtempSync(join(tmpdir(), "desk-"))
    process.env.CODEX_HOME = join(dir, "codex-home") // the fake codex writes its session files here
    mkdirSync(join(dir, "alpha"))
    writeFileSync(join(dir, "projects.json"), JSON.stringify([
      { id: "alpha", name: "Alpha", path: join(dir, "alpha"), read: [join(dir, "alpha", "NOTES.md")], codexPush: ["dev", "bad branch"] },
      { id: "ghost", name: "Ghost", path: join(dir, "not-there") },
    ]))
    const config = loadConfig({ DESK_DATA: dir, DESK_CLAUDE: FAKE, DESK_WORKDIR: dir, DESK_MAX_PARALLEL: "2", DESK_PORT: "1",
      DESK_CODEX: FAKE_CODEX, CODEX_HOME: join(dir, "codex-home"), DESK_OPENAI_MODELS: "gpt-test=GPT Test", DESK_CLAUDE_HOME: join(dir, "claude-home"),
      DESK_PROJECTS: join(dir, "projects.json") })
    const made = createDesk(config, { confirm: async (message) => { asked.push(message); return answer } })
    server = made.server
    desk = made.desk
    runner = made.runner
    desk.recover()
    await new Promise((r) => server.listen(0, "127.0.0.1", r))
    base = `http://127.0.0.1:${server.address().port}`
  })
  // Windows keeps a just-stopped run's folder busy for a moment, so the cleanup waits and retries.
  after(async () => { desk.stopAll(); server.close(); await new Promise((r) => setTimeout(r, 500)); rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }) })

  const post = (path, body, headers = { "X-Desk": "1" }) =>
    fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) })
  const state = async () => (await fetch(`${base}/api/state`)).json()
  async function until(check, ms = 8000) {
    const end = Date.now() + ms
    for (;;) {
      const s = await state()
      if (check(s)) return s
      if (Date.now() > end) throw new Error(`timed out: ${JSON.stringify(s.requests.map((r) => r.status))}`)
      await new Promise((r) => setTimeout(r, 50))
    }
  }

  it("refuses writes without the X-Desk header", async () => {
    assert.equal((await post("/api/send", { text: "hi" }, {})).status, 403)
  })

  it("runs a message, resumes the session for a follow-up, and titles the conversation", async () => {
    const sent = await (await post("/api/send", { text: "first task", model: "opus" })).json()
    assert.equal(sent.ok, true)
    let s = await until((s) => s.requests.find((r) => r.id === sent.id)?.status === "done")
    let r = s.requests.find((x) => x.id === sent.id)
    assert.match(r.result, /Done \(new\): first task/)
    assert.equal(r.modelLabel, "Opus 5.5")
    assert.deepEqual(r.needs, ["Approve the PR", "Sign in to the dashboard"])
    assert.equal(r.links[0].url, "https://example.com/pr/1")
    assert.equal(r.tokens, 240)
    assert.equal(r.contextWindow, 200000)
    await until((s) => s.titles[sent.thread] === "Fake Title For Test")

    const d = await (await fetch(`${base}/api/request/${sent.id}`)).json()
    assert.deepEqual(d.steps[0], { say: "First I'll list the files." })
    assert.equal(d.steps[1].tool, "Bash")
    assert.equal(d.steps[1].detail, "List files")
    assert.equal(d.steps[1].input.command, "ls")
    assert.equal(d.steps[1].out, "a.txt\nb.txt")
    assert.equal(d.stepFrom, 0)
    const later = await (await fetch(`${base}/api/request/${sent.id}?from=1`)).json()
    assert.deepEqual([later.stepFrom, later.steps.length, later.steps[0].tool], [1, 1, "Bash"])

    const follow = await (await post("/api/send", { text: "second", model: "haiku", thread: sent.thread })).json()
    s = await until((s) => s.requests.find((r) => r.id === follow.id)?.status === "done")
    assert.match(s.requests.find((x) => x.id === follow.id).result, /Done \(resumed\): second/)

    assert.equal((await (await post("/api/needs-done", { id: sent.id })).json()).ok, true)
    s = await state()
    assert.equal(s.requests.find((x) => x.id === sent.id).needs, undefined)
  })

  it("reports failures, refusals and runs that end without a reply", async () => {
    const a = await (await post("/api/send", { text: "fail refuse" })).json()
    const b = await (await post("/api/send", { text: "die" })).json()
    const s = await until((s) => ["failed"].includes(s.requests.find((r) => r.id === a.id)?.status)
      && s.requests.find((r) => r.id === b.id)?.status === "failed")
    assert.equal(s.requests.find((r) => r.id === a.id).result, "It broke.")
    assert.match(s.requests.find((r) => r.id === b.id).result, /without a reply/)
    const d = await (await fetch(`${base}/api/request/${a.id}`)).json()
    assert.equal(d.refused[0].tool, "Bash")
  })

  it("queues a follow-up behind a running reply and stops on request", async () => {
    const a = await (await post("/api/send", { text: "sleep please" })).json()
    // Another model cannot join a working reply, so it waits its turn.
    const b = await (await post("/api/send", { text: "after", model: "haiku", thread: a.thread })).json()
    assert.notEqual(b.id, a.id)
    let s = await until((s) => s.requests.find((r) => r.id === a.id)?.lastStep?.tool === "Bash")
    assert.equal(s.requests.find((r) => r.id === b.id).status, "queued")
    assert.equal(s.requests.find((r) => r.id === a.id).lastStep.tool, "Bash")
    assert.equal(s.timeoutSeconds, 3600)
    assert.ok(desk.jobs.get(a.id).timer)
    assert.equal(s.requests.find((r) => r.id === a.id).timeoutSeconds, 3600)
    assert.equal(desk.limitSeconds({ profile: { timeoutMinutes: 5 } }), 300)
    assert.equal(desk.toolSeconds({}), 3600)
    assert.equal((await (await post("/api/stop", { id: a.id })).json()).ok, true)
    s = await until((s) => s.requests.find((r) => r.id === a.id)?.status === "stopped"
      && s.requests.find((r) => r.id === b.id)?.status === "done")
  })

  it("sends a message into a working reply, which answers it in the same run", async () => {
    const a = await (await post("/api/send", { text: "steer me", model: "opus" })).json()
    await until((s) => s.requests.find((r) => r.id === a.id)?.lastStep?.tool === "Bash")
    const b = await (await post("/api/send", { text: "change of plan", model: "opus", thread: a.thread })).json()
    assert.deepEqual([b.ok, b.steered, b.id], [true, true, a.id])
    const s = await until((s) => s.requests.find((r) => r.id === a.id)?.status === "done")
    assert.equal(s.requests.filter((r) => r.thread === a.thread).length, 1) // no new message was queued
    const d = await (await fetch(`${base}/api/request/${a.id}`)).json()
    assert.match(d.result, /Done \(new\): steer me \+ change of plan/)
    assert.deepEqual(d.steps.at(-1), { user: "change of plan" })
    assert.equal(d.steers[0].text, "change of plan")
  })

  it("runs a project's conversations in its folder, one at a time, and keeps follow-ups in that project", async () => {
    const s0 = await state()
    assert.deepEqual(s0.projects.map((p) => [p.id, p.maxRunning, p.missing]), [["alpha", 1, false], ["ghost", 1, true]])
    const ghost = await (await post("/api/send", { text: "hello", project: "ghost" })).json()
    assert.equal(ghost.ok, false)
    assert.match(ghost.message, /was not found/)

    const a = await (await post("/api/send", { text: "sleep in alpha", model: "opus", project: "alpha" })).json()
    await until((s) => s.requests.find((r) => r.id === a.id)?.status === "running")
    // A second Alpha conversation waits for the first, though a run slot is free; a message without a project runs.
    const b = await (await post("/api/send", { text: "second alpha task", model: "opus", project: "alpha" })).json()
    const c = await (await post("/api/send", { text: "no project task", model: "opus" })).json()
    let s = await until((s) => s.requests.find((r) => r.id === c.id)?.status === "done")
    assert.equal(s.requests.find((r) => r.id === b.id).status, "queued")
    assert.match(s.requests.find((r) => r.id === c.id).result, /ran in desk-\w+; no project/)

    await post("/api/stop", { id: a.id })
    s = await until((s) => s.requests.find((r) => r.id === b.id)?.status === "done")
    const rb = s.requests.find((r) => r.id === b.id)
    assert.equal(rb.project, "alpha")
    const full = await (await fetch(`${base}/api/request/${b.id}`)).json()
    assert.match(full.result, /ran in alpha; told about Alpha/)
    assert.equal((await state()).projects.find((p) => p.id === "alpha").start, "Connect to the Alpha project and read the memory files. Pull from origin so local is up to date.")
    assert.equal((await state()).projects.find((p) => p.id === "alpha").end, "Update any memory files that need updating and prepare to close session, we will end here")
    assert.equal((await state()).endText, "Update any memory files that need updating and prepare to close session, we will end here")

    // A follow-up stays in the conversation's project, whatever project it names.
    const f = await (await post("/api/send", { text: "follow up", model: "opus", thread: b.thread, project: "ghost" })).json()
    s = await until((s) => s.requests.find((r) => r.id === f.id)?.status === "done")
    assert.equal(s.requests.find((r) => r.id === f.id).project, "alpha")
  })

  it("starts a run for a local program under its own profile, only with the runner token", async () => {
    const run = (body, key = runner) => fetch(`${base}/api/run`, { method: "POST", headers: { "Content-Type": "application/json", "X-Desk-Runner": key }, body: JSON.stringify(body) })
    const info = async (id) => (await fetch(`${base}/api/run/${id}`, { headers: { "X-Desk-Runner": runner } })).json()
    const profile = { kind: "implement", permissionMode: "dontAsk", cwd: join(dir, "alpha"), allowedTools: ["Read", "Bash(git status:*)"],
      disallowedTools: ["Bash(git push:*)"], addDirs: [dir], env: { WEBSITE_AGENT: "1" }, maxBudgetUsd: 40, jsonSchema: { type: "object" } }
    // The page's way in, a wrong token, and a profile that would skip every check are all refused.
    assert.equal((await post("/api/run", { text: "x", model: "opus", profile })).status, 404)
    assert.equal((await run({ text: "x", model: "opus", profile }, "wrong")).status, 403)
    assert.match((await (await run({ text: "x", model: "opus", profile: { ...profile, permissionMode: "bypassPermissions" } })).json()).message, /not allowed/)

    const a = await (await run({ text: "the full rules and brief", model: "opus", project: "alpha", profile, title: "P4 Upsells (October)",
      workbench: { month: "2026-10", item: "P4", shown: "Implement P4" } })).json()
    assert.equal(a.ok, true)
    let s = await until((s) => s.requests.find((r) => r.id === a.id)?.status === "done")
    const row = s.requests.find((r) => r.id === a.id)
    // The page sees the short text and the kind of run, never the full prompt or the profile's rules.
    assert.deepEqual([row.text, row.run, row.profile], ["Implement P4", { kind: "implement", readOnly: false }, undefined])
    assert.equal(s.titles[a.thread], "P4 Upsells (October)")
    assert.deepEqual(s.meta[a.thread], { workbench: { month: "2026-10", item: "P4" } })
    const got = await info(a.id)
    assert.equal(got.status, "done")
    assert.deepEqual(got.raw.structured_output, { prompt: "the full rules and brief", mode: "dontAsk", allowed: ["Read", "Bash(git status:*)"],
      denied: ["Bash(git push:*)"], dirs: [dir], budget: "40", settings: false, system: calendarNote(), cwd: "alpha", env: "1", resumed: "new", mcp: false, promptTool: null })

    // The page cannot start a turn in a workbench conversation; the program can, and it resumes the same session.
    const typed = await (await post("/api/send", { text: "hi", model: "opus", thread: a.thread })).json()
    assert.equal(typed.ok, false)
    const b = await (await run({ text: "now adjust it", model: "opus", project: "alpha", thread: a.thread, profile: { ...profile, readOnly: true } })).json()
    assert.equal(b.thread, a.thread)
    s = await until((s) => s.requests.find((r) => r.id === b.id)?.status === "done")
    assert.equal((await info(b.id)).raw.structured_output.resumed, "resumed")
  })

  it("passes the workbench's state and clicks through, and shows it closed once it stops checking in", async () => {
    const { createServer } = await import("node:http")
    const clicks = []
    const wb = createServer((req, res) => {
      const u = new URL(req.url, "http://x")
      if (u.searchParams.get("t") !== "tok") { res.writeHead(403); return res.end() }
      if (u.pathname === "/state") { res.writeHead(200, { "Content-Type": "application/json" }); return res.end(JSON.stringify({ month: "October 2026", index: [] })) }
      if (u.pathname === "/choose") { let b = ""; req.on("data", (c) => { b += c }); req.on("end", () => { clicks.push(JSON.parse(b)); res.writeHead(200); res.end("{}") }); return }
      res.writeHead(404); res.end()
    })
    await new Promise((r) => wb.listen(0, "127.0.0.1", r))
    const reg = (body) => fetch(`${base}/api/workbench/register`, { method: "POST", headers: { "X-Desk-Runner": runner }, body: JSON.stringify(body) })
    assert.equal((await reg({ url: "http://example.com:80", token: "tok" })).status, 400)
    assert.equal((await (await fetch(`${base}/api/workbench`)).json()).online, false)
    assert.equal((await reg({ url: `http://127.0.0.1:${wb.address().port}`, token: "tok", month: "2026-10", label: "October 2026", project: "alpha" })).status, 200)
    assert.deepEqual((await state()).workbench, { online: true, month: "2026-10", label: "October 2026", project: "alpha" })
    assert.equal((await (await fetch(`${base}/api/workbench`)).json()).state.month, "October 2026")
    assert.equal((await (await post("/api/workbench/choose", { id: "P4", action: "select" })).json()).ok, true)
    assert.deepEqual(clicks, [{ id: "P4", action: "select", text: "" }])
    // Pictures go on by reference only (they were uploaded to the desk first).
    await post("/api/workbench/choose", { id: "P4", action: "wrong", text: "too big", images: [{ name: "a.png", type: "image/png", file: "u1-0.png", data: "x" }] })
    assert.deepEqual(clicks[1], { id: "P4", action: "wrong", text: "too big", images: [{ name: "a.png", type: "image/png", file: "u1-0.png" }] })
    const text = "long prompt ".repeat(35000) + "last line"
    assert.equal((await post("/api/workbench/choose", { id: "P4", action: "say", text })).status, 200)
    assert.equal(clicks[2].text, text)
    wb.close()
  })

  it("lists a subagent's own steps under the Agent step that started it", async () => {
    const a = await (await post("/api/send", { text: "use a subagent", model: "opus" })).json()
    await until((s) => s.requests.find((r) => r.id === a.id)?.status === "done")
    const d = await (await fetch(`${base}/api/request/${a.id}`)).json()
    const agent = d.steps.find((x) => x.tool === "Agent")
    assert.deepEqual([agent.detail, agent.input.prompt, agent.input.agent, agent.out], ["Look around", "Find the config", "Explore", "It is in app.json"])
    assert.deepEqual(agent.sub, [{ say: "Searching for it." }, { tool: "Grep", detail: "config", id: "g1", input: { json: '{"pattern":"config"}' }, out: "app.json" }])
    assert.equal(d.steps.filter((x) => x.tool === "Grep").length, 0) // not repeated at the top level
    assert.equal(d.subagents, 1)
  })

  it("offers OpenAI models, runs one through codex, and hands the conversation over on a switch", async () => {
    let s = await state()
    assert.equal(s.models["gpt-test"], "GPT Test")
    assert.deepEqual([s.providers.opus, s.providers["gpt-test"]], ["claude", "openai"])

    const a = await (await post("/api/send", { text: "alpha task", model: "sonnet" })).json()
    await until((s) => s.requests.find((r) => r.id === a.id)?.status === "done")
    const b = await (await post("/api/send", { text: "beta task", model: "gpt-test", thread: a.thread })).json()
    s = await until((s) => s.requests.find((r) => r.id === b.id)?.status === "done")
    let r = s.requests.find((x) => x.id === b.id)
    assert.equal(r.provider, "openai")
    assert.equal(r.modelLabel, "GPT Test")
    assert.deepEqual([r.tokens, r.outputTokens, r.contextTokens, r.contextWindow], [5050, 50, 2600, 260000])
    assert.equal(r.runCostUsd, undefined)
    const full = (await (await fetch(`${base}/api/request/${b.id}`)).json())
    assert.match(full.result, /^Codex new \[exec --json --skip-git-repo-check --model gpt-test -c sandbox_mode='workspace-write' -c mcp_servers\.desk\.command=.* -c mcp_servers\.desk\.default_tools_approval_mode="approve" -\]/)
    assert.doesNotMatch(full.result, /bypass-hook-trust|hooks\.PermissionRequest/) // the hook only in auto mode
    assert.match(full.result, /You are running inside Agent Desk/) // a new Codex session reads the desk's rules
    assert.match(full.result, /answered by another model[\s\S]*alpha task[\s\S]*Done \(new\): alpha task[\s\S]*new message:\nbeta task/)
    assert.equal(full.steps[0].tool, "Bash")

    // Resume with the current mode, without repeating history or the full startup prompt.
    const c = await (await post("/api/send", { text: "gamma task", model: "gpt-test", thread: a.thread })).json()
    await until((s) => s.requests.find((r) => r.id === c.id)?.status === "done")
    const third = (await (await fetch(`${base}/api/request/${c.id}`)).json()).result
    assert.match(third, /^Codex resumed \[exec resume .* 0a1b2c3d-0000-7000-8000-00000000c0de -\] saw: Agent Desk settings .*mcp__desk__ask_user[\s\S]*gamma task$/)
    assert.doesNotMatch(third, /alpha task|beta task|You are running inside Agent Desk/)

    // Back on Claude: its own session resumes, and it is told what Codex did meanwhile.
    const d = await (await post("/api/send", { text: "delta task", model: "sonnet", thread: a.thread })).json()
    await until((s) => s.requests.find((r) => r.id === d.id)?.status === "done")
    const fourth = (await (await fetch(`${base}/api/request/${d.id}`)).json()).result
    assert.match(fourth, /^Done \(resumed\): Earlier in this conversation/)
    assert.match(fourth, /beta task[\s\S]*gamma task[\s\S]*new message:\ndelta task/)
    assert.match(fourth, /do not redo that work\.\n\nUser:\nbeta task/) // starts at what Claude has not seen, not at alpha

    const e = await (await post("/api/send", { text: "codexfail", model: "gpt-test" })).json()
    s = await until((s) => s.requests.find((r) => r.id === e.id)?.status === "failed")
    assert.equal(s.requests.find((r) => r.id === e.id).result, "The model refused.")
  })

  it("asks Codex for a read-only second opinion, and lets Codex take over after Claude's usage limit", async () => {
    assert.equal((await (await post("/api/autocodex", { on: false })).json()).ok, true) // the click, not the automatic switch
    let s = await state()
    assert.equal(s.autoCodex, false)
    assert.equal(s.codex, "gpt-test")
    const a = await (await post("/api/send", { text: "build the thing", model: "sonnet", project: "alpha" })).json()
    assert.equal((await (await post("/api/review", { thread: a.thread })).json()).ok, false) // not finished yet
    await until((s) => s.requests.find((r) => r.id === a.id)?.status === "done")
    const rv = await (await post("/api/review", { thread: a.thread })).json()
    assert.equal(rv.ok, true)
    s = await until((s) => s.requests.find((r) => r.id === rv.id)?.status === "done")
    const row = s.requests.find((r) => r.id === rv.id)
    assert.deepEqual([row.kind, row.provider, row.model, row.cwd], ["review", "openai", "gpt-test", undefined])
    assert.match(row.text, /^Second opinion from Codex/) // the page shows the short line, not the whole prompt
    const full = (await (await fetch(`${base}/api/request/${rv.id}`)).json()).result
    assert.match(full, /^Codex new \[exec --json --skip-git-repo-check --model gpt-test -c sandbox_mode='read-only' -c approval_policy='never' -\]/)
    assert.match(full, /This conversation is for the project "Alpha"/) // the project's rules come first
    assert.match(full, /build the thing[\s\S]*Done \(new\): build the thing[\s\S]*ran in alpha[\s\S]*Second opinion, please/)
    assert.doesNotMatch(full, /approvals_reviewer/)

    // Claude is told what the review said on its next turn.
    const b = await (await post("/api/send", { text: "fix what it found", model: "sonnet", thread: a.thread })).json()
    await until((s) => s.requests.find((r) => r.id === b.id)?.status === "done")
    assert.match((await (await fetch(`${base}/api/request/${b.id}`)).json()).result, /answered by another model[\s\S]*Second opinion, please[\s\S]*Codex new[\s\S]*new message:\nfix what it found/)

    // The usage limit: the reply is marked, and Codex takes the message over in the same conversation.
    const c = await (await post("/api/send", { text: "overlimit big job", model: "sonnet" })).json()
    assert.equal((await (await post("/api/overflow", { id: a.id })).json()).ok, false) // a normal reply is not offered
    s = await until((s) => s.requests.find((r) => r.id === c.id)?.status === "failed")
    assert.equal(s.requests.find((r) => r.id === c.id).limited, true)
    const o = await (await post("/api/overflow", { id: c.id })).json()
    assert.equal(o.ok, true)
    assert.equal(o.thread, c.thread)
    s = await until((s) => s.requests.find((r) => r.id === o.id)?.status === "done")
    const took = s.requests.find((r) => r.id === o.id)
    assert.equal(took.kind, "overflow")
    assert.match(took.text, /^Continue with Codex \(Claude hit its usage limit\):\noverlimit big job/)
    const said = (await (await fetch(`${base}/api/request/${o.id}`)).json()).result
    assert.match(said, /sandbox_mode='workspace-write'/) // the desk's own Codex mode, not read-only
    assert.match(said, /Claude stopped at its usage limit[\s\S]*The message:\noverlimit big job/)
  })

  it("switches to Codex by itself while Claude is at its usage limit (Auto Codex)", async () => {
    const find = (s, id) => s.requests.find((r) => r.id === id)
    // The limit from the test before (it reset "3pm") is known and still ahead: new Claude messages go to Codex.
    assert.equal((await (await post("/api/autocodex", { on: true })).json()).ok, true)
    let s = await state()
    assert.equal(s.autoCodex, true)
    assert.ok(s.claudeLimit && Date.parse(s.claudeLimit) > Date.now(), s.claudeLimit)
    const a = await (await post("/api/send", { text: "quick question", model: "sonnet" })).json()
    assert.match(a.message, /Claude is at its usage limit until .*Codex answers this one/)
    s = await until((s) => find(s, a.id)?.status === "done")
    assert.deepEqual([find(s, a.id).provider, find(s, a.id).model, find(s, a.id).switched.from], ["openai", "gpt-test", "sonnet"])

    // Switch off: Claude answers again, and a finished Claude reply clears the limit.
    await post("/api/autocodex", { on: false })
    const b = await (await post("/api/send", { text: "plain one", model: "sonnet" })).json()
    s = await until((s) => find(s, b.id)?.status === "done")
    assert.deepEqual([find(s, b.id).provider, find(s, b.id).switched, s.claudeLimit], ["claude", undefined, null])

    // Switch on, limit hit mid-message: Codex takes it over at once, before a message queued behind it, which also goes
    // to Codex now that the reset time is known. A click can't take it over a second time.
    await post("/api/autocodex", { on: true })
    const c = await (await post("/api/send", { text: "slowly overlimit", model: "sonnet" })).json()
    await until((s) => find(s, c.id)?.status === "running")
    const d = await (await post("/api/send", { text: "and then this", model: "opus", thread: c.thread })).json() // another model: queued
    assert.equal(d.steered, undefined)
    s = await until((s) => s.requests.filter((r) => r.thread === c.thread).every((r) => r.status === "done" || r.status === "failed") && s.requests.filter((r) => r.thread === c.thread).length === 3, 30000)
    const thread = s.requests.filter((r) => r.thread === c.thread).reverse() // oldest first
    assert.deepEqual(thread.map((r) => [r.kind || "", r.provider, r.status]), [["", "claude", "failed"], ["overflow", "openai", "done"], ["", "openai", "done"]])
    assert.equal(thread[0].limited, true)
    assert.equal(thread[0].overflowed, thread[1].id)
    assert.equal(thread[1].auto, true)
    assert.match(thread[1].text, /^Codex took over automatically \(Claude hit its usage limit\):\nslowly overlimit/)
    assert.ok(Date.parse(thread[1].startedAt) <= Date.parse(thread[2].startedAt)) // the takeover ran first
    assert.equal(thread[2].switched.from, "opus")
    assert.equal((await (await post("/api/overflow", { id: c.id })).json()).ok, false)

    // Leave Claude usable for the tests after this one.
    await post("/api/autocodex", { on: false })
    const e = await (await post("/api/send", { text: "clear it", model: "sonnet" })).json()
    s = await until((s) => find(s, e.id)?.status === "done")
    assert.equal(s.claudeLimit, null)
    await post("/api/autocodex", { on: true })
  })

  it("lets background jobs finish after a limit, then Codex takes over when the run ends at the limit", async () => {
    const find = (s, id) => s.requests.find((r) => r.id === id)
    await post("/api/autocodex", { on: true })
    const a = await (await post("/api/send", { text: "overlimit bgjob render", model: "sonnet", style: "handoff" })).json()
    // The first limit result arrives while the job still runs: nothing is stopped and nothing takes over yet.
    let s = await until((s) => !!find(s, a.id)?.background)
    assert.equal(find(s, a.id).status, "running")
    assert.equal(s.requests.filter((r) => r.thread === a.thread).length, 1)
    assert.deepEqual([find(s, a.id).background?.count, find(s, a.id).background?.jobs[0].what], [1, "npx serve dist -p 5173"])
    s = await until((s) => find(s, find(s, a.id)?.overflowed)?.status === "done", 30000)
    assert.deepEqual([find(s, a.id).status, find(s, a.id).limited], ["failed", true])
    assert.match(find(s, a.id).result || "", /limit[\s\S]*---[\s\S]*limit/) // both answers: before and after the job
    assert.equal(find(s, find(s, a.id).overflowed).provider, "openai")

    await post("/api/autocodex", { on: false })
    const e = await (await post("/api/send", { text: "clear it", model: "sonnet" })).json()
    s = await until((s) => find(s, e.id)?.status === "done")
    assert.equal(s.claudeLimit, null)
    await post("/api/autocodex", { on: true })
  })

  it("Stop and send now stops a reply that can't read messages and sends the new one next", async () => {
    const find = (s, id) => s.requests.find((r) => r.id === id)
    const a = await (await post("/api/send", { text: "sleep please", model: "sonnet" })).json()
    await until((s) => find(s, a.id)?.status === "running")
    // Another model can't take it mid-run: without interrupt it would queue; with it, the working reply is stopped.
    const b = await (await post("/api/send", { text: "change of plan", model: "opus", thread: a.thread, interrupt: true })).json()
    assert.equal(b.ok, true)
    assert.match(b.message, /Stopping the working reply/)
    const s = await until((s) => find(s, b.id)?.status === "done", 30000)
    assert.equal(find(s, a.id).status, "stopped")
    assert.equal(desk.store.find(b.id).afterStop, a.id)
    assert.match(desk.prompt(desk.store.find(b.id)), /stopped your previous reply partway[\s\S]*change of plan/)
    // Nothing working: interrupt is just a normal send.
    const c = await (await post("/api/send", { text: "plain", model: "sonnet", thread: a.thread, interrupt: true })).json()
    assert.equal(desk.store.find(c.id).afterStop, undefined)
    await until((s) => find(s, c.id)?.status === "done")
  })

  it("stops background jobs after the reply is written and keeps the reply as done", async () => {
    const find = (s, id) => s.requests.find((r) => r.id === id)
    const a = await (await post("/api/send", { text: "bgjob longjob preview server", model: "sonnet" })).json()
    let s = await until((s) => !!find(s, a.id)?.background)
    assert.ok(find(s, a.id).background.since)
    assert.match(desk.systemPrompt(desk.store.find(a.id)), /must get a time limit[\s\S]*unless the user explicitly asked/)
    const early = await (await post("/api/send", { text: "slowly working", model: "sonnet" })).json()
    await until((s) => find(s, early.id)?.status === "running")
    assert.equal((await (await post("/api/stop-background", { id: early.id })).json()).ok, false) // still writing
    assert.equal((await (await post("/api/stop-background", { id: a.id })).json()).ok, true)
    s = await until((s) => find(s, a.id)?.status !== "running")
    assert.deepEqual([find(s, a.id).status, find(s, a.id).stopRequested], ["done", undefined])
    assert.match(find(s, a.id).result, /bgjob longjob preview server/)
    await until((s) => find(s, early.id)?.status === "done")
  })

  it("keeps Claude's suggested follow-up on its reply (the terminal's Tab suggestion)", async () => {
    const find = (s, id) => s.requests.find((r) => r.id === id)
    const a = await (await post("/api/send", { text: "suggestme a next step", model: "sonnet" })).json()
    let s = await until((s) => find(s, a.id)?.status === "done")
    assert.equal(find(s, a.id).suggestion, "run the tests")
    const b = await (await post("/api/send", { text: "something else", model: "sonnet", thread: a.thread })).json()
    s = await until((s) => find(s, b.id)?.status === "done")
    assert.equal(find(s, b.id).suggestion, undefined) // a newer reply without one shows none
  })

  it("starts a fresh conversation from a handover", async () => {
    const find = (s, id) => s.requests.find((r) => r.id === id)
    const a = await (await post("/api/send", { text: "plan the big feature", model: "sonnet", project: "alpha" })).json()
    assert.equal((await (await post("/api/handover", { thread: a.thread })).json()).ok, false) // nothing finished yet
    await until((s) => find(s, a.id)?.status === "done")
    const h = await (await post("/api/handover", { thread: a.thread })).json()
    assert.equal(h.ok, true)
    let s = await until((s) => find(s, h.id)?.status === "done" && s.meta[a.thread]?.handoverTo)
    const asked = find(s, h.id)
    assert.deepEqual([asked.kind, asked.readOnly, asked.text], ["handover", true, "Write a handover for a fresh conversation (nothing is changed)."])
    const wrote = (await (await fetch(`${base}/api/request/${h.id}`)).json()).result
    assert.match(wrote, /^Done \(resumed\): Write a handover so a fresh conversation/)
    assert.match(wrote, /no desk tools; writing tools denied/)
    const fresh = s.meta[a.thread].handoverTo
    assert.equal(s.meta[fresh].handoverFrom, a.thread)
    assert.ok(s.archived[a.thread])
    const first = s.requests.find((r) => r.thread === fresh)
    assert.deepEqual([first.kind, first.from, first.status, first.project, first.text], ["handover", a.thread, "done", "alpha", `Handover from “${s.titles[a.thread]}”`])
    assert.equal(s.titles[fresh], `${s.titles[a.thread]} (continued)`)
    assert.equal((await (await post("/api/handover", { thread: a.thread })).json()).ok, false) // only once

    // The first message there is sent with the handover, in a new session, in the same project.
    const b = await (await post("/api/send", { text: "carry on", model: "sonnet", thread: fresh })).json()
    s = await until((s) => find(s, b.id)?.status === "done")
    const said = (await (await fetch(`${base}/api/request/${b.id}`)).json()).result
    assert.match(said, /^Done \(new\): This conversation continues earlier work/)
    assert.match(said, /Handover written at the end of an earlier conversation[\s\S]*Write a handover so a fresh[\s\S]*The user's new message:\ncarry on/)
    assert.match(said, /ran in alpha; told about Alpha/)
  })

  it("asks the person questions and permission prompts mid-run through the desk's MCP server", async () => {
    const waitAsk = async (id) => (await until((s) => s.requests.find((r) => r.id === id)?.asking?.length)).requests.find((r) => r.id === id).asking[0]
    const a = await (await post("/api/send", { text: "askme now", model: "sonnet" })).json()
    const q = await waitAsk(a.id)
    assert.equal(q.kind, "question")
    assert.deepEqual(q.payload.questions[0], { question: "Red or blue?", header: "Color", multiSelect: false, options: [{ label: "Red" }, { label: "Blue", description: "The calm one" }] })
    assert.equal((await (await post("/api/answer", { id: q.id, answers: [{ picked: [], other: "" }] })).json()).ok, false) // nothing picked
    assert.equal((await (await post("/api/answer", { id: q.id, answers: [{ picked: ["Blue"], other: "" }] })).json()).ok, true)
    let s = await until((s) => s.requests.find((r) => r.id === a.id)?.status === "done")
    assert.equal(s.requests.find((r) => r.id === a.id).asking, undefined)
    const said = (await (await fetch(`${base}/api/request/${a.id}`)).json()).result
    assert.match(said, /ask_user said: The user answered in Agent Desk:\n\nQ: Red or blue\?\nA: Blue/)
    assert.equal((await (await post("/api/answer", { id: q.id, answers: [{ picked: ["Red"] }] })).json()).ok, false) // already answered

    const b = await (await post("/api/send", { text: "permitme please", model: "sonnet" })).json()
    const p = await waitAsk(b.id)
    assert.deepEqual([p.kind, p.payload.tool, p.payload.what, p.payload.rule], ["permission", "Bash", "rm -rf build", "Bash(rm -rf build)"])
    await post("/api/answer", { id: p.id, allow: false, reason: "keep the build" })
    await until((s) => s.requests.find((r) => r.id === b.id)?.status === "done")
    assert.match((await (await fetch(`${base}/api/request/${b.id}`)).json()).result, /approve said: \{"behavior":"deny","message":"The user denied this in Agent Desk: keep the build"\}/)

    // Codex (Careful mode): the same question card through the desk's MCP server (only its question tool, pre-approved),
    // and in auto mode its permission requests through the desk's hook, Allow once / Deny only (no Claude rule).
    const c = await (await post("/api/send", { text: "askme too", model: "gpt-test" })).json()
    const cq = await waitAsk(c.id)
    assert.deepEqual([cq.kind, cq.payload.questions[0].question], ["question", "Red or blue?"])
    await post("/api/answer", { id: cq.id, answers: [{ picked: ["Red"], other: "" }] })
    await until((s) => s.requests.find((r) => r.id === c.id)?.status === "done")
    assert.match((await (await fetch(`${base}/api/request/${c.id}`)).json()).result, /^ask_user said: The user answered in Agent Desk:\n\nQ: Red or blue\?\nA: Red \(tools: ask_user,send_to_project; approval "approve"\)/)

    const was = desk.config.permissionMode
    desk.config.permissionMode = "auto"
    try {
      const d = await (await post("/api/send", { text: "permitme too", model: "gpt-test" })).json()
      const dp = await waitAsk(d.id)
      assert.deepEqual([dp.kind, dp.payload.tool, dp.payload.what, dp.payload.description, dp.payload.rule], ["permission", "Bash", "curl -s https://example.com", "Fetch example.com outside the sandbox?", ""])
      await post("/api/answer", { id: dp.id, allow: true })
      await until((s) => s.requests.find((r) => r.id === d.id)?.status === "done")
      assert.equal((await (await fetch(`${base}/api/request/${d.id}`)).json()).result, 'hook said: {"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}} (trust skipped: true)')
      const e = await (await post("/api/send", { text: "permitme again", model: "gpt-test", thread: d.thread })).json()
      const ep = await waitAsk(e.id)
      await post("/api/answer", { id: ep.id, allow: false, reason: "no network" })
      await until((s) => s.requests.find((r) => r.id === e.id)?.status === "done")
      assert.match((await (await fetch(`${base}/api/request/${e.id}`)).json()).result, /"decision":\{"behavior":"deny","message":"The user denied this in Agent Desk: no network"\}/)

      // A plain push of one of the project's codexPush branches, naming the project folder, is allowed with no card; one
      // that does not name its folder still asks.
      assert.deepEqual(desk.config.projects.find((p) => p.id === "alpha").codexPush, ["dev"]) // a name with a space is dropped
      const g = await (await post("/api/send", { text: `permitme push: git -C ${join(dir, "alpha").replace(/\\/g, "/")} push -u origin dev`, model: "gpt-test", project: "alpha" })).json()
      const gs = await until((s) => s.requests.find((r) => r.id === g.id)?.status === "done")
      assert.equal(gs.requests.find((r) => r.id === g.id).asking, undefined)
      assert.match((await (await fetch(`${base}/api/request/${g.id}`)).json()).result, /"decision":\{"behavior":"allow"\}/)
      const h = await (await post("/api/send", { text: "permitme push: git push origin dev", model: "gpt-test", project: "alpha" })).json()
      const hp = await waitAsk(h.id)
      assert.equal(hp.payload.what, "git push origin dev") // no folder named: a card
      await post("/api/answer", { id: hp.id, allow: false, reason: "name the folder" })
      await until((s) => s.requests.find((r) => r.id === h.id)?.status === "done")

      // Hand off mode: no question tool, no hook (Codex's own review decides).
      const f = await (await post("/api/send", { text: "permitme while away", model: "gpt-test", style: "handoff" })).json()
      await until((s) => s.requests.find((r) => r.id === f.id)?.status === "done")
      assert.equal((await (await fetch(`${base}/api/request/${f.id}`)).json()).result, "hook said: no permission hook".replace("hook said: ", ""))
    } finally {
      desk.config.permissionMode = was
    }

    // Only a running run's own token reaches /api/ask.
    assert.equal((await post("/api/ask", { kind: "question", payload: {} }, { "X-Desk-Ask": "not-a-token" })).status, 403)
    assert.equal((await post("/api/ask", { kind: "question", payload: {} })).status, 404)
  })

  it("gives a workbench turn uploaded pictures and, when its profile asks, the question tool", async () => {
    const run = async (body) => (await fetch(`${base}/api/run`, { method: "POST", headers: { "Content-Type": "application/json", "X-Desk-Runner": runner }, body: JSON.stringify(body) })).json()
    const info = async (id) => (await fetch(`${base}/api/run/${id}`, { headers: { "X-Desk-Runner": runner } })).json()
    const png = Buffer.from("89504e470d0a1a0a0000", "hex").toString("base64")
    const up = await (await post("/api/upload", { images: [{ name: "shot.png", type: "image/png", data: png }] })).json()
    assert.equal(up.ok, true)
    assert.match(up.images[0].file, /^u[0-9a-f]{12}-0\.png$/)
    const discuss = { kind: "discuss", permissionMode: "dontAsk", cwd: join(dir, "alpha"), readOnly: true, ask: true, allowedTools: ["Read", "mcp__desk__ask_user"], jsonSchema: { type: "object" } }
    const a = await run({ text: "look at this", model: "opus", project: "alpha", profile: discuss, images: up.images })
    assert.equal(a.ok, true)
    await until((s) => s.requests.find((r) => r.id === a.id)?.status === "done")
    const got = (await info(a.id)).raw.structured_output
    assert.equal(got.prompt, "look at this [image image/png 10 bytes]")
    assert.deepEqual([got.mcp, got.promptTool, got.allowed], [true, null, ["Read", "mcp__desk__ask_user"]]) // questions, never permission prompts
    assert.match(got.system, /mcp__desk__ask_user/)
    assert.deepEqual((await state()).requests.find((r) => r.id === a.id).images, up.images) // shown on the page
    assert.match((await run({ text: "x", model: "opus", project: "alpha", profile: discuss, images: [{ file: "../state.json" }] })).message, /Unknown uploaded image/)

    // The question itself, answered from the page while the workbench's turn waits.
    const b = await run({ text: "askme", model: "opus", project: "alpha", profile: { ...discuss, jsonSchema: undefined } })
    const s = await until((s) => s.requests.find((r) => r.id === b.id)?.asking?.length)
    const q = s.requests.find((r) => r.id === b.id).asking[0]
    await post("/api/answer", { id: q.id, answers: [{ picked: ["Red"], other: "" }] })
    await until((s) => s.requests.find((r) => r.id === b.id)?.status === "done")
    assert.match((await info(b.id)).raw.result, /ask_user said: The user answered in Agent Desk:\n\nQ: Red or blue\?\nA: Red/)

    // A workbench item's own mode and model, set on the page (the user, 2026-12-17), cover its steps' turns: Hand off
    // takes the question tool away, says so, and drops the time limit; the model wins over the workbench's default.
    assert.equal((await (await post("/api/wb-item", { month: "2026-10", item: "P9", style: "handoff", model: "sonnet" })).json()).ok, true)
    assert.equal((await (await post("/api/wb-item", { month: "2026-10", item: "P9", model: "nope" })).json()).ok, false)
    const c = await run({ text: "plan step b", model: "opus", project: "alpha", profile: { ...discuss, timeoutMinutes: 30 }, workbench: { month: "2026-10", item: "P9b", shown: "Discuss P9b" } })
    await until((s) => s.requests.find((r) => r.id === c.id)?.status === "done")
    const cs = await state()
    const crow = cs.requests.find((r) => r.id === c.id)
    assert.deepEqual([crow.model, crow.style, cs.styles[c.thread], cs.wbItems["2026-10:P9"]], ["sonnet", "handoff", "handoff", { style: "handoff", model: "sonnet" }])
    const cgot = (await info(c.id)).raw.structured_output
    assert.equal(cgot.mcp, false)
    assert.match(cgot.system, /Hand off mode/)
    assert.equal(desk.limitSeconds(desk.store.find(c.id)), 0)
    // The page's mode switch on the item's conversation changes the item; "" goes back to the workbench's model.
    assert.equal((await (await post("/api/style", { style: "careful", thread: c.thread })).json()).ok, true)
    await post("/api/wb-item", { month: "2026-10", item: "P9", model: "" })
    assert.deepEqual((await state()).wbItems["2026-10:P9"], { style: "careful" })

    // A "chat" turn is a normal desk message in the item's conversation (the user, 2026-12-17): no profile, the desk's
    // own rules and tools, the item's mode and model; the runner follows it like any run.
    assert.match((await run({ text: "x", model: "opus", project: "alpha", profile: { kind: "chat" } })).message, /belongs to a workbench item/)
    await post("/api/wb-item", { month: "2026-10", item: "P9", model: "haiku" })
    const d = await run({ text: "item context\n\nmake the button blue", model: "opus", project: "alpha", thread: c.thread, profile: { kind: "chat" }, workbench: { month: "2026-10", item: "P9b", shown: "make the button blue" } })
    assert.equal(d.thread, c.thread)
    await until((s) => s.requests.find((r) => r.id === d.id)?.status === "done")
    const drow = (await state()).requests.find((r) => r.id === d.id)
    assert.deepEqual([drow.text, drow.model, drow.run, drow.style], ["make the button blue", "haiku", { kind: "chat", readOnly: false }, undefined])
    const dr = desk.store.find(d.id)
    assert.deepEqual([!!dr.profile, dr.chat, dr.project], [false, true, "alpha"])
    const dargs = desk.args(dr)
    assert.ok(dargs.includes("--append-system-prompt") && dargs.includes(desk.config.permissionMode))
    assert.equal((await info(d.id)).status, "done")
  })

  it("keeps a Hand off run untimed after switching back to Careful", async () => {
    const a = await (await post("/api/send", { text: "sleep please", model: "sonnet", style: "handoff" })).json()
    await post("/api/style", { style: "careful", thread: a.thread })
    const s = await until((s) => s.requests.find((r) => r.id === a.id)?.status === "running")
    assert.equal(s.requests.find((r) => r.id === a.id).timeoutSeconds, 0)
    assert.equal(desk.jobs.get(a.id).timer, undefined)
    assert.ok(desk.toolSeconds({ style: "handoff" }) > 3600)
    await post("/api/stop", { id: a.id })
    await until((s) => s.requests.find((r) => r.id === a.id)?.status === "stopped")
  })

  it("switches from Codex to Claude once and preserves the conversation pick", async () => {
    const send = async (text, thread) => (await post("/api/send", { text, thread, model: "gpt-test", style: "handoff" })).json()
    const find = (s, id) => s.requests.find((r) => r.id === id)
    await post("/api/autocodex", { on: true })
    const refused = await send("codexfail")
    const before = await until((s) => find(s, refused.id)?.status === "failed")
    assert.equal(find(before, refused.id).overflowed, undefined)
    assert.equal(before.codexLimit, null)
    const a = await send("codexquota")
    let s = await until((s) => find(s, find(s, a.id)?.overflowed)?.status === "done")
    const next = find(s, find(s, a.id).overflowed)
    assert.deepEqual([next.provider, next.style, next.auto], ["claude", "handoff", true])
    assert.match(next.text, /^Claude took over automatically/)
    assert.ok(Date.parse(s.codexLimit) > Date.now())
    const b = await send("another question", a.thread)
    s = await until((s) => find(s, b.id)?.status === "done")
    assert.equal(find(s, b.id).switched.from, "gpt-test")
    assert.equal(s.threadModels[a.thread], "gpt-test")
    const c = await send("overlimit")
    s = await until((s) => find(s, c.id)?.status === "failed")
    assert.ok(s.claudeLimit && s.codexLimit)
    assert.equal(find(s, c.id).overflowed, undefined)
    const d = await send("codexquota")
    s = await until((s) => find(s, d.id)?.status === "failed")
    assert.equal(find(s, d.id).overflowed, undefined)
    await post("/api/autocodex", { on: false })
    const clear = await (await post("/api/send", { text: "clear", model: "sonnet" })).json()
    await until((s) => find(s, clear.id)?.status === "done")
    const e = await send("codexquota")
    s = await until((s) => find(s, e.id)?.status === "failed")
    assert.equal(find(s, e.id).overflowed, undefined)
    const manual = await (await post("/api/overflow", { id: e.id })).json()
    assert.equal(manual.ok, true)
    await until((s) => find(s, manual.id)?.status === "done")
    const f = await send("normal")
    s = await until((s) => find(s, f.id)?.status === "done")
    assert.equal(s.codexLimit, null)
    await post("/api/autocodex", { on: true })

    // A usage reset the desk can't see: "Try again now" clears the saved limit and the next message goes to Codex again.
    const g = await send("codexquota")
    s = await until((s) => find(s, find(s, g.id)?.overflowed)?.status === "done")
    assert.ok(Date.parse(s.codexLimit) > Date.now())
    assert.equal((await (await post("/api/clear-limit", { provider: "nope" })).json()).ok, false)
    assert.equal((await (await post("/api/clear-limit", { provider: "openai" })).json()).ok, true)
    assert.equal((await state()).codexLimit, null)
    const h = await send("after the reset")
    s = await until((s) => find(s, h.id)?.status === "done")
    assert.deepEqual([find(s, h.id).provider, find(s, h.id).switched], ["openai", undefined])
  })

  it("saves the next model only for the selected conversation", async () => {
    const original = (await state()).chosenModel
    const send = async (data) => (await post("/api/send", { text: "model test", ...data })).json()
    const a = await send({ model: "sonnet" })
    const b = await send({ model: "haiku" })
    const pick = async (data) => (await post("/api/model", data)).json()
    assert.equal((await pick({ model: "opus" })).ok, false)
    assert.equal((await pick({ thread: a.thread, model: "unknown" })).ok, false)
    assert.equal((await pick({ thread: a.thread, model: "opus" })).ok, true)
    const next = await send({ thread: a.thread })
    const s = await until((s) => s.requests.find((r) => r.id === next.id)?.status === "done")
    assert.equal(s.chosenModel, original)
    assert.equal(s.threadModels[a.thread], "opus")
    assert.equal(s.threadModels[b.thread], "haiku")
    assert.equal(s.requests.find((r) => r.id === a.id).model, "sonnet")
    assert.equal(s.requests.find((r) => r.id === next.id).model, "opus")
  })

  it("keeps Careful / Hand off per conversation: new ones start Careful, the mode is kept per message, hand-off runs never wait", async () => {
    // A new conversation is Careful unless Hand off is picked for it; another conversation stays as it was.
    const plain = await (await post("/api/send", { text: "plain task", model: "sonnet" })).json()
    assert.equal((await state()).styles[plain.thread], "careful")
    const a = await (await post("/api/send", { text: "away task", model: "sonnet", project: "alpha", style: "handoff" })).json()
    let s = await until((s) => s.requests.find((r) => r.id === a.id)?.status === "done")
    assert.equal(s.requests.find((r) => r.id === a.id).style, "handoff")
    assert.deepEqual([s.styles[a.thread], s.styles[plain.thread]], ["handoff", "careful"])
    assert.equal((await (await post("/api/style", { style: "sideways", thread: a.thread })).json()).ok, false)
    assert.equal((await (await post("/api/style", { style: "handoff" })).json()).ok, false) // a conversation must be named
    const full = (await (await fetch(`${base}/api/request/${a.id}`)).json()).result
    assert.match(full, /ran in alpha; told about Alpha; hand-off; desk tools \(send\) without prompts/) // only send_to_project (sent at once): no question tool, no permission prompts
    // This conversation back to Careful: its next message checks in again; the earlier one keeps its mode.
    assert.equal((await (await post("/api/style", { style: "careful", thread: a.thread })).json()).ok, true)
    assert.equal((await state()).styles[a.thread], "careful")
    const b = await (await post("/api/send", { text: "here task", model: "sonnet", thread: a.thread })).json()
    s = await until((s) => s.requests.find((r) => r.id === b.id)?.status === "done")
    assert.equal(s.requests.find((r) => r.id === b.id).style, undefined)
    assert.equal(s.requests.find((r) => r.id === a.id).style, "handoff")
    assert.match((await (await fetch(`${base}/api/request/${b.id}`)).json()).result, /with me; desk tools/)
  })

  it("sends pictures with a message, and serves them back to the page", async () => {
    const png = Buffer.from("89504e470d0a1a0a0000", "hex")
    const a = await (await post("/api/send", { text: "what is this", model: "sonnet", images: [{ name: "shot.png", type: "image/png", data: png.toString("base64") }] })).json()
    assert.equal(a.ok, true)
    const s = await until((s) => s.requests.find((r) => r.id === a.id)?.status === "done")
    assert.deepEqual(s.requests.find((r) => r.id === a.id).images, [{ name: "shot.png", type: "image/png", file: `${a.id}-0.png` }])
    assert.match((await (await fetch(`${base}/api/request/${a.id}`)).json()).result, /what is this \[image image\/png 10 bytes\]/)
    const got = await fetch(`${base}/api/upload/${a.id}/0`)
    assert.equal(got.headers.get("content-type"), "image/png")
    assert.deepEqual(Buffer.from(await got.arrayBuffer()), png)
    assert.equal((await fetch(`${base}/api/upload/${a.id}/1`)).status, 404)
    const bad = await (await post("/api/send", { text: "x", model: "sonnet", images: [{ name: "a.svg", type: "image/svg+xml", data: "PHN2Zy8+" }] })).json()
    assert.deepEqual([bad.ok, bad.message], [false, "Only PNG, JPEG, GIF and WebP images can be attached."])
    // A picture alone is a message too.
    const c = await (await post("/api/send", { model: "sonnet", images: [{ name: "a.png", type: "image/png", data: png.toString("base64") }] })).json()
    await until((s) => s.requests.find((r) => r.id === c.id)?.status === "done")
    assert.match((await (await fetch(`${base}/api/request/${c.id}`)).json()).result, /Look at the attached image\. \[image/)
  })

  it("maps image mentions by attachment order, including duplicate names and a takeover", async () => {
    const images = [1, 2, 3].map(n => ({ name: "same.png", type: "image/png", data: Buffer.from([n]).toString("base64") }))
    const text = "Make @img3 yellow, @img1 blue and @img2 green"
    const a = await (await post("/api/send", { text, images, model: "sonnet" })).json()
    await until(s => s.requests.find(r => r.id === a.id)?.status === "done")
    const saved = desk.store.find(a.id).images
    const blocks = desk.content(text, saved)
    assert.equal(blocks[0].text, text)
    for (const [i, img] of images.entries()) {
      assert.equal(blocks[i * 2 + 1].text, `@img${i + 1} is the following image:`)
      assert.equal(blocks[i * 2 + 2].source.data, img.data)
    }
    const b = await (await post("/api/send", { text, images, model: "gpt-test" })).json()
    await until(s => s.requests.find(r => r.id === b.id)?.status === "done")
    const reply = desk.store.find(b.id).result
    for (const i of images.keys()) {
      assert.ok(reply.includes(`@img${i + 1} = attachment ${i + 1} (${b.id}-${i}.png)`))
    }
    desk.store.update(a.id, { status: "failed", limited: true, steers: [{ text: "Crop @img1", images: saved.slice(0, 1) }] })
    const takeover = desk.overflow({ id: a.id })
    assert.ok(takeover.ok)
    await until(s => s.requests.find(r => r.id === takeover.id)?.status === "done")
    assert.match(desk.store.find(takeover.id).result, /Crop @img4[\s\S]*@img4 = attachment 4/)
  })

  it("passes slash commands to Claude: /compact shows its own output, and the command list is kept", async () => {
    const a = await (await post("/api/send", { text: "/compact", model: "sonnet" })).json()
    const s = await until((s) => s.requests.find((r) => r.id === a.id)?.status === "done")
    assert.equal(s.requests.find((r) => r.id === a.id).result, "Compacted")
    assert.deepEqual(s.commands[""], ["compact", "context", "dataviz"])
    const d = await (await fetch(`${base}/api/request/${a.id}`)).json()
    assert.deepEqual(d.steps, [{ say: "(The conversation was compacted: earlier turns are now a summary.)" }]) // the summary itself is not shown as a message
  })

  it("adds permission rules only after the on-screen confirmation, with a backup", async () => {
    const file = join(dir, ".claude", "settings.json")
    const userFile = join(dir, "claude-home", "settings.json")
    mkdirSync(join(dir, ".claude"), { recursive: true })
    writeFileSync(file, JSON.stringify({ env: { KEEP: "1" }, permissions: { allow: ["Bash(ls *)"] } }))
    const add = async (body) => (await post("/api/permissions", body)).json()

    assert.match((await add({ rules: ["not a rule!"], scope: "project" })).message, /does not look like a rule/)
    assert.match((await add({ rules: ["Bash(*)"], scope: "project" })).message, /switch the safety check off/)
    assert.equal(asked.length, 0) // nothing invalid reaches the dialog

    answer = false
    let res = await add({ rules: ["Bash(npm test *)"], scope: "project" })
    assert.equal(res.ok, false)
    assert.match(res.message, /not confirmed/)
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).permissions.allow, ["Bash(ls *)"])

    answer = true
    res = await add({ rules: ["Bash(npm test *)", "Bash(ls *)"], autoMode: ["Pushing to my own feature branches is approved."], scope: "project" })
    assert.equal(res.ok, true)
    assert.match(asked.at(-1), /Bash\(npm test \*\)/)
    assert.doesNotMatch(asked.at(-1), /Bash\(ls \*\)/) // already there, so not asked about again
    const saved = JSON.parse(readFileSync(file, "utf8"))
    assert.deepEqual(saved.permissions.allow, ["Bash(ls *)", "Bash(npm test *)"])
    assert.equal(saved.env.KEEP, "1")
    assert.deepEqual(JSON.parse(readFileSync(userFile, "utf8")).autoMode.allow, ["Pushing to my own feature branches is approved."])
    assert.equal(readdirSync(join(dir, ".claude")).filter((n) => n.startsWith("settings.json.bak-desk-")).length, 1)

    const before = asked.length
    assert.match((await add({ rules: ["Bash(npm test *)"], scope: "project" })).message, /already there/)
    assert.equal(asked.length, before)
    // "This desk's runs only" is the default: kept in the desk's data folder and passed to every Claude run.
    const first = desk.store.requests[0]
    assert.equal(desk.args(first).includes("--settings"), false)
    assert.equal((await add({ rules: ["Bash(./scripts/check.sh)"] })).ok, true)
    const args = desk.args(first)
    assert.deepEqual(JSON.parse(readFileSync(args[args.indexOf("--settings") + 1], "utf8")).permissions.allow, ["Bash(./scripts/check.sh)"])
    assert.match((await add({ rules: ["Read"], scope: "local" })).message, /trusted/)
    assert.equal((await post("/api/permissions", { rules: ["Edit"], scope: "local" }, {})).status, 403)
    assert.deepEqual(JSON.parse(readFileSync(join(dir, ".claude", "settings.local.json"), "utf8")).permissions.allow, ["Read"])
  })

  it("delivers large prompts intact to both model runners and workbench chat", async () => {
    const text = "large prompt ".repeat(32000) + "final line \u{1F331}"
    for (const model of ["opus", "gpt-test"]) {
      const sent = await (await post("/api/send", { model, text })).json()
      assert.equal(sent.ok, true)
      await until(s => s.requests.find(r => r.id === sent.id)?.status === "done", 20000)
      const detail = await (await fetch(`${base}/api/request/${sent.id}`)).json()
      assert.ok(detail.result.includes(text), model)
    }
    const sent = await (await post("/api/run", { text, model: "opus", project: "alpha",
      profile: { kind: "chat" }, workbench: { month: "2026-10", item: "P7", shown: text } },
      { "X-Desk-Runner": runner })).json()
    assert.equal(sent.ok, true)
    const s = await until(s => s.requests.find(r => r.id === sent.id)?.status === "done", 20000)
    assert.ok(s.requests.find(r => r.id === sent.id).text === text)
    assert.ok((await (await fetch(`${base}/api/request/${sent.id}`)).json()).result.includes(text))
  })

  it("renames and archives conversations", async () => {
    const s = await state()
    const thread = s.requests[0].thread
    assert.equal((await (await post("/api/title", { thread, title: "  My   title " })).json()).ok, true)
    assert.equal((await post("/api/archive", { thread })).status, 200)
    const after = await state()
    assert.equal(after.titles[thread], "My title")
    assert.ok(after.archived[thread])
  })
})

describe("permission confirmation", () => {
  it("is a dialog on macOS, needs zenity on Linux, and never writes when it cannot ask", async () => {
    const dir = mkdtempSync(join(tmpdir(), "desk-perm-"))
    const config = { permissionConfirm: "dialog", claudeHome: join(dir, "home"), workdir: dir, data: join(dir, "data") }
    assert.equal(confirmKind(config, "darwin"), "dialog")
    assert.equal(confirmKind(config, "win32"), "dialog")
    assert.equal(confirmKind(config, "linux", () => false), "unavailable")
    assert.equal(confirmKind(config, "linux", () => true), "dialog")
    assert.equal(confirmKind({ ...config, permissionConfirm: "none" }, "linux", () => false), "none")
    const res = await addPermissions(config, { rules: ["Read"], scope: "user" }, { kindOfConfirm: "unavailable" })
    assert.equal(res.ok, false)
    assert.equal(existsSync(join(dir, "home", "settings.json")), false)
    const none = await addPermissions(config, { rules: ["Read"], kind: "deny", scope: "user" }, { kindOfConfirm: "none" })
    assert.equal(none.ok, true)
    assert.deepEqual(JSON.parse(readFileSync(join(dir, "home", "settings.json"), "utf8")).permissions.deny, ["Read"])
    rmSync(dir, { recursive: true, force: true })
  })
})

describe("config", () => {
  it("gives each project a starter: its own start text, or the standard one", () => {
    const dir = mkdtempSync(join(tmpdir(), "desk-start-"))
    writeFileSync(join(dir, "p.json"), JSON.stringify([{ id: "a", name: "Alpha", path: dir }, { id: "b", name: "Beta", path: dir, start: "Connect to Beta, check out dev and pull." }]))
    const [a, b] = loadProjects(join(dir, "p.json"))
    assert.equal(startText(a), "Connect to the Alpha project and read the memory files. Pull from origin so local is up to date.")
    assert.equal(startText(b), "Connect to Beta, check out dev and pull.")
    assert.equal(endText(a), "Update any memory files that need updating and prepare to close session, we will end here")
    assert.equal(endText(undefined), END_TEXT) // a conversation without a project
    const [, c] = loadProjects((writeFileSync(join(dir, "q.json"), JSON.stringify([{ id: "a", path: dir }, { id: "c", path: dir, end: " Log the editor saves, then close. " }])), join(dir, "q.json")))
    assert.equal(endText(c), "Log the editor saves, then close.")
    rmSync(dir, { recursive: true, force: true })
  })

  it("hides OpenAI models when the Codex CLI is missing or switched off", () => {
    for (const env of [{ DESK_CODEX: "/nonexistent/codex", DESK_OPENAI_MODELS: "gpt-x" }, { DESK_CODEX: FAKE_CODEX, DESK_OPENAI_MODELS: "off" }]) {
      const { models } = loadConfig(env)
      for (const alias of ["opus", "sonnet", "haiku"]) assert.ok(models[alias])
      assert.ok(Object.values(models).every(m => m.provider === "claude"))
    }
    assert.equal(loadConfig({ DESK_CODEX: FAKE_CODEX, DESK_OPENAI_MODELS: "gpt-x=GPT X" }).models["gpt-x"].label, "GPT X")
  })
  it("refuses a reachable host without a token", () => {
    assert.throws(() => loadConfig({ DESK_HOST: "0.0.0.0" }), /DESK_TOKEN/)
  })
})

describe("file links", () => {
  it("opens HTML pages with the registered app even when VS Code is installed", () => {
    for (const name of ["My preview.html", "index.HTM", "Page.HTML"]) {
      const file = join(tmpdir(), name)
      const [program, args, how] = plan(file, 12, { editorPath: "Code.exe" })
      assert.equal(how, "opened")
      if (process.platform === "win32") {
        assert.match(program, /explorer\.exe$/i)
        assert.deepEqual(args, [`"${file}"`])
      } else assert.deepEqual(args, [file])
    }
  })

  it("finds the file, reads a line off the end, and never runs anything", () => {
    const dir = mkdtempSync(join(tmpdir(), "desk-open-"))
    mkdirSync(join(dir, "src"))
    writeFileSync(join(dir, "src", "app.ts"), "x")
    writeFileSync(join(dir, "Roster Data.xlsx"), "x")
    writeFileSync(join(dir, "setup.exe"), "x")
    assert.deepEqual(resolveLink("src/app.ts:12", dir), { file: join(dir, "src", "app.ts"), line: 12 })
    assert.deepEqual(resolveLink("src/app.ts#L7", dir), { file: join(dir, "src", "app.ts"), line: 7 })
    assert.equal(resolveLink(join(dir, "Roster%20Data.xlsx").replaceAll("\\", "/"), "").file, join(dir, "Roster Data.xlsx"))
    assert.equal(resolveLink("missing.txt", dir), null)
    const calls = []
    const run = (program, args) => calls.push([program, args])
    assert.equal(openLink({ path: "Roster%20Data.xlsx", base: dir }, run).ok, true)
    assert.equal(openLink({ path: "setup.exe", base: dir }, run).message, "setup.exe: " + (process.platform === "win32" ? "shown in File Explorer, not opened." : process.platform === "darwin" ? "shown in Finder." : "its folder opened."))
    assert.equal(openLink({ path: "nope.xlsx", base: dir }, run).ok, false)
    assert.equal(calls.length, 2)
    if (process.platform === "win32") {
      assert.match(calls[0][0], /explorer\.exe$/i); assert.deepEqual(calls[0][1], [`"${join(dir, "Roster Data.xlsx")}"`])
      assert.deepEqual(calls[1][1], [`/select,"${join(dir, "setup.exe")}"`])
      assert.deepEqual(plan(join(dir, "src", "app.ts"), 12, { editorPath: "C:\Code.exe" }), ["C:\Code.exe", ["-g", `${join(dir, "src", "app.ts")}:12`], "opened in VS Code"])
      assert.equal(plan(join(dir, "src", "app.ts"), 0, { editorPath: "" })[2], "shown in File Explorer (no VS Code found)")
    }
    rmSync(dir, { recursive: true, force: true })
  })
})
