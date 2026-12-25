import { ArrowDown, ArrowUp, LoaderCircle, Play, Plus, Trash2 } from "lucide-react"
import { type ReactNode, useState } from "react"
import { Link, useNavigate, useParams, useSearchParams } from "react-router"

import { LaunchDialog, QuestionField, VERBOSITY, needsInput, useCredentialOptions, useInventoryOptions, usePlaybooks } from "@/components/launch"
import { Checklist, Combobox, ErrorNote, Field, Loaded, Page, SwitchRow, TextField, YamlField } from "@/components/shared"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Input, Textarea } from "@/components/ui/input"
import { Select } from "@/components/ui/select"
import { Checkbox } from "@/components/ui/switch"
import { WorkflowGraph } from "@/components/workflow-graph"
import {
  type Edge,
  type Job,
  type Project,
  type PromptField,
  type Question,
  type QuestionType,
  type Tag,
  type Template,
  type TemplateInput,
  type WorkflowNode,
  api,
  useAction,
  useGet,
} from "@/lib/api"

const BLANK: TemplateInput = {
  kind: "job",
  name: "",
  description: "",
  tag_ids: [],
  project_id: null,
  playbook: "",
  inventory_id: null,
  credential_ids: [],
  extra_vars: "",
  limit: "",
  job_tags: "",
  skip_tags: "",
  verbosity: 0,
  check_mode: false,
  become: false,
  allow_parallel: false,
  prompts: [],
  survey: [],
  nodes: [],
}

type Set = (change: Partial<TemplateInput>) => void

function Section({ title, description, children }: { title: string; description?: ReactNode; children: ReactNode }) {
  return (
    <Card className="grid gap-5 p-5 sm:p-6">
      <div>
        <h2 className="font-semibold">{title}</h2>
        {description && <p className="mt-0.5 max-w-prose text-muted-foreground">{description}</p>}
      </div>
      {children}
    </Card>
  )
}

function Prompt({ field, form, set }: { field: PromptField; form: TemplateInput; set: Set }) {
  const on = form.prompts.includes(field)
  return (
    <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
      <Checkbox className="size-3.5" checked={on} onCheckedChange={() => set({ prompts: on ? form.prompts.filter((p) => p !== field) : [...form.prompts, field] })} />
      Prompt on launch
    </label>
  )
}

