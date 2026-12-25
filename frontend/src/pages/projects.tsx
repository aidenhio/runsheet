import { Folder, FolderGit2, GitBranch, Plus, RefreshCw } from "lucide-react"
import { useState } from "react"

import { useCredentialOptions } from "@/components/launch"
import { ResourceList, ResourceRow, TitleButton } from "@/components/resource-list"
import { Empty, Field, FormDialog, Loaded, Page, StatusLabel, SwitchRow, TextField } from "@/components/shared"
import { Button } from "@/components/ui/button"
import { Dialog, DialogBody, DialogContent } from "@/components/ui/dialog"
import { Select } from "@/components/ui/select"
import { type Project, api, useAction, useGet } from "@/lib/api"
import { timeAgo } from "@/lib/utils"

function ProjectDialog({ project, onClose }: { project?: Project; onClose: () => void }) {
  const [form, setForm] = useState({
    name: project?.name ?? "",
    description: project?.description ?? "",
    source: project?.source ?? "git",
    url: project?.url ?? "",
    branch: project?.branch ?? "",
    credential_id: project?.credential_id ?? null,
    local_path: project?.local_path ?? "",
    update_on_launch: project?.update_on_launch ?? true,
  })
  const set = (change: Partial<typeof form>) => setForm({ ...form, ...change })
  const credentials = useCredentialOptions(["git"])
  return (
    <FormDialog
      title={project ? "Edit project" : "New project"}
      description="A place that playbooks come from."
      submit="Save"
      onSubmit={() => api(project ? "PUT" : "POST", project ? `/projects/${project.id}` : "/projects", form)}
      onClose={onClose}
    >
      <TextField label="Name" required value={form.name} onChange={(name) => set({ name })} autoFocus />
      <TextField label="Description" value={form.description} onChange={(description) => set({ description })} />
      <Field label="Source">
        {(id) => (
          <Select
            id={id}
            value={form.source}
            onChange={(v) => set({ source: v as Project["source"] })}
            options={[
              { value: "git", label: "GitHub or another Git server" },
              { value: "local", label: "Folder on this server" },
            ]}
          />
        )}
      </Field>
      {form.source === "git" ? (
        <>
          <TextField label="Repository" required mono value={form.url} onChange={(url) => set({ url })} placeholder="owner/repo" hint="owner/repo for GitHub, or a full https:// or git@ URL" />
          <div className="grid gap-5 sm:grid-cols-2">
            <TextField label="Branch or tag" mono value={form.branch} onChange={(branch) => set({ branch })} placeholder="The default branch" />
            <Field label="Credential" hint="Only for private repositories">
              {(id) => (
                <Select
                  id={id}
                  value={String(form.credential_id ?? "none")}
                  onChange={(v) => set({ credential_id: v === "none" ? null : Number(v) })}
                  options={[{ value: "none", label: "None" }, ...credentials.map((c) => ({ ...c, value: String(c.value) }))]}
                />
              )}
            </Field>
          </div>
          <SwitchRow label="Update before each job" hint="Pull the latest commit whenever a job from this project starts" checked={form.update_on_launch} onChange={(update_on_launch) => set({ update_on_launch })} />
        </>
      ) : (
        <TextField label="Folder" required mono value={form.local_path} onChange={(local_path) => set({ local_path })} placeholder="/srv/playbooks" hint="A full path that the runsheet user can read" />
      )}
    </FormDialog>
  )
}

export function ProjectsPage() {
  const projects = useGet<Project[]>("/projects", (data) => (data?.some((p) => p.status === "syncing") ? 1000 : 10000))
  const [editing, setEditing] = useState<Project | "new" | null>(null)
  const [log, setLog] = useState<Project | null>(null)
  const sync = useAction((id: number) => api("POST", `/projects/${id}/sync`))
  const add = (
    <Button onClick={() => setEditing("new")}>
      <Plus /> New project
    </Button>
  )
  return (
    <Page title="Projects" description="Where playbooks come from. Roles and collections listed in a requirements.yml are installed for you." actions={add}>
      <Loaded query={projects}>
        {(list) =>
          list.length ? (
            <ResourceList>
              {list.map((p) => (
                <ResourceRow
                  key={p.id}
                  name={p.name}
                  title={<TitleButton onClick={() => setEditing(p)}>{p.name}</TitleButton>}
                  detail={
                    <span className="flex flex-wrap items-center gap-x-1.5 font-mono text-xs">
                      {p.source === "git" ? <FolderGit2 className="size-3.5" /> : <Folder className="size-3.5" />}
                      {p.source === "git" ? p.url.replace("https://github.com/", "") : p.local_path}
                      {p.branch && (
                        <>
                          <GitBranch className="ml-1 size-3.5" /> {p.branch}
                        </>
                      )}
                    </span>
                  }
                  meta={
                    <button type="button" className="text-left hover:underline" onClick={() => setLog(p)} title="Show the sync log">
                      <StatusLabel status={p.status} />
                      <span className="ml-2 text-xs text-muted-foreground">
                        {p.revision && <span className="font-mono">{p.revision} </span>}
                        {p.synced_at && timeAgo(p.synced_at)}
                      </span>
                    </button>
                  }
                  actions={
                    <Button variant="outline" size="sm" disabled={p.status === "syncing"} onClick={() => sync.mutate(p.id)}>
                      <RefreshCw /> Sync
                    </Button>
                  }
                  onEdit={() => setEditing(p)}
                  onDelete={() => api("DELETE", `/projects/${p.id}`)}
                />
              ))}
            </ResourceList>
          ) : (
            <Empty icon={FolderGit2} title="No projects yet" action={add}>
              Add a GitHub repository or a folder on this server that holds your playbooks.
            </Empty>
          )
        }
      </Loaded>
      {editing && <ProjectDialog project={editing === "new" ? undefined : editing} onClose={() => setEditing(null)} />}
      {log && (
        <Dialog open onOpenChange={(open) => !open && setLog(null)}>
          <DialogContent title={`Last sync of ${log.name}`} className="max-w-2xl">
            <DialogBody>
              <pre className="overflow-auto rounded-md border bg-terminal p-3 font-mono text-xs whitespace-pre-wrap">
                {projects.data?.find((p) => p.id === log.id)?.log || "Nothing has been logged yet."}
              </pre>
            </DialogBody>
          </DialogContent>
        </Dialog>
      )}
    </Page>
  )
}
