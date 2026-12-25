/** Building blocks used by several pages. */

import { Ban, Check, CircleDashed, Clock, LoaderCircle, type LucideIcon, X } from "lucide-react"
import { type ReactNode, useId, useState } from "react"

import { Button } from "@/components/ui/button"
import { Dialog, DialogBody, DialogClose, DialogContent, DialogFooter } from "@/components/ui/dialog"
import { Input, Textarea } from "@/components/ui/input"
import { Checkbox, Switch } from "@/components/ui/switch"
import { useAction } from "@/lib/api"
import { cn } from "@/lib/utils"

export function Page({
  title,
  description,
  actions,
  children,
  className,
}: {
  title: ReactNode
  description?: ReactNode
  actions?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <main className={cn("mx-auto w-full max-w-6xl px-4 py-6 sm:px-8 sm:py-8", className)}>
      <header className="mb-6 flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
          {description && <div className="mt-1 max-w-prose text-muted-foreground">{description}</div>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </header>
      {children}
    </main>
  )
}

export function Empty({ icon: Icon, title, children, action }: { icon: LucideIcon; title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center rounded-xl border border-dashed px-6 py-14 text-center">
      <Icon className="mb-3 size-6 text-muted-foreground" />
      <h2 className="font-medium">{title}</h2>
      <p className="mt-1 mb-4 max-w-sm text-muted-foreground">{children}</p>
      {action}
    </div>
  )
}

/** Shows a loading or error state until the data is there. */
export function Loaded<T>({ query, children }: { query: { data?: T; error: Error | null }; children: (data: T) => ReactNode }) {
  if (query.data !== undefined) return children(query.data)
  if (query.error) return <ErrorNote>{query.error.message}</ErrorNote>
  return (
    <div className="flex justify-center py-16 text-muted-foreground" role="status" aria-label="Loading">
      <LoaderCircle className="size-5 animate-spin" />
    </div>
  )
}

export function ErrorNote({ children }: { children: ReactNode }) {
  if (!children) return null
  return (
    <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/8 px-3 py-2 whitespace-pre-wrap text-destructive">
      {children}
    </div>
  )
}

// --- Status ---

const STATUS: Record<string, { label: string; icon: LucideIcon; text: string; bar: string }> = {
  queued: { label: "Queued", icon: Clock, text: "text-muted-foreground", bar: "bg-muted-foreground/40" },
  waiting: { label: "Waiting", icon: CircleDashed, text: "text-muted-foreground", bar: "bg-muted-foreground/40" },
  running: { label: "Running", icon: LoaderCircle, text: "text-primary", bar: "bg-primary animate-pulse" },
  syncing: { label: "Syncing", icon: LoaderCircle, text: "text-primary", bar: "bg-primary" },
  success: { label: "Succeeded", icon: Check, text: "text-success", bar: "bg-success" },
  ready: { label: "Ready", icon: Check, text: "text-success", bar: "bg-success" },
  failed: { label: "Failed", icon: X, text: "text-destructive", bar: "bg-destructive" },
  cancelled: { label: "Cancelled", icon: Ban, text: "text-warning", bar: "bg-warning" },
  skipped: { label: "Skipped", icon: CircleDashed, text: "text-muted-foreground", bar: "bg-muted-foreground/40" },
  new: { label: "Not synced", icon: CircleDashed, text: "text-muted-foreground", bar: "bg-muted-foreground/40" },
}

export const statusBar = (status: string) => STATUS[status].bar

export function StatusLabel({ status, iconOnly }: { status: string; iconOnly?: boolean }) {
  const { label, icon: Icon, text } = STATUS[status]
  const spinning = status === "running" || status === "syncing"
  return (
    <span className={cn("inline-flex items-center gap-1.5 font-medium whitespace-nowrap", text)} title={iconOnly ? label : undefined}>
      <Icon className={cn("size-4 shrink-0", spinning && "animate-spin")} aria-hidden />
      <span className={iconOnly ? "sr-only" : undefined}>{label}</span>
    </span>
  )
}

// --- Form fields ---

export function Field({
  label,
  hint,
  required,
  aside,
  children,
}: {
  label: ReactNode
  hint?: ReactNode
  required?: boolean
  aside?: ReactNode
  children: (id: string) => ReactNode
}) {
  const id = useId()
  return (
    <div className="grid min-w-0 content-start gap-1.5">
      <div className="flex min-h-5 items-center justify-between gap-3">
        <label htmlFor={id} className="font-medium">
          {label}
          {required && (
            <span className="text-destructive" title="Required">
              {" *"}
            </span>
          )}
        </label>
        {aside}
      </div>
      {children(id)}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  )
}

export function TextField({
  label,
  value,
  onChange,
  hint,
  aside,
  required,
  mono,
  ...props
}: {
  label: ReactNode
  value: string
  onChange: (value: string) => void
  hint?: ReactNode
  aside?: ReactNode
  required?: boolean
  mono?: boolean
  placeholder?: string
  type?: string
  autoFocus?: boolean
  autoComplete?: string
}) {
  return (
    <Field label={label} hint={hint} aside={aside} required={required}>
      {(id) => <Input id={id} value={value} onChange={(e) => onChange(e.target.value)} className={cn(mono && "font-mono text-[13px]")} {...props} />}
    </Field>
  )
}

export function YamlField({
  label,
  value,
  onChange,
  hint,
  aside,
  placeholder = "name: value",
}: {
  label: ReactNode
  value: string
  onChange: (value: string) => void
  hint?: ReactNode
  aside?: ReactNode
  placeholder?: string
}) {
  return (
    <Field label={label} hint={hint} aside={aside}>
      {(id) => (
        <Textarea
          id={id}
          value={value}
          placeholder={placeholder}
          spellCheck={false}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            // Tab indents, as it would in an editor. Shift+Tab still moves focus.
            if (e.key !== "Tab" || e.shiftKey) return
            e.preventDefault()
            e.currentTarget.setRangeText("  ", e.currentTarget.selectionStart, e.currentTarget.selectionEnd, "end")
            onChange(e.currentTarget.value)
          }}
          className="font-mono text-[13px]"
        />
      )}
    </Field>
  )
}

