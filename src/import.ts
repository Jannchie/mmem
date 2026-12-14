import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { basename, join, resolve } from "node:path"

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
  /** Claude Code: import each memory's whole body, not only its one-line description. */
  full?: boolean
}

/**
 * Claude Code's auto memory: `~/.claude/projects/<project>/memory/*.md`, one memory per file with a
 * `description` in its frontmatter (the line Claude itself injects). The project's directory comes from
 * the `cwd` its session logs record; memories of the home directory go to the space root.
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
      const summary = meta.description ?? meta.name ?? basename(name, ".md")
      const text = options.full === true && body.trim() !== "" ? `${summary}\n\n${body.trim()}` : summary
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
  if (cwd !== undefined && resolve(cwd).toLowerCase() === resolve(home).toLowerCase())
    return locate({ space }).space
  if (cwd !== undefined) return locate({ space, cwd }).path
  // No session log left to say where it was: the encoded directory name is the best name there is.
  return `${locate({ space }).space}/${safeName(project)}`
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
    if (pair !== null && pair[2] !== "") meta[pair[1]!] = pair[2]!.replace(/^(["'])(.*)\1$/, "$2")
  }
  return { meta, body: match[2]! }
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
