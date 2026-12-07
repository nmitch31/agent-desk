import { useLayoutEffect, useRef, type UIEvent } from "react"

export function useFollowBottom(initiallyFollowing: boolean) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const stick = useRef(initiallyFollowing)
  const height = useRef(0)
  const top = useRef(0)

  // Clock redraws leave the height unchanged and should never move the reader.
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el || el.scrollHeight === height.current) return
    height.current = el.scrollHeight
    if (stick.current) {
      el.scrollTop = el.scrollHeight
      top.current = el.scrollTop
    }
  })

  const onScroll = (event: UIEvent<HTMLDivElement>) => {
    const el = event.currentTarget
    const fromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
    // Content can shrink and clamp the scroll position to the bottom.
    if (el.scrollTop < top.current && fromBottom > 0) stick.current = false
    else if (fromBottom <= 4) stick.current = true
    top.current = el.scrollTop
  }

  return { scrollRef, stick, onScroll }
}
