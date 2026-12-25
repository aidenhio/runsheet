import { useSyncExternalStore } from "react"

export type Theme = "light" | "dark" | "system"

const media = matchMedia("(prefers-color-scheme: dark)")
const listeners = new Set<() => void>()

const read = () => (localStorage.getItem("theme") as Theme | null) ?? "system"

function apply() {
  const dark = read() === "dark" || (read() === "system" && media.matches)
  document.documentElement.classList.toggle("dark", dark)
  for (const listener of listeners) listener()
}
media.addEventListener("change", apply)

export function setTheme(theme: Theme) {
  localStorage.setItem("theme", theme)
  apply()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export const useTheme = () => useSyncExternalStore(subscribe, read)
export const useIsDark = () => useSyncExternalStore(subscribe, () => document.documentElement.classList.contains("dark"))
