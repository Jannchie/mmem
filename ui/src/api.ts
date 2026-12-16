import { ref } from "vue"

import type { EventKind, Memory, Store } from "../../src/store.ts"

export type { EventKind, Memory }
export { bodyLines, titleOf } from "../../src/title.ts"
export type TreeRow = ReturnType<Store["tree"]>[number]
export type MemoryDetail = ReturnType<Store["history"]>
export type SessionRow = ReturnType<Store["sessions"]>[number]
export type SessionEvent = ReturnType<Store["sessionEvents"]>[number]
export type Stats = ReturnType<Store["stats"]>

// The link brings the token; it is kept for the tab and taken out of the address. Without one the address
// is left alone: it says which path and memory to show, also after a reload.
const given = new URLSearchParams(location.hash.slice(1)).get("token")
if (given) {
  sessionStorage.setItem("mmem-token", given)
  history.replaceState(null, "", location.pathname)
}
const token = given || (sessionStorage.getItem("mmem-token") ?? "")
export const hasToken = token !== ""

export const error = ref<string>()

/** The database revision, from every response: views reload when it moves, once, whoever moved it. */
export const rev = ref(0)

async function call<T>(path: string, body?: object): Promise<T> {
  const response = await fetch(`/api/${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "x-mmem-token": token, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = await response.json()
  if (!response.ok) {
    error.value = data?.error ?? `HTTP ${response.status}`
    throw new Error(error.value)
  }
  const header = Number(response.headers.get("x-mmem-rev"))
  if (header > rev.value) rev.value = header
  return data as T
}

const query = (params: Record<string, string | boolean | undefined>) =>
  new URLSearchParams(
    Object.entries(params).flatMap(([key, value]) =>
      value === undefined || value === false || value === "" ? [] : [[key, value === true ? "1" : value]],
    ),
  ).toString()

export const api = {
  rev: () => call<{ file: string }>("rev"),
  version: () => call<{ version: string; newer?: string }>("version"),
  tree: () => call<TreeRow[]>("tree"),
  memories: (params: { path?: string; scope?: string; q?: string; ended?: boolean; unused?: boolean }) =>
    call<Memory[]>(`memories?${query(params)}`),
  memory: (id: string) => call<MemoryDetail>(`memory?${query({ id })}`),
  preview: (path: string) => call<{ text: string }>(`preview?${query({ path })}`),
  sessions: () => call<SessionRow[]>("sessions"),
  session: (id: string) => call<SessionEvent[]>(`session?${query({ id })}`),
  stats: () => call<Stats>("stats"),
  supersede: (ids: string[], path: string, text: string) => call<Memory>("supersede", { ids, path, text }),
  move: (ids: string[], path: string) => call<Memory[]>("move", { ids, path }),
  forget: (ids: string[]) => call("forget", { ids }),
  restore: (id: string) => call("restore", { id }),
  purge: (ids: string[]) => call("purge", { ids }),
}

export function ago(iso?: string): string {
  if (iso === undefined || iso === null) return "—"
  const seconds = (Date.now() - new Date(iso).getTime()) / 1000
  if (seconds < 60) return "just now"
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`
  return `${Math.floor(seconds / 86400)}d ago`
}
