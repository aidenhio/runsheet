import { ArrowDown, ArrowUp, Copy, LayoutList, MoreHorizontal, Pencil, Plus, Search, Tags, Trash2, Workflow } from "lucide-react"
import { useState } from "react"
import { Link, useNavigate, useSearchParams } from "react-router"

import { LaunchButton } from "@/components/launch"
import { ConfirmDelete, Empty, Loaded, Page, statusBar } from "@/components/shared"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogBody, DialogContent } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { type Tag, type Template, api, useAction, useGet } from "@/lib/api"
import { cn, duration, plural, timeAgo } from "@/lib/utils"

/** The last ten runs, oldest first. Each bar links to its job. */
function RecentRuns({ template }: { template: Template }) {
  const last = template.recent.at(-1)
  return (
    <div className="flex items-center gap-3">
      <div className="flex h-6 items-end gap-[3px] sm:w-[78px] sm:justify-end">
        {template.recent.map((job) => (
          <Link
            key={job.id}
            to={`/jobs/${job.id}`}
            aria-label={`Job ${job.id}: ${job.status}`}
            title={`#${job.id} ${job.status}, ${timeAgo(job.started_at)}${job.finished_at ? `, took ${duration(job.started_at, job.finished_at)}` : ""}`}
            className={cn("w-[5px] rounded-full transition-transform hover:scale-y-125", job === last ? "h-6" : "h-4", statusBar(job.status))}
          />
        ))}
      </div>
      <span className="w-24 text-xs text-muted-foreground">{last ? timeAgo(last.started_at) : "Never run"}</span>
    </div>
  )
}

function TemplateRow({ template, tags }: { template: Template; tags: Tag[] }) {
  const [deleting, setDeleting] = useState(false)
  const navigate = useNavigate()
  const copy = useAction(
    () => {
      const { id: _, recent: __, ...rest } = template
      return api<Template>("POST", "/templates", { ...rest, name: `${template.name} (copy)` })
    },
    { then: (made) => navigate(`/templates/${made.id}`) },
  )
  return (
    <li className="flex flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3">
      <div className="min-w-52 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Link to={`/templates/${template.id}`} className="font-medium hover:text-primary hover:underline">
            {template.name}
          </Link>
          {template.kind === "workflow" && (
            <Badge>
              <Workflow className="size-3" /> {plural(template.nodes.length, "step")}
            </Badge>
          )}
          {tags.map((tag) => (
            <Badge key={tag.id} className="bg-transparent text-muted-foreground ring-1 ring-border ring-inset">
              {tag.name}
            </Badge>
          ))}
        </div>
        <p className="mt-0.5 truncate text-muted-foreground">
          {template.description || (template.kind === "job" && <span className="font-mono text-xs">{template.playbook}</span>)}
        </p>
      </div>
      <RecentRuns template={template} />
      <div className="flex items-center gap-1">
        <LaunchButton template={template} />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label={`More for ${template.name}`}>
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem onSelect={() => navigate(`/templates/${template.id}`)}>
              <Pencil /> Edit
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => copy.mutate()}>
              <Copy /> Duplicate
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setDeleting(true)}>
              <Trash2 /> Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {deleting && (
        <ConfirmDelete
          what={template.name}
          detail="Its past jobs stay in the history."
          onDelete={() => api("DELETE", `/templates/${template.id}`)}
          onClose={() => setDeleting(false)}
        />
      )}
    </li>
  )
}

function ManageTabs({ tags, onClose }: { tags: Tag[]; onClose: () => void }) {
  const [name, setName] = useState("")
  const add = useAction(() => api("POST", "/tags", { name }), { then: () => setName("") })
  const rename = useAction((tag: Tag) => api("PUT", `/tags/${tag.id}`, { name: tag.name }))
  const order = useAction((ids: number[]) => api("PUT", "/tags/order", ids))
  const remove = useAction((id: number) => api("DELETE", `/tags/${id}`))
  const move = (index: number, by: number) => {
    const ids = tags.map((t) => t.id)
    ids.splice(index + by, 0, ...ids.splice(index, 1))
    order.mutate(ids)
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent title="Tabs" description="Each tab is a tag. Give a template one or more tags in its settings and it shows up under those tabs.">
        <DialogBody className="gap-2">
          {tags.map((tag, i) => (
            <div key={tag.id} className="flex items-center gap-1">
              <Input
                aria-label="Tab name"
                defaultValue={tag.name}
                onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                onBlur={(e) => {
                  const value = e.target.value.trim()
                  if (!value) e.target.value = tag.name
                  else if (value !== tag.name) rename.mutate({ ...tag, name: value })
                }}
              />
              <Button variant="ghost" size="icon-sm" aria-label={`Move ${tag.name} left`} disabled={i === 0} onClick={() => move(i, -1)}>
                <ArrowUp />
              </Button>
              <Button variant="ghost" size="icon-sm" aria-label={`Move ${tag.name} right`} disabled={i === tags.length - 1} onClick={() => move(i, 1)}>
                <ArrowDown />
              </Button>
              <Button variant="ghost" size="icon-sm" aria-label={`Remove ${tag.name}`} title="Templates keep existing, they just lose this tag" onClick={() => remove.mutate(tag.id)}>
                <Trash2 />
              </Button>
            </div>
          ))}
          <form
            className="mt-2 flex gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              if (name.trim()) add.mutate()
            }}
          >
            <Input aria-label="New tab name" placeholder="New tab, such as Production" value={name} onChange={(e) => setName(e.target.value)} />
            <Button type="submit" variant="outline" disabled={!name.trim()}>
              <Plus /> Add
            </Button>
          </form>
        </DialogBody>
      </DialogContent>
    </Dialog>
  )
}

