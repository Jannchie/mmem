import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { basename, join } from "node:path"

import { locate, safeName } from "./location.ts"
import { type Store } from "./store.ts"

/** A memory found in another tool's files, with where it goes in mmem. */
export type Found = {
  path: string
  text: string
  createdAt?: string
  source: string
  /** The file it came from. */
  from: string
}

export type ImportOptions = {
  space?: string
  home?: string
}

/**
 * Claude Code's auto memory: `~/.claude/projects/<project>/memory/*.md`, one memory per file. The
 * `description` in its frontmatter (the line Claude itself injects) becomes the title and the file's body
 * the rest. The project's directory comes from the `cwd` its session logs record, or from the project's
 * name when no log is left; memories of the home directory go to the space root.
 */
export function findClaude(options: ImportOptions = {}): Found[] {
  const home = options.home ?? homedir()
  const projects = join(home, ".claude", "projects")
  const found: Found[] = []
  for (const project of list(projects)) {
    const dir = join(projects, project, "memory")
    const files = list(dir).filter((name) => name.endsWith(".md") && name !== "MEMORY.md")
    if (files.length === 0) continue
    const path = pathFor(options.space, home, projectCwd(join(projects, project)), project)
    for (const name of files) {
      const from = join(dir, name)
      const { meta, body } = frontmatter(readFileSync(from, "utf8"))
      const title = meta.description ?? meta.name ?? basename(name, ".md")
      const text = body.trim() === "" ? title : `${title}\n\n${body.trim()}`
      found.push({
        path,
        text,
        createdAt: day(meta.modified) ?? day(statSync(from).mtime),
        source: "claude-code",
        from,
      })
    }
  }
  return found
}

/**
 * Codex memories: Markdown under `$CODEX_HOME/memories` or `memories_v2`. Codex documents the folders
 * but not their format, and does not scope them by project, so each list item (or paragraph) of each
 * Markdown file becomes one memory at the space root.
 */
export function findCodex(options: ImportOptions = {}): Found[] {
  const codexHome = process.env.CODEX_HOME ?? join(options.home ?? homedir(), ".codex")
  const root = locate({ space: options.space }).space
  const found: Found[] = []
  for (const folder of ["memories", "memories_v2"]) {
    for (const from of markdownFiles(join(codexHome, folder))) {
      const createdAt = day(statSync(from).mtime)
      for (const text of items(readFileSync(from, "utf8")))
        found.push({ path: root, text, createdAt, source: "codex", from })
    }
  }
  return found
}

/** Adds what was found; text already live at the same path is skipped, so importing again is harmless. */
export function importFound(store: Store, found: Found[]): { added: Found[]; skipped: Found[] } {
  const added: Found[] = []
  const skipped: Found[] = []
  for (const item of found) (store.add(item).duplicate ? skipped : added).push(item)
  return { added, skipped }
}

function pathFor(space: string | undefined, home: string, cwd: string | undefined, project: string): string {
  const dir = cwd ?? restoreDir(project)
  if (dir !== undefined) return locate({ space, cwd: dir, home }).path
  // No session log, and no such directory any more: the project's name is the best name there is.
  return `${locate({ space }).space}/${safeName(project)}`
}

/**
 * The directory a Claude Code project is named after, when it still exists. The name is the directory's
 * path with every character but letters and digits turned into `-`, so `C--Code-my-app` may be
 * `C:\Code\my-app` or `C:\Code\my\app`: only the disk can say. From the root down, each step takes
 * the entries whose own names, written the same way, continue the project's name. When two directories
 * fit the whole name there is no telling which it was, and none is given.
 */
export function restoreDir(project: string): string | undefined {
  const drive = /^([A-Za-z])--(.*)$/.exec(project)
  const root = drive !== null ? `${drive[1]}:\\` : project.startsWith("-") ? "/" : undefined
  if (root === undefined || !isDirectory(root)) return undefined
  const found: string[] = []
  descend(root, (drive !== null ? drive[2]! : project.slice(1)).toLowerCase(), 0, found)
  return found.length === 1 ? found[0] : undefined
}

function descend(dir: string, rest: string, depth: number, found: string[]) {
  if (rest === "") return void found.push(dir)
  if (depth > 64) return
  for (const name of entries(dir)) {
    const coded = name.replace(/[^a-zA-Z0-9]/g, "-").toLowerCase()
    if (rest !== coded && !rest.startsWith(`${coded}-`)) continue
    const path = join(dir, name)
    if (!isDirectory(path)) continue
    descend(path, rest === coded ? "" : rest.slice(coded.length + 1), depth + 1, found)
    if (found.length > 1) return
  }
}

function entries(dir: string): string[] {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/** The working directory recorded in the first session log of a Claude Code project. */
function projectCwd(dir: string): string | undefined {
  for (const name of list(dir).filter((name) => name.endsWith(".jsonl"))) {
    const match = /"cwd":"((?:[^"\\]|\\.)*)"/.exec(head(join(dir, name), 64 * 1024))
    if (match?.[1] !== undefined) return JSON.parse(`"${match[1]}"`)
  }
  return undefined
}

/** `key: value` lines between `---` fences, nested keys flattened; the rest is the body. */
function frontmatter(source: string): { meta: Record<string, string>; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(source)
  if (match === null) return { meta: {}, body: source }
  const meta: Record<string, string> = {}
  for (const line of match[1]!.split(/\r?\n/)) {
    const pair = /^\s*([\w-]+):\s*(.*?)\s*$/.exec(line)
    if (pair !== null && pair[2] !== "") meta[pair[1]!] = unquoted(pair[2]!)
  }
  return { meta, body: match[2]! }
}

/** A YAML scalar without its quotes: `\"` in double quotes and `''` in single ones are the quote itself. */
function unquoted(value: string): string {
  if (/^'.*'$/.test(value)) return value.slice(1, -1).replaceAll("''", "'")
  if (!/^".*"$/.test(value)) return value
  try {
    const parsed: unknown = JSON.parse(value)
    if (typeof parsed === "string") return parsed
  } catch {}
  return value.slice(1, -1)
}

/** List items as one memory each; paragraphs outside lists as one each; headings dropped. */
function items(markdown: string): string[] {
  const out: string[] = []
  let current: string[] = []
  const flush = () => {
    const text = current.join(" ").replace(/\s+/g, " ").trim()
    if (text !== "") out.push(text)
    current = []
  }
  for (const line of markdown.split(/\r?\n/)) {
    if (/^\s*$/.test(line) || /^\s*#/.test(line) || /^---\s*$/.test(line)) flush()
    else if (/^\s*(?:[-*+]|\d+\.)\s+/.test(line)) {
      flush()
      current.push(line.replace(/^\s*(?:[-*+]|\d+\.)\s+/, ""))
    } else current.push(line.trim())
  }
  flush()
  return out
}

function markdownFiles(dir: string): string[] {
  const files: string[] = []
  for (const name of list(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) files.push(...markdownFiles(path))
    else if (name.endsWith(".md")) files.push(path)
  }
  return files.sort()
}

function day(value: string | Date | undefined): string | undefined {
  if (value === undefined) return undefined
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return undefined
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function list(dir: string): string[] {
  return existsSync(dir) ? readdirSync(dir).sort() : []
}

function head(file: string, bytes: number): string {
  const fd = openSync(file, "r")
  try {
    const buffer = Buffer.alloc(bytes)
    return buffer.toString("utf8", 0, readSync(fd, buffer, 0, bytes, 0))
  } finally {
    closeSync(fd)
  }
}
