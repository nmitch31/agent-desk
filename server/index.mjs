// Agent Desk server: serves the built page from web/dist and a small JSON API, and runs the queue.
//
// Safety: it listens on 127.0.0.1 unless DESK_HOST says otherwise, and then refuses to start without DESK_TOKEN.
// Every write must carry the X-Desk header, which forces a CORS preflight this server never approves, so other
// websites open in the same browser cannot post to it.
import { createServer } from "node:http"
import { readFileSync } from "node:fs"
import { readFile, realpath } from "node:fs/promises"
import { extname, join, relative, isAbsolute, sep } from "node:path"
import { timingSafeEqual, randomUUID } from "node:crypto"
import { pathToFileURL } from "node:url"

import { loadConfig } from "./config.mjs"
import { calendarAction } from "./calendar.mjs"
import { Desk } from "./desk.mjs"
import { openLink } from "./open.mjs"
import { addPermissions, confirmKind, scopes } from "./permissions.mjs"
import { Store } from "./store.mjs"
import { runnerToken, Workbench } from "./workbench.mjs"

const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml",
  ".png": "image/png", ".ico": "image/x-icon", ".woff2": "font/woff2", ".json": "application/json", ".webmanifest": "application/manifest+json",
}
const COOKIE = "desk_token"

function send(res, status, body, headers = {}) {
  const data = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body)
  res.writeHead(status, {
    "Content-Type": typeof body === "object" && !Buffer.isBuffer(body) ? "application/json" : "text/plain; charset=utf-8",
    "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", ...headers,
  })
  res.end(data)
}

const MESSAGE_BYTES = 45_000_000 // Total JSON request including any encoded images.
function readBody(req, limit = 200_000) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on("data", (c) => {
      if (size > limit) return
      size += c.length
      if (size > limit) {
        chunks.length = 0
        reject(new Error(`Request exceeds ${limit.toLocaleString("en-US")} bytes including attachments.`))
      } else chunks.push(c)
    })
    req.on("end", () => {
      if (size > limit) return
      try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}")) } catch { reject(new Error("bad json")) }
    })
    req.on("error", reject)
  })
}

