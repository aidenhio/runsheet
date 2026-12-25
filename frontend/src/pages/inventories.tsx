import { FolderGit2, Pencil, Plus, Server } from "lucide-react"
import { useState } from "react"
import { Link, useNavigate, useParams } from "react-router"

import { usePlaybooks } from "@/components/launch"
import { ResourceList, ResourceRow, TitleButton } from "@/components/resource-list"
import { Checklist, Combobox, ConfirmDelete, Empty, ErrorNote, Field, FormDialog, Loaded, Page, SwitchRow, TextField, YamlField } from "@/components/shared"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select } from "@/components/ui/select"
import { type Host, type Inventory, type Project, api, useGet } from "@/lib/api"
import { plural } from "@/lib/utils"

function InventoryDialog({ inventory, onClose }: { inventory?: Inventory; onClose: () => void }) {
  const [form, setForm] = useState({
    name: inventory?.name ?? "",
    description: inventory?.description ?? "",
    source: inventory?.source ?? ("manual" as Inventory["source"]),
    project_id: inventory?.project_id ?? null,
    path: inventory?.path ?? "",
    variables: inventory?.variables ?? "",
    group_vars: inventory?.group_vars ?? {},
  })
  const set = (change: Partial<typeof form>) => setForm({ ...form, ...change })
  const projects = useGet<Project[]>("/projects").data ?? []
  const files = usePlaybooks(form.source === "project" ? form.project_id : null)
  const navigate = useNavigate()
  return (
    <FormDialog
      title={inventory ? "Edit inventory" : "New inventory"}
      submit="Save"
      onSubmit={async () => {
        const saved = await api<Inventory>(inventory ? "PUT" : "POST", inventory ? `/inventories/${inventory.id}` : "/inventories", form)
        if (!inventory) navigate(`/inventories/${saved.id}`)
      }}
      onClose={onClose}
    >
      <TextField label="Name" required value={form.name} onChange={(name) => set({ name })} autoFocus />
      <TextField label="Description" value={form.description} onChange={(description) => set({ description })} />
      {!inventory && (
        <Field label="Where do the hosts come from?">
          {(id) => (
            <Select
              id={id}
              value={form.source}
              onChange={(v) => set({ source: v as Inventory["source"] })}
              options={[
                { value: "manual", label: "I'll enter them here" },
                { value: "project", label: "A file in a project, such as a GitHub repository" },
              ]}
            />
          )}
        </Field>
      )}
      {form.source === "project" ? (
        <>
          <Field label="Project" required>
            {(id) => (
              <Select
                id={id}
                value={form.project_id ? String(form.project_id) : ""}
                onChange={(v) => set({ project_id: Number(v), path: "" })}
                options={projects.map((p) => ({ value: String(p.id), label: p.name }))}
              />
            )}
          </Field>
          <Field label="Path" required hint="An inventory file, or a folder of them">
            {(id) => <Combobox id={id} value={form.path} onChange={(path) => set({ path })} options={files.data?.inventories ?? []} placeholder="inventories/production/hosts.ini" />}
          </Field>
        </>
      ) : (
        <YamlField label="Variables for every host" value={form.variables} onChange={(variables) => set({ variables })} placeholder="ansible_user: deploy" />
      )}
    </FormDialog>
  )
}

export function InventoriesPage() {
  const inventories = useGet<Inventory[]>("/inventories")
  const projects = useGet<Project[]>("/projects").data
  const [editing, setEditing] = useState<Inventory | "new" | null>(null)
  const navigate = useNavigate()
  const add = (
    <Button onClick={() => setEditing("new")}>
      <Plus /> New inventory
    </Button>
  )
  return (
    <Page title="Inventories" description="The hosts that jobs run on." actions={add}>
      <Loaded query={inventories}>
        {(list) =>
          list.length ? (
            <ResourceList>
              {list.map((i) => (
                <ResourceRow
                  key={i.id}
                  name={i.name}
                  title={<TitleButton onClick={() => navigate(`/inventories/${i.id}`)}>{i.name}</TitleButton>}
                  detail={i.description}
                  meta={
                    <span className="flex items-center gap-1.5 text-muted-foreground">
                      {i.source === "manual" ? (
                        plural(i.host_count ?? 0, "host")
                      ) : (
                        <>
                          <FolderGit2 className="size-4" /> {projects?.find((p) => p.id === i.project_id)?.name}
                          <span className="font-mono text-xs">{i.path}</span>
                        </>
                      )}
                    </span>
                  }
                  onEdit={() => setEditing(i)}
                  onDelete={() => api("DELETE", `/inventories/${i.id}`)}
                />
              ))}
            </ResourceList>
          ) : (
            <Empty icon={Server} title="No inventories yet" action={add}>
              Enter hosts by hand, or point to an inventory file in one of your projects.
            </Empty>
          )
        }
      </Loaded>
      {editing && <InventoryDialog inventory={editing === "new" ? undefined : editing} onClose={() => setEditing(null)} />}
    </Page>
  )
}

