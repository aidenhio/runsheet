import { ChevronRight, History, RotateCw, Square, Trash2, Workflow } from "lucide-react"
import { type ReactNode, useEffect, useState } from "react"
import { Link, useNavigate, useParams } from "react-router"

import { JobOutput } from "@/components/job-output"
import { VERBOSITY } from "@/components/launch"
import { ConfirmDelete, Empty, ErrorNote, Loaded, Page, StatusLabel } from "@/components/shared"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Select } from "@/components/ui/select"
import { WorkflowGraph } from "@/components/workflow-graph"
import { type Credential, type Inventory, type Job, type JobSummary, type Project, type Template, api, isActive, queryClient, useAction, useGet } from "@/lib/api"
import { cn, dateTime, duration, timeAgo } from "@/lib/utils"

const PAGE = 50

/** Re-render every second while something is running, so durations tick. */
function useTick(active: boolean) {
  const [, tick] = useState(0)
  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(timer)
  }, [active])
}

export function JobsPage() {
  const [status, setStatus] = useState("all")
  const [limit, setLimit] = useState(PAGE)
  const jobs = useGet<JobSummary[]>(`/jobs?limit=${limit}${status === "all" ? "" : `&status=${status}`}`, 3000)
  useTick(jobs.data?.some((j) => isActive(j.status)) ?? false)
  return (
    <Page
      title="Jobs"
      description="Every run, newest first."
      actions={
        <Select
          aria-label="Filter by status"
          className="w-40"
          value={status}
          onChange={setStatus}
          options={[
            { value: "all", label: "Any status" },
            { value: "running", label: "Running" },
            { value: "queued", label: "Queued" },
            { value: "success", label: "Succeeded" },
            { value: "failed", label: "Failed" },
            { value: "cancelled", label: "Cancelled" },
          ]}
        />
      }
    >
      <Loaded query={jobs}>
        {(list) =>
          list.length ? (
            <>
              <div className="overflow-x-auto rounded-xl border bg-card">
                <table className="w-full text-left">
                  <thead className="border-b text-xs text-muted-foreground">
                    <tr className="[&>th]:px-4 [&>th]:py-2.5 [&>th]:font-medium">
                      <th>Status</th>
                      <th className="w-full">Job</th>
                      <th>Started by</th>
                      <th>Started</th>
                      <th className="text-right">Took</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {list.map((job) => (
                      <tr key={job.id} className="whitespace-nowrap [&>td]:px-4 [&>td]:py-2.5">
                        <td>
                          <StatusLabel status={job.status} />
                        </td>
                        <td>
                          <Link to={`/jobs/${job.id}`} className="font-medium hover:text-primary hover:underline">
                            {job.name}
                          </Link>
                          <span className="ml-2 text-xs text-muted-foreground tabular-nums">#{job.id}</span>
                          {job.kind === "workflow" && <Workflow className="ml-2 inline size-3.5 text-muted-foreground" aria-label="Workflow" />}
                        </td>
                        <td className="text-muted-foreground">{job.launched_by}</td>
                        <td className="text-muted-foreground" title={dateTime(job.started_at)}>
                          {job.started_at ? timeAgo(job.started_at) : ""}
                        </td>
                        <td className="text-right text-muted-foreground tabular-nums">{duration(job.started_at, job.finished_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {list.length === limit && limit < 200 && (
                <div className="mt-4 text-center">
                  <Button variant="outline" onClick={() => setLimit(limit + PAGE)}>
                    Show more
                  </Button>
                </div>
              )}
            </>
          ) : (
            <Empty icon={History} title={status === "all" ? "Nothing has run yet" : "No jobs with this status"}>
              Launch a template and its output will show up here.
            </Empty>
          )
        }
      </Loaded>
    </Page>
  )
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  if (children == null || children === "" || children === false) return null
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="break-words">{children}</dd>
    </div>
  )
}

const COUNTS = [
  ["ok", "text-success"],
  ["changed", "text-warning"],
  ["failed", "text-destructive"],
  ["unreachable", "text-destructive"],
  ["skipped", "text-muted-foreground"],
] as const

function HostSummary({ recap }: { recap: Job["recap"] }) {
  return (
    <Card className="overflow-hidden">
      <h2 className="border-b px-4 py-2.5 font-medium">Hosts</h2>
      <div className="max-h-72 overflow-y-auto">
        <ul className="divide-y">
          {Object.entries(recap).map(([host, counts]) => (
            <li key={host} className="px-4 py-2">
              <div className="truncate font-mono text-[13px]">{host}</div>
              <div className="flex flex-wrap gap-x-3 text-xs">
                {COUNTS.filter(([key]) => counts[key]).map(([key, color]) => (
                  <span key={key} className={color}>
                    {counts[key]} {key}
                  </span>
                ))}
              </div>
            </li>
          ))}
        </ul>
      </div>
    </Card>
  )
}

function Details({ job }: { job: Job }) {
  const projects = useGet<Project[]>("/projects").data
  const inventories = useGet<Inventory[]>("/inventories").data
  const credentials = useGet<Credential[]>("/credentials").data
  const p = job.params
  const variables = Object.entries(job.variables)
  return (
    <Card className="px-4 py-3">
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 lg:grid-cols-1">
        <Detail label="Started by">{job.launched_by}</Detail>
        <Detail label="Started">{dateTime(job.started_at)}</Detail>
        <Detail label="Project">
          {p.project_id && (
            <>
              {projects?.find((x) => x.id === p.project_id)?.name ?? "Deleted project"}
              {job.revision && <span className="ml-1.5 font-mono text-xs text-muted-foreground">{job.revision}</span>}
            </>
          )}
        </Detail>
        <Detail label="Playbook">{p.playbook && <span className="font-mono text-[13px]">{p.playbook}</span>}</Detail>
        <Detail label="Inventory">{inventories?.find((x) => x.id === p.inventory_id)?.name}</Detail>
        <Detail label="Limit">{p.limit && <span className="font-mono text-[13px]">{p.limit}</span>}</Detail>
        <Detail label="Credentials">{p.credential_ids?.map((id) => credentials?.find((c) => c.id === id)?.name ?? "deleted").join(", ")}</Detail>
        <Detail label="Playbook tags">{p.job_tags}</Detail>
        <Detail label="Skipped tags">{p.skip_tags}</Detail>
        <Detail label="Output detail">{p.verbosity ? VERBOSITY[p.verbosity].label : ""}</Detail>
        <Detail label="Check mode">{p.check_mode && "On, nothing was changed"}</Detail>
        {variables.length > 0 && (
          <div className="col-span-full min-w-0">
            <dt className="text-xs text-muted-foreground">Extra variables</dt>
            <dd className="mt-1 max-h-60 overflow-auto rounded-md bg-muted px-2.5 py-2 font-mono text-xs">
              {variables.map(([name, value]) => (
                <div key={name} className="break-words">
                  <span className="text-muted-foreground">{name}: </span>
                  {typeof value === "string" ? value : JSON.stringify(value)}
                </div>
              ))}
            </dd>
          </div>
        )}
      </dl>
    </Card>
  )
}

export function JobPage() {
  const { id } = useParams()
  const navigate = useNavigate()
  const [deleting, setDeleting] = useState(false)
  const job = useGet<Job>(`/jobs/${id}`, (data) => (!data || isActive(data.status) ? 1500 : false))
  const parent = useGet<Job>(job.data?.parent_id ? `/jobs/${job.data.parent_id}` : null)
  const templates = useGet<Template[]>(job.data?.kind === "workflow" ? "/templates" : null)
  const cancel = useAction(() => api("POST", `/jobs/${id}/cancel`))
  const relaunch = useAction(() => api<Job>("POST", `/jobs/${id}/relaunch`), { then: (made) => navigate(`/jobs/${made.id}`) })
  const active = isActive(job.data?.status)
  useTick(active)

  return (
    <Loaded query={job}>
      {(data) => (
        <Page
          className={cn("max-w-none", data.kind === "job" && "flex flex-col lg:h-dvh lg:min-h-[32rem]")}
          title={
            <>
              {parent.data && (
                <Link to={`/jobs/${parent.data.id}`} className="mb-1 flex items-center gap-1 text-sm font-medium tracking-normal text-muted-foreground hover:text-primary">
                  <Workflow className="size-3.5" /> {parent.data.name} #{parent.data.id} <ChevronRight className="size-3.5" />
                </Link>
              )}
              {data.template_id ? (
                <Link to={`/templates/${data.template_id}`} className="hover:text-primary hover:underline">
                  {data.name}
                </Link>
              ) : (
                data.name
              )}{" "}
              <span className="font-normal text-muted-foreground">#{data.id}</span>
            </>
          }
          description={
            <span className="flex items-center gap-3">
              <StatusLabel status={data.status} />
              {data.started_at && <span className="tabular-nums">{duration(data.started_at, data.finished_at)}</span>}
            </span>
          }
          actions={
            <>
              {active ? (
                <Button variant="outline" disabled={cancel.isPending} onClick={() => cancel.mutate()}>
                  <Square className="text-destructive" /> Cancel
                </Button>
              ) : (
                !data.parent_id && (
                  <Button variant="ghost" size="icon" aria-label="Delete job" title="Delete job" onClick={() => setDeleting(true)}>
                    <Trash2 />
                  </Button>
                )
              )}
              <Button variant="outline" disabled={relaunch.isPending} onClick={() => relaunch.mutate()} title="Run again with the same options">
                <RotateCw /> Run again
              </Button>
            </>
          }
        >
          {data.kind === "workflow" ? (
            <div className="grid gap-6 lg:grid-cols-[1fr_18rem]">
              <Card className="min-w-0 self-start p-6">
                <WorkflowGraph
                  nodes={data.params.nodes ?? []}
                  states={data.node_states}
                  names={(node) => templates.data?.find((t) => t.id === node.template_id)?.name ?? "Deleted template"}
                />
                {Object.entries(data.node_states).map(([node, state]) => state.error && <ErrorNote key={node}>{state.error}</ErrorNote>)}
              </Card>
              <Details job={data} />
            </div>
          ) : (
            <div className="grid min-h-0 flex-1 gap-6 lg:grid-cols-[1fr_18rem] lg:grid-rows-1">
              <div className="h-[70dvh] min-h-0 min-w-0 lg:h-auto">
                <JobOutput jobId={data.id} onFinished={() => queryClient.invalidateQueries()} />
              </div>
              <div className="flex min-w-0 flex-col gap-4 lg:overflow-y-auto">
                {data.error && <ErrorNote>{data.error}</ErrorNote>}
                {Object.keys(data.recap).length > 0 && <HostSummary recap={data.recap} />}
                <Details job={data} />
              </div>
            </div>
          )}
          {deleting && (
            <ConfirmDelete
              what={`job #${data.id}`}
              detail="This removes its output and details from the history."
              onDelete={async () => {
                await api("DELETE", `/jobs/${data.id}`)
                navigate("/jobs", { replace: true })
              }}
              onClose={() => setDeleting(false)}
            />
          )}
        </Page>
      )}
    </Loaded>
  )
}
