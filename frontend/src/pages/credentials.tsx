import { KeyRound, Plus } from "lucide-react"
import { useState } from "react"

import { ResourceList, ResourceRow, TitleButton } from "@/components/resource-list"
import { Empty, Field, FormDialog, Loaded, Page, TextField } from "@/components/shared"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/input"
import { Select } from "@/components/ui/select"
import { type Credential, api, useGet } from "@/lib/api"

const KINDS = {
  machine: { label: "Machine", hint: "How to sign in to your hosts over SSH, and how to become root" },
  vault: { label: "Vault", hint: "A password that opens Ansible Vault files" },
  git: { label: "Git", hint: "Access to private repositories" },
}
const STORED: Record<string, string> = {
  password: "password",
  private_key: "private key",
  passphrase: "key passphrase",
  become_password: "become password",
  vault_password: "vault password",
  token: "token",
}

function CredentialDialog({ credential, onClose }: { credential?: Credential; onClose: () => void }) {
  const [form, setForm] = useState({
    name: credential?.name ?? "",
    description: credential?.description ?? "",
    kind: credential?.kind ?? ("machine" as Credential["kind"]),
    inputs: credential?.inputs ?? {},
    secrets: {} as Record<string, string>,
  })
  const set = (change: Partial<typeof form>) => setForm({ ...form, ...change })
  const input = (name: string) => ({
    value: form.inputs[name] ?? "",
    onChange: (value: string) => set({ inputs: { ...form.inputs, [name]: value } }),
  })
  const secret = (name: string) => {
    const saved = credential?.stored.includes(name)
    const cleared = form.secrets[name] === ""
    return {
      value: form.secrets[name] ?? "",
      placeholder: saved && !cleared ? "Saved. Type to replace it" : undefined,
      onChange: (value: string) => {
        // Emptying the box again means "keep what is saved"; the Clear button removes it.
        const { [name]: _, ...rest } = form.secrets
        set({ secrets: value ? { ...rest, [name]: value } : rest })
      },
      aside: saved && (
        <button
          type="button"
          className="text-xs text-muted-foreground hover:text-foreground hover:underline"
          onClick={() => {
            const { [name]: _, ...rest } = form.secrets
            set({ secrets: cleared ? rest : { ...rest, [name]: "" } })
          }}
        >
          {cleared ? "Will be removed. Undo" : "Clear"}
        </button>
      ),
    }
  }
  const password = { type: "password", autoComplete: "new-password" }
  const { onChange: changeKey, aside: keyAside, ...key } = secret("private_key")
  const keyFields = (
    <>
      <Field label="Private key" aside={keyAside}>
        {(id) => <Textarea id={id} {...key} onChange={(e) => changeKey(e.target.value)} spellCheck={false} autoComplete="off" className="max-h-40 font-mono text-xs" />}
      </Field>
      <TextField label="Key passphrase" {...password} {...secret("passphrase")} />
    </>
  )

  return (
    <FormDialog
      title={credential ? "Edit credential" : "New credential"}
      description="Secrets are stored encrypted and are never shown again."
      submit="Save"
      onSubmit={() => api(credential ? "PUT" : "POST", credential ? `/credentials/${credential.id}` : "/credentials", form)}
      onClose={onClose}
    >
      <Field label="Type" hint={KINDS[form.kind].hint}>
        {(id) => (
          <Select
            id={id}
            disabled={Boolean(credential)}
            value={form.kind}
            onChange={(v) => set({ kind: v as Credential["kind"], inputs: {}, secrets: {} })}
            options={Object.entries(KINDS).map(([value, { label }]) => ({ value, label }))}
          />
        )}
      </Field>
      <TextField label="Name" required value={form.name} onChange={(name) => set({ name })} autoFocus />
      <TextField label="Description" value={form.description} onChange={(description) => set({ description })} />
      {form.kind === "machine" && (
        <>
          <TextField label="Username" mono autoComplete="off" {...input("username")} />
          <TextField label="Password" {...password} {...secret("password")} />
          {keyFields}
          <div className="grid gap-5 sm:grid-cols-2">
            <TextField label="Become method" mono placeholder="sudo" {...input("become_method")} />
            <TextField label="Become user" mono placeholder="root" {...input("become_user")} />
          </div>
          <TextField label="Become password" {...password} {...secret("become_password")} />
        </>
      )}
      {form.kind === "vault" && (
        <>
          <TextField label="Vault password" required {...password} {...secret("vault_password")} />
          <TextField label="Vault ID" mono placeholder="default" hint="Only needed if you use more than one vault password" {...input("vault_id")} />
        </>
      )}
      {form.kind === "git" && (
        <>
          <TextField label="Access token" {...password} {...secret("token")} hint="For https:// URLs. On GitHub, a fine-grained token with read access to Contents is enough." />
          <TextField label="Username" mono autoComplete="off" {...input("username")} hint="Not needed for GitHub" />
          <p className="text-muted-foreground">For git@ URLs, use a deploy key instead of a token:</p>
          {keyFields}
        </>
      )}
    </FormDialog>
  )
}

export function CredentialsPage() {
  const credentials = useGet<Credential[]>("/credentials")
  const [editing, setEditing] = useState<Credential | "new" | null>(null)
  const add = (
    <Button onClick={() => setEditing("new")}>
      <Plus /> New credential
    </Button>
  )
  return (
    <Page title="Credentials" description="Keys and passwords for your hosts, vaults and private repositories." actions={add}>
      <Loaded query={credentials}>
        {(list) =>
          list.length ? (
            <ResourceList>
              {list.map((c) => (
                <ResourceRow
                  key={c.id}
                  name={c.name}
                  title={
                    <>
                      <TitleButton onClick={() => setEditing(c)}>{c.name}</TitleButton>
                      <Badge>{KINDS[c.kind].label}</Badge>
                    </>
                  }
                  detail={[c.description, c.inputs.username && `user ${c.inputs.username}`, c.stored.map((s) => STORED[s]).join(", ") + (c.stored.length ? " saved" : "")]
                    .filter(Boolean)
                    .join(" · ")}
                  onEdit={() => setEditing(c)}
                  onDelete={() => api("DELETE", `/credentials/${c.id}`)}
                />
              ))}
            </ResourceList>
          ) : (
            <Empty icon={KeyRound} title="No credentials yet" action={add}>
              Add an SSH key or password for your hosts, a vault password, or a token for private repositories.
            </Empty>
          )
        }
      </Loaded>
      {editing && <CredentialDialog credential={editing === "new" ? undefined : editing} onClose={() => setEditing(null)} />}
    </Page>
  )
}
