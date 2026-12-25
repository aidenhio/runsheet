import { CalendarClock, Plus } from "lucide-react"
import { useState } from "react"
import { Link } from "react-router"

import { LaunchFields, needsInput } from "@/components/launch"
import { ResourceList, ResourceRow, TitleButton } from "@/components/resource-list"
import { Combobox, Empty, Field, FormDialog, Loaded, Page, TextField } from "@/components/shared"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { type LaunchOptions, type Schedule, type Template, api, useAction, useGet } from "@/lib/api"
import { dateTime, timeAgo } from "@/lib/utils"

type Frequency = "minutes" | "hourly" | "daily" | "weekly" | "monthly" | "custom"
interface Timing {
  frequency: Frequency
  every: string
  minute: string
  time: string
  weekday: string
  day: string
  cron: string
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
const zones = ["UTC", ...Intl.supportedValuesOf("timeZone").filter((z) => z !== "UTC")]

/** Recognise the cron expressions that the simple form writes; anything else is "custom". */
function readCron(cron: string): Timing {
  const timing: Timing = { frequency: "custom", every: "15", minute: "0", time: "02:00", weekday: "1", day: "1", cron }
  let m: RegExpMatchArray | null
  const time = (minute: string, hour: string) => `${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`
  if ((m = cron.match(/^\*\/(\d+) \* \* \* \*$/))) return { ...timing, frequency: "minutes", every: m[1] }
  if ((m = cron.match(/^(\d+) \* \* \* \*$/))) return { ...timing, frequency: "hourly", minute: m[1] }
  if ((m = cron.match(/^(\d+) (\d+) \* \* \*$/))) return { ...timing, frequency: "daily", time: time(m[1], m[2]) }
  if ((m = cron.match(/^(\d+) (\d+) \* \* ([0-6])$/))) return { ...timing, frequency: "weekly", time: time(m[1], m[2]), weekday: m[3] }
  if ((m = cron.match(/^(\d+) (\d+) (\d+) \* \*$/))) return { ...timing, frequency: "monthly", time: time(m[1], m[2]), day: m[3] }
  return timing
}

function writeCron(t: Timing): string {
  const [hour, minute] = t.time.split(":").map(Number)
  switch (t.frequency) {
    case "minutes":
      return `*/${t.every} * * * *`
    case "hourly":
      return `${t.minute} * * * *`
    case "daily":
      return `${minute} ${hour} * * *`
    case "weekly":
      return `${minute} ${hour} * * ${t.weekday}`
    case "monthly":
      return `${minute} ${hour} ${t.day} * *`
    default:
      return t.cron
  }
}

function TimingFields({ timing: t, onChange }: { timing: Timing; onChange: (timing: Timing) => void }) {
  const set = (change: Partial<Timing>) => onChange({ ...t, ...change })
  const numbers = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => ({ value: String(from + i), label: String(from + i) }))
  return (
    <div className="grid gap-5 sm:grid-cols-2">
      <Field label="Repeats">
        {(id) => (
          <Select
            id={id}
            value={t.frequency}
            onChange={(v) => onChange({ ...t, cron: writeCron(t), frequency: v as Frequency })}
            options={[
              { value: "minutes", label: "Every few minutes" },
              { value: "hourly", label: "Every hour" },
              { value: "daily", label: "Every day" },
              { value: "weekly", label: "Every week" },
              { value: "monthly", label: "Every month" },
              { value: "custom", label: "Custom (cron)" },
            ]}
          />
        )}
      </Field>
      {t.frequency === "minutes" && (
        <Field label="Minutes between runs">
          {(id) => <Select id={id} value={t.every} onChange={(every) => set({ every })} options={[...new Set(["5", "10", "15", "20", "30", t.every])].map((n) => ({ value: n, label: n }))} />}
        </Field>
      )}
      {t.frequency === "hourly" && <Field label="Minutes past the hour">{(id) => <Select id={id} value={t.minute} onChange={(minute) => set({ minute })} options={numbers(0, 59)} />}</Field>}
      {t.frequency === "weekly" && (
        <Field label="On">{(id) => <Select id={id} value={t.weekday} onChange={(weekday) => set({ weekday })} options={WEEKDAYS.map((label, i) => ({ value: String(i), label }))} />}</Field>
      )}
      {t.frequency === "monthly" && (
        <Field label="On day" hint={Number(t.day) > 28 ? "Months without this day are skipped" : undefined}>
          {(id) => <Select id={id} value={t.day} onChange={(day) => set({ day })} options={numbers(1, 31)} />}
        </Field>
      )}
      {["daily", "weekly", "monthly"].includes(t.frequency) && (
        <Field label="At">{(id) => <Input id={id} type="time" value={t.time} onChange={(e) => e.target.value && set({ time: e.target.value })} />}</Field>
      )}
      {t.frequency === "custom" && <TextField label="Cron expression" mono value={t.cron} onChange={(cron) => set({ cron })} hint="minute hour day month weekday" />}
    </div>
  )
}