function JobSections({ form, set }: { form: TemplateInput; set: Set }) {
  const projects = useGet<Project[]>("/projects").data ?? []
  const inventories = useInventoryOptions()
  const credentials = useCredentialOptions(["machine", "vault"])
  const files = usePlaybooks(form.project_id)
  const prompt = (field: PromptField) => <Prompt field={field} form={form} set={set} />

  return (
    <>
      <Section title="What to run">
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Project" required hint={!projects.length && <Link to="/projects" className="text-primary underline">Add a project first</Link>}>
            {(id) => (
              <Select
                id={id}
                value={form.project_id ? String(form.project_id) : ""}
                onChange={(v) => set({ project_id: Number(v), playbook: "" })}
                options={projects.map((p) => ({ value: String(p.id), label: p.name }))}
              />
            )}
          </Field>
          <Field label="Playbook" required aside={prompt("playbook")} hint={files.error ? files.error.message : form.project_id && files.data?.playbooks.length === 0 && "No playbooks found in this project. Check that it has synced."}>
            {(id) => <Combobox id={id} value={form.playbook} onChange={(playbook) => set({ playbook })} options={files.data?.playbooks ?? []} placeholder="site.yml" />}
          </Field>
          <Field label="Inventory" required aside={prompt("inventory_id")}>
            {(id) => <Select id={id} value={form.inventory_id ? String(form.inventory_id) : ""} onChange={(v) => set({ inventory_id: Number(v) })} options={inventories} />}
          </Field>
          <TextField label="Limit" mono value={form.limit} onChange={(limit) => set({ limit })} aside={prompt("limit")} placeholder="web:!web3" hint="Hosts or groups to run on. Blank means all of them." />
        </div>
        <Field label="Credentials" aside={prompt("credential_ids")}>
          {() => (
            <Checklist
              label="Credentials"
              options={credentials}
              value={form.credential_ids}
              onChange={(credential_ids) => set({ credential_ids })}
              empty={
                <>
                  None yet. <Link to="/credentials" className="text-primary underline">Add an SSH or vault credential</Link> if your hosts need one.
                </>
              }
            />
          )}
        </Field>
        <YamlField label="Extra variables" value={form.extra_vars} onChange={(extra_vars) => set({ extra_vars })} aside={prompt("extra_vars")} hint="YAML or JSON, passed to the playbook as extra_vars" />
      </Section>
      <Section title="Options">
        <div className="grid gap-5 sm:grid-cols-3">
          <TextField label="Playbook tags" mono value={form.job_tags} onChange={(job_tags) => set({ job_tags })} aside={prompt("job_tags")} placeholder="deploy,config" />
          <TextField label="Skip tags" mono value={form.skip_tags} onChange={(skip_tags) => set({ skip_tags })} aside={prompt("skip_tags")} />
          <Field label="Output detail" aside={prompt("verbosity")}>
            {(id) => <Select id={id} value={String(form.verbosity)} onChange={(v) => set({ verbosity: Number(v) })} options={VERBOSITY} />}
          </Field>
        </div>
        <SwitchRow label="Check mode" hint="Show what would change, without changing it" checked={form.check_mode} onChange={(check_mode) => set({ check_mode })} aside={prompt("check_mode")} />
        <SwitchRow label="Become" hint="Run tasks with raised privileges, such as sudo" checked={form.become} onChange={(become) => set({ become })} />
        <SwitchRow label="Allow several at once" hint="When off, a second launch waits for the first to finish" checked={form.allow_parallel} onChange={(allow_parallel) => set({ allow_parallel })} />
      </Section>
    </>
  )
}

const CONDITIONS = [
  { value: "success", label: "succeeds" },
  { value: "failure", label: "fails" },
  { value: "always", label: "ends, any result" },
]

