import { MoreHorizontal, Pencil, Trash2 } from "lucide-react"
import { type ReactNode, useState } from "react"

import { ConfirmDelete } from "@/components/shared"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"

/** A row in the projects, inventories, credentials and schedules lists. */
export function ResourceRow({
  name,
  title,
  detail,
  meta,
  actions,
  onEdit,
  onDelete,
}: {
  name: string
  title: ReactNode
  detail?: ReactNode
  meta?: ReactNode
  actions?: ReactNode
  onEdit: () => void
  onDelete: () => Promise<unknown>
}) {
  const [deleting, setDeleting] = useState(false)
  return (
    <li className="flex flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3">
      <div className="min-w-52 flex-1">
        <div className="flex flex-wrap items-center gap-2 font-medium">{title}</div>
        {detail && <div className="mt-0.5 break-words text-muted-foreground">{detail}</div>}
      </div>
      {meta}
      <div className="flex items-center gap-1">
        {actions}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label={`More for ${name}`}>
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem onSelect={onEdit}>
              <Pencil /> Edit
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setDeleting(true)}>
              <Trash2 /> Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {deleting && <ConfirmDelete what={name} onDelete={onDelete} onClose={() => setDeleting(false)} />}
    </li>
  )
}

export function ResourceList({ children }: { children: ReactNode }) {
  return <ul className="divide-y rounded-xl border bg-card">{children}</ul>
}

export function TitleButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="text-left font-medium hover:text-primary hover:underline">
      {children}
    </button>
  )
}