export function SwitchRow({
  label,
  hint,
  checked,
  onChange,
  aside,
}: {
  label: ReactNode
  hint?: ReactNode
  checked: boolean
  onChange: (value: boolean) => void
  aside?: ReactNode
}) {
  const id = useId()
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="flex items-start gap-3">
        <Switch id={id} checked={checked} onCheckedChange={onChange} />
        <label htmlFor={id}>
          <span className="font-medium">{label}</span>
          {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
        </label>
      </div>
      {aside}
    </div>
  )
}

/** Pick any number of options from a short list. */
export function Checklist<T extends string | number>({
  options,
  value,
  onChange,
  label,
  empty = "Nothing to choose from yet",
}: {
  options: { value: T; label: ReactNode }[]
  value: T[]
  onChange: (value: T[]) => void
  label: string
  empty?: ReactNode
}) {
  if (!options.length) return <p className="py-1.5 text-muted-foreground">{empty}</p>
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-2">
      {options.map((option) => {
        const checked = value.includes(option.value)
        return (
          <label
            key={option.value}
            className={cn(
              "inline-flex cursor-pointer items-center gap-2 rounded-md border px-2.5 py-1.5",
              checked ? "border-primary bg-primary/8" : "border-input bg-card hover:bg-accent",
            )}
          >
            <Checkbox
              checked={checked}
              onCheckedChange={() => onChange(checked ? value.filter((v) => v !== option.value) : [...value, option.value])}
            />
            {option.label}
          </label>
        )
      })}
    </div>
  )
}

/** A text field with a filtered list of suggestions. Anything can be typed. */
export function Combobox({
  value,
  onChange,
  options,
  placeholder,
  id,
  strict,
}: {
  value: string
  onChange: (value: string) => void
  options: string[]
  placeholder?: string
  id?: string
  /** Only accept values from the list. */
  strict?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<string | null>(null)
  const [active, setActive] = useState(-1)
  const listId = useId()
  const shown = options.filter((o) => !draft || o.toLowerCase().includes(draft.toLowerCase())).slice(0, 100)

  function pick(option: string) {
    onChange(option)
    close()
  }
  function close() {
    setOpen(false)
    setDraft(null)
    setActive(-1)
  }

  return (
    <div className="relative">
      <Input
        id={id}
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
        autoComplete="off"
        spellCheck={false}
        className="font-mono text-[13px]"
        placeholder={placeholder}
        value={draft ?? value}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        onBlur={close}
        onChange={(e) => {
          setDraft(e.target.value)
          setOpen(true)
          setActive(-1)
          if (!strict) onChange(e.target.value)
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault()
            setOpen(true)
            const step = e.key === "ArrowDown" ? 1 : -1
            setActive((a) => Math.max(0, Math.min(shown.length - 1, a + step)))
          } else if (e.key === "Enter" && open && shown[active]) {
            e.preventDefault()
            pick(shown[active])
          } else if (e.key === "Escape" && open) {
            e.preventDefault()
            e.stopPropagation()
            close()
          }
        }}
      />
      {open && shown.length > 0 && (
        <div id={listId} role="listbox" className="absolute top-full z-20 mt-1 max-h-60 w-full overflow-y-auto rounded-lg border bg-popover p-1 shadow-lg">
          {shown.map((option, index) => (
            <div
              key={option}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={option === value}
              ref={index === active ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}
              // Before blur, which would close the list first.
              onMouseDown={(e) => {
                e.preventDefault()
                pick(option)
              }}
              className={cn(
                "cursor-pointer truncate rounded-md px-2 py-1.5 font-mono text-[13px] hover:bg-accent",
                index === active && "bg-accent",
                option === value && "text-primary",
              )}
            >
              {option}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// --- Dialogs ---

/** A dialog around a form, with saving, errors and Enter to submit taken care of. */
export function FormDialog({
  title,
  description,
  submit,
  onSubmit,
  onClose,
  children,
  className,
}: {
  title: ReactNode
  description?: ReactNode
  submit: ReactNode
  onSubmit: () => Promise<unknown>
  onClose: () => void
  children: ReactNode
  className?: string
}) {
  const save = useAction(onSubmit, { quiet: true, then: onClose })
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent title={title} description={description} className={className}>
        <form
          noValidate
          className="flex min-h-0 flex-col"
          onSubmit={(e) => {
            e.preventDefault()
            e.stopPropagation()
            save.mutate()
          }}
        >
          <DialogBody>{children}</DialogBody>
          {save.error && (
            <div className="px-6 pb-4">
              <ErrorNote>{save.error.message}</ErrorNote>
            </div>
          )}
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="ghost">Cancel</Button>
            </DialogClose>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending && <LoaderCircle className="animate-spin" />}
              {submit}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function ConfirmDelete({ what, detail, onDelete, onClose }: { what: string; detail?: string; onDelete: () => Promise<unknown>; onClose: () => void }) {
  const remove = useAction(onDelete, { quiet: true, then: onClose })
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent title={`Delete ${what}?`} description={detail ?? "This can't be undone."}>
        {remove.error && (
          <DialogBody>
            <ErrorNote>{remove.error.message}</ErrorNote>
          </DialogBody>
        )}
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="ghost">Keep it</Button>
          </DialogClose>
          <Button variant="destructive" disabled={remove.isPending} onClick={() => remove.mutate()}>
            Delete
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
