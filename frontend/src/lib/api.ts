import { QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"

export type Status = "queued" | "running" | "success" | "failed" | "cancelled" | "skipped"
export type PromptField =
  | "playbook"
  | "inventory_id"
  | "credential_ids"
  | "extra_vars"
  | "limit"
  | "job_tags"
  | "skip_tags"
  | "verbosity"
  | "check_mode"
export type QuestionType =
  | "text"
  | "textarea"
  | "password"
  | "choice"
  | "multichoice"
  | "integer"
  | "float"
  | "boolean"
export type Answer = string | number | boolean | string[] | null

export interface Question {
  variable: string
  label: string
  help: string
  type: QuestionType
  required: boolean
  default: Answer
  choices: string[]
  min: number | null
  max: number | null
}

export interface Edge {
  node: string
  on: "success" | "failure" | "always"
}

export interface WorkflowNode {
  id: string
  template_id: number
  after: Edge[]
  extra_vars: string
  limit: string
}

export interface TemplateInput {
  kind: "job" | "workflow"
  name: string
  description: string
  tag_ids: number[]
  project_id: number | null
  playbook: string
  inventory_id: number | null
  credential_ids: number[]
  extra_vars: string
  limit: string
  job_tags: string
  skip_tags: string
  verbosity: number
  check_mode: boolean
  become: boolean
  allow_parallel: boolean
  prompts: PromptField[]
  survey: Question[]
  nodes: WorkflowNode[]
}

export interface Template extends TemplateInput {
  id: number
  recent: { id: number; status: Status; started_at: string | null; finished_at: string | null }[]
}

export interface LaunchOptions {
  playbook?: string
  inventory_id?: number
  credential_ids?: number[]
  extra_vars?: string
  limit?: string
  job_tags?: string
  skip_tags?: string
  verbosity?: number
  check_mode?: boolean
  answers: Record<string, Answer>
}

export interface JobSummary {
  id: number
  kind: "job" | "workflow"
  name: string
  template_id: number | null
  parent_id: number | null
  status: Status
  launched_by: string
  created_at: string
  started_at: string | null
  finished_at: string | null
}

export interface NodeState {
  status: Status
  job_id?: number
  error?: string
}

export interface Job extends JobSummary {
  params: Partial<TemplateInput>
  variables: Record<string, unknown>
  node_states: Record<string, NodeState>
  recap: Record<string, Record<string, number>>
  revision: string
  error: string
}

export interface Project {
  id: number
  name: string
  description: string
  source: "git" | "local"
  url: string
  branch: string
  credential_id: number | null
  local_path: string
  update_on_launch: boolean
  status: "new" | "syncing" | "ready" | "failed"
  revision: string
  log: string
  synced_at: string | null
}

export interface Inventory {
  id: number
  name: string
  description: string
  source: "manual" | "project"
  project_id: number | null
  path: string
  variables: string
  group_vars: Record<string, string>
  host_count: number | null
}

export interface Host {
  id: number
  name: string
  groups: string[]
  variables: string
  enabled: boolean
}

export interface Credential {
  id: number
  name: string
  description: string
  kind: "machine" | "vault" | "git"
  inputs: Record<string, string>
  stored: string[]
}

export interface Schedule {
  id: number
  name: string
  template_id: number
  cron: string
  timezone: string
  enabled: boolean
  options: LaunchOptions
  hidden_answers: string[]
  summary: string
  next_run_at: string | null
  last_job_id: number | null
  last_result: string
}

export interface Tag {
  id: number
  name: string
}

export interface ApiToken {
  id: number
  name: string
  created_at: string
  last_used_at: string | null
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
  }
}

export async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  let response: Response
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers: { "Content-Type": "application/json", "X-Requested-With": "runsheet" },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    throw new ApiError(0, "Can't reach the Runsheet server")
  }
  if (response.status === 401 && path !== "/login") queryClient.setQueryData(["/me"], null)
  const text = await response.text()
  let data: unknown = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    // An error page from a proxy, for example.
  }
  if (!response.ok) {
    const detail = (data as { detail?: string } | null)?.detail
    throw new ApiError(response.status, detail ?? `The server answered with error ${response.status}`)
  }
  return data as T
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      queryFn: ({ queryKey }) => api("GET", queryKey[0] as string),
      retry: (count, error) => count < 2 && !(error instanceof ApiError && error.status >= 400 && error.status < 500),
      staleTime: 2000,
    },
  },
})

/** GET a path. The path is also the cache key. */
export function useGet<T>(path: string | null, refetchInterval?: number | ((data?: T) => number | false)) {
  return useQuery<T>({
    queryKey: [path],
    enabled: path !== null,
    refetchInterval:
      typeof refetchInterval === "function" ? (query) => refetchInterval(query.state.data) : refetchInterval,
  })
}

/** Run a change, then refresh what is on screen. Errors show as a toast unless `quiet`. */
export function useAction<Args = void, Result = unknown>(
  run: (args: Args) => Promise<Result>,
  options: { success?: string; quiet?: boolean; then?: (result: Result) => void } = {},
) {
  const client = useQueryClient()
  return useMutation<Result, Error, Args>({
    mutationFn: run,
    onSuccess: (result) => {
      client.invalidateQueries()
      if (options.success) toast.success(options.success)
      options.then?.(result)
    },
    onError: (error) => {
      if (!options.quiet) toast.error(error.message)
    },
  })
}

export const isActive = (status?: string) => status === "queued" || status === "running"
