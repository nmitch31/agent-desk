import type { Request } from "@/shared/desk"

// Runs arrive oldest first. Show each actual version once, including automatic takeovers.
export function threadModels(items: Pick<Request, "model" | "modelLabel" | "status">[]) {
  const models = new Map<string, boolean>()
  for (const r of [...items].reverse()) {
    if (r.status === "cancelled" || r.status === "queued") continue
    const label = r.modelLabel || displayName(r.model)
    if (label) models.set(label, r.status === "running" || !!models.get(label))
  }
  const last = items[items.length - 1]
  if (!models.size && last?.model) models.set(displayName(last.model), false)
  return Array.from(models, ([label, active]) => ({ label, active })).sort((a, b) => Number(b.active) - Number(a.active))
}

function displayName(model: string) {
  if (!model) return ""
  const match = /^(?:claude-)?([a-z]+)(?:-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?)?$/.exec(model)
  if (!match) return model
  const [, family, major, minor] = match
  return family[0].toUpperCase() + family.slice(1) + (major ? " " + major : "") + (minor ? "." + minor : "")
}
