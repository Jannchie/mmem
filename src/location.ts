import { readFileSync, realpathSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, join, resolve } from "node:path"

export const DEFAULT_SPACE = "default"

/**
 * Where a session stands. The space is a hard boundary the host sets and the model cannot leave; the
 * path below it says where in that space the session is: a persona, a workspace, both, or neither.
 */
export type Location = {
  /** The space: the first segments of every path this session can see or write. */
  space: string
  /** `space`, then the persona and the workspace when there are any. */
  path: string
}

export type Where = {
  space?: string
  persona?: string
  /**
   * The working directory. The home directory is no project, and neither is the root of a file system:
   * a session there stands at the persona or the space.
   */
  cwd?: string
  /** The home directory, when it is not the user's own. */
  home?: string
}

export function locate(where: Where = {}): Location {
  // Like MMEM_DB, the environment chooses for every host alike; what the caller passes wins.
  const space = normalizePath(where.space ?? process.env.MMEM_SPACE ?? "") || DEFAULT_SPACE
  const persona = where.persona ?? process.env.MMEM_PERSONA
  const segments = [space]
  if (persona?.trim()) segments.push(safeName(persona))
  const workspace = where.cwd?.trim() ? workspaceKey(where.cwd, where.home) : undefined
  if (workspace !== undefined) segments.push(workspace)
  return { space, path: segments.join("/") }
}

/** The location of a written path; its space is `space` when given, else the path's first segment. */
export function locationAt(path: string, space?: string): Location {
  const full = normalizePath(path) || DEFAULT_SPACE
  return { space: (space === undefined ? "" : normalizePath(space)) || full.split("/")[0]!, path: full }
}

/** The paths a session at `location` sees: its own and every ancestor up to the space, root first. */
export function visiblePaths(location: Location): string[] {
  const paths = [location.space]
  const rest = location.path.slice(location.space.length).split("/").filter(Boolean)
  let path = location.space
  for (const segment of rest) {
    path = `${path}/${segment}`
    paths.push(path)
  }
  return paths
}

/** A path written by a host or a user: segments made safe, empty ones dropped. */
export function normalizePath(path: string): string {
  return path
    .split(/[/\\]+/)
    .map((segment) => segment.trim())
    .filter((segment) => segment !== "")
    .map(safeName)
    .join("/")
}

/**
 * The directory a workspace's memory belongs to: the main worktree of the git repository containing
 * `cwd` (linked worktrees share it), or `cwd` itself outside git.
 */
function findProjectRoot(cwd: string): string {
  const start = resolve(cwd)
  let dir = start
  for (;;) {
    const dotGit = join(dir, ".git")
    const stat = statOrUndefined(dotGit)
    if (stat?.isDirectory()) return dir
    if (stat?.isFile()) return mainWorktree(dir, dotGit) ?? dir
    const parent = dirname(dir)
    if (parent === dir) return start
    dir = parent
  }
}

/**
 * The workspace's directory name, made safe as a path segment. None for the home directory, which is
 * where a person works on nothing in particular, nor for the root of a file system, which is where a
 * host starts what it has given no directory, and has no name. Two directories of one name are one
 * workspace.
 */
export function workspaceKey(cwd: string, home: string = homedir()): string | undefined {
  const root = findProjectRoot(cwd)
  return samePath(root, home) || dirname(root) === root ? undefined : safeName(basename(root))
}

/** One directory, however written: links, 8.3 names and case resolved where the disk can say. */
function samePath(a: string, b: string): boolean {
  const real = (path: string) => {
    try {
      return realpathSync.native(path)
    } catch {
      return resolve(path)
    }
  }
  return real(a).toLowerCase() === real(b).toLowerCase()
}

/** Lowercased, with whitespace, path separators and characters file systems refuse turned into `-`. */
export function safeName(name: string): string {
  const safe = name
    .toLowerCase()
    .replace(/[\s<>:"/\\|?*\u0000-\u001f]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
  return safe === "" ? "_" : safe
}

function mainWorktree(dir: string, dotGit: string): string | undefined {
  const match = /^gitdir:\s*(.+?)\s*$/m.exec(readText(dotGit))
  if (match?.[1] === undefined) return undefined
  const gitDir = resolve(dir, match[1])
  const commonDir = readText(join(gitDir, "commondir")).trim()
  // No commondir: a submodule, whose own directory is the project.
  if (commonDir === "") return undefined
  const common = resolve(gitDir, commonDir)
  return basename(common) === ".git" ? dirname(common) : undefined
}

function readText(path: string): string {
  try {
    return readFileSync(path, "utf8")
  } catch {
    return ""
  }
}

export function statOrUndefined(path: string) {
  try {
    return statSync(path)
  } catch {
    return undefined
  }
}
