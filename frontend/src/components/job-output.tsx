import { ArrowDownToLine, Download, TriangleAlert } from "lucide-react"
import { memo, useCallback, useEffect, useRef, useState } from "react"

import { Button } from "@/components/ui/button"
import { api, isActive } from "@/lib/api"

const COLORS: Record<string, string> = {
  "30": "var(--muted-foreground)",
  "31": "var(--destructive)",
  "32": "var(--success)",
  "33": "var(--warning)",
  "34": "var(--ansi-blue)",
  "35": "var(--ansi-magenta)",
  "36": "var(--ansi-cyan)",
  "37": "inherit",
}
const BLOCK = 200

/** Turn one line with ANSI colour codes into styled spans. */
function Line({ text }: { text: string }) {
  if (!text.includes("\x1b")) return text
  let style: React.CSSProperties = {}
  return text.split(/\x1b\[([0-9;]*)m/).map((part, i) => {
    if (i % 2 === 0) {
      return part && (
        <span key={i} style={style}>
          {part}
        </span>
      )
    }
    for (const code of part.split(";")) {
      if (code === "" || code === "0") style = {}
      else if (code === "1") style = { ...style, fontWeight: 600 }
      else if (code === "2") style = { ...style, opacity: 0.65 }
      else {
        const color = COLORS[code] ?? COLORS[String(Number(code) - 60)]
        if (color) style = { ...style, color }
      }
    }
    return null
  })
}

/** Finished blocks never change, so a long log only re-renders its last block. */
const Block = memo(function Block({ lines, first }: { lines: string[]; first: number }) {
  return (
    <div className="log-block">
      {lines.map((line, i) => (
        <div key={i} id={`line-${first + i}`} className="flex scroll-mt-24 target:bg-primary/15">
          <span className="w-12 shrink-0 pr-4 text-right text-muted-foreground/60 select-none" aria-hidden>
            {first + i}
          </span>
          <span className="min-w-0 flex-1 pr-4 break-words whitespace-pre-wrap">
            <Line text={line} />
          </span>
        </div>
      ))}
    </div>
  )
}, (a, b) => a.first === b.first && a.lines.length === b.lines.length && a.lines.at(-1) === b.lines.at(-1))

export function JobOutput({ jobId, onFinished }: { jobId: number; onFinished: () => void }) {
  const [text, setText] = useState("")
  const [live, setLive] = useState(true)
  const [error, setError] = useState("")
  const [follow, setFollow] = useState(true)
  const box = useRef<HTMLDivElement>(null)
  const finished = useCallback(onFinished, [])

  useEffect(() => {
    let stopped = false
    let timer = 0
    let offset = 0
    async function poll() {
      try {
        const chunk = await api<{ text: string; offset: number; status: string }>("GET", `/jobs/${jobId}/output?offset=${offset}`)
        if (stopped) return
        setError("")
        if (chunk.text) setText((t) => t + chunk.text)
        const more = chunk.offset > offset
        offset = chunk.offset
        if (isActive(chunk.status)) timer = window.setTimeout(poll, more ? 400 : 1000)
        else if (more) poll()
        else {
          setLive(false)
          finished()
        }
      } catch (e) {
        if (stopped) return
        setError((e as Error).message)
        timer = window.setTimeout(poll, 3000)
      }
    }
    poll()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [jobId, finished])

  useEffect(() => {
    if (follow && box.current) box.current.scrollTop = box.current.scrollHeight
  }, [text, follow])

  const lines = text.split("\n")
  if (lines.at(-1) === "") lines.pop()
  const blocks = Array.from({ length: Math.ceil(lines.length / BLOCK) }, (_, i) => lines.slice(i * BLOCK, (i + 1) * BLOCK))
  const failure = lines.findIndex((line) => /(fatal|failed): \[|\[ERROR\]|ERROR!/.test(line))

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl border bg-terminal">
      <div className="flex min-h-11 items-center justify-between gap-2 border-b bg-card px-3">
        <span className="font-medium">Output</span>
        <div className="flex items-center gap-1">
          {failure >= 0 && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setFollow(false)
                document.getElementById(`line-${failure + 1}`)?.scrollIntoView({ block: "center" })
              }}
            >
              <TriangleAlert className="text-destructive" /> First error
            </Button>
          )}
          {live && !follow && (
            <Button variant="ghost" size="sm" onClick={() => setFollow(true)}>
              <ArrowDownToLine /> Follow
            </Button>
          )}
          <Button variant="ghost" size="icon-sm" asChild>
            <a href={`/api/jobs/${jobId}/output.txt`} download aria-label="Download output" title="Download output">
              <Download />
            </a>
          </Button>
        </div>
      </div>
      <div
        ref={box}
        tabIndex={0}
        role="log"
        aria-label="Job output"
        className="min-h-0 flex-1 overflow-y-auto py-3 font-mono text-[12.5px] leading-5 outline-none"
        onWheel={(e) => e.deltaY < 0 && setFollow(false)}
        onTouchMove={() => setFollow(false)}
        onScroll={(e) => {
          const el = e.currentTarget
          if (el.scrollHeight - el.scrollTop - el.clientHeight < 8) setFollow(true)
        }}
      >
        {blocks.map((block, i) => (
          <Block key={i} lines={block} first={i * BLOCK + 1} />
        ))}
        {!lines.length && <p className="px-4 text-muted-foreground">{live ? "Waiting for output…" : "This job produced no output."}</p>}
        {error && <p className="px-4 pt-2 text-destructive">{error}. Trying again…</p>}
      </div>
    </div>
  )
}
