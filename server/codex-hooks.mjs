// The safety check before a desk Codex run gets the desk's permission hook. Codex runs only hooks the user marked as
// trusted unless the run passes --dangerously-bypass-hook-trust, and that flag skips the review for EVERY hook the run
// loads. So the desk passes it only when the only hook in play would be its own: none in Codex's config.toml or
// hooks.json, none in a .codex folder from the run's folder up, and none shipped by an enabled plugin. Anything else
// found: that run gets no permission cards (Codex's own automatic review decides, as before), and the reason is logged.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"

const HOOKS_IN_TOML = /^\s*\[\s*\[?\s*hooks\b|^\s*hooks\s*[.=]/m

function hooksInToml(file) {
  try { return HOOKS_IN_TOML.test(readFileSync(file, "utf8")) } catch { return false }
}

// Enabled plugins named in config.toml: [plugins."name@marketplace"] followed by enabled = true.
function enabledPlugins(toml) {
  const names = []
  const re = /^\s*\[plugins\."([^"@]+)@[^"]*"\]\s*$([\s\S]*?)(?=^\s*\[|(?![\s\S]))/gm
  for (const m of toml.matchAll(re)) if (/^\s*enabled\s*=\s*true\b/m.test(m[2])) names.push(m[1])
  return names
}

// Folders named like an enabled plugin, a few levels under the places Codex keeps plugins, that ship a hooks file.
function pluginHooks(roots, names, depth = 5) {
  const want = new Set(names)
  const found = []
  const walk = (dir, left) => {
    let entries = []
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      if (!e.isDirectory() || e.name === "node_modules" || e.name === ".git") continue
      const p = join(dir, e.name)
      if (want.has(e.name) && (existsSync(join(p, "hooks.json")) || existsSync(join(p, "hooks", "hooks.json")))) found.push(p)
      if (left > 0) walk(p, left - 1)
    }
  }
  for (const r of roots) walk(r, depth)
  return found
}

export function otherCodexHooks({ codexHome, cwd, home = homedir() }) {
  const found = []
  const configFile = join(codexHome, "config.toml")
  if (hooksInToml(configFile)) found.push(`${configFile} defines hooks`)
  if (existsSync(join(codexHome, "hooks.json"))) found.push(join(codexHome, "hooks.json"))
  for (let dir = cwd; dir; ) {
    const dot = join(dir, ".codex")
    if (existsSync(join(dot, "hooks.json"))) found.push(join(dot, "hooks.json"))
    if (hooksInToml(join(dot, "config.toml"))) found.push(`${join(dot, "config.toml")} defines hooks`)
    const up = dirname(dir)
    dir = up === dir ? "" : up
  }
  let toml = ""
  try { toml = readFileSync(configFile, "utf8") } catch { /* no config */ }
  const names = enabledPlugins(toml)
  if (names.length) {
    const roots = [join(codexHome, "plugins"), join(codexHome, ".tmp"), join(home, ".cache", "codex-runtimes")].filter((r) => {
      try { return statSync(r).isDirectory() } catch { return false }
    })
    for (const p of pluginHooks(roots, names)) found.push(`enabled plugin hooks in ${p}`)
  }
  return found
}
