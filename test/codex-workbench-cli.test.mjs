// Exercise the installed CLI with synthetic model responses. No account usage or live desk state.
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { runWorkbenchTool } from "../server/workbench-tools.mjs"
import { killTree } from "../server/platform.mjs"

const codex = process.platform === "win32" ? "codex.exe" : "codex"

test("installed Codex can suppress the shell, return structured output, and stop at a rollout budget", { timeout: 150_000 }, async (t) => {
  const version = spawnSync(codex, ["--version"], { encoding: "utf8", timeout: 5000, windowsHide: true })
  if (version.status !== 0) return t.skip("Codex CLI is unavailable")

  const folder = mkdtempSync(join(tmpdir(), "desk-workbench-cli-"))
  const schema = join(folder, "result.json")
  writeFileSync(schema, JSON.stringify({
    type: "object", properties: { summary: { type: "string" } }, required: ["summary"], additionalProperties: false,
  }))
  let outputTokens = 25
  const requests = []
  const summary = { summary: "Fixture completed." }
  const server = createServer(async (req, res) => {
    if (req.url !== "/v1/responses") { res.writeHead(404).end(); return }
    let body = ""
    for await (const chunk of req) body += chunk
    requests.push(JSON.parse(body))
    const message = {
      id: "msg_fixture", type: "message", role: "assistant", status: "completed",
      content: [{ type: "output_text", text: JSON.stringify(summary), annotations: [] }],
    }
    const response = {
      id: "resp_fixture", object: "response", created_at: 1, status: "completed", output: [message],
      usage: {
        input_tokens: 2000, output_tokens: outputTokens, total_tokens: 2000 + outputTokens,
        input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 },
      },
    }
    const events = [
      { type: "response.created", response: { ...response, status: "in_progress", output: [], usage: null } },
      { type: "response.output_item.added", output_index: 0, item: { ...message, status: "in_progress", content: [] } },
      { type: "response.output_item.done", output_index: 0, item: message },
      { type: "response.completed", response },
    ]
    res.writeHead(200, { "Content-Type": "text/event-stream" })
    res.end(events.map((event, sequence_number) => `data: ${JSON.stringify({ ...event, sequence_number })}\n\n`).join(""))
  })
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject)
      server.listen(0, "127.0.0.1", resolve)
    })
    const overrides = [
      "approval_policy=never", 'model_provider="fixture"', 'model_providers.fixture.name="Fixture"',
      `model_providers.fixture.base_url="http://127.0.0.1:${server.address().port}/v1"`,
      "model_providers.fixture.request_max_retries=0", "model_providers.fixture.stream_max_retries=0",
      "features.shell_tool=false", "features.hooks=false", "features.plugins=false", "features.multi_agent=false",
      "features.skill_mcp_dependency_install=false", 'web_search="disabled"', "mcp_servers={}",
      `mcp_servers.desk.command=${JSON.stringify(process.execPath)}`,
      `mcp_servers.desk.args=[${JSON.stringify(join(import.meta.dirname, "..", "server", "desk-mcp.mjs"))}]`,
      'mcp_servers.desk.env={DESK_TOOLS="workbench"}', 'mcp_servers.desk.default_tools_approval_mode="approve"',
      "mcp_servers.desk.required=true",
      "features.rollout_budget.enabled=true", "features.rollout_budget.limit_tokens=50",
      "features.rollout_budget.prefill_token_weight=0.0", "features.rollout_budget.sampling_token_weight=1.0",
      "features.rollout_budget.reminder_at_remaining_tokens=[20]",
    ]
    const args = [
      "exec", "--strict-config", "--ignore-user-config", "--ignore-rules", "--ephemeral", "--json",
      "--sandbox", "read-only", "--skip-git-repo-check", "--model", "gpt-5.4", "--output-schema", schema,
      ...overrides.flatMap((value) => ["-c", value]), "Return the fixture result. Do not use tools.",
    ]
    const run = () => new Promise((resolve, reject) => {
      const child = spawn(codex, args, {
        cwd: folder, env: { ...process.env, CODEX_HOME: mkdtempSync(join(folder, "home-")) }, stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true, detached: true,
      })
      let stdout = "", stderr = ""
      child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk })
      child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk })
      const timeout = setTimeout(() => {
        if (child.pid) killTree(child.pid, "SIGKILL")
        reject(new Error(`Codex fixture timed out after ${requests.length} model requests.\n${stdout}\n${stderr}`))
      }, 60_000) // a real Codex start; slow when the test files run side by side
      child.once("error", (error) => { clearTimeout(timeout); reject(error) })
      child.once("close", (code) => {
        clearTimeout(timeout)
        try { resolve({ code, stderr, events: stdout.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) }) }
        catch (error) { reject(error) }
      })
    })
    const completed = await run()
    assert.equal(completed.code, 0, completed.stderr)
    assert.ok(completed.events.some((event) => event.type === "turn.completed"))
    assert.deepEqual(JSON.parse(completed.events.find((event) => event.item?.type === "agent_message").item.text), summary)

    outputTokens = 1000
    const stopped = await run()
    assert.equal(stopped.code, 1, stopped.stderr)
    assert.match(stopped.events.find((event) => event.type === "turn.failed")?.error?.message || "", /rollout token budget (?:exhausted|reached)|budget reached/)
    assert.equal(requests.length, 2)
    for (const request of requests) {
      assert.ok(!(request.tools || []).some((tool) => /shell|exec|stdin/i.test(tool.name || tool.type)))
      const tools = request.tools || []
      assert.ok(/desk.*command/i.test(JSON.stringify(tools)), `Workbench command tool was not advertised: ${tools.map((tool) => tool.name || tool.type).join(", ")}`)
      assert.equal(request.text.format.type, "json_schema")
    }
  } finally {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
    rmSync(folder, { recursive: true, force: true, maxRetries: 3 })
  }
})

test("Windows Workbench Git staging runs through the installed Codex sandbox", { timeout: 90_000 }, async (t) => {
  if (process.platform !== "win32") return t.skip("Windows sandbox test")
  const probe = spawnSync(codex, ["sandbox", "--", "cmd.exe", "/d", "/c", "echo", "sandbox-ok"], { encoding: "utf8", timeout: 5000, windowsHide: true })
  if (probe.status !== 0) return t.skip("Normal Windows sandbox context is required")
  const cwd = mkdtempSync(join(tmpdir(), "desk-workbench-git-"))
  const key = "DESK_WORKBENCH_POLICY"
  const prior = process.env[key]
  try {
    const git = (args) => spawnSync("git", args, { cwd, encoding: "utf8", timeout: 5000, windowsHide: true })
    const initialized = git(["init", "-q", "-b", "desk-fixture"])
    assert.equal(initialized.status, 0, initialized.stderr)
    writeFileSync(join(cwd, "fixture.txt"), "fixture")
    process.env[key] = JSON.stringify({ cwd, codexBinary: codex, allowedTools: ["Bash(git status:*)", "Bash(git add:*)"], disallowedTools: [] })
    assert.match(await runWorkbenchTool("command", { program: "git", args: ["status", "--short"] }), /\?\? fixture\.txt/)
    await runWorkbenchTool("command", { program: "git", args: ["add", "--", "fixture.txt"] })
    assert.match(git(["status", "--short"]).stdout, /^A  fixture\.txt/m)
  } finally {
    if (prior === undefined) delete process.env[key]
    else process.env[key] = prior
    rmSync(cwd, { recursive: true, force: true, maxRetries: 3 })
  }
})
