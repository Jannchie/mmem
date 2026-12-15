import type { TableRow, TableSort } from "@roku-ui/vue"

import { bodyLines, type Memory, titleOf } from "./api"

// The memories as the rows of an RTable: a path holds rows, a memory holds none. Keys say which is which.

export const folderKey = (path: string) => `f:${path}`
export const memoryKey = (id: string) => `m:${id}`
export const isFolderKey = (key: string) => key.startsWith("f:")
export const keyValue = (key: string) => key.slice(2)

/** `a/b/c` and what lies below it. */
export const isWithin = (path: string, root: string) =>
  root === "" || path === root || path.startsWith(`${root}/`)

/** `a/b/c` → `["a", "a/b", "a/b/c"]`. */
export function ancestry(path: string): string[] {
  const parts = path.split("/")
  return parts.map((_, i) => parts.slice(0, i + 1).join("/"))
}

export const parentOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "")

export interface MemoryNode extends TableRow {
  memory?: Memory
  path: string
  lines?: number
  /** What the columns show. Of a path: the recalls of everything below it, and the newest date written there. */
  id?: string
  recalled?: number
  written?: string
  children?: MemoryNode[]
}

type Folder = {
  path: string
  folders: Map<string, Folder>
  memories: Memory[]
  count: number
  /** Recalls of everything below, and the newest date written: what a path is ordered by. */
  recalled: number
  newest: string
}

const compare = (a: string | number, b: string | number) => (a < b ? -1 : a > b ? 1 : 0)

/**
 * The nodes under `root` ("" for all). Paths are made from the memories given, so a filter that leaves a
 * path empty leaves it out. Paths come first. Without a sort, paths go by name and the memories of a path
 * keep the order given; with one, siblings are ordered among siblings, a path by what lies below it.
 */
export function buildNodes(memories: Memory[], root: string, sort: TableSort | null = null): MemoryNode[] {
  const fresh = (path: string): Folder => ({
    path,
    folders: new Map(),
    memories: [],
    count: 0,
    recalled: 0,
    newest: "",
  })
  const top = fresh(root)
  for (const memory of memories) {
    if (!isWithin(memory.path, root)) continue
    const chain = [top]
    for (const path of ancestry(memory.path).filter((p) => p.length > root.length)) {
      const parent = chain.at(-1)!
      let next = parent.folders.get(path)
      if (next === undefined) {
        next = fresh(path)
        parent.folders.set(path, next)
      }
      chain.push(next)
    }
    for (const folder of chain) {
      folder.count++
      folder.recalled += memory.recallCount
      if (memory.createdAt > folder.newest) folder.newest = memory.createdAt
    }
    chain.at(-1)!.memories.push(memory)
  }
  const sign = sort?.dir === "descending" ? -1 : 1
  const folderValue = (folder: Folder) =>
    sort?.by === "recalled" ? folder.recalled : sort?.by === "written" ? folder.newest : folder.path
  const memoryValue = (memory: Memory) =>
    sort?.by === "id"
      ? memory.id
      : sort?.by === "recalled"
        ? memory.recallCount
        : sort?.by === "written"
          ? memory.createdAt
          : titleOf(memory.text).toLowerCase()
  // Ties keep the order given, so a column with many equal values still reads most relevant first.
  const byFolder = (a: Folder, b: Folder) =>
    sort === null
      ? compare(a.path, b.path)
      : sign * compare(folderValue(a), folderValue(b)) || compare(a.path, b.path)
  const byMemory = (a: Memory, b: Memory) =>
    sort === null ? 0 : sign * compare(memoryValue(a), memoryValue(b))
  const children = (folder: Folder): MemoryNode[] => [
    ...[...folder.folders.values()].sort(byFolder).map((child): MemoryNode => ({
      key: folderKey(child.path),
      label: child.path.split("/").at(-1)!,
      icon: "i-jannchie-folder",
      openIcon: "i-jannchie-folder-open",
      note: String(child.count),
      path: child.path,
      recalled: child.recalled || undefined,
      written: child.newest,
      children: children(child),
    })),
    ...[...folder.memories].sort(byMemory).map((memory): MemoryNode => ({
      key: memoryKey(memory.id),
      label: titleOf(memory.text),
      icon: "i-jannchie-file-text",
      muted: memory.endedAt !== undefined && memory.endedAt !== null,
      unselectable: memory.endedAt !== undefined && memory.endedAt !== null,
      memory,
      path: memory.path,
      lines: bodyLines(memory.text),
      id: memory.id,
      recalled: memory.recallCount,
      written: memory.createdAt,
    })),
  ]
  return children(top)
}

/** Every memory in the order the tree draws them with every path open. */
export function memoryOrder(nodes: readonly TableRow[]): string[] {
  return nodes.flatMap((node) => (node.children ? memoryOrder(node.children) : [keyValue(node.key)]))
}

/** The keys of every path at and below these nodes. */
export function folderKeys(nodes: readonly TableRow[]): string[] {
  return nodes.flatMap((node) => (node.children ? [node.key, ...folderKeys(node.children)] : []))
}

/** Every node by key. */
export function indexNodes(
  nodes: readonly MemoryNode[],
  into = new Map<string, MemoryNode>(),
): Map<string, MemoryNode> {
  for (const node of nodes) {
    into.set(node.key, node)
    if (node.children) indexNodes(node.children, into)
  }
  return into
}
