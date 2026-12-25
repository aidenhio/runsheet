import { Copy, Plus } from "lucide-react"
import { type ReactNode, useState } from "react"
import { toast } from "sonner"

import { ConfirmDelete, ErrorNote, FormDialog, Loaded, Page, TextField } from "@/components/shared"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Dialog, DialogBody, DialogContent } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { type ApiToken, api, useAction, useGet } from "@/lib/api"
import { type Theme, setTheme, useTheme } from "@/lib/theme"
import { cn, timeAgo } from "@/lib/utils"

function Section({ title, description, children }: { title: string; description?: ReactNode; children: ReactNode }) {
  return (
    <Card className="p-6">
      <h2 className="font-semibold">{title}</h2>
      {description && <p className="mt-0.5 max-w-prose text-muted-foreground">{description}</p>}
      <div className="mt-4">{children}</div>
    </Card>
  )
}

function Password() {
  const [current, setCurrent] = useState("")
  const [next, setNext] = useState("")
  const save = useAction(() => api("POST", "/password", { current_password: current, new_password: next }), {
    quiet: true,
    success: "Password changed",
    then: () => {
      setCurrent("")
      setNext("")
    },
  })
  return (
    <form
      className="grid max-w-sm gap-4"
      onSubmit={(e) => {
        e.preventDefault()
        save.mutate()
      }}
    >
      <TextField label="Current password" type="password" autoComplete="current-password" value={current} onChange={setCurrent} />
      <TextField label="New password" type="password" autoComplete="new-password" value={next} onChange={setNext} hint="At least 8 characters" />
      <ErrorNote>{save.error?.message}</ErrorNote>
      <Button type="submit" className="justify-self-start" disabled={save.isPending || !current || next.length < 8}>
        Change password
      </Button>
    </form>
  )
}

function Tokens() {
  const tokens = useGet<ApiToken[]>("/tokens")
  const [naming, setNaming] = useState(false)
  const [name, setName] = useState("")
  const [made, setMade] = useState("")
  const [deleting, setDeleting] = useState<ApiToken | null>(null)
  return (
    <>
      <Loaded query={tokens}>
        {(list) =>
          list.length > 0 && (
            <ul className="mb-4 divide-y rounded-lg border">
              {list.map((token) => (
                <li key={token.id} className="flex items-center justify-between gap-4 px-4 py-2">
                  <span className="font-medium">{token.name}</span>
                  <span className="flex items-center gap-2 text-xs text-muted-foreground">
                    Last used {timeAgo(token.last_used_at)}
                    <Button variant="ghost" size="sm" onClick={() => setDeleting(token)}>
                      Delete
                    </Button>
                  </span>
                </li>
              ))}
            </ul>
          )
        }
      </Loaded>
      <Button variant="outline" onClick={() => setNaming(true)}>
        <Plus /> New token
      </Button>
      {naming && (
        <FormDialog
          title="New API token"
          submit="Create"
          onSubmit={async () => {
            setMade((await api<{ token: string }>("POST", "/tokens", { name })).token)
            setName("")
          }}
          onClose={() => setNaming(false)}
        >
          <TextField label="Name" required value={name} onChange={setName} placeholder="What will use it" autoFocus />
        </FormDialog>
      )}
      {made && (
        <Dialog open onOpenChange={(open) => !open && setMade("")}>
          <DialogContent title="Your new token" description="Copy it now. It won't be shown again.">
            <DialogBody>
              <div className="flex gap-2">
                <Input readOnly aria-label="Token" value={made} className="font-mono text-xs" onFocus={(e) => e.target.select()} />
                {/* Browsers only allow copying from a button on https or localhost. */}
                {navigator.clipboard && (
                  <Button
                    variant="outline"
                    onClick={async () => {
                      await navigator.clipboard.writeText(made)
                      toast.success("Copied")
                    }}
                  >
                    <Copy /> Copy
                  </Button>
                )}
              </div>
            </DialogBody>
          </DialogContent>
        </Dialog>
      )}
      {deleting && (
        <ConfirmDelete
          what={`token ${deleting.name}`}
          detail="Anything that uses it stops working at once."
          onDelete={() => api("DELETE", `/tokens/${deleting.id}`)}
          onClose={() => setDeleting(null)}
        />
      )}
    </>
  )
}

export function SettingsPage() {
  const theme = useTheme()
  return (
    <Page title="Settings" className="max-w-3xl">
      <div className="grid gap-5">
        <Section title="Appearance">
          <div role="radiogroup" aria-label="Theme" className="inline-flex rounded-lg border p-1">
            {(["light", "dark", "system"] as Theme[]).map((value) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={theme === value}
                onClick={() => setTheme(value)}
                className={cn("rounded-md px-3 py-1.5 font-medium capitalize", theme === value ? "bg-primary/12 text-primary" : "text-muted-foreground hover:text-foreground")}
              >
                {value}
              </button>
            ))}
          </div>
        </Section>
        <Section title="Password" description="Changing it signs out every other browser.">
          <Password />
        </Section>
        <Section
          title="API tokens"
          description={
            <>
              Everything this UI does is also in the API.{" "}
              <a href="/api/docs" target="_blank" rel="noreferrer" className="text-primary underline">
                Browse the API docs
              </a>
            </>
          }
        >
          <Tokens />
        </Section>
      </div>
    </Page>
  )
}
