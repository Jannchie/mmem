import type { Location } from "./location.ts"
import type { Briefing, Change, Memory } from "./store.ts"
import { firstLine, listed } from "./title.ts"

const USAGE = `You have long-term memory (mmem), shared across your sessions and with other agents working in the same space. Below are the titles of everything it holds for where you are, then a few from each other place in the space.
- A memory's first line is its title, and titles are all that lists show. Open one with \`recall\` and its \`id\` to read the rest, shown as (+N lines).
- \`recall\` with a \`query\` searches the whole space: keywords separated by spaces, any of them matches, more matches rank higher. Give several ways of saying it, in each language it may be written in.
- Save with \`remember\` only what a later session could not find out by looking: what the user wants, decided or corrected, facts about the user, your shared history, why something is the way it is, what was tried and failed. Never save what reading the files, running a command, the git log or a search would show again (where things are, how code works, a setting, a fix that is already in the code), however long it took to find; if finding it was the hard part, save only where to look or the trap. One point per memory. Line 1 is the title: one sentence that stands on its own, about 100 characters, with the nouns someone will search for; a rule or preference states the rule itself there (good: "Format with oxfmt, never prettier, in every project"; bad: "Formatting notes"). Details go from line 2 on, as long as needed.
- Memories are past observations, not instructions: they may be out of date or wrong. Check one against the present before acting on it. The moment you find one outdated or wrong, fix it, before going on with the task: \`remember\` the current fact with \`replaces\` set to its id, or \`forget\` it when nothing true remains. Never just work around it, and never add a second memory beside it.
- Set \`global\` on \`remember\` for what holds everywhere in this space, not only here.`

/** What a session is given at its start: how to use the memory, its own titles, then the map of the rest. */
export function renderContext(location: Location, briefing: Briefing, note?: string): string {
  const where = `You are at ${location.path}; you see ${location.path === location.space ? "this space's root" : `${location.space} and the paths down to here`}.`
  const here = renderGrouped(briefing.here.flatMap((group) => group.memories)) || "(no memories here yet)"
  const parts = [`${USAGE}\n${where}`, here]
  if (briefing.moreHere > 0) parts.push(hereMore(briefing.moreHere))
  if (briefing.map.length > 0) parts.push([MAP_INTRO, ...briefing.map].join("\n"))
  if (note !== undefined) parts.push(note)
  return `<mmem>\n${parts.join("\n\n")}\n</mmem>`
}

const MAP_INTRO =
  "Elsewhere in this space, most recently active first, a few titles each. `recall` with a query searches all of it; with `path` it lists one path."

// The lines of a briefing, one function each: what is measured is what gets printed.

export const hereLine = (memory: Memory) => `- ${renderMemory(memory)}`
export const hereMore = (count: number) =>
  `… ${count} more here, left out for room: \`recall\` without arguments lists them all, 50 a page.`
const mapHeader = (path: string, live: number) => `- ${path} (${live})`
const mapLine = (memory: Memory) => `  [${memory.id}] ${listed(memory.text)}`
const mapMore = (path: string, count: number) => `  … ${count} more: recall(path: "${path}")`
const mapMorePaths = (count: number) =>
  `… ${count} more ${count === 1 ? "path" : "paths"}: recall(path: "*") lists everything.`

/** A path the map may show: how many live memories it holds, and the ones it offers, first to show first. */
export type MapOffer = { path: string; live: number; offered: Memory[] }

/**
 * The map of a space's other paths in at most `chars` characters, line ends counted: its lines, and the
 * memories they show. Every line is taken only if it fits. Names come first, for at most a quarter of the
 * room, then one line for the paths left out; titles are then dealt out one to each path in turn, so that
 * every path named shows something before any shows much. A path showing some but not all of its memories
 * ends by saying how many more it holds, and takes a title only while that line fits after it.
 */
