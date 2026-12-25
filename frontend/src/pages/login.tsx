import { useState } from "react"

import { Logo } from "@/app"
import { ErrorNote, TextField } from "@/components/shared"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { api, queryClient, useAction } from "@/lib/api"

export function LoginPage() {
  const [username, setUsername] = useState("")
  const [password, setPassword] = useState("")
  const login = useAction(() => api("POST", "/login", { username, password }), {
    quiet: true,
    then: (user) => queryClient.setQueryData(["/me"], user),
  })
  return (
    <main className="flex min-h-dvh items-center justify-center p-4">
      <Card className="w-full max-w-sm p-7">
        <h1 className="mb-6">
          <Logo />
          <span className="sr-only">: sign in</span>
        </h1>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault()
            login.mutate()
          }}
        >
          <TextField label="Username" value={username} onChange={setUsername} autoComplete="username" autoFocus />
          <TextField label="Password" type="password" value={password} onChange={setPassword} autoComplete="current-password" />
          <ErrorNote>{login.error?.message}</ErrorNote>
          <Button type="submit" disabled={login.isPending || !username || !password}>
            Sign in
          </Button>
        </form>
      </Card>
    </main>
  )
}