export function TemplatesPage() {
  const templates = useGet<Template[]>("/templates", 5000)
  const tags = useGet<Tag[]>("/tags").data ?? []
  const [params, setParams] = useSearchParams()
  const [search, setSearch] = useState("")
  const [managing, setManaging] = useState(false)
  const tab = tags.find((t) => String(t.id) === params.get("tab"))
  const newLink = (kind: string) => `/templates/new?kind=${kind}${tab ? `&tag=${tab.id}` : ""}`

  const create = (
    <>
      <Button variant="outline" asChild>
        <Link to={newLink("workflow")}>
          <Workflow /> New workflow
        </Link>
      </Button>
      <Button asChild>
        <Link to={newLink("job")}>
          <Plus /> New job template
        </Link>
      </Button>
    </>
  )

  return (
    <Page title="Templates" actions={create}>
      <Loaded query={templates}>
        {(all) => {
          if (!all.length)
            return (
              <Empty icon={LayoutList} title="No templates yet" action={<div className="flex flex-wrap justify-center gap-2">{create}</div>}>
                A job template is a playbook with its inventory, credentials and options, ready to launch. You need a project and an inventory first.
              </Empty>
            )
          const count = (id: number) => all.filter((t) => t.tag_ids.includes(id)).length
          const words = search.toLowerCase().split(/\s+/)
          const shown = all.filter(
            (t) => (!tab || t.tag_ids.includes(tab.id)) && words.every((w) => `${t.name} ${t.description} ${t.playbook}`.toLowerCase().includes(w)),
          )
          return (
            <>
              <div className="mb-4 flex flex-wrap items-end justify-between gap-3 border-b">
                <div className="-mb-px flex min-w-0 items-center overflow-x-auto" role="tablist" aria-label="Template tabs">
                  {[null, ...tags].map((tag) => (
                    <button
                      key={tag?.id ?? "all"}
                      type="button"
                      role="tab"
                      aria-selected={tab?.id === tag?.id}
                      onClick={() => setParams(tag ? { tab: String(tag.id) } : {}, { replace: true })}
                      className={cn(
                        "h-10 border-b-2 px-3 font-medium whitespace-nowrap outline-none focus-visible:bg-accent",
                        tab?.id === tag?.id ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {tag?.name ?? "All"} <span className="ml-1 text-xs text-muted-foreground">{tag ? count(tag.id) : all.length}</span>
                    </button>
                  ))}
                  <Button variant="ghost" size="sm" className="ml-1 text-muted-foreground" onClick={() => setManaging(true)}>
                    <Tags /> Edit tabs
                  </Button>
                </div>
                <div className="relative mb-2 w-full sm:w-56">
                  <Search className="absolute top-2 left-2.5 size-4 text-muted-foreground" />
                  <Input aria-label="Search templates" placeholder="Search" className="h-8 pl-8" value={search} onChange={(e) => setSearch(e.target.value)} />
                </div>
              </div>
              {shown.length ? (
                <ul className="divide-y rounded-xl border bg-card">
                  {shown.map((template) => (
                    <TemplateRow key={template.id} template={template} tags={tags.filter((t) => t.id !== tab?.id && template.tag_ids.includes(t.id))} />
                  ))}
                </ul>
              ) : (
                <p className="py-10 text-center text-muted-foreground">
                  {search ? "No template matches that search." : "Nothing here yet. Open a template and give it this tag."}
                </p>
              )}
            </>
          )
        }}
      </Loaded>
      {managing && <ManageTabs tags={tags} onClose={() => setManaging(false)} />}
    </Page>
  )
}