function StepCard({ node, index, form, set, templates }: { node: WorkflowNode; index: number; form: TemplateInput; set: Set; templates: Template[] }) {
  const nameOf = (n: WorkflowNode) => templates.find((t) => t.id === n.template_id)?.name ?? "Not chosen yet"
  const change = (update: Partial<WorkflowNode>) => set({ nodes: form.nodes.map((n) => (n.id === node.id ? { ...n, ...update } : n)) })
  const others = form.nodes.filter((n) => n.id !== node.id)
  const free = others.filter((n) => !node.after.some((e) => e.node === n.id))
  const [more, setMore] = useState(Boolean(node.extra_vars || node.limit))
  const label = (n: WorkflowNode) => `${form.nodes.indexOf(n) + 1}. ${nameOf(n)}`

  return (
    <li className="grid gap-4 rounded-lg border p-4">
      <div className="flex items-center gap-3">
        <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-secondary text-xs font-medium">{index + 1}</span>
        <Select
          aria-label={`Template for step ${index + 1}`}
          value={node.template_id ? String(node.template_id) : ""}
          onChange={(v) => change({ template_id: Number(v) })}
          options={templates.map((t) => ({ value: String(t.id), label: t.name }))}
          placeholder="Choose a job template…"
        />
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Remove step ${index + 1}`}
          onClick={() => set({ nodes: others.map((n) => ({ ...n, after: n.after.filter((e) => e.node !== node.id) })) })}
        >
          <Trash2 />
        </Button>
      </div>
      <div className="grid gap-2 pl-9">
        {node.after.map((edge, i) => (
          <div key={edge.node} className="flex flex-wrap items-center gap-2">
            <span className="w-12 text-muted-foreground">{i === 0 ? "When" : "and"}</span>
            <Select
              aria-label="Step to wait for"
              className="w-56"
              value={edge.node}
              onChange={(v) => change({ after: node.after.map((e) => (e === edge ? { ...e, node: v } : e)) })}
              options={others.filter((n) => n.id === edge.node || free.includes(n)).map((n) => ({ value: n.id, label: label(n) }))}
            />
            <Select
              aria-label="Condition"
              className="w-44"
              value={edge.on}
              onChange={(v) => change({ after: node.after.map((e) => (e === edge ? { ...e, on: v as Edge["on"] } : e)) })}
              options={CONDITIONS}
            />
            <Button variant="ghost" size="icon-sm" aria-label="Remove condition" onClick={() => change({ after: node.after.filter((e) => e !== edge) })}>
              <Trash2 />
            </Button>
          </div>
        ))}
        {!node.after.length && <p className="text-muted-foreground">Starts right away</p>}
        <div className="flex flex-wrap gap-1">
          {free.length > 0 && (
            <Button variant="ghost" size="sm" className="-ml-3" onClick={() => change({ after: [...node.after, { node: free[0].id, on: "success" }] })}>
              <Plus /> Wait for {node.after.length ? "another" : "a"} step
            </Button>
          )}
          {!more && (
            <Button variant="ghost" size="sm" onClick={() => setMore(true)}>
              <Plus /> Variables or limit
            </Button>
          )}
        </div>
        {more && (
          <div className="grid gap-4 pt-1 sm:grid-cols-2">
            <YamlField label="Variables for this step" value={node.extra_vars} onChange={(extra_vars) => change({ extra_vars })} />
            <TextField label="Limit for this step" mono value={node.limit} onChange={(limit) => change({ limit })} />
          </div>
        )}
      </div>
    </li>
  )
}

function WorkflowSections({ form, set }: { form: TemplateInput; set: Set }) {
  const templates = (useGet<Template[]>("/templates").data ?? []).filter((t) => t.kind === "job")
  const inventories = useInventoryOptions()
  const prompt = (field: PromptField) => <Prompt field={field} form={form} set={set} />

  function add() {
    const last = form.nodes.at(-1)
    const node: WorkflowNode = {
      id: Math.random().toString(36).slice(2, 10),
      template_id: 0,
      after: last ? [{ node: last.id, on: "success" }] : [],
      extra_vars: "",
      limit: "",
    }
    set({ nodes: [...form.nodes, node] })
  }

  return (
    <>
      <Section title="Steps" description="Each step runs a job template. Steps that wait for the same thing run side by side.">
        {form.nodes.length > 1 && (
          <div className="rounded-lg bg-muted p-4">
            <WorkflowGraph nodes={form.nodes} names={(n) => templates.find((t) => t.id === n.template_id)?.name ?? "Not chosen yet"} />
          </div>
        )}
        <ol className="grid gap-3">
          {form.nodes.map((node, i) => (
            <StepCard key={node.id} node={node} index={i} form={form} set={set} templates={templates} />
          ))}
        </ol>
        <Button variant="outline" className="justify-self-start" onClick={add}>
          <Plus /> Add step
        </Button>
      </Section>
      <Section title="Options for every step" description="Leave these blank to let each step use its own template's settings.">
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Inventory" aside={prompt("inventory_id")}>
            {(id) => (
              <Select
                id={id}
                value={form.inventory_id ? String(form.inventory_id) : "own"}
                onChange={(v) => set({ inventory_id: v === "own" ? null : Number(v) })}
                options={[{ value: "own", label: "Each step's own" }, ...inventories]}
              />
            )}
          </Field>
          <TextField label="Limit" mono value={form.limit} onChange={(limit) => set({ limit })} aside={prompt("limit")} />
        </div>
        <YamlField label="Extra variables" value={form.extra_vars} onChange={(extra_vars) => set({ extra_vars })} aside={prompt("extra_vars")} hint="Passed to every step" />
      </Section>
    </>
  )
}

const TYPES: { value: QuestionType; label: string }[] = [
  { value: "text", label: "Text" },
  { value: "textarea", label: "Text area" },
  { value: "password", label: "Password" },
  { value: "choice", label: "Multiple choice, pick one" },
  { value: "multichoice", label: "Multiple choice, pick several" },
  { value: "integer", label: "Integer" },
  { value: "float", label: "Float" },
  { value: "boolean", label: "Yes or no" },
]

function QuestionCard({ question: q, index, form, set }: { question: Question; index: number; form: TemplateInput; set: Set }) {
  const change = (update: Partial<Question>) => set({ survey: form.survey.map((x, i) => (i === index ? { ...x, ...update } : x)) })
  const move = (by: number) => {
    const survey = [...form.survey]
    survey.splice(index + by, 0, ...survey.splice(index, 1))
    set({ survey })
  }
  const number = (text: string) => (text.trim() === "" || Number.isNaN(Number(text)) ? null : Number(text))
  const choices = q.type === "choice" || q.type === "multichoice"
  const numeric = q.type === "integer" || q.type === "float"

  return (
    <li className="grid gap-4 rounded-lg border p-4">
      <div className="flex items-center justify-between">
        <span className="font-medium text-muted-foreground">Question {index + 1}</span>
        <div className="flex">
          <Button variant="ghost" size="icon-sm" aria-label="Move up" disabled={index === 0} onClick={() => move(-1)}>
            <ArrowUp />
          </Button>
          <Button variant="ghost" size="icon-sm" aria-label="Move down" disabled={index === form.survey.length - 1} onClick={() => move(1)}>
            <ArrowDown />
          </Button>
          <Button variant="ghost" size="icon-sm" aria-label="Remove question" onClick={() => set({ survey: form.survey.filter((_, i) => i !== index) })}>
            <Trash2 />
          </Button>
        </div>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField label="Question" required value={q.label} onChange={(label) => change({ label })} placeholder="Which version?" />
        <TextField label="Variable" required mono value={q.variable} onChange={(variable) => change({ variable })} placeholder="app_version" />
        <Field label="Answer type">
          {(id) => <Select id={id} value={q.type} onChange={(v) => change({ type: v as QuestionType, default: null, min: null, max: null })} options={TYPES} />}
        </Field>
        <TextField label="Help text" value={q.help} onChange={(help) => change({ help })} />
        {numeric && (
          <Field label="Allowed range">
            {(id) => (
              <div className="flex items-center gap-2">
                <Input id={id} type="number" placeholder="Lowest" aria-label="Lowest" value={q.min ?? ""} onChange={(e) => change({ min: number(e.target.value) })} />
                <span className="text-muted-foreground">to</span>
                <Input type="number" placeholder="Highest" aria-label="Highest" value={q.max ?? ""} onChange={(e) => change({ max: number(e.target.value) })} />
              </div>
            )}
          </Field>
        )}
        {choices && (
          <Field label="Choices" required hint="One per line">
            {(id) => (
              <Textarea
                id={id}
                defaultValue={q.choices.join("\n")}
                onChange={(e) => {
                  const lines = e.target.value.split("\n").map((l) => l.trim())
                  change({ choices: [...new Set(lines.filter(Boolean))], default: null })
                }}
              />
            )}
          </Field>
        )}
        {q.type !== "password" && (
          <QuestionField question={{ ...q, label: "Default answer", help: "", required: false }} value={q.default ?? undefined} onChange={(value) => change({ default: value === "" ? null : value })} />
        )}
      </div>
      <SwitchRow label="Required" hint={q.required ? undefined : "If it's left blank, the variable isn't set"} checked={q.required} onChange={(required) => change({ required })} />
    </li>
  )
}

function SurveySection({ form, set }: { form: TemplateInput; set: Set }) {
  const add = () =>
    set({ survey: [...form.survey, { variable: "", label: "", help: "", type: "text", required: true, default: null, choices: [], min: null, max: null }] })
  return (
    <Section title="Survey" description="Questions to ask at launch. Each answer is passed to the playbook as an extra variable.">
      {form.survey.length > 0 && (
        <ol className="grid gap-3">
          {form.survey.map((q, i) => (
            // Text fields inside keep their own state, so the key follows the question's position.
            <QuestionCard key={`${i}-${form.survey.length}-${q.type}`} question={q} index={i} form={form} set={set} />
          ))}
        </ol>
      )}
      <Button variant="outline" className="justify-self-start" onClick={add}>
        <Plus /> Add question
      </Button>
    </Section>
  )
}

function Editor({ initial, id }: { initial: TemplateInput; id?: number }) {
  const [form, setForm] = useState(initial)
  const [launching, setLaunching] = useState<Template | null>(null)
  const tags = useGet<Tag[]>("/tags").data ?? []
  const navigate = useNavigate()
  const set: Set = (change) => setForm((f) => ({ ...f, ...change }))
  const save = useAction(
    async (launch: boolean) => {
      const saved = await api<Template>(id ? "PUT" : "POST", id ? `/templates/${id}` : "/templates", form)
      if (!launch) return navigate(-1)
      if (needsInput(saved)) {
        if (!id) navigate(`/templates/${saved.id}`, { replace: true })
        return setLaunching(saved)
      }
      const job = await api<Job>("POST", `/templates/${saved.id}/launch`, {})
      navigate(`/jobs/${job.id}`)
    },
    { quiet: true },
  )
  const noun = form.kind === "job" ? "job template" : "workflow"

  return (
    <Page className="max-w-4xl pb-28" title={id ? initial.name : `New ${noun}`}>
      <div className="grid gap-5">
        <Section title="Basics">
          <div className="grid gap-5 sm:grid-cols-2">
            <TextField label="Name" required value={form.name} onChange={(name) => set({ name })} autoFocus={!id} />
            <TextField label="Description" value={form.description} onChange={(description) => set({ description })} />
          </div>
          <Field label="Tags" hint="Puts it under these tabs on the templates page">
            {() => (
              <Checklist
                label="Tags"
                options={tags.map((t) => ({ value: t.id, label: t.name }))}
                value={form.tag_ids}
                onChange={(tag_ids) => set({ tag_ids })}
                empty="None yet. Add some with Edit tabs on the templates page."
              />
            )}
          </Field>
        </Section>
        {form.kind === "job" ? <JobSections form={form} set={set} /> : <WorkflowSections form={form} set={set} />}
        <SurveySection form={form} set={set} />
      </div>
      <div className="fixed inset-x-0 bottom-0 z-10 border-t bg-card md:left-56">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-end gap-2 px-4 py-3 sm:px-8">
          <div className="min-w-0 flex-1">
            <ErrorNote>{save.error?.message}</ErrorNote>
          </div>
          <Button variant="ghost" onClick={() => navigate(-1)}>
            Cancel
          </Button>
          <Button variant="outline" disabled={save.isPending} onClick={() => save.mutate(true)}>
            <Play /> Save and launch
          </Button>
          <Button disabled={save.isPending} onClick={() => save.mutate(false)}>
            {save.isPending && <LoaderCircle className="animate-spin" />} Save
          </Button>
        </div>
      </div>
      {launching && <LaunchDialog template={launching} onClose={() => setLaunching(null)} />}
    </Page>
  )
}

export function TemplateEditorPage() {
  const { id } = useParams()
  const [params] = useSearchParams()
  const template = useGet<Template>(id ? `/templates/${id}` : null)
  if (!id) {
    const tag = Number(params.get("tag"))
    return <Editor initial={{ ...BLANK, kind: params.get("kind") === "workflow" ? "workflow" : "job", tag_ids: tag ? [tag] : [] }} />
  }
  return (
    <Loaded query={template}>
      {({ id: templateId, recent: _, ...form }) => <Editor id={templateId} initial={form} />}
    </Loaded>
  )
}