function HostDialog({ inventory, host, onClose }: { inventory: Inventory; host?: Host; onClose: () => void }) {
  const [form, setForm] = useState({
    name: host?.name ?? "",
    groups: host?.groups ?? [],
    variables: host?.variables ?? "",
    enabled: host?.enabled ?? true,
  })
  const [extra, setExtra] = useState("")
  const set = (change: Partial<typeof form>) => setForm({ ...form, ...change })
  const groups = [...new Set([...Object.keys(inventory.group_vars), ...form.groups])]
  const addGroup = () => {
    const name = extra.trim()
    if (name && !form.groups.includes(name)) set({ groups: [...form.groups, name] })
    setExtra("")
  }
  return (
    <FormDialog
      title={host ? "Edit host" : "Add host"}
      submit="Save"
      onSubmit={() => {
        const pending = extra.trim()
        const body = { ...form, groups: [...new Set([...form.groups, ...(pending ? [pending] : [])])] }
        return api(host ? "PUT" : "POST", host ? `/hosts/${host.id}` : `/inventories/${inventory.id}/hosts`, body)
      }}
      onClose={onClose}
    >
      <TextField label="Name" required mono value={form.name} onChange={(name) => set({ name })} placeholder="web1.example.com" hint="A hostname or IP address. If this is a nickname, set ansible_host below." autoFocus />
      <Field label="Groups">
        {(id) => (
          <div className="grid gap-2">
            {groups.length > 0 && <Checklist label="Groups" options={groups.map((g) => ({ value: g, label: g }))} value={form.groups} onChange={(value) => set({ groups: value })} />}
            <div className="flex gap-2">
              <Input
                id={id}
                value={extra}
                placeholder="New group"
                onChange={(e) => setExtra(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" || !extra.trim()) return
                  e.preventDefault()
                  addGroup()
                }}
              />
              <Button variant="outline" disabled={!extra.trim()} onClick={addGroup}>
                <Plus /> Add
              </Button>
            </div>
          </div>
        )}
      </Field>
      <YamlField label="Variables" value={form.variables} onChange={(variables) => set({ variables })} placeholder={"ansible_host: 10.0.0.5\nansible_port: 22"} />
      <SwitchRow label="Enabled" hint="Turn off to leave this host out of every job" checked={form.enabled} onChange={(enabled) => set({ enabled })} />
    </FormDialog>
  )
}

function GroupDialog({ inventory, group, onClose }: { inventory: Inventory; group?: string; onClose: () => void }) {
  const [name, setName] = useState(group ?? "")
  const [variables, setVariables] = useState(group ? inventory.group_vars[group] : "")
  return (
    <FormDialog
      title={group ? `Group ${group}` : "Add group"}
      submit="Save"
      onSubmit={async () => {
        if (!group && name.trim() in inventory.group_vars) throw new Error("That group already exists")
        const { id, host_count: _, ...body } = inventory
        await api("PUT", `/inventories/${id}`, { ...body, group_vars: { ...inventory.group_vars, [name.trim()]: variables } })
      }}
      onClose={onClose}
    >
      {!group && <TextField label="Name" required mono value={name} onChange={setName} placeholder="web" autoFocus />}
      <YamlField label="Variables for the group" value={variables} onChange={setVariables} />
    </FormDialog>
  )
}