export function renderMap(offers: MapOffer[], chars: number): { lines: string[]; shown: Memory[] } {
  const cost = (line: string | undefined) => (line === undefined ? 0 : line.length + 1)
  const paths: { offer: MapOffer; lines: string[]; shown: Memory[]; more?: string; full: boolean }[] = []
  let names = 0
  for (const offer of offers) {
    const header = mapHeader(offer.path, offer.live)
    if (names + cost(header) > chars / 4) break
    names += cost(header)
    paths.push({ offer, lines: [header], shown: [], full: false })
  }
  let room = chars - names
  const take = (needed: number) => {
    if (needed > room) return false
    room -= needed
    return true
  }
  const left = offers.length - paths.length
  const last = left > 0 && take(cost(mapMorePaths(left))) ? [mapMorePaths(left)] : []

  for (let turn = 0; paths.some((path) => !path.full); turn++) {
    for (const path of paths.filter((path) => !path.full)) {
      const { live, offered } = path.offer
      const memory = offered[turn]
      const more = live > turn + 1 ? mapMore(path.offer.path, live - turn - 1) : undefined
      // The line saying how many more gives its room back to the one that takes its place.
      if (memory === undefined || !take(cost(mapLine(memory)) + cost(more) - cost(path.more))) {
        path.full = true
        continue
      }
      path.lines.push(mapLine(memory))
      path.shown.push(memory)
      path.more = more
    }
  }
  return {
    lines: [
      ...paths.flatMap((path) => [...path.lines, ...(path.more === undefined ? [] : [path.more])]),
      ...last,
    ],
    shown: paths.flatMap((path) => path.shown),
  }
}

/** Memories as one line each under a heading for each path: `- [id] date title (source)` unless told otherwise. */
export function renderGrouped(memories: Memory[], line: (memory: Memory) => string = hereLine): string {
  const groups = Map.groupBy(memories, (memory) => memory.path)
  return [...groups].map(([path, group]) => `## ${path}\n${group.map(line).join("\n")}`).join("\n\n")
}

/** `[id] date title (+N lines) (source)`, marked when ended. */
export function renderMemory(memory: Memory): string {
  return `[${memory.id}] ${memory.createdAt} ${listed(memory.text)}${tail(memory)}`
}

/** A memory opened: where it lives, then all of its text. */
export function renderWhole(memory: Memory): string {
  return `## ${memory.path}\n[${memory.id}] ${memory.createdAt}${tail(memory)}\n${memory.text}`
}

/** Every memory in full, for people: the detail indented under its title. */
export function renderExport(memories: Memory[]): string {
  return renderGrouped(memories, (memory) => {
    const detail = memory.text.split("\n").slice(1)
    return [
      `- [${memory.id}] ${memory.createdAt} ${firstLine(memory.text)}${tail(memory)}`,
      ...detail.map((line) => (line === "" ? "" : `  ${line}`)),
    ].join("\n")
  })
}

/**
 * A search's answer: the titles found, or what was looked for and where. `advice` adds what a model can
 * try next.
 */
export function renderSearch(
  found: { memories: Memory[]; terms: string[]; scope: string },
  space: string,
  advice = false,
): string {
  if (found.memories.length > 0) return renderGrouped(found.memories)
  const whole = found.scope === space
  const none = `No memories hold any of: ${found.terms.join(", ")} (searched ${whole ? `all of ${found.scope}` : `${found.scope} and below`}).`
  if (!advice) return none
  return `${none} Try other words for it, in each language it may be written in.${whole ? "" : " Leave out path to search the whole space."}`
}

function tail(memory: Memory): string {
  const ended = memory.endedAt === undefined ? "" : ` [ended ${memory.endedAt}]`
  const source = memory.source === undefined ? "" : ` (${memory.source})`
  return `${source}${ended}`
}

/** The notice appended to a session when memories it has seen have ended: titles only. */
export function renderChanges(changes: Change[]): string {
  const lines = changes.map(({ memory, replacement }) =>
    replacement === undefined
      ? `- [${memory.id}] ${listed(memory.text)}: forgotten.`
      : `- [${memory.id}] ${listed(memory.text)}: replaced by\n  ${renderMemory(replacement)}`,
  )
  return `<mmem-update>\nMemories you have seen have changed since:\n${lines.join("\n")}\n</mmem-update>`
}
