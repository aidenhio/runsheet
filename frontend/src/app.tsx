import { CalendarClock, FolderGit2, History, KeyRound, LayoutList, LogOut, Menu, Moon, Server, Settings, Sun, X } from "lucide-react"
import { useEffect, useState } from "react"
import { Navigate, NavLink, Route, Routes, useLocation } from "react-router"
import { Toaster } from "sonner"

import { Empty, Loaded } from "@/components/shared"
import { Button } from "@/components/ui/button"
import { api, queryClient, useGet } from "@/lib/api"
import { setTheme, useIsDark } from "@/lib/theme"
import { cn } from "@/lib/utils"
import { CredentialsPage } from "@/pages/credentials"
import { InventoriesPage, InventoryPage } from "@/pages/inventories"
import { JobPage, JobsPage } from "@/pages/jobs"
import { LoginPage } from "@/pages/login"
import { ProjectsPage } from "@/pages/projects"
import { SchedulesPage } from "@/pages/schedules"
import { SettingsPage } from "@/pages/settings"
import { TemplateEditorPage } from "@/pages/template-editor"
import { TemplatesPage } from "@/pages/templates"

const NAV = [
  { to: "/templates", label: "Templates", icon: LayoutList },
  { to: "/jobs", label: "Jobs", icon: History },
  { to: "/schedules", label: "Schedules", icon: CalendarClock },
  { to: "/projects", label: "Projects", icon: FolderGit2 },
  { to: "/inventories", label: "Inventories", icon: Server },
  { to: "/credentials", label: "Credentials", icon: KeyRound },
]

const item = (active: boolean) =>
  cn(
    "flex h-9 items-center gap-2.5 rounded-md px-2.5 font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40 [&_svg]:size-4",
    active ? "bg-primary/12 text-primary" : "text-muted-foreground hover:bg-accent hover:text-foreground",
  )

export function Logo() {
  return (
    <span className="flex items-center gap-2.5 text-[15px] font-semibold tracking-tight">
      <svg viewBox="0 0 32 32" className="size-7" aria-hidden>
        <rect width="32" height="32" rx="7" className="fill-primary" />
        <g className="fill-primary-foreground">
          <rect x="7" y="8" width="12" height="3.5" rx="1.2" />
          <rect x="11" y="14.25" width="14" height="3.5" rx="1.2" />
          <rect x="7" y="20.5" width="8" height="3.5" rx="1.2" />
        </g>
      </svg>
      Runsheet
    </span>
  )
}

function Shell({ username }: { username: string }) {
  const [open, setOpen] = useState(false)
  const { pathname } = useLocation()
  const dark = useIsDark()
  useEffect(() => setOpen(false), [pathname])

  return (
    <div className="flex min-h-dvh flex-col md:flex-row">
      <div className="flex h-14 items-center justify-between border-b bg-card px-4 md:hidden">
        <Logo />
        <Button variant="ghost" size="icon" aria-label="Menu" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? <X /> : <Menu />}
        </Button>
      </div>
      <nav
        aria-label="Main"
        className={cn(
          "flex-col gap-0.5 border-b bg-card p-3 md:sticky md:top-0 md:flex md:h-dvh md:w-56 md:shrink-0 md:border-r md:border-b-0",
          open ? "flex" : "hidden",
        )}
      >
        <div className="hidden px-2 pt-1 pb-5 md:block">
          <Logo />
        </div>
        {NAV.map(({ to, label, icon: Icon }) => (
          <NavLink key={to} to={to} className={({ isActive }) => item(isActive)}>
            <Icon /> {label}
          </NavLink>
        ))}
        <div className="mt-auto flex flex-col gap-0.5 pt-4">
          <NavLink to="/settings" className={({ isActive }) => item(isActive)}>
            <Settings /> Settings
          </NavLink>
          <button type="button" className={item(false)} onClick={() => setTheme(dark ? "light" : "dark")}>
            {dark ? <Sun /> : <Moon />} {dark ? "Light mode" : "Dark mode"}
          </button>
          <button
            type="button"
            className={item(false)}
            onClick={async () => {
              await api("POST", "/logout")
              queryClient.setQueryData(["/me"], null)
              queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== "/me" })
            }}
          >
            <LogOut /> <span className="truncate">Sign out {username}</span>
          </button>
        </div>
      </nav>
      <div className="min-w-0 flex-1">
        <Routes>
          <Route path="/" element={<Navigate to="/templates" replace />} />
          <Route path="/templates" element={<TemplatesPage />} />
          <Route path="/templates/new" element={<TemplateEditorPage key="new" />} />
          <Route path="/templates/:id" element={<TemplateEditorPage key={pathname} />} />
          <Route path="/jobs" element={<JobsPage />} />
          <Route path="/jobs/:id" element={<JobPage key={pathname} />} />
          <Route path="/schedules" element={<SchedulesPage />} />
          <Route path="/projects" element={<ProjectsPage />} />
          <Route path="/inventories" element={<InventoriesPage />} />
          <Route path="/inventories/:id" element={<InventoryPage key={pathname} />} />
          <Route path="/credentials" element={<CredentialsPage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route
            path="*"
            element={
              <div className="p-8">
                <Empty icon={LayoutList} title="There is nothing at this address">
                  Use the menu to find your way back.
                </Empty>
              </div>
            }
          />
        </Routes>
      </div>
    </div>
  )
}

export function App() {
  const me = useGet<{ username: string } | null>("/me")
  const dark = useIsDark()
  const signedOut = me.data === null || (me.error && "status" in me.error && me.error.status === 401)
  return (
    <>
      {signedOut ? <LoginPage /> : <Loaded query={me}>{(user) => user && <Shell username={user.username} />}</Loaded>}
      <Toaster theme={dark ? "dark" : "light"} position="bottom-right" richColors closeButton />
    </>
  )
}