function ManualInventory({ inventory }: { inventory: Inventory }) {
  const hosts = useGet<Host[]>(`/inventories/${inventory.id}/hosts`)
  const [host, setHost] = useState<Host | "new" | null>(null)
  const [group, setGroup] = useState<string | null>(null)
  const [deletingGroup, setDeletingGroup] = useState<string | null>(null)
  const groups = Object.keys(inventory.group_vars)
  const count = (name: string) => hosts.data?.filter((h) => h.groups.includes(name)).length ?? 0
  return (
    <div className="grid items-start gap-8 lg:grid-cols-[1fr_18rem]">
      <section className="min-w-0">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-semibold">Hosts</h2>
          <Button size="sm" onClick={() => setHost("new")}>
            <Plus /> Add host
          </Button>
        </div>
        <Loaded query={hosts}>
          {(list) =>
            list.length ? (
              <ResourceList>
                {list.map((h) => (
                  <ResourceRow
                    key={h.id}
                    name={h.name}
                    title={
                      <>
                        <TitleButton onClick={() => setHost(h)}>
                          <span className="font-mono text-[13px]">{h.name}</span>
                        </TitleButton>
                        {h.groups.map((g) => (
                          <Badge key={g}>{g}</Badge>
                        ))}
                        {!h.enabled && <Badge className="bg-transparent text-muted-foreground ring-1 ring-border ring-inset">Disabled</Badge>}
                      </>
                    }
                    onEdit={() => setHost(h)}
                    onDelete={() => api("DELETE", `/hosts/${h.id}`)}
                  />
                ))}
              </ResourceList>
            ) : (
              <Empty icon={Server} title="No hosts yet">
                Add the machines that jobs should run on.
              </Empty>
            )
          }
        </Loaded>
      </section>
      <section className="min-w-0">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-semibold">Groups</h2>
          <Button size="sm" variant="outline" onClick={() => setGroup("")}>
            <Plus /> Add group
          </Button>
        </div>
        {groups.length ? (
          <ResourceList>
            {groups.map((g) => (
              <li key={g} className="flex items-center justify-between gap-2 px-4 py-2">
                <TitleButton onClick={() => setGroup(g)}>{g}</TitleButton>
                <span className="flex items-center gap-1 text-xs text-muted-foreground">
                  {plural(count(g), "host")}
                  <Button variant="ghost" size="sm" onClick={() => setDeletingGroup(g)}>
                    Delete
                  </Button>
                </span>
              </li>
            ))}
          </ResourceList>
        ) : (
          <p className="text-muted-foreground">Groups let a playbook target some of the hosts, and give them shared variables.</p>
        )}
      </section>
      {host && <HostDialog inventory={inventory} host={host === "new" ? undefined : host} onClose={() => setHost(null)} />}
      {group !== null && <GroupDialog inventory={inventory} group={group || undefined} onClose={() => setGroup(null)} />}
      {deletingGroup && (
        <ConfirmDelete
          what={`group ${deletingGroup}`}
          detail="Its hosts stay in the inventory. The group's variables are lost."
          onDelete={() => {
            const { id, host_count: _, ...body } = inventory
            const { [deletingGroup]: __, ...rest } = inventory.group_vars
            return api("PUT", `/inventories/${id}`, { ...body, group_vars: rest })
          }}
          onClose={() => setDeletingGroup(null)}
        />
      )}
    </div>
  )
}

function ProjectInventory({ inventory }: { inventory: Inventory }) {
  const preview = useGet<{ name: string; groups: string[] }[]>(`/inventories/${inventory.id}/preview`)
  return (
    <>
      <h2 className="mb-3 font-semibold">Hosts found by Ansible</h2>
      {preview.error ? (
        <ErrorNote>{preview.error.message}</ErrorNote>
      ) : (
        <Loaded query={preview}>
          {(hosts) =>
            hosts.length ? (
              <ResourceList>
                {hosts.map((h) => (
                  <li key={h.name} className="flex flex-wrap items-center gap-2 px-4 py-2.5">
                    <span className="font-mono text-[13px]">{h.name}</span>
                    {h.groups.map((g) => (
                      <Badge key={g}>{g}</Badge>
                    ))}
                  </li>
                ))}
              </ResourceList>
            ) : (
              <p className="text-muted-foreground">This file has no hosts in it.</p>
            )
          }
        </Loaded>
      )}
    </>
  )
}

export function InventoryPage() {
  const { id } = useParams()
  const inventory = useGet<Inventory>(`/inventories/${id}`)
  const projects = useGet<Project[]>("/projects").data
  const [editing, setEditing] = useState(false)
  return (
    <Loaded query={inventory}>
      {(data) => (
        <Page
          title={
            <>
              <Link to="/inventories" className="text-muted-foreground hover:text-primary">
                Inventories
              </Link>
              <span className="mx-2 font-normal text-muted-foreground">/</span>
              {data.name}
            </>
          }
          description={
            data.source === "project" ? (
              <>
                From <span className="font-mono text-[13px]">{data.path}</span> in {projects?.find((p) => p.id === data.project_id)?.name}
              </>
            ) : (
              data.description
            )
          }
          actions={
            <Button variant="outline" onClick={() => setEditing(true)}>
              <Pencil /> Edit
            </Button>
          }
        >
          {data.source === "manual" ? <ManualInventory inventory={data} /> : <ProjectInventory inventory={data} />}
          {editing && <InventoryDialog inventory={data} onClose={() => setEditing(false)} />}
        </Page>
      )}
    </Loaded>
  )
}
