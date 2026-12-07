import { execFile } from "node:child_process"
import { readdir, readFile, realpath, stat, writeFile } from "node:fs/promises"
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { promisify } from "node:util"
import { askDesk } from "./ask-client.mjs"

const exec = promisify(execFile)
const GIT_READ = new Set(["status", "diff", "log", "show", "grep", "blame"])
const GIT_EDIT = new Set(["add", "commit"])
const SCRIPT = new Set(["python", "node"])
const FILE_COMMANDS = new Set(["ls", "grep", "head", "wc"])
const LISTING = {
  name: "command",
  description: "Run a Workbench command using separate arguments. Git, named checks, and read-only HTTPS are supported. Requests outside the allowlist wait for the user's decision. Never use this tool to publish.",
  inputSchema: {
    type: "object", properties: {
      program: { type: "string", enum: ["git", "python", "node", "curl", ...FILE_COMMANDS] },
      args: { type: "array", items: { type: "string" }, maxItems: 48 },
    }, required: ["program", "args"], additionalProperties: false,
  },
}
const LIMIT = 256_000 // bytes of text one call reads or writes
const fileTool = (name, description, fields = {}, required = []) => ({
  name, description, inputSchema: {
    type: "object", properties: { path: { type: "string" }, ...fields },
    required: ["path", ...required], additionalProperties: false,
  },
})
export const workbenchTools = [
  LISTING,
  fileTool("read_file", "Read a UTF-8 file in the current project or an approved read folder. A long file comes in parts: the reply says which lines it holds and the offset to read the next part from.",
    { offset: { type: "integer", minimum: 1, description: "First line to read (1 = the start)." } }),
  fileTool("list_files", "List a directory in the current project or an approved read folder."),
  fileTool("edit_file", "Change part of a project file: replace old_text, which must appear exactly once (or every time, with replace_all), with new_text. Use this for existing files, above all large ones.",
    { old_text: { type: "string" }, new_text: { type: "string" }, replace_all: { type: "boolean" } }, ["old_text", "new_text"]),
  fileTool("write_file", "Create a UTF-8 file in the project, or replace a small one whole (read it first and keep unrelated content). Files over 256 KB can only be changed with edit_file.",
    { text: { type: "string" } }, ["text"]),
]