function same(a, b) {
  const left = Buffer.from(a), right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

function cookie(req, name) {
  for (const part of String(req.headers.cookie || "").split(";")) {
    const [k, ...v] = part.trim().split("=")
    if (k === name) {
      try { return decodeURIComponent(v.join("=")) } catch { return "" }
    }
  }
  return ""
}

export function createDesk(config = loadConfig(), { confirm } = {}) {
  const store = new Store(config.data)
  const instance = randomUUID()
  const desk = new Desk(config, store)
  let modelRevision = 0
  // A caller that brings its own confirmation (the tests do) has a way to ask, whatever the platform.
  const kindOfConfirm = confirm && config.permissionConfirm !== "none" ? "dialog" : confirmKind(config)
  const permission = { confirm: kindOfConfirm, scopes: scopes(config).map(({ id, label, path }) => ({ id, label, path })) }
  const workbench = new Workbench()
  const runner = runnerToken(config)

  // Programs on this computer that start runs (the review workbench) show the runner token instead of the page's.
  const runnerActions = {
    "/api/run": (b) => desk.run(b),
    "/api/run/stop": (b) => desk.stop(String(b.id || "")),
    "/api/workbench/register": (b) => workbench.register(b),
  }

  // With DESK_TOKEN set, open the page once as /?token=<token>; it stores the token in a cookie and drops it from the URL.
  function authorized(req, url) {
    if (!config.token) return true
    const bearer = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "")
    return [cookie(req, COOKIE), bearer, url.searchParams.get("token") || ""].some((t) => t && same(t, config.token))
  }

  async function staticFile(res, pathname) {
    const parts = decodeURIComponent(pathname).split(/[\\/]+/).filter(Boolean)
    if (parts.some(p => p === ".." || /[:\0]/.test(p))) return send(res, 400, "Invalid path.")
    let file, data, immutable = false
    try {
      const root = await realpath(config.dist)
      for (const path of [parts, ["index.html"]]) {
        try {
          file = await realpath(join(root, ...path))
          const rel = relative(root, file)
          if (isAbsolute(rel) || rel === ".." || rel.startsWith(".." + sep)) return send(res, 404, "Not found.")
          if (!rel) continue
          data = await readFile(file)
          immutable = rel.startsWith("assets" + sep)
          break
        } catch (e) {
          if (!["ENOENT", "ENOTDIR", "EISDIR"].includes(e.code)) throw e
        }
      }
    } catch { /* build unavailable */ }
    if (!data) {
      return send(res, 503, "The page is not built yet. Run `npm run setup` in the agent-desk folder, then reload.")
    }
    send(res, 200, data, {
      "Content-Type": TYPES[extname(file)] || "application/octet-stream",
      "Cache-Control": immutable ? "public, max-age=31536000, immutable" : "no-store",
    })
  }

  const actions = {
    "/api/calendar": (b) => calendarAction(desk, workbench, b),
    "/api/improve-prompt": (b) => desk.improvePrompt(b),
    "/api/improve-setting": (b) => desk.setImprove(b),
    "/api/project-draft": (b) => desk.projectDraft(b),
    "/api/send": (b) => desk.send(b),
    "/api/stop": (b) => desk.stop(String(b.id || "")),
    "/api/stop-background": (b) => desk.stopBackground(String(b.id || "")),
    "/api/review": (b) => desk.review(b),
    "/api/overflow": (b) => desk.overflow({ id: b.id }),
    "/api/handover": (b) => desk.handover(b),
    "/api/wb-item": (b) => desk.setItem({ month: b.month, item: b.item, improve: b.improve, ...(b.style !== undefined ? { style: String(b.style) } : {}), ...(b.model !== undefined ? { model: String(b.model) } : {}) }),
    "/api/autocodex": (b) => desk.setAutoCodex(b.on !== false),
    "/api/clear-limit": (b) => desk.clearLimit(b.provider),
    "/api/cancel-resume": (b) => desk.cancelResume(String(b.id || "")),
    "/api/answer": (b) => desk.answer(b),
    "/api/upload": (b) => desk.uploadOnly(b),
    "/api/title": (b) => desk.setTitle(String(b.thread || ""), b.title),
    "/api/model": (b) => desk.setModel({ thread: String(b.thread || ""), model: String(b.model || "") }),
    "/api/style": (b) => desk.setStyle({ style: String(b.style || ""), thread: String(b.thread || "") }),
    "/api/computer/mode": (b) => desk.setComputerMode({ thread: String(b.thread || ""), mode: b.mode === undefined ? undefined : String(b.mode), screen: b.screen }),
    "/api/computer/block": (b) => desk.setComputerBlock({ list: b.list }),
    "/api/spoken": (b) => desk.spoken({ id: String(b.id || "") }),
    "/api/computer/typing": (b) => desk.computerTyping({ thread: String(b.thread || "") }),
    "/api/computer/screens": () => desk.computerScreens(),
    "/api/computer/clear": (b) => desk.computerClear({ thread: String(b.thread || "") }),
    "/api/computer/video": (b) => desk.computerVideo({ thread: String(b.thread || "") }),
    "/api/needs-done": (b) => desk.needsDone(String(b.id || "")),
    "/api/archive": (b) => desk.archive(String(b.thread || ""), b.archived !== false),
    "/api/workbench/choose": (b) => workbench.choose(b),
    // A file link in a reply, opened (or shown in File Explorer) on this computer; see open.mjs.
    "/api/open": (b) => openLink({ path: b.path, base: b.base || config.workdir }),
    // Waits for the click in the on-screen dialog (up to 2 minutes) before it answers.
    "/api/permissions": (b) => addPermissions(config, b, confirm ? { confirm, kindOfConfirm } : { kindOfConfirm }),
  }

  const server = createServer(async (req, res) => {
    let url
    try { url = new URL(req.url || "/", "http://desk.local") }
    catch { return send(res, 400, "Invalid address.") }
    if (!config.token && !/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(req.headers.host || "")) {
      return send(res, 403, "Use the local desk address.")
    }
    // A running Claude run's desk MCP server (questions, permission prompts), with the token made for that run.
    const askKey = String(req.headers["x-desk-ask"] || "")
    if (askKey) {
      if (!desk.runOfToken(askKey)) return send(res, 403, { ok: false, message: "Unknown run token." })
      try {
        if (req.method === "POST" && url.pathname === "/api/ask") { const r = desk.askOpen(askKey, await readBody(req, 200_000)); return send(res, r.ok ? 200 : 400, r) }
        if (req.method === "POST" && url.pathname === "/api/ask/wait") { const r = await desk.askWait(askKey, await readBody(req)); return send(res, r.ok ? 200 : 400, r) }
        // send_to_project with wait: the other conversation's reply.
        if (req.method === "POST" && url.pathname === "/api/ask/reply") { const r = await desk.askReply(askKey, await readBody(req)); return send(res, r.ok ? 200 : 400, r) }
        // Computer use: how long since the person last typed in this conversation's box (it waits while they type).
        if (req.method === "POST" && url.pathname === "/api/ask/typing") { const r = desk.askTyping(askKey); return send(res, r.ok ? 200 : 400, r) }
        return send(res, 404, { ok: false, message: "Not found." })
      } catch (e) {
        return send(res, 400, { ok: false, message: e instanceof Error ? e.message : String(e) })
      }
    }
    const runnerKey = String(req.headers["x-desk-runner"] || "")
    if (runnerKey) {
      if (!same(runnerKey, runner)) return send(res, 403, { ok: false, message: "Wrong runner token." })
      try {
        const info = /^\/api\/run\/([a-f0-9]{6,32})$/.exec(url.pathname)
        if (req.method === "GET" && info) { const r = desk.runInfo(info[1]); return send(res, r.ok ? 200 : 404, r) }
        if (req.method === "POST" && runnerActions[url.pathname]) {
          const result = await runnerActions[url.pathname](await readBody(req, url.pathname === "/api/run" ? MESSAGE_BYTES : 2_000_000))
          return send(res, result.ok ? 200 : 400, result)
        }
        return send(res, 404, { ok: false, message: "Not found." })
      } catch (e) {
        return send(res, 400, { ok: false, message: e instanceof Error ? e.message : String(e) })
      }
    }
    if (!authorized(req, url)) return send(res, 401, "Open this page once with ?token=<your DESK_TOKEN>.")
    if (config.token && url.searchParams.get("token")) {
      res.writeHead(303, {
        Location: "/" + url.pathname.replace(/^\/+/, ""),
        "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
        "Set-Cookie": `${COOKIE}=${encodeURIComponent(config.token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000`,
      })
      return res.end()
    }
    try {
      if (req.method === "GET" && url.pathname === "/api/state") {
        // Only opt-in clients receive deltas. A restart or any save forces a full refresh.
        if (config.refreshModels?.()) modelRevision++
        if (config.refreshProjects?.()) modelRevision++
        const revision = instance + "." + store.revision + "." + modelRevision
        const delta = req.headers["x-desk-revision"] === revision
        return send(res, 200, { ...desk.snapshot(delta), revision, delta, permission, workbench: workbench.summary() })
      }
      if (req.method === "GET" && url.pathname === "/api/workbench") return send(res, 200, await workbench.state())
      // A screenshot (by bare file name) or the month's report, from the workbench's own folders.
      if (req.method === "GET" && (url.pathname === "/api/workbench/shot" || url.pathname === "/api/workbench/report")) {
        const name = url.searchParams.get("f") || ""
        const got = await workbench.file(url.pathname.endsWith("shot") ? `/shot?f=${encodeURIComponent(name)}` : "/report")
        return got ? send(res, 200, got.body, { "Content-Type": got.type }) : send(res, 404, "Not found.")
      }
      // A picture sent with a message.
      const pic = /^\/api\/upload\/([a-f0-9]{6,32})\/(\d{1,2})$/.exec(url.pathname)
      if (req.method === "GET" && pic) {
        const got = desk.upload(pic[1], Number(pic[2]))
        return got ? send(res, 200, got.body, { "Content-Type": got.type, "Cache-Control": "private, max-age=86400" }) : send(res, 404, "Not found.")
      }
      // Computer use: a conversation's saved steps, one screenshot, or its replay video (all kept on this computer).
      const pc = /^\/api\/computer\/([\w-]{6,64})(?:\/(\d{1,6})\.jpg|\/(replay\.mp4))?$/.exec(url.pathname)
      if (req.method === "GET" && pc) {
        if (pc[3]) {
          const file = desk.computerVideoFile(pc[1])
          return file ? send(res, 200, readFileSync(file), { "Content-Type": "video/mp4", "Content-Disposition": "attachment; filename=\"computer-replay.mp4\"" }) : send(res, 404, "Not found.")
        }
        if (pc[2]) {
          const body = desk.computerShot(pc[1], Number(pc[2]))
          return body ? send(res, 200, body, { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=86400" }) : send(res, 404, "Not found.")
        }
        const info = desk.computerShots(pc[1])
        return info ? send(res, 200, { ok: true, ...info }) : send(res, 404, { ok: false, message: "Not a Computer conversation." })
      }
      const detail = /^\/api\/request\/([a-f0-9]{6,32})$/.exec(url.pathname)
      if (req.method === "GET" && detail) {
        const from = url.searchParams.get("from")
        const d = desk.detail(detail[1], from !== null && /^\d+$/.test(from) ? Number(from) : null)
        return d ? send(res, 200, d) : send(res, 404, { ok: false, message: "Unknown message." })
      }
      if (req.method === "POST" && actions[url.pathname]) {
        if (req.headers["x-desk"] !== "1") return send(res, 403, { ok: false, message: "Missing X-Desk header." })
        // A message may carry pictures (up to 6 of 5 MB, base64).
        const result = await actions[url.pathname](await readBody(req, ["/api/send", "/api/upload", "/api/workbench/choose"].includes(url.pathname) ? MESSAGE_BYTES : 200_000))
        return send(res, result.ok ? 200 : 400, result)
      }
      if (url.pathname.startsWith("/api/")) return send(res, 404, { ok: false, message: "Not found." })
      if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, "Method not allowed.")
      return await staticFile(res, url.pathname)
    } catch (e) {
      return send(res, 400, { ok: false, message: e instanceof Error ? e.message : String(e) })
    }
  })

  // Runs reach the desk's questions and permission prompts on the address it actually listens on.
  server.on("listening", () => {
    const a = server.address()
    const host = !a || ["0.0.0.0", "::"].includes(a.address) ? "127.0.0.1" : a.address.includes(":") ? `[${a.address}]` : a.address
    desk.askUrl = `http://${host}:${a.port}`
  })

  return { server, desk, store, config, workbench, runner }
}

// Started directly (node server/index.mjs), not imported by the tests. pathToFileURL gives the same form on Windows too.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { server, desk, config } = createDesk()
  server.listen(config.port, config.host, () => {
    desk.recover() // The listening handler has now set askUrl for queued runs.
    console.log(`Agent Desk on http://${config.host}:${config.port}  (runs in ${config.workdir}, ${config.maxParallel} at once, permission mode ${config.permissionMode})`)
  })
  const shutdown = () => {
    if (desk.shuttingDown) return
    server.close()
    desk.stopAll()
    // Let close handlers persist outcomes and give the runner's five-second kill timer time to fire.
    setTimeout(() => process.exit(0), 6500).unref()
  }
  process.on("SIGINT", shutdown)
  process.on("SIGTERM", shutdown)
}
