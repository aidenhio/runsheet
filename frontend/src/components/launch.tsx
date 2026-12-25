/** Everything about launch options: the prompt fields, survey questions and the launch dialog. */

import { Play } from "lucide-react"
import { type ReactNode, useState } from "react"
import { useNavigate } from "react-router"

import { Checklist, Combobox, Field, FormDialog, SwitchRow, TextField, YamlField } from "@/components/shared"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/input"
import { Select } from "@/components/ui/select"
import { type Answer, type Credential, type Inventory, type Job, type LaunchOptions, type Question, type Template, api, useAction, useGet } from "@/lib/api"

export const VERBOSITY = ["Normal", "Verbose (-v)", "More verbose (-vv)", "Debug (-vvv)", "Connection debug (-vvvv)", "Everything (-vvvvv)"].map(
  (label, value) => ({ value: String(value), label }),
)

export function useInventoryOptions() {
  return (useGet<Inventory[]>("/inventories").data ?? []).map((i) => ({ value: String(i.id), label: i.name }))
}

export function useCredentialOptions(kinds: Credential["kind"][]) {
  const names = { machine: "machine", vault: "vault", git: "git" }
  return (useGet<Credential[]>("/credentials").data ?? [])
    .filter((c) => kinds.includes(c.kind))
    .map((c) => ({
      value: c.id,
      label: (
        <>
          {c.name} <span className="text-xs text-muted-foreground">{names[c.kind]}</span>
        </>
      ),
    }))
}

export function usePlaybooks(projectId: number | null) {
  return useGet<{ playbooks: string[]; inventories: string[] }>(projectId ? `/projects/${projectId}/files` : null)
}

export const needsInput = (template: Template) => template.prompts.length > 0 || template.survey.length > 0

/** One survey question. `value` is undefined until the person changes it. */
export function QuestionField({ question: q, value, onChange, saved }: { question: Question; value: Answer | undefined; onChange: (value: Answer) => void; saved?: boolean }) {
  const current = value === undefined ? q.default : value
  const text = current == null ? "" : String(current)
  const range = [q.min != null && `at least ${q.min}`, q.max != null && `at most ${q.max}`].filter(Boolean).join(", ")
  const hint: ReactNode = [q.help, range && `Must be ${range}.`].filter(Boolean).join(" ") || undefined
  const common = { label: q.label, hint, required: q.required }

  switch (q.type) {
    case "textarea":
      return <Field {...common}>{(id) => <Textarea id={id} value={text} onChange={(e) => onChange(e.target.value)} />}</Field>
    case "password":
      return (
        <TextField
          {...common}
          type="password"
          autoComplete="new-password"
          placeholder={saved ? "Saved. Type to replace it" : undefined}
          value={text}
          onChange={onChange}
        />
      )
    case "choice":
      return (
        <Field {...common}>
          {(id) => (
            <Select
              id={id}
              value={text || (q.required ? "" : "none:")}
              onChange={(v) => onChange(v === "none:" ? "" : v)}
              options={[...(q.required ? [] : [{ value: "none:", label: "None" }]), ...q.choices.map((c) => ({ value: c, label: c }))]}
            />
          )}
        </Field>
      )
    case "multichoice":
      return (
        <Field {...common}>
          {() => (
            <Checklist
              label={q.label}
              options={q.choices.map((c) => ({ value: c, label: c }))}
              value={Array.isArray(current) ? current : []}
              onChange={onChange}
            />
          )}
        </Field>
      )
    case "boolean":
      return (
        <Field {...common}>
          {(id) => (
            <Select
              id={id}
              value={text || (q.required ? "" : "none:")}
              onChange={(v) => onChange(v === "none:" ? "" : v === "true")}
              options={[
                ...(q.required ? [] : [{ value: "none:", label: "Not set" }]),
                { value: "true", label: "Yes" },
                { value: "false", label: "No" },
              ]}
            />
          )}
        </Field>
      )
    default:
      return (
        <Field {...common}>
          {(id) => (
            <input
              id={id}
              value={text}
              inputMode={q.type === "integer" ? "numeric" : q.type === "float" ? "decimal" : undefined}
              onChange={(e) => onChange(e.target.value)}
              className="h-9 w-full rounded-md border border-input bg-card px-3 outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/30"
            />
          )}
        </Field>
      )
  }
}

