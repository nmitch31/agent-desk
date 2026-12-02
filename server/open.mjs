// File links in replies ("[sheet.xlsx](C:/.../sheet.xlsx)", "[Message.tsx](web/src/app/Message.tsx:204)"): a browser
// page cannot open files on this computer, so a click asks the desk to. Nothing is ever run: documents, sheets and
// pictures open in their usual app, code and text files in VS Code, and anything else (programs, scripts with no
// editor found, unknown types) is only shown, selected, in File Explorer.
import { spawn } from "node:child_process"
import { existsSync, statSync } from "node:fs"
import { dirname, extname, isAbsolute, join, normalize, basename } from "node:path"
import { fileURLToPath } from "node:url"

import { onPath, WINDOWS } from "./platform.mjs"

// Opened in the app Windows has for them. None of these types run code when opened.
const DOCUMENT = new Set([
  ".xlsx", ".xlsm", ".xls", ".csv", ".ods", ".docx", ".doc", ".odt", ".rtf", ".pdf", ".pptx", ".ppt",
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".avif", ".heic", ".mp4", ".mov", ".webm", ".mp3", ".wav", ".m4a",
])
// Opened in the editor (where an editor is found), never run.
const TEXT = new Set([
  ".md", ".markdown", ".txt", ".log", ".json", ".jsonl", ".yml", ".yaml", ".toml", ".ini", ".env", ".xml", ".svg",
  ".html", ".htm", ".css", ".scss", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".vue", ".php", ".liquid", ".py",
  ".rb", ".go", ".rs", ".java", ".cs", ".c", ".h", ".cpp", ".sh", ".ps1", ".cmd", ".bat", ".sql", ".gitignore",
])

// The link's file and optional line: decodes %20, drops file://, and reads ":12", ":12:3" or "#L12" off the end
// unless the file's own name ends that way.
export function resolveLink(link, base) {
  let raw = String(link || "").trim()
  if (!raw) return null
  try { raw = raw.startsWith("file:") ? fileURLToPath(raw) : decodeURI(raw) } catch { /* keep as written */ }
  if (WINDOWS) raw = raw.replace(/^\/([a-z])\//i, "$1:/") // Git Bash style /c/Users/...
  const full = (p) => normalize(isAbsolute(p) || /^[a-z]:[\\/]/i.test(p) ? p : join(base || ".", p))
  const tries = [[raw, 0]]
  const m = /^(.*?)(?::(\d+)(?::\d+)?|#L(\d+)(?:-L?\d+)?)$/.exec(raw)
  if (m) tries.push([m[1], Number(m[2] || m[3])])
  for (const [p, line] of tries) {
    const file = full(p)
    if (existsSync(file)) return { file, line }
  }
  return null
}

let editor // VS Code's own program, found once: the GUI exe beside its "code" command, so no shell is needed
function findEditor() {
  if (editor !== undefined) return editor
  editor = ""
  const cli = onPath("code")
  if (cli) {
    for (const exe of [join(dirname(cli), "..", "Code.exe"), join(dirname(cli), "..", "Code - Insiders.exe")]) {
      if (existsSync(exe)) { editor = normalize(exe); break }
    }
  }
  return editor
}

function launch(program, args) {
  const child = spawn(program, args, { detached: true, stdio: "ignore", windowsHide: false, windowsVerbatimArguments: program.endsWith("explorer.exe") })
  child.on("error", () => {})
  child.unref()
}

const explorer = () => join(process.env.SystemRoot || "C:\\Windows", "explorer.exe")

// What a click does with the file, as [program, args, how] ("how" ends the message the page shows).
export function plan(file, line, { isDir = false, editorPath = findEditor() } = {}) {
  const ext = extname(file).toLowerCase() || (basename(file).startsWith(".") ? basename(file).toLowerCase() : "")
  if (!WINDOWS) {
    const opener = process.platform === "darwin" ? "open" : "xdg-open"
    if (isDir || DOCUMENT.has(ext) || TEXT.has(ext)) return [opener, [file], "opened"]
    return process.platform === "darwin" ? ["open", ["-R", file], "shown in Finder"] : [opener, [dirname(file)], "its folder opened"]
  }
  if (isDir) return [explorer(), [`"${file}"`], "opened in File Explorer"]
  if (DOCUMENT.has(ext)) return [explorer(), [`"${file}"`], "opened"]
  if (TEXT.has(ext) && editorPath) return [editorPath, ["-g", line ? `${file}:${line}` : file], "opened in VS Code"]
  return [explorer(), [`/select,"${file}"`], TEXT.has(ext) ? "shown in File Explorer (no VS Code found)" : "shown in File Explorer, not opened"]
}

export function openLink({ path, base } = {}, run = launch) {
  const found = resolveLink(path, base)
  if (!found) return { ok: false, message: `Could not find ${String(path || "that file")} on this computer.` }
  const [program, args, how] = plan(found.file, found.line, { isDir: statSync(found.file).isDirectory() })
  run(program, args)
  return { ok: true, message: `${basename(found.file)}: ${how}.` }
}
