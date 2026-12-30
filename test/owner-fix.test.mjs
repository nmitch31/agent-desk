import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { codexOwnerFixAllowed } from "../server/desk.mjs"

// The user's standing yes (2026-12-30): Codex may make the user the owner of a project folder it created, without a
// card. Only that exact command, one existing folder directly inside Projects.
test("only the exact ownership fix for one folder inside Projects passes without a card", (t) => {
  const root = mkdtempSync(join(tmpdir(), "desk-projects-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, "Snow-Compare"))
  const ok = (cmd) => codexOwnerFixAllowed(cmd, root, "thenm")
  const dir = join(root, "Snow-Compare")
  assert.equal(ok(`icacls "${dir}" /setowner thenm /T /C /Q`), true)
  assert.equal(ok(`icacls ${dir} /setowner thenm /T /C /Q`), true)
  assert.equal(ok(`icacls "${dir}" /setowner Everyone /T /C /Q`), false) // another owner
  assert.equal(ok(`icacls "${dir}" /grant Everyone:F /T /C /Q`), false) // a permission grant
  assert.equal(ok(`icacls "${dir}" /setowner thenm /T /C /Q; git push`), false) // chained
  assert.equal(ok(`icacls "${root}" /setowner thenm /T /C /Q`), false) // Projects itself
  assert.equal(ok(`icacls "${join(dir, "sub")}" /setowner thenm /T /C /Q`), false) // not directly inside, missing
  assert.equal(ok(`icacls "${join(root, "..", "x")}" /setowner thenm /T /C /Q`), false) // outside
  assert.equal(ok(`icacls "${join(root, "Missing")}" /setowner thenm /T /C /Q`), false) // no such folder
  assert.equal(ok(`icacls "C:\\Windows" /setowner thenm /T /C /Q`), false)
})
