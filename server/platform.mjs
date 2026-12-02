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
  if (!pid) return
  if (WINDOWS) {
    spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true })
    return
  }
  try { process.kill(-pid, signal) } catch { try { process.kill(pid, signal) } catch { /* already gone */ } }
}
