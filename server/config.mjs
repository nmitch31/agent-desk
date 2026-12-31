// Settings come from environment variables (or a .env-style `desk.env` next to package.json), with safe defaults.
import { spawnSync } from "node:child_process"
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import { modelLabel } from "./progress.mjs"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { resolveCommand } from "./platform.mjs"

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")

function loadEnvFile(path) {
  if (!existsSync(path)) return
  for (const raw of readFileSync(path, "utf8").split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(raw)
    if (!m || raw.trim().startsWith("#")) continue
    const value = m[2].replace(/^(['"])(.*)\1$/, "$2")
    if (process.env[m[1]] === undefined) process.env[m[1]] = value
  }
}

const tilde = (p) => (p.startsWith("~/") ? join(homedir(), p.slice(2)) : p)

export const DEFAULT_PROMPT = `You are running inside Agent Desk, a web page where the user hands you tasks, can watch your steps live, and reads your replies.
Work as carefully as you would in a terminal session with the user: before changing anything, read the rules and memory that apply (CLAUDE.md, MEMORY.md and the project's memory files) and check what was already done, then plan.
When a decision is genuinely the user's (an unclear request, a trade-off they should choose, or anything their rules say to confirm first, such as a permission change or an exception to one of their rules), ask and wait instead of guessing: use your question tool when you have one, otherwise end your reply with the question and stop. Otherwise carry the task through to the end.
The user's message is their approval for the actions it names, nothing beyond them.
Ask before anything destructive, irreversible, or that publishes or sends something on the user's behalf.
Keep the reply short and lead with the outcome. Link to what you created or changed.
If something only the user can do remains (a sign-in, a decision, an approval), end with a section headed "## What you need to do" that lists those concrete steps, one per bullet. Leave the section out when there is nothing.`

// Hand off mode (the page's switch): the user is away, often on a phone, and may not answer for hours. Same care and
// the same safety rules, but nothing waits for an answer: open decisions get the most cautious reasonable choice and are
// listed, and anything that needs the user's yes is skipped and listed.
export const HANDOFF_PROMPT = `You are running inside Agent Desk in hand-off mode: the user has handed this task off and is away, often reading on their phone, and may not answer for hours.
Still work as carefully as in a terminal session: before changing anything, read the rules and memory that apply (CLAUDE.md, MEMORY.md and the project's memory files) and check what was already done, then plan.
Do not stop to wait for answers. Where a decision would normally be the user's, take the most cautious reasonable choice that keeps the work easy to change or undo, and carry on.
Never do, without the user's yes: anything destructive or irreversible, anything that publishes, deploys, pushes or sends something on their behalf (unless their rules for this project already allow it), a permission change, or an exception to one of their rules. Skip that part, finish everything else you can, and list it.
The user's message is their approval for the actions it names, nothing beyond them.
Keep the reply short and lead with the outcome, readable on a phone. Link to what you created or changed.
End with a section headed "## What you need to do": each decision you made for them (what you chose and the alternative), each question still open, and each step you skipped because it needs their yes, one per bullet. Leave the section out when there is nothing.`

export function loadConfig(env = process.env) {
  loadEnvFile(join(ROOT, "desk.env"))
  const int = (key, fallback) => {
    const n = Number.parseInt(env[key] ?? "", 10)
    return Number.isFinite(n) && n > 0 ? n : fallback
  }
  const promptFile = env.DESK_SYSTEM_PROMPT_FILE ? tilde(env.DESK_SYSTEM_PROMPT_FILE) : ""
  const config = {
    host: env.DESK_HOST || "127.0.0.1",
    port: int("DESK_PORT", 4280),
    token: env.DESK_TOKEN || "",
    workdir: tilde(env.DESK_WORKDIR || homedir()),
    data: tilde(env.DESK_DATA || join(ROOT, "data")),
    claude: tilde(env.DESK_CLAUDE || "claude"),
    codex: tilde(env.DESK_CODEX || "codex"),
    workbenchReadUrls: (env.DESK_WORKBENCH_READ_URLS || "").split(/\s+/).filter(Boolean).map((value) => {
      const url = new URL(value)
      if (url.protocol !== "https:" || url.username || url.password || url.hash) throw new Error("DESK_WORKBENCH_READ_URLS must contain HTTPS URLs without credentials or fragments.")
      return url.href
    }),
    codexHome: tilde(env.CODEX_HOME || join(homedir(), ".codex")),
    claudeHome: tilde(env.DESK_CLAUDE_HOME || join(homedir(), ".claude")),
    permissionConfirm: env.DESK_PERMISSION_CONFIRM === "none" ? "none" : "dialog",
    maxParallel: int("DESK_MAX_PARALLEL", 3),
    timeoutSeconds: int("DESK_TIMEOUT_MIN", 60) * 60,
    permissionMode: env.DESK_PERMISSION_MODE || "acceptEdits",
    defaultModel: env.DESK_MODEL || "sonnet",
    effort: env.DESK_EFFORT || "",
    extraArgs: (env.DESK_EXTRA_ARGS || "").split(/\s+/).filter(Boolean),
    autoTitle: env.DESK_AUTO_TITLE !== "0",
    systemPrompt: promptFile ? readFileSync(promptFile, "utf8") : DEFAULT_PROMPT,
    handoffPrompt: env.DESK_HANDOFF_PROMPT_FILE ? readFileSync(tilde(env.DESK_HANDOFF_PROMPT_FILE), "utf8") : HANDOFF_PROMPT,
    dist: join(ROOT, "web", "dist"),
  }
  const loopback = ["127.0.0.1", "localhost", "::1"].includes(config.host)
  if (!loopback && !config.token) {
    throw new Error(`DESK_HOST is ${config.host}, which other machines can reach, but DESK_TOKEN is empty. Set DESK_TOKEN to a long random string first.`)
  }
  config.models = { ...CLAUDE_MODELS, ...claudeVersions(config), ...openaiModels(env, config) }
  config.codexModel = codexModel(env, config)
  // Keep existing selections through partial cache writes. Never launch a CLI on a page poll.
  let nextCheck = Date.now() + 60000
  config.refreshModels = (now = Date.now()) => {
    if (now < nextCheck) return false
    nextCheck = now + 60000
    const candidates = { ...claudeVersions(config), ...(config.codexModel ? openaiModels(env, config, false) : {}) }
    let changed = false
    for (const [id, model] of Object.entries(candidates)) {
      if (Object.hasOwn(config.models, id)) continue
      config.models[id] = model
      changed = true
    }
    return changed
  }
  config.projectsFile = resolve(tilde(env.DESK_PROJECTS || join(ROOT, "projects.json")))
  config.projects = loadProjects(config.projectsFile)
  // A project added to (or changed in) projects.json shows up without a restart (2026-12-31: every new project needed
  // one). Checked at most every 5 s from the page's poll; a file that doesn't parse keeps the current list.
  const stamp = () => { try { const s = statSync(config.projectsFile); return `${s.mtimeMs}:${s.size}` } catch { return "" } }
  let seen = stamp(), nextProjects = Date.now() + 5000
  config.refreshProjects = (now = Date.now()) => {
    if (now < nextProjects) return false
    nextProjects = now + 5000
    const current = stamp()
    if (current === seen) return false
    seen = current
    try { config.projects = loadProjects(config.projectsFile); return true }
    catch (e) { console.error(`projects.json not reloaded: ${e.message}`); return false }
  }
  return config
}

// Projects: the folders conversations can belong to (projects.json, or DESK_PROJECTS; see projects.example.json).
// Each one's runs start in its own folder, so its CLAUDE.md and .claude/settings.json apply; `read` names files the
// agent reads before it changes anything; `maxRunning` (default 1) is how many of its conversations may run at once,
// so two runs never edit the same repo together; `addDirs` are extra folders its Claude runs may use; `codexPush` lists
// the branches a Careful-mode Codex run may push to without an Allow card.
// The standard starter for a project: connect, read its memory, and bring the local copy up to date.
export const startText = (p) => p.start || `Connect to the ${p.name} project and read the memory files. Pull from origin so local is up to date.`

// The standard closer (End session, /end): the user's own end-of-session message in the terminal.
export const END_TEXT = "Update any memory files that need updating and prepare to close session, we will end here"
export const endText = (p) => p?.end || END_TEXT

export function loadProjects(file) {
  if (!existsSync(file)) return []
  let list
  try { list = JSON.parse(readFileSync(file, "utf8")) } catch (e) { throw new Error(`${file} is not valid JSON: ${e.message}`) }
  list = Array.isArray(list) ? list : list?.projects
  if (!Array.isArray(list)) throw new Error(`${file} must hold a list of projects (or { "projects": [...] }).`)
  const seen = new Set()
  return list.map((p, i) => {
    const id = String(p?.id || "")
    if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(id) || seen.has(id)) throw new Error(`${file}: project ${i + 1} needs a unique id of lowercase letters, digits and dashes.`)
    if (!p.path) throw new Error(`${file}: project "${id}" needs a path.`)
    seen.add(id)
    const path = tilde(String(p.path))
    return {
      id, path, name: String(p.name || id), missing: !existsSync(path),
      read: (Array.isArray(p.read) ? p.read : []).map((x) => tilde(String(x))),
      addDirs: (Array.isArray(p.addDirs) ? p.addDirs : []).map((x) => tilde(String(x))),
      maxRunning: Number.isInteger(p.maxRunning) && p.maxRunning > 0 ? p.maxRunning : 1,
      notes: p.notes ? String(p.notes) : "",
      // What the page's Start project button (and /start) sends; empty = the standard starter (startText).
      start: p.start ? String(p.start).trim().slice(0, 4000) : "",
      // What End session (and /end) sends in this project's conversations; empty = the standard closer (endText).
      end: p.end ? String(p.end).trim().slice(0, 4000) : "",
      // Branches Codex may push to without a card, for repos whose own rules say "push without asking" (codexPushAllowed).
      codexPush: (Array.isArray(p.codexPush) ? p.codexPush : []).map(String).filter((b) => /^[\w][\w./-]{0,100}$/.test(b)),
    }
  })
}

// Every model the page offers: alias -> { label, provider, window? }. Claude models run through `claude -p`, OpenAI
// models through `codex exec`, each on that CLI's own sign-in.
export const CLAUDE_MODELS = {
  opus: { label: "Opus (auto)", provider: "claude" },
  sonnet: { label: "Sonnet (auto)", provider: "claude" },
  haiku: { label: "Haiku (auto)", provider: "claude" },
}

function claudeVersions(config) {
  const dir = join(config.claudeHome, "cache", "model-catalog")
  let latest
  try {
    for (const file of readdirSync(dir)) {
      if (!file.endsWith("-cc.json")) continue
      try {
        const entry = JSON.parse(readFileSync(join(dir, file), "utf8"))
        if (entry?.catalog?.surface === "cc" && Array.isArray(entry.catalog.config?.models)
          && (!latest || entry.fetchedAt > latest.fetchedAt)) latest = entry
      } catch { /* cache being rewritten */ }
    }
  } catch { /* no local catalog yet */ }
  const found = {}
  for (const m of latest?.catalog.config.models || []) {
    if (!m || m.disabled || !["main", "overflow"].includes(m.section) ||
        typeof m.id !== "string" || !/^claude-[a-z][a-z0-9-]*-\d+$/.test(m.id)) continue
    found[m.id] = { label: modelLabel(m.id), provider: "claude" }
  }
  if (!latest) found["claude-opus-5-6"] = { label: "Opus 5.6", provider: "claude" }
  return found
}

// The Codex model that gives second opinions and takes over when Claude hits its usage limit: DESK_CODEX_MODEL, else the
// model the Codex CLI itself defaults to (`model = "..."` in its config.toml), else the first OpenAI model. "" = none.
function codexModel(env, config) {
  const openai = Object.keys(config.models).filter((id) => config.models[id].provider === "openai")
  if (!openai.length) return ""
  const wanted = (env.DESK_CODEX_MODEL || "").trim()
  if (openai.includes(wanted)) return wanted
  let own = ""
  try { own = (readFileSync(join(config.codexHome, "config.toml"), "utf8").match(/^model\s*=\s*"([^"]+)"/m) || [])[1] || "" } catch { /* no config */ }
  return openai.includes(own) ? own : openai[0]
}

// OpenAI models appear only when the Codex CLI is installed. DESK_OPENAI_MODELS names them ("gpt-x=GPT X, gpt-y");
// otherwise the list is the one the Codex CLI itself shows, read from its models cache. DESK_OPENAI_MODELS=off hides them.
function openaiModels(env, config, probeCli = true) {
  const setting = (env.DESK_OPENAI_MODELS || "").trim()
  if (setting.toLowerCase() === "off") return {}
  const found = {}
  if (setting) {
    for (const part of setting.split(",")) {
      const [id, label] = part.split("=").map((x) => x.trim())
      if (/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id || "")) found[id] = { label: label || id, provider: "openai" }
    }
  }
  let cache = []
  try { cache = JSON.parse(readFileSync(join(config.codexHome, "models_cache.json"), "utf8")).models || [] } catch { /* no cache */ }
  for (const m of Array.isArray(cache) ? cache : []) {
    if (!m || typeof m.slug !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(m.slug)) continue
    if (found[m.slug]) found[m.slug].window = Number(m.context_window) || undefined
    else if (!setting && m.visibility === "list") found[m.slug] = { label: m.display_name || m.slug, provider: "openai", window: Number(m.context_window) || undefined }
  }
  if (!probeCli || !Object.keys(found).length) return found
  try {
    const [program, ...lead] = resolveCommand(config.codex)
    const probe = spawnSync(program, [...lead, "--version"], { timeout: 10000, stdio: "ignore", windowsHide: true })
    if (probe.error || probe.status !== 0) return {}
  } catch { return {} }
  return found
}
