import { Link } from "react-router"

import { StatusLabel } from "@/components/shared"
import type { NodeState, WorkflowNode } from "@/lib/api"
import { cn } from "@/lib/utils"

const WIDTH = 190
const HEIGHT = 52
const GAP_X = 48
const GAP_Y = 20

const EDGE = {
  success: { stroke: "var(--success)", label: "on success" },
  failure: { stroke: "var(--destructive)", label: "on failure" },
  always: { stroke: "var(--muted-foreground)", label: "always" },
}

/** Steps in columns: each one sits to the right of everything it waits for. */
export function WorkflowGraph({ nodes, names, states }: { nodes: WorkflowNode[]; names: (node: WorkflowNode) => string; states?: Record<string, NodeState> }) {
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const depth = (node: WorkflowNode, seen: string[] = []): number => {
    if (seen.includes(node.id)) return 0 // a loop, which saving will refuse
    const parents = node.after.map((e) => byId.get(e.node)).filter((n) => n !== undefined)
    return parents.length ? 1 + Math.max(...parents.map((p) => depth(p, [...seen, node.id]))) : 0
  }
  const rows: number[] = []
  const position = new Map(
    nodes.map((node) => {
      const column = depth(node)
      rows[column] = (rows[column] ?? 0) + 1
      return [node.id, { x: column * (WIDTH + GAP_X), y: (rows[column] - 1) * (HEIGHT + GAP_Y) }]
    }),
  )
  const width = rows.length * (WIDTH + GAP_X) - GAP_X
  const height = Math.max(1, ...rows.map((r) => r ?? 0)) * (HEIGHT + GAP_Y) - GAP_Y
  const used = [...new Set(nodes.flatMap((n) => n.after.map((e) => e.on)))]

  return (
    <div>
      <div className="overflow-x-auto pb-2">
        <div className="relative" style={{ width, height }}>
          <svg className="absolute inset-0 overflow-visible" width={width} height={height} aria-hidden>
            {nodes.flatMap((node) =>
              node.after.map((edge) => {
                const from = position.get(edge.node)
                const to = position.get(node.id)
                if (!from || !to) return null
                const [x1, y1, x2, y2] = [from.x + WIDTH, from.y + HEIGHT / 2, to.x, to.y + HEIGHT / 2]
                const bend = Math.min(60, (x2 - x1) / 2)
                return (
                  <g key={`${edge.node}-${node.id}`} stroke={EDGE[edge.on].stroke} fill="none" strokeWidth={1.75}>
                    <path d={`M${x1} ${y1} C${x1 + bend} ${y1} ${x2 - bend} ${y2} ${x2 - 2} ${y2}`} strokeDasharray={edge.on === "always" ? "4 4" : undefined} />
                    <path d={`M${x2 - 8} ${y2 - 4} L${x2 - 2} ${y2} L${x2 - 8} ${y2 + 4}`} />
                  </g>
                )
              }),
            )}
          </svg>
          {nodes.map((node) => {
            const state = states?.[node.id]
            const status = state?.status ?? "waiting"
            const box = (
              <>
                <span className="block truncate font-medium">{names(node)}</span>
                {states && (
                  <span className="text-xs" title={state?.error}>
                    <StatusLabel status={status} />
                  </span>
                )}
              </>
            )
            const className = cn(
              "absolute flex flex-col justify-center rounded-lg border bg-card px-3",
              (status === "skipped" || status === "waiting") && states && "border-dashed opacity-75",
            )
            const style = { left: position.get(node.id)?.x, top: position.get(node.id)?.y, width: WIDTH, height: HEIGHT }
            return state?.job_id ? (
              <Link key={node.id} to={`/jobs/${state.job_id}`} className={cn(className, "hover:border-primary")} style={style}>
                {box}
              </Link>
            ) : (
              <div key={node.id} className={className} style={style}>
                {box}
              </div>
            )
          })}
        </div>
      </div>
      {used.length > 0 && (
        <div className="mt-3 flex gap-4 text-xs text-muted-foreground">
          {used.map((on) => (
            <span key={on} className="flex items-center gap-1.5">
              <svg width="18" height="4" aria-hidden>
                <line x1="0" x2="18" y1="2" y2="2" stroke={EDGE[on].stroke} strokeWidth="2" strokeDasharray={on === "always" ? "4 4" : undefined} />
              </svg>
              {EDGE[on].label}
            </span>
          ))}
        </div>
      )}
    </div>
  )
}
