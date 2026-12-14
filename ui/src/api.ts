import { ref } from "vue"

export type Memory = {
  id: string
  path: string
  text: string
  createdAt: string
  source?: string
  endedAt?: string
  endedBy?: string
  shownCount: number
  recallCount: number
  lastRecalledAt?: string
}

export type TreeRow = { path: string; live: number; ended: number }

export type MemoryDetail = {
  memory: Memory
  replacedBy?: Memory
  replaces: Memory[]
  events: { session: string; kind: string; at: string }[]
}

export type SessionRow = {
  id: string
  seenAt: string
  firstAt?: string
  shown: number
  recalled: number
  written: number
  ended: number
  notified: number
}

export type SessionEvent = {
  kind: string
  at: string
  memoryId: string
  text?: string
  path?: string
  endedAt?: string
}

const token =
  new URLSearchParams(location.hash.slice(1)).get("token") ?? sessionStorage.getItem("mmem-token") ?? ""
if (token !== "") {
  sessionStorage.setItem("mmem-token", token)
  history.replaceState(null, "", location.pathname)
}

export const error = ref<string>()

async function call<T>(method: "GET" | "POST", path: string, body?: object): Promise<T> {
  const response = await fetch(`/api/${path}`, {
    method,
    headers: { "x-mmem-token": token, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = await response.json()
  if (!response.ok) {
    error.value = data?.error ?? `HTTP ${response.status}`
    throw new Error(error.value)
  }
  return data as T
}

const query = (params: Record<string, string | boolean | undefined>) =>
  new URLSearchParams(
    Object.entries(params).flatMap(([key, value]) =>
      value === undefined || value === false || value === "" ? [] : [[key, value === true ? "1" : value]],
    ),
  ).toString()

export const api = {
  rev: () => call<{ rev: number; file: string }>("GET", "rev"),
  tree: () => call<TreeRow[]>("GET", "tree"),
  memories: (params: { path?: string; scope?: string; q?: string; ended?: boolean; unused?: boolean }) =>
    call<Memory[]>("GET", `memories?${query(params)}`),
  memory: (id: string) => call<MemoryDetail>("GET", `memory?${query({ id })}`),
  preview: (path: string) => call<{ text: string }>("GET", `preview?${query({ path })}`),
  sessions: () => call<SessionRow[]>("GET", "sessions"),
  session: (id: string) => call<SessionEvent[]>("GET", `session?${query({ id })}`),
  stats: () => call<any>("GET", "stats"),
  remember: (path: string, text: string) => call<Memory>("POST", "remember", { path, text }),
  supersede: (ids: string[], path: string, text: string) =>
    call<Memory>("POST", "supersede", { ids, path, text }),
  end: (ids: string[]) => call("POST", "end", { ids }),
  restore: (id: string) => call("POST", "restore", { id }),
  purge: (ids: string[]) => call("POST", "purge", { ids }),
}

export const hasToken = token !== ""

export function ago(iso?: string): string {
  if (iso === undefined || iso === null) return "—"
  const seconds = (Date.now() - new Date(iso).getTime()) / 1000
  if (seconds < 60) return "just now"
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`
  return `${Math.floor(seconds / 86400)}d ago`
}