function inside(root, path) {
  const rel = relative(root, path)
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`)
}

export async function workbenchFile(name, input, policy) {
  if (typeof input?.path !== "string" || !input.path || /[\x00-\x1f]/.test(input.path)) throw new Error("A file path is required.")
  const target = resolve(policy.cwd, input.path)
  const editing = name === "edit_file"
  const writing = name === "write_file" || editing
  const permits = (tool) => policy.allowedTools.includes(tool) && !policy.disallowedTools.includes(tool)
  if (name === "write_file" && (!permits("Write") || typeof input.text !== "string" || Buffer.byteLength(input.text) > LIMIT)) {
    throw new Error("The Workbench profile did not allow this write.")
  }
  if (editing && (!permits("Edit") || typeof input.old_text !== "string" || !input.old_text || typeof input.new_text !== "string" ||
      Buffer.byteLength(input.old_text) > LIMIT || Buffer.byteLength(input.new_text) > LIMIT)) {
    throw new Error("The Workbench profile did not allow this edit.")
  }
  const roots = await Promise.all([policy.cwd, ...(writing ? [] : policy.addDirs)].map((path) => realpath(path).catch(() => null)))
  const actual = await realpath(target).catch(async (error) => {
    if (!writing || error.code !== "ENOENT") throw error
    return resolve(await realpath(dirname(target)), relative(dirname(target), target))
  })
  if (!roots.some((root) => root && inside(root, actual)) || [target, actual].some((path) =>
    path.slice(process.platform === "win32" ? 2 : 0).includes(":") || path.split(/[\\/]/).some((part) =>
      /^\.(?:git|codex|claude|agents|aws)(?:[ .]*$)/i.test(part) || /^\.?env(?:\.|$)/i.test(part)))) {
    throw new Error("That path is outside the Workbench file policy.")
  }
  if (writing) {
    const samePath = process.platform === "win32" ? actual.toLowerCase() === target.toLowerCase() : actual === target
    if (!roots[0] || !inside(roots[0], target) || !samePath || target.split(/[\\/]/).some((part) => /^(?:con|nul|aux|prn|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) {
      throw new Error("The Workbench cannot write through a link or to a device.")
    }
    const existing = await stat(actual).catch((error) => { if (error.code === "ENOENT") return null; throw error })
    if (existing && (!existing.isFile() || existing.nlink !== 1)) throw new Error("The target must be an ordinary file.")
    if (editing) {
      if (!existing) throw new Error("edit_file changes an existing file; use write_file to create one.")
      const before = await readFile(actual, "utf8")
      const count = before.split(input.old_text).length - 1
      if (!count) throw new Error("old_text was not found in the file (it must match exactly, including spaces and line endings).")
      if (count > 1 && !input.replace_all) throw new Error(`old_text appears ${count} times; add more surrounding text so it is unique, or set replace_all.`)
      await writeFile(actual, input.replace_all ? before.split(input.old_text).join(input.new_text) : before.replace(input.old_text, () => input.new_text))
      return `File edited (${input.replace_all ? count : 1} replacement${(input.replace_all ? count : 1) === 1 ? "" : "s"}).`
    }
    // A file too long to read in one part was never seen whole, so replacing it whole would cut off the rest.
    if (existing && existing.size > LIMIT) throw new Error("This file is over 256 KB: change it with edit_file instead of replacing it.")
    await writeFile(actual, input.text, { flag: existing ? "w" : "wx" })
    return "File written."
  }
  if (name === "list_files") {
    if (!permits("Glob")) throw new Error("Directory listing was denied.")
    return (await readdir(actual, { withFileTypes: true })).slice(0, 500).map((entry) => entry.name + (entry.isDirectory() ? "/" : "")).join("\n")
  }
  if (name !== "read_file" || !permits("Read") || !(await stat(actual)).isFile()) throw new Error("Read was denied.")
  return readPart(await readFile(actual, "utf8"), input.offset)
}

// Up to LIMIT bytes of whole lines from `offset` (1-based); a part that is not the whole file says so and where to go on.
export function readPart(text, offset = 1) {
  const lines = text.split("\n")
  const first = Math.max(1, Math.floor(Number(offset) || 1))
  if (first > 1 && first > lines.length) return `[The file has only ${lines.length} lines.]`
  let bytes = 0
  let last = first - 1
  while (last < lines.length && bytes + Buffer.byteLength(lines[last]) + 1 <= LIMIT) bytes += Buffer.byteLength(lines[last++]) + 1
  if (last === first - 1) return `[Line ${first} alone is over 256 KB and cannot be shown; use grep to find what you need in it.]`
  const part = lines.slice(first - 1, last).join("\n")
  if (first === 1 && last === lines.length) return part
  return `[Lines ${first}-${last} of ${lines.length}.${last < lines.length ? ` Read on with offset ${last + 1}.` : ""}]\n${part}`
}

// cls.mjs (the tracker's layout-shift check) runs on its own only for Bombshell's own public pages (approved by the
// user 2026-12-07): one page path or bombshellwax.com address, plus --preview, --desktop and --runs N. The address is
// worked out exactly as cls.mjs does it (first argument not starting with "--"; a path goes on bombshellwax.com).
// Anything else is refused (it would not work in the sandbox anyway: no network there).
const CLS_HOSTS = new Set(["bombshellwax.com", "www.bombshellwax.com"])
export function clsOnBombshell(rest) {
  if (rest.some((a) => a.startsWith("--") && !["--preview", "--desktop", "--runs"].includes(a))) return false
  const runs = rest.indexOf("--runs")
  if (runs >= 0 && !/^[1-5]$/.test(rest[runs + 1] || "")) return false
  const plain = rest.map((a, i) => (a.startsWith("--") ? -1 : i)).filter((i) => i >= 0)
  // exactly one page, and (with --runs) its number; the page must come first, as cls.mjs takes the first plain argument
  if (plain.length !== (runs >= 0 ? 2 : 1) || (runs >= 0 && plain[0] === runs + 1)) return false
  const target = rest[plain[0]].replace(/\\/g, "/").replace(/^[A-Za-z]:\/.*?\/Git(?=\/)/, "")
  try {
    const url = new URL(target.startsWith("http") ? target : "https://bombshellwax.com" + (target.startsWith("/") ? "" : "/") + target)
    return url.protocol === "https:" && CLS_HOSTS.has(url.hostname) && !url.username && !url.password && !url.port
  } catch { return false }
}

export function workbenchCommand(profile, { program, args } = {}) {
  if (!LISTING.inputSchema.properties.program.enum.includes(program) || !Array.isArray(args) ||
      !args.length || args.length > 48 || args.some((a) => typeof a !== "string" || a.length > 4000 || /[\x00\r\n]/.test(a))) {
    throw new Error("Use a supported program and separate, single-line arguments.")
  }
  // "Bash(<words>:*)"; the words may hold a colon (a Windows path such as C:/...), only the last ":*" ends them
  const prefixes = (rules) => rules.filter((rule) => /^Bash\([^()]+:\*\)$/.test(rule))
    .map((rule) => rule.slice(5, -3).split(/ +/))
  const matches = (words) => words.every((word, index) => [program, ...args][index]?.replaceAll("\\", "/") === word.replaceAll("\\", "/"))
  if (prefixes(profile.disallowedTools).some(matches)) throw new Error("The Workbench profile explicitly denies this command.")
  const allowed = prefixes(profile.allowedTools).some(matches)
  if (program === "git") {
    const [verb, ...flags] = args
    if ((!GIT_READ.has(verb) && !GIT_EDIT.has(verb) && verb !== "restore") ||
        flags.some((a) => /^--(?:exec|ext-diff|textconv|out|open-files|no-verify|upload-pack|receive-pack|config-env|pathspec-from-file)/.test(a) || a === "-O")) {
      throw new Error("This Git operation is outside the Workbench command runner.")
    }
    return { program, gitWrite: GIT_EDIT.has(verb) || verb === "restore",
      args: ["--no-pager", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=" + (process.platform === "win32" ? "NUL" : "/dev/null"), verb,
      ...(verb === "diff" || verb === "show" || verb === "log" ? ["--no-ext-diff", "--no-textconv"] : []), ...flags],
      approval: !allowed || verb === "restore" }
  }
  if (program === "curl") {
    if (args.length !== 1) throw new Error("HTTPS reads take one URL and no curl switches.")
    const url = new URL(args[0])
    if (url.protocol !== "https:" || url.username || url.password || url.hash) throw new Error("Use an HTTPS URL without embedded credentials or a fragment.")
    return { url: url.href, approval: !allowed || !profile.approvedUrls?.includes(url.href) }
  }
  if (SCRIPT.has(program)) {
    const invocation = args[0].replaceAll("\\", "/")
    const cls = program === "node" && /\/cls\.mjs$/i.test(invocation)
    if (cls && !clsOnBombshell(args.slice(1))) {
      throw new Error("The layout-shift check runs only on bombshellwax.com: one page path or address, with --preview, --desktop or --runs 1-5.")
    }
    const named = isAbsolute(args[0]) && allowed && (program === "python"
      ? /\/update_log\.py$/i.test(invocation) && args[1] === "check" : cls)
    // The layout-shift check loads the page in Chrome, so it runs outside the sandbox (network + browser).
    return { program, args, named, browser: named && cls, approval: !named }
  }
  if (FILE_COMMANDS.has(program)) return { program, args, approval: !allowed }
  throw new Error("Unsupported Workbench command.")
}

export async function runWorkbenchTool(name, input) {
  const policy = JSON.parse(process.env.DESK_WORKBENCH_POLICY || "null")
  if (!policy) throw new Error("Missing Workbench command policy.")
  if (name !== "command") return workbenchFile(name, input, policy)
  const command = workbenchCommand(policy, input)
  const cwd = await realpath(policy.cwd)
  if (command.named) {
    const script = await realpath(command.args[0])
    const roots = await Promise.all(policy.addDirs.map((path) => realpath(path).catch(() => null)))
    // A script the model can edit cannot serve as an unattended, named operation.
    if (inside(cwd, script) || !roots.some((root) => root && inside(root, script))) command.approval = true
  }
  if (command.approval) {
    const answer = await askDesk(process.env.DESK_ASK_URL, process.env.DESK_ASK_TOKEN, "permission", {
      tool: "Bash", input: { command: [input.program, ...input.args.map((arg) => JSON.stringify(arg))].join(" ") },
    })
    if (answer?.behavior !== "allow") throw new Error(answer?.message || "The command was denied.")
  }
  if (command.url) {
    const res = await fetch(command.url, { method: "GET", redirect: "error", signal: AbortSignal.timeout(15_000) })
    if (!res.ok) throw new Error(`HTTPS read returned ${res.status}.`)
    const parts = []
    let bytes = 0
    for await (const chunk of res.body || []) {
      bytes += chunk.byteLength
      if (bytes > 256_000) throw new Error("HTTPS response exceeded the Workbench output limit.")
      parts.push(Buffer.from(chunk))
    }
    return Buffer.concat(parts).toString("utf8")
  }
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(?:path|pathext|systemroot|windir|temp|tmp|home|userprofile|appdata|localappdata|programfiles(?:\(x86\))?)$/i.test(key)))
  if (command.browser && !command.approval) {
    // Chrome needs the network and its own processes, so this one fixed script (outside the folder Codex can write)
    // runs without the sandbox; clsOnBombshell already limited it to Bombshell's own pages.
    const script = await realpath(command.args[0])
    const { stdout, stderr } = await exec(process.execPath, [script, ...command.args.slice(1)],
      { cwd: dirname(script), env, timeout: 10 * 60_000, maxBuffer: 256_000, windowsHide: true })
    return [stdout, stderr].filter(Boolean).join("\n") || "Command completed."
  }
  const mode = command.named || FILE_COMMANDS.has(command.program) ? "read-only" : "workspace-write"
  const sandbox = ["sandbox", ...(process.platform === "win32" ? [] : [process.platform === "darwin" ? "macos" : "linux"]),
    "-c", `sandbox_mode="${mode}"`, "-c", "sandbox_workspace_write.network_access=false",
    "-c", "sandbox_workspace_write.writable_roots=[]"]
  const options = { cwd, env, timeout: 45_000, maxBuffer: 256_000, windowsHide: true }
  if (command.program === "git") {
    const metadata = join(cwd, ".git")
    if (await realpath(metadata) !== metadata || !(await stat(metadata)).isDirectory()) throw new Error("Workbench Git commands need this worktree's own .git directory.")
    // Keep the same metadata scope for every Git invocation. On Windows a read
    // with a different scope can leave a deny ACL that blocks the later index lock.
    sandbox[sandbox.length - 1] = `sandbox_workspace_write.writable_roots=[${JSON.stringify(metadata)}]`
    if (command.gitWrite) {
      const { stdout: branch } = await exec(policy.codexBinary, [...sandbox, "--", "git", "symbolic-ref", "--quiet", "--short", "HEAD"], options)
      if (!branch.trim() || /^(?:main|master)$/i.test(branch.trim())) throw new Error("Workbench Git writes require a non-main branch.")
    }
  }
  const { stdout, stderr } = await exec(policy.codexBinary, [...sandbox, "--", command.program, ...command.args], options)
  return [stdout, stderr].filter(Boolean).join("\n") || "Command completed."
}