/** The fields a template asks for at launch. Only what the person changes ends up in `value`. */
export function LaunchFields({ template, value, onChange, savedAnswers = [] }: { template: Template; value: LaunchOptions; onChange: (value: LaunchOptions) => void; savedAnswers?: string[] }) {
  const inventories = useInventoryOptions()
  const credentials = useCredentialOptions(["machine", "vault"])
  const asks = (field: string) => template.prompts.some((p) => p === field)
  const files = usePlaybooks(asks("playbook") ? template.project_id : null)
  const set = (change: Partial<LaunchOptions>) => onChange({ ...value, ...change })
  const inventory = value.inventory_id ?? template.inventory_id

  return (
    <>
      {template.survey.map((q) => (
        <QuestionField
          key={q.variable}
          question={q}
          value={value.answers[q.variable]}
          saved={savedAnswers.includes(q.variable)}
          onChange={(answer) => set({ answers: { ...value.answers, [q.variable]: answer } })}
        />
      ))}
      {asks("playbook") && (
        <Field label="Playbook">
          {(id) => <Combobox id={id} value={value.playbook ?? template.playbook} onChange={(playbook) => set({ playbook })} options={files.data?.playbooks ?? []} />}
        </Field>
      )}
      {asks("inventory_id") && (
        <Field label="Inventory" hint={template.kind === "workflow" ? "Used for every step. Leave unset to use each step's own." : undefined}>
          {(id) => <Select id={id} value={inventory ? String(inventory) : ""} onChange={(v) => set({ inventory_id: Number(v) })} options={inventories} />}
        </Field>
      )}
      {asks("limit") && (
        <TextField label="Limit" mono value={value.limit ?? template.limit} onChange={(limit) => set({ limit })} placeholder="web:!web3" hint="Hosts or groups to run on. Blank means all of them." />
      )}
      {asks("credential_ids") && (
        <Field label="Credentials">
          {() => <Checklist label="Credentials" options={credentials} value={value.credential_ids ?? template.credential_ids} onChange={(credential_ids) => set({ credential_ids })} />}
        </Field>
      )}
      {asks("extra_vars") && (
        <div className="grid gap-2">
          <YamlField
            label="Extra variables"
            value={value.extra_vars ?? ""}
            onChange={(extra_vars) => set({ extra_vars })}
            hint={template.extra_vars.trim() ? "These are added to the template's own variables, and win where both set the same one:" : "YAML or JSON"}
          />
          {template.extra_vars.trim() && <pre className="max-h-32 overflow-auto rounded-md bg-muted px-3 py-2 font-mono text-xs">{template.extra_vars}</pre>}
        </div>
      )}
      {asks("job_tags") && <TextField label="Playbook tags" mono value={value.job_tags ?? template.job_tags} onChange={(job_tags) => set({ job_tags })} placeholder="deploy,config" />}
      {asks("skip_tags") && <TextField label="Skip tags" mono value={value.skip_tags ?? template.skip_tags} onChange={(skip_tags) => set({ skip_tags })} />}
      {asks("verbosity") && (
        <Field label="Output detail">
          {(id) => <Select id={id} value={String(value.verbosity ?? template.verbosity)} onChange={(v) => set({ verbosity: Number(v) })} options={VERBOSITY} />}
        </Field>
      )}
      {asks("check_mode") && (
        <SwitchRow label="Check mode" hint="Show what would change, without changing it" checked={value.check_mode ?? template.check_mode} onChange={(check_mode) => set({ check_mode })} />
      )}
    </>
  )
}

export function LaunchDialog({ template, onClose }: { template: Template; onClose: () => void }) {
  const [options, setOptions] = useState<LaunchOptions>({ answers: {} })
  const navigate = useNavigate()
  return (
    <FormDialog
      title={`Launch ${template.name}`}
      description={template.description || undefined}
      submit={
        <>
          <Play /> Launch
        </>
      }
      onSubmit={async () => {
        const job = await api<Job>("POST", `/templates/${template.id}/launch`, options)
        navigate(`/jobs/${job.id}`)
      }}
      onClose={onClose}
    >
      <LaunchFields template={template} value={options} onChange={setOptions} />
    </FormDialog>
  )
}

/** Launches straight away, or asks first when the template has prompts or a survey. */
export function LaunchButton({ template, variant = "outline", size = "sm" }: { template: Template; variant?: "outline" | "default"; size?: "sm" | "default" }) {
  const [asking, setAsking] = useState(false)
  const navigate = useNavigate()
  const launch = useAction(() => api<Job>("POST", `/templates/${template.id}/launch`, {}), {
    then: (job) => navigate(`/jobs/${job.id}`),
  })
  return (
    <>
      <Button variant={variant} size={size} disabled={launch.isPending} onClick={() => (needsInput(template) ? setAsking(true) : launch.mutate())}>
        <Play className={variant === "outline" ? "text-primary" : undefined} /> Launch
      </Button>
      {asking && <LaunchDialog template={template} onClose={() => setAsking(false)} />}
    </>
  )
}
