// What differs on Windows: finding a CLI on the PATH, and stopping a run with everything it started.
// macOS and Linux keep the original behaviour (spawn by name, signal the process group).
import { spawnSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { delimiter, dirname, extname, isAbsolute, join } from "node:path"

export const WINDOWS = process.platform === "win32"

const SCRIPT = new Set([".js", ".mjs", ".cjs"])

// The file a command name points to on the PATH, trying each PATHEXT extension the way cmd.exe does.
export function onPath(name, env = process.env) {
  const exts = (env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)
  const dirs = isAbsolute(name) || name.includes("/") || name.includes("\\") ? [""] : (env.PATH || env.Path || "").split(delimiter)
  for (const dir of dirs) {
    const base = dir ? join(dir, name) : name
    if (extname(base) && existsSync(base)) return base
    for (const ext of exts) if (existsSync(base + ext.toLowerCase())) return base + ext.toLowerCase()
  }
  return ""
}

// An npm .cmd shim names the real program as "%dp0%\...": an .exe (Claude Code) or a node script.
function shimTarget(file) {
  let text = ""
  try { text = readFileSync(file, "utf8") } catch { return "" }
  for (const m of text.matchAll(/"%~?dp0%?\\([^"]+\.(?:exe|js|mjs|cjs))"/gi)) {
    const target = join(dirname(file), m[1])
    if (existsSync(target)) return target
  }
  return ""
}

// [program, ...leading args] to pass to spawn(). Node's spawn cannot start a .cmd file or a script without a shell,
// and a shell would mangle the long system prompt, so on Windows the real .exe (or node + script) is found instead.
export function resolveCommand(name) {
  if (SCRIPT.has(extname(name).toLowerCase())) return [process.execPath, name]
  if (!WINDOWS) return [name]
  const file = onPath(name)
  if (!file) return [name] // spawn reports "not found", which the run shows
  const ext = extname(file).toLowerCase()
  if (ext === ".exe" || ext === ".com") return [file]
  if (SCRIPT.has(ext)) return [process.execPath, file]
  const target = (ext === ".cmd" || ext === ".bat") ? shimTarget(file) : ""
  if (target) return SCRIPT.has(extname(target).toLowerCase()) ? [process.execPath, target] : [target]
  return [file]
}

// Stop a run and every process it started. Windows has no process groups to signal, and a run has no window to
// ask politely, so taskkill /T /F ends the whole tree at once.
export function killTree(pid, signal) {
  if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid) return
  if (WINDOWS) {
    spawnSync(join(process.env.SystemRoot, "System32", "taskkill.exe"), ["/pid", String(pid), "/T", "/F"],
      { stdio: "ignore", windowsHide: true, timeout: 5000 })
    return
  }
  try { process.kill(-pid, signal) } catch { try { process.kill(pid, signal) } catch { /* already gone */ } }
}

// A saved PID may have been reused. Check live process metadata only during
// recovery and never log command lines (they can contain MCP credentials).
export function matchesRun(r, started, command, expectedExe = "") {
  // startedAt is recorded immediately after spawn. Allow for clock resolution,
  // but reject a newer process even if its executable is the same.
  const elapsed = Date.parse(r.startedAt) - started
  if (!(elapsed >= -20 && elapsed < 5000)) return false
  if (expectedExe) return isAbsolute(expectedExe) && command.trim().toLowerCase() === expectedExe.toLowerCase()
  return r.provider === "openai"
    ? /\bexec\b/.test(command) && command.includes("--json") && command.includes("--skip-git-repo-check")
    : command.includes("--input-format") && command.includes("stream-json") && command.includes(r.thread)
}

export function isRunProcess(r, binary) {
  const { pid } = r
  if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid || !r.id) return false
  try {
    process.kill(pid, 0)
    if (process.platform === "linux") {
      return readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").includes(`DESK_REQUEST_ID=${r.id}`)
    }
    const options = { encoding: "utf8", timeout: 5000, windowsHide: true }
    if (WINDOWS) {
      const ps = join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
      const query = `[Console]::OutputEncoding = [Text.Encoding]::UTF8; $p = Get-Process -Id ${pid}; if ($p) { [DateTimeOffset]::new($p.StartTime).ToUnixTimeMilliseconds(); $p.Path }`
      const { stdout } = spawnSync(ps, ["-NoProfile", "-NonInteractive", "-Command", query], options)
      const [time, exe] = stdout.trim().split(/\r?\n/)
      return matchesRun(r, Number(time), exe, resolveCommand(binary)[0])
    }
    const { stdout } = spawnSync("/bin/ps", ["-ww", "-p", String(pid), "-o", "lstart=", "-o", "command="],
      { ...options, env: { ...process.env, LC_ALL: "C" } })
    return matchesRun(r, Date.parse(stdout.slice(0, 24)), stdout.slice(24))
  } catch { return false }
}