function ScheduleDialog({ schedule, templates, onClose }: { schedule?: Schedule; templates: Template[]; onClose: () => void }) {
  const [name, setName] = useState(schedule?.name ?? "")
  const [templateId, setTemplateId] = useState(schedule?.template_id ?? 0)
  const [timing, setTiming] = useState(readCron(schedule?.cron ?? "0 2 * * *"))
  const [timezone, setTimezone] = useState(schedule?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone)
  const [options, setOptions] = useState<LaunchOptions>(schedule?.options ?? { answers: {} })
  const template = templates.find((t) => t.id === templateId)
  return (
    <FormDialog
      title={schedule ? "Edit schedule" : "New schedule"}
      submit="Save"
      onSubmit={() => {
        if (!templateId) throw new Error("Template: choose what to run")
        const body = { name, template_id: templateId, cron: writeCron(timing), timezone, enabled: schedule?.enabled ?? true, options }
        return api(schedule ? "PUT" : "POST", schedule ? `/schedules/${schedule.id}` : "/schedules", body)
      }}
      onClose={onClose}
    >
      <TextField label="Name" required value={name} onChange={setName} autoFocus />
      <Field label="Template" required>
        {(id) => (
          <Select
            id={id}
            value={templateId ? String(templateId) : ""}
            onChange={(v) => {
              setTemplateId(Number(v))
              setOptions({ answers: {} })
            }}
            options={templates.map((t) => ({ value: String(t.id), label: t.kind === "workflow" ? `${t.name} (workflow)` : t.name }))}
          />
        )}
      </Field>
      <TimingFields timing={timing} onChange={setTiming} />
      <Field label="Time zone">{(id) => <Combobox id={id} strict value={timezone} onChange={setTimezone} options={zones} />}</Field>
      {template && needsInput(template) && (
        <div className="grid gap-5 border-t pt-5">
          <h3 className="font-semibold">Launch options</h3>
          <LaunchFields template={template} value={options} onChange={setOptions} savedAnswers={schedule?.template_id === templateId ? schedule.hidden_answers : []} />
        </div>
      )}
    </FormDialog>
  )
}

export function SchedulesPage() {
  const schedules = useGet<Schedule[]>("/schedules", 10000)
  const templates = useGet<Template[]>("/templates").data ?? []
  const [editing, setEditing] = useState<Schedule | "new" | null>(null)
  const toggle = useAction((id: number) => api("POST", `/schedules/${id}/toggle`))
  const add = (
    <Button onClick={() => setEditing("new")}>
      <Plus /> New schedule
    </Button>
  )
  return (
    <Page title="Schedules" description="Run job templates and workflows automatically." actions={add}>
      <Loaded query={schedules}>
        {(list) =>
          list.length ? (
            <ResourceList>
              {list.map((s) => (
                <ResourceRow
                  key={s.id}
                  name={s.name}
                  title={<TitleButton onClick={() => setEditing(s)}>{s.name}</TitleButton>}
                  detail={
                    <>
                      {s.summary} ({s.timezone}), runs{" "}
                      <Link to={`/templates/${s.template_id}`} className="text-foreground hover:text-primary hover:underline">
                        {templates.find((t) => t.id === s.template_id)?.name}
                      </Link>
                      {s.last_result && <span className="block text-warning">{s.last_result}</span>}
                    </>
                  }
                  meta={
                    <div className="text-xs text-muted-foreground">
                      <div title={dateTime(s.next_run_at)}>{s.enabled ? `Next run ${timeAgo(s.next_run_at)}` : "Paused"}</div>
                      {s.last_job_id && (
                        <Link to={`/jobs/${s.last_job_id}`} className="hover:text-primary hover:underline">
                          Last job #{s.last_job_id}
                        </Link>
                      )}
                    </div>
                  }
                  actions={<Switch aria-label={`${s.name} enabled`} checked={s.enabled} onCheckedChange={() => toggle.mutate(s.id)} className="mr-2" />}
                  onEdit={() => setEditing(s)}
                  onDelete={() => api("DELETE", `/schedules/${s.id}`)}
                />
              ))}
            </ResourceList>
          ) : (
            <Empty icon={CalendarClock} title="Nothing is scheduled" action={add}>
              Pick a template and how often it should run.
            </Empty>
          )
        }
      </Loaded>
      {editing && <ScheduleDialog schedule={editing === "new" ? undefined : editing} templates={templates} onClose={() => setEditing(null)} />}
    </Page>
  )
}
