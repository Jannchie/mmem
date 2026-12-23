import { randomBytes } from "node:crypto"
import { existsSync, mkdirSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import type { DatabaseSync, StatementSync } from "node:sqlite"

import { type Location, normalizePath, visiblePaths } from "./location.ts"
import { hereLine, hereMore, MAP_INTRO, type MapOffer, renderContext, renderMap } from "./render.ts"
import { firstLine, searchTerms, termMatcher } from "./title.ts"

export type Memory = {
  id: string
  path: string
  /** The title on the first line, then any detail. */
  text: string
  /** `YYYY-MM-DD`, local. */
  createdAt: string
  source?: string
  endedAt?: string
  /** The id of the memory that replaced this one, or `forget`. */
  endedBy?: string
  shownCount: number
  recallCount: number
  lastRecalledAt?: string
}

/** What happened to a memory, as seen from one session. */
export type EventKind =
  | "shown"
  | "recalled"
  | "opened"
  | "similar"
  | "notified"
  | "written"
  | "replaced"
  | "forgotten"

/** Kinds after which the model has the memory's title in its context. */
const SEEN: EventKind[] = ["shown", "recalled", "opened", "similar", "notified", "written"]

/** Kinds after which it has all of the memory, not only the title. */
const READ_WHOLE: EventKind[] = ["opened", "written"]

/** Kinds that count as a use of the memory: it was opened, or came among the best matches of a search. */
const USED: EventKind[] = ["recalled", "opened"]

export type Change = {
  memory: Memory
  /** The memory that now stands in its place, following any chain of replacements; none when forgotten. */
  replacement?: Memory
}

/** What a session is given at its start, already cut to size. */
export type Briefing = {
  /** The session's own path and its ancestors, root first: their memories, most relevant first. */
  here: { path: string; memories: Memory[] }[]
  /** How many memories of `here` were left out for room. */
  moreHere: number
  /** The map of the other paths of the space, most recently active first, as the lines it is printed in. */
  map: string[]
  /** The memories whose titles the map shows. */
  mapped: Memory[]
}

export type Filter = {
  /** Only these exact paths. */
  paths?: string[]
  /** Only this path and the paths below it. */
  below?: string
  /** Words to search for: any of them matches, and the more a memory matches the higher it ranks. */
  query?: string
  /** Include ended memories. */
  ended?: boolean
  /** Only memories never recalled. */
  unused?: boolean
  limit?: number
}

export type StoreOptions = {
  /** The database file. Defaults to `MMEM_DB`, then `~/.mmem/memory.db`. */
  db?: string
  /** Home directory for the default location. */
  home?: string
  /** Characters a whole briefing may take. Default `MMEM_CHARS`, then 9,500. */
  chars?: number
  /** Of those, at most this many for the map of other paths. Default `MMEM_MAP_CHARS`, then all that is left; 0 for no map. */
  mapChars?: number
}

/** Which memories to read: a `Filter` without what orders and cuts them. */
type Scope = Omit<Filter, "query" | "limit">

export class MemoryError extends Error {}

const SCHEMA_VERSION = 2

/** Claude Code hands a model at most 10,000 characters of a hook's output, and past that only the first 2,000. */
const BRIEFING_CHARS = 9_500

/** How many memories a search gives, and a page of a list. */
const SEARCH_LIMIT = 20
const PAGE = 50

/** How many of a search's results count as recalled: the ones a model most likely read for an answer. */
const RECALLED = 5

/** Of each other path, the map shows this many of the most recent memories and of the most recalled. */
const MAP_RECENT = 3
const MAP_RECALLED = 2

/**
 * A memory is similar to a new one when it holds this much of the weight of the new title's terms. Low on
 * purpose: in a real memory of 242, the same point written twice in different words scored 0.13 to 0.38,
 * and the nearest neighbour of half the memories under 0.10.
 */
const SIMILAR = 0.12

/**
 * What "most relevant first" means without a query: the later of when a memory was written and when it
 * was last recalled. Not rowid: imported memories arrive in file order, whatever their dates.
 */
const KEY = "max(m.created_at, coalesce(m.last_recalled_at, ''))"

/** A memory's columns with its text cut to the first line: all that a comparison of titles reads. */
const TITLE_ONLY = `m.id, m.path, substr(m.text, 1, instr(m.text || char(10), char(10)) - 1) AS text,
  m.created_at, m.source, m.ended_at, m.ended_by, m.shown_count, m.recall_count, m.last_recalled_at`

/** A session unseen for this many days is dropped, with its events, when another one starts. */
const SESSION_DAYS = 30

export function databasePath(options: StoreOptions = {}): string {
  if (options.db !== undefined) return resolve(options.db)
  if (options.home === undefined && process.env.MMEM_DB) return resolve(process.env.MMEM_DB)
  return join(options.home ?? homedir(), ".mmem", "memory.db")
}

export class Store {
  readonly file: string
  private readonly db: DatabaseSync
  private readonly statements = new Map<string, StatementSync>()
  private readonly chars: number
  private readonly mapChars: number

  /** Opens the database, or returns `undefined` when memory is off (no file) and `create` is not set. */
  static open(options: StoreOptions & { create?: boolean } = {}): Store | undefined {
    const file = databasePath(options)
    if (!existsSync(file)) {
      if (options.create !== true) return undefined
      mkdirSync(dirname(file), { recursive: true })
    }
    return new Store(file, options)
  }

  private constructor(file: string, options: StoreOptions) {
    this.file = file
    // Like MMEM_DB, the environment chooses for every host alike; what the caller passes wins.
    this.chars = options.chars ?? size(process.env.MMEM_CHARS) ?? BRIEFING_CHARS
    this.mapChars = options.mapChars ?? size(process.env.MMEM_MAP_CHARS) ?? Infinity
    // Loaded here rather than imported, so importing mmem asks nothing of a runtime without SQLite.
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite")
    this.db = new DatabaseSync(file, { timeout: 5000 })
    try {
      // Room for 16 MB of pages, eight times SQLite's default: reading every memory, as a search does,
      // otherwise fetches most pages from the file again each time.
      this.db.exec("PRAGMA synchronous = NORMAL; PRAGMA cache_size = -16000")
      this.migrate()
    } catch (error) {
      // A database that cannot be used must not stay open: on Windows the handle keeps the file locked.
      this.db.close()
      throw error
    }
  }

  close() {
    this.db.close()
  }

  /** Grows by one with every write. */
  rev(): number {
    return Number(this.sql("SELECT value FROM meta WHERE key = 'rev'").get()!.value)
  }

  /** A memory by its id, also as it is shown: in brackets. */
  get(id: string): Memory | undefined {
    const row = this.sql("SELECT * FROM memories WHERE id = ?").get(bare(id))
    return row === undefined ? undefined : toMemory(row)
  }

  // ---- what models see -------------------------------------------------------------------------

  /** The live memories a session at `location` sees, root path first, most relevant first within a path. */
  visible(location: Location): Memory[] {
    const paths = visiblePaths(location)
    return byPath(paths, this.rows({ paths })).flatMap((group) => group.memories)
  }

  /**
   * What a session starting at `location` is given, cut so that all of it as `renderContext` prints it, with
   * the `note` if any, keeps to the allowance: the titles of its own paths first, then in what room is left
   * a map of the rest of its space. `mapChars` is the map's own limit for this once. The same database gives
   * the same briefing.
   */
  briefing(location: Location, options: { mapChars?: number; note?: string } = {}): Briefing {
    const paths = visiblePaths(location)
    const empty = renderContext(location, { here: [], moreHere: 0, map: [], mapped: [] }, options.note)
    // Each path's heading takes its name, `## `, a line end and the blank line after its list.
    let room = this.chars - empty.length - sum(paths, (path) => path.length + 6)
    // Its own paths: all of them, or the most relevant that fit, with room kept to say that some are left out.
    const own = this.rows({ paths })
    let kept = own.length
    const whole = sum(own, (memory) => hereLine(memory).length + 1)
    if (whole <= room) room -= whole
    else {
      room -= hereMore(own.length).length + 2
      kept = 0
      for (const memory of own) {
        const cost = hereLine(memory).length + 1
        if (cost > room) break
        room -= cost
        kept++
      }
    }
    room -= MAP_INTRO.length + 3
    const map = this.map(location, Math.min(room, options.mapChars ?? this.mapChars))
    return {
      here: byPath(paths, own.slice(0, kept)),
      moreHere: own.length - kept,
      map: map.lines,
      mapped: map.shown,
    }
  }

  /**
   * The map of the other paths of the space, most recently active first. Each offers its most recent
   * memories, then its most recalled; `renderMap` takes what fits. Only the memories offered are read
   * whole: the rest are counted.
   */
  private map(location: Location, chars: number): ReturnType<typeof renderMap> {
    // Nothing fits in no room, so nothing is read for it.
    if (chars <= 0) return { lines: [], shown: [] }
    const seen = new Set(visiblePaths(location))
    const rows = this.sql(
      `WITH live AS (
         SELECT m.id, m.path, m.recall_count AS recalls, ${KEY} AS key,
                count(*) OVER (PARTITION BY m.path) AS live,
                row_number() OVER (PARTITION BY m.path ORDER BY ${KEY} DESC, m.id) AS recent
         FROM memories m WHERE m.ended_at IS NULL AND m.path LIKE ? ESCAPE '\\'
       ), offered AS (
         SELECT id, live, recent AS turn FROM live WHERE recent <= ${MAP_RECENT}
         UNION ALL
         SELECT id, live, ${MAP_RECENT} + row_number() OVER (PARTITION BY path ORDER BY recalls DESC, key DESC, id)
         FROM live WHERE recent > ${MAP_RECENT} AND recalls > 0
       )
       SELECT m.*, o.live FROM offered o JOIN memories m ON m.id = o.id
       WHERE o.turn <= ${MAP_RECENT + MAP_RECALLED} ORDER BY o.turn`,
    ).all(`${escapeLike(location.space)}/%`)
    const others = rows.filter((row) => !seen.has(String(row.path)))
    const offers = [...Map.groupBy(others, (row) => String(row.path))].map(([path, group]): MapOffer => ({
      path,
      live: Number(group[0]!.live),
      offered: group.map(toMemory),
    }))
    // A path is as recent as its most relevant memory, which is the first it offers.
    const active = (offer: MapOffer) => relevance(offer.offered[0]!)
    offers.sort((a, b) => compare(active(b), active(a)) || compare(a.path, b.path))
    return renderMap(offers, chars)
  }

  /**
   * A session starts at `location`: its briefing, with every memory in it recorded as shown and the session
   * marked as having seen the database as it is now. Starting is the one write every session makes, so it
   * is also where the event log is kept from growing: sessions long unseen go, with their events.
   */
  startSession(
    session: string,
    location: Location,
    options: { mapChars?: number; note?: string } = {},
  ): Briefing {
    return this.transaction(() => {
      const before = new Date(Date.now() - SESSION_DAYS * 86_400_000).toISOString()
      this.sql("DELETE FROM memory_events WHERE session IN (SELECT id FROM sessions WHERE seen_at < ?)").run(
        before,
      )
      this.sql("DELETE FROM sessions WHERE seen_at < ?").run(before)

      const briefing = this.briefing(location, options)
      const rev = this.rev()
      const here = briefing.here.flatMap((group) => group.memories)
      this.record(session, [...here, ...briefing.mapped], "shown", rev)
      this.seen(session, rev, true)
      return briefing
    })
  }

  /** One memory of the location's space, whole. For a session it counts as a use of the memory. */
  read(location: Location, id: string, session?: string): Memory {
    const memory = this.get(id)
    if (memory === undefined || !inSpace(memory.path, location.space))
      throw new MemoryError(`No memory [${bare(id)}] in this space. Use recall with a query to find it.`)
    if (session !== undefined) this.record(session, [memory], "opened")
    return memory
  }

  /**
   * Searches the location's whole space, or `path` and what is below it. For a session, the best matches
   * count as recalled and the rest as shown. `more` counts the matches left out, `terms` are what was looked
   * for and `scope` where.
   */
  search(
    location: Location,
    input: { query: string; path?: string; ended?: boolean; session?: string },
  ): { memories: Memory[]; more: number; terms: string[]; scope: string } {
    const scope = input.path === undefined ? location.space : this.within(location, input.path)
    const terms = searchTerms(input.query)
    const found = this.ranked(this.scan({ below: scope, ended: input.ended }), terms)
    const memories = found.slice(0, SEARCH_LIMIT).map(({ memory }) => memory)
    if (input.session !== undefined)
      this.transaction(() => {
        this.record(input.session!, memories.slice(0, RECALLED), "recalled")
        this.record(input.session!, memories.slice(RECALLED), "shown")
      })
    return { memories, more: found.length - memories.length, terms, scope }
  }

  /**
   * A page of what the location sees (its own path and the ones above), or of `path` and what is below
   * it, most relevant first. `next` goes back in as `cursor` for the page after; it names the last memory
   * given, so memories written in between neither repeat a row nor hide one.
   */
  page(
    location: Location,
    input: { path?: string; ended?: boolean; cursor?: string; session?: string } = {},
  ): { memories: Memory[]; next?: string } {
    const scope =
      input.path === undefined
        ? { paths: visiblePaths(location) }
        : { below: this.within(location, input.path) }
    const rows = this.rows({ ...scope, ended: input.ended }, { cursor: input.cursor, limit: PAGE + 1 })
    const memories = rows.slice(0, PAGE)
    if (input.session !== undefined) this.record(input.session, memories, "shown")
    const last = memories.at(-1)
    return rows.length > PAGE && last !== undefined ? { memories, next: toCursor(last) } : { memories }
  }

  /**
   * Saves a memory at the location's path, or at its space with `global`. With `replaces`, that memory
   * ends in the same transaction. The same text live at the same path is returned instead of a copy.
   * Up to three memories with a similar title come back, from anywhere in the space: here to replace or
   * forget, elsewhere as a sign that the point holds beyond this path.
   */
  remember(
    location: Location,
    input: { text: string; global?: boolean; replaces?: string; session?: string; source?: string },
  ): { memory: Memory; duplicate: boolean; replaced?: Memory; similar: Memory[] } {
    // What replaces a memory holds where that one did, unless it is said to hold everywhere.
    const old = input.replaces === undefined ? undefined : this.get(input.replaces)
    const written = this.write({
      text: input.text,
      path: input.global === true ? location.space : (old?.path ?? location.path),
      ends: input.replaces === undefined ? [] : [input.replaces],
      visible: visiblePaths(location),
      source: input.source,
      session: input.session,
    })
    const replaced = written.ended[0]
    if (written.duplicate) return { memory: written.memory, duplicate: true, similar: [] }

    // Title against title: two memories make the same point when their titles do, not when one's detail
    // happens to hold the other's words. So only titles are read, and then the few similar ones whole.
    const terms = searchTerms(firstLine(written.memory.text))
    const ranked = this.ranked(this.scan({ below: location.space }, TITLE_ONLY), terms)
    const own = ranked.find(({ memory }) => memory.id === written.memory.id)?.score ?? 0
    const similar = ranked
      .filter(({ memory, score }) => memory.id !== written.memory.id && score >= own * SIMILAR)
      .slice(0, 3)
      .flatMap(({ memory }) => this.get(memory.id) ?? [])
    if (input.session !== undefined) this.record(input.session, similar, "similar")
    return { memory: written.memory, duplicate: false, replaced, similar }
  }

  /** Ends memories. With a location, only ones it sees; with a session, the session is not told of it. */
  forget(ids: string[], input: { location?: Location; session?: string } = {}): Memory[] {
    const visible = input.location === undefined ? undefined : visiblePaths(input.location)
    return this.transaction(() => {
      const memories = ids.map((id) => this.live(id, visible))
      const rev = this.bump()
      for (const memory of memories) this.end(memory.id, "forget", rev)
      if (input.session !== undefined) this.record(input.session, memories, "forgotten", rev)
      return memories.map((memory) => this.get(memory.id)!)
    })
  }

  // ---- what people do --------------------------------------------------------------------------

  /**
   * One new memory at `path` that ends every memory in `ids`: editing is one id and new text, merging is
   * several ids and the text they become, adding is none.
   */
  supersede(ids: string[], input: { text: string; path: string; source?: string }): Memory {
    return this.write({ text: input.text, path: input.path, ends: ids, source: input.source }).memory
  }

  /** Adds a memory written elsewhere, keeping its date; the same text already live at the path is kept instead. */
  add(input: { text: string; path: string; source?: string; createdAt?: string }): {
    memory: Memory
    duplicate: boolean
  } {
    return this.write({ ...input, ends: [] })
  }

  /**
   * Moves memories to `path`, each as a new memory with the same text, date and writer, in one transaction.
   * `source` is for those that name no writer.
   */
  move(ids: string[], path: string, source?: string): Memory[] {
    return this.transaction(() =>
      ids.map((id) => {
        const { text, createdAt, source: writer = source } = this.live(id)
        return this.write({ text, createdAt, path, ends: [id], source: writer }).memory
      }),
    )
  }

  /** Brings an ended memory back; whatever replaced it stays as it is. */
  restore(id: string) {
    this.transaction(() => {
      const memory = this.get(id)
      if (memory?.endedAt === undefined) throw new MemoryError(`[${id}] is not ended.`)
      this.bump()
      this.sql("UPDATE memories SET ended_at = NULL, ended_by = NULL, ended_rev = NULL WHERE id = ?").run(id)
    })
  }

  /** Deletes memories for good: text and events. Gives the ids of those there were. */
  purge(ids: string[]): string[] {
    return this.transaction(() => {
      const purged = ids.flatMap((id) => this.get(id)?.id ?? [])
      for (const id of purged) {
        this.sql("DELETE FROM memories WHERE id = ?").run(id)
        this.sql("DELETE FROM memory_events WHERE memory_id = ?").run(id)
      }
      if (purged.length > 0) this.bump()
      return purged
    })
  }

  // ---- updates ---------------------------------------------------------------------------------

  /** Whether the session is on record: it has been started or given a memory, and not pruned since. */
  knows(session: string): boolean {
    return this.sql("SELECT 1 FROM sessions WHERE id = ?").get(session) !== undefined
  }

  /**
   * What ended, since the session last looked, among the memories it has seen and did not end itself.
   * A replacement under the same title is no news to a session that never read past the title, and is
   * left out. `undefined` when there is nothing to tell; with nothing ended at all, nothing is written.
   */
  changesSince(session: string): Change[] | undefined {
    const row = this.sql(
      // Said the way the index on ended_rev is defined, so that it answers instead of every memory.
      `SELECT checked_rev AS checked, (SELECT max(ended_rev) FROM memories WHERE ended_rev IS NOT NULL) AS ended
       FROM sessions WHERE id = ?`,
    ).get(session)
    if (row === undefined || row.ended === null || Number(row.ended) <= Number(row.checked)) return undefined
    return this.transaction(() => {
      const current = this.rev()
      const ended = this.all(
        `SELECT m.* FROM memories m
         WHERE m.ended_rev > ?
           AND m.id IN (SELECT memory_id FROM memory_events WHERE session = ? AND kind IN (${marks(SEEN)}))
           AND NOT EXISTS (SELECT 1 FROM memory_events e
                           WHERE e.session = ? AND e.memory_id = m.id AND e.kind IN ('replaced', 'forgotten'))
         ORDER BY m.ended_rev`,
        Number(row.checked),
        session,
        ...SEEN,
        session,
      )
      this.seen(session, current, true)
      const read = this.sql(
        `SELECT 1 FROM memory_events WHERE session = ? AND memory_id = ? AND kind IN (${marks(READ_WHOLE)})`,
      )
      const changes: Change[] = []
      const standing: Memory[] = []
      for (const memory of ended) {
        const replacement = this.latest(memory)
        if (replacement !== undefined) standing.push(replacement)
        const sameTitle = replacement !== undefined && firstLine(replacement.text) === firstLine(memory.text)
        if (sameTitle && read.get(session, memory.id, ...READ_WHOLE) === undefined) continue
        changes.push({ memory, replacement })
      }
      // Told or not, the session now holds the title of what stands in its place: its end is news later.
      this.record(session, standing, "notified", current)
      return changes.length === 0 ? undefined : changes
    })
  }

  // ---- browsing --------------------------------------------------------------------------------

  /** Memories matching a filter: by relevance to the query, or most relevant first without one. */
  list(filter: Filter): Memory[] {
    const limit = filter.limit ?? 1000
    const terms = searchTerms(filter.query ?? "")
    if (terms.length === 0) return this.rows(filter, { limit })
    return this.ranked(this.scan(filter), terms)
      .slice(0, limit)
      .map(({ memory }) => memory)
  }

  /**
   * The memories a scope lets through, most relevant first: all of them, or at most `limit`, starting
   * after the memory `cursor` names.
   */
  private rows(scope: Scope, page: { cursor?: string; limit?: number } = {}): Memory[] {
    const { where, args } = conditions(scope)
    if (page.cursor !== undefined) {
      const [key, id] = fromCursor(page.cursor)
      where.push(`(${KEY} < ? OR (${KEY} = ? AND m.id > ?))`)
      args.push(key, key, id)
    }
    return this.all(
      `SELECT m.* FROM memories m WHERE ${where.join(" AND ")} ORDER BY ${KEY} DESC, m.id LIMIT ?`,
      ...args,
      page.limit ?? -1,
    )
  }

  /**
   * The same memories in no order, for a search to score: sorting them whole is the slow part of reading
   * them, and a search orders only what it finds.
   */
  private scan(scope: Scope, columns = "m.*"): Memory[] {
    const { where, args } = conditions(scope)
    return this.all(`SELECT ${columns} FROM memories m WHERE ${where.join(" AND ")}`, ...args)
  }

  /**
   * The memories holding any of the terms, best first. A term weighs more the fewer memories hold it, and
   * a memory scores the weights of the terms it holds, twice over for a term in its title: detail is long
   * and holds many words in passing. Of equal scores the most relevant comes first. Every memory is read:
   * at the size of one person's memory that takes milliseconds and needs no index to keep in step.
   * Memories given without their detail are compared by title alone.
   */
  private ranked(memories: Memory[], terms: string[]): { memory: Memory; score: number }[] {
    if (terms.length === 0 || memories.length === 0) return []
    const titles = memories.map((memory) => firstLine(memory.text).toLowerCase())
    const texts = memories.map((memory) => memory.text.toLowerCase())
    const scores = memories.map(() => 0)
    for (const term of terms) {
      const has = termMatcher(term)
      const holds = texts.map(has)
      const count = holds.filter(Boolean).length
      if (count === 0) continue
      const weight = Math.log(1 + memories.length / count)
      holds.forEach((held, index) => {
        if (held) scores[index]! += has(titles[index]!) ? weight * 2 : weight
      })
    }
    return memories
      .map((memory, index) => ({ memory, score: scores[index]! }))
      .filter(({ score }) => score > 0)
      .sort((a, b) => b.score - a.score || byRelevance(a.memory, b.memory))
  }

  /** A recall path resolved inside the location's space; a session never reads another space. */
  private within(location: Location, path: string): string {
    if (path.trim() === "*") return location.space
    const trimmed = normalizePath(path)
    if (trimmed === "") return location.space
    return inSpace(trimmed, location.space) ? trimmed : `${location.space}/${trimmed}`
  }

  /** Every path holding memories, with how many are live and ended. */
  tree(): { path: string; live: number; ended: number }[] {
    return this.sql(
      "SELECT path, total(ended_at IS NULL) AS live, total(ended_at IS NOT NULL) AS ended FROM memories GROUP BY path ORDER BY path",
    )
      .all()
      .map((row) => ({ path: String(row.path), live: Number(row.live), ended: Number(row.ended) }))
  }

  /** A memory with what replaced it, what it replaced, and the sessions that saw it. */
  history(id: string) {
    const memory = this.get(id)
    if (memory === undefined) throw new MemoryError(`No memory [${id}].`)
    return {
      memory,
      replacedBy:
        memory.endedBy === undefined || memory.endedBy === "forget" ? undefined : this.get(memory.endedBy),
      replaces: this.all("SELECT * FROM memories WHERE ended_by = ? ORDER BY rowid", id),
      events: this.sql(
        "SELECT session, kind, at FROM memory_events WHERE memory_id = ? ORDER BY rowid DESC LIMIT 200",
      ).all(id) as { session: string; kind: EventKind; at: string }[],
    }
  }

  /** The most recently seen sessions, with how many memories each was shown, recalled, wrote and ended. */
  sessions(limit = 200) {
    return this.sql(
      `SELECT s.id, s.seen_at AS seenAt,
         total(e.kind = 'shown') AS shown, total(e.kind IN (${marks(USED)})) AS recalled,
         total(e.kind = 'written') AS written, total(e.kind IN ('replaced', 'forgotten')) AS ended,
         total(e.kind = 'notified') AS notified
       FROM (SELECT * FROM sessions ORDER BY seen_at DESC LIMIT ?) s
       LEFT JOIN memory_events e ON e.session = s.id
       GROUP BY s.id ORDER BY s.seen_at DESC`,
    ).all(...USED, limit) as {
      id: string
      seenAt: string
      shown: number
      recalled: number
      written: number
      ended: number
      notified: number
    }[]
  }

  /** What one session saw and did, in order. */
  sessionEvents(session: string) {
    return this.sql(
      `SELECT e.kind, e.at, e.memory_id AS memoryId, m.text, m.path, m.ended_at AS endedAt
       FROM memory_events e LEFT JOIN memories m ON m.id = e.memory_id
       WHERE e.session = ? ORDER BY e.rowid`,
    ).all(session) as {
      kind: EventKind
      at: string
      memoryId: string
      text: string | null
      path: string | null
      endedAt: string | null
    }[]
  }

  stats(top = 10) {
    const totals = this.sql(
      `SELECT total(ended_at IS NULL) AS live, total(ended_at IS NOT NULL) AS ended,
         total(ended_at IS NULL AND recall_count = 0) AS neverRecalled,
         (SELECT count(*) FROM sessions) AS sessions
       FROM memories`,
    ).get() as { live: number; ended: number; neverRecalled: number; sessions: number }
    return {
      totals,
      paths: this.tree(),
      perDay: this.sql(
        "SELECT created_at AS day, count(*) AS written FROM memories GROUP BY created_at ORDER BY created_at DESC LIMIT 60",
      ).all() as { day: string; written: number }[],
      sources: this.sql(
        "SELECT coalesce(source, '?') AS source, count(*) AS n FROM memories GROUP BY 1 ORDER BY n DESC",
      ).all() as { source: string; n: number }[],
      mostRecalled: this.all(
        "SELECT * FROM memories WHERE ended_at IS NULL AND recall_count > 0 ORDER BY recall_count DESC, id LIMIT ?",
        top,
      ),
    }
  }

  // ---- internals -------------------------------------------------------------------------------

  /**
   * The one way memories are written: a new memory that ends `ends` (each live, and seen from `visible`
   * when given). With nothing to end, the same text already live at the path is returned instead.
   */
  private write(input: {
    text: string
    createdAt?: string
    path: string
    ends: string[]
    visible?: string[]
    source?: string
    session?: string
  }): { memory: Memory; duplicate: boolean; ended: Memory[] } {
    const text = input.text.replace(/\r\n?/g, "\n").trim()
    if (text === "") throw new MemoryError("Nothing to remember: the text is empty.")
    const path = normalizePath(input.path)
    if (path === "") throw new MemoryError("A memory needs a path.")
    return this.transaction(() => {
      const ended = input.ends.map((id) => this.live(id, input.visible))
      if (ended.length === 0) {
        const same = this.sql("SELECT * FROM memories WHERE path = ? AND text = ? AND ended_at IS NULL").get(
          path,
          text,
        )
        if (same !== undefined) return { memory: toMemory(same), duplicate: true, ended }
      }
      const rev = this.bump()
      const id = this.newId()
      this.sql(
        "INSERT INTO memories (id, path, text, created_at, rev, source) VALUES (?, ?, ?, ?, ?, ?)",
      ).run(id, path, text, input.createdAt ?? localDate(), rev, input.source ?? null)
      for (const memory of ended) this.end(memory.id, id, rev)
      const memory = this.get(id)!
      if (input.session !== undefined) {
        this.record(input.session, [memory], "written", rev)
        this.record(input.session, ended, "replaced", rev)
      }
      return { memory, duplicate: false, ended }
    })
  }

  /** The memory, if it is live and (given paths) visible; otherwise a refusal the model can act on. */
  private live(id: string, visible?: string[]): Memory {
    const memory = this.get(id)
    if (
      memory === undefined ||
      memory.endedAt !== undefined ||
      (visible !== undefined && !visible.includes(memory.path))
    )
      throw new MemoryError(
        `No live memory [${bare(id)}] here: it may have changed, or live on another path. Use recall to see the current ones.`,
      )
    return memory
  }

  /** Notes that `session` now has these memories in front of it, and counts the showing or the use. */
  private record(session: string, memories: Memory[], kind: EventKind, rev?: number) {
    if (memories.length === 0) return
    this.transaction(() => {
      const at = new Date().toISOString()
      const now = rev ?? this.rev()
      this.seen(session, now)
      const insert = this.sql(
        "INSERT INTO memory_events (memory_id, session, kind, at, rev) VALUES (?, ?, ?, ?, ?)",
      )
      for (const memory of memories) {
        insert.run(memory.id, session, kind, at, now)
        if (kind === "shown")
          this.sql("UPDATE memories SET shown_count = shown_count + 1 WHERE id = ?").run(memory.id)
        if (USED.includes(kind))
          this.sql(
            "UPDATE memories SET recall_count = recall_count + 1, last_recalled_at = ? WHERE id = ?",
          ).run(at, memory.id)
      }
    })
  }

  /**
   * Marks the session as here now. One new to mmem begins at `rev`, having seen nothing older; a known
   * one moves up to `rev` only with `checked`.
   */
  private seen(session: string, rev: number, checked = false) {
    this.sql(
      `INSERT INTO sessions (id, checked_rev, seen_at) VALUES (?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET seen_at = excluded.seen_at${checked ? ", checked_rev = excluded.checked_rev" : ""}`,
    ).run(session, rev, new Date().toISOString())
  }

  /** Follows replacements to the memory that stands now; none when the chain ends in forgetting. */
  private latest(memory: Memory): Memory | undefined {
    let current = memory
    for (let hops = 0; hops < 100; hops++) {
      if (current.endedBy === undefined || current.endedBy === "forget")
        return current === memory ? undefined : current
      const next = this.get(current.endedBy)
      if (next === undefined) return undefined
      if (next.endedAt === undefined) return next
      current = next
    }
    return undefined
  }

  private end(id: string, by: string, rev: number) {
    this.sql("UPDATE memories SET ended_at = ?, ended_by = ?, ended_rev = ? WHERE id = ?").run(
      localDate(),
      by,
      rev,
      id,
    )
  }

  private bump(): number {
    return Number(
      this.sql("UPDATE meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'rev' RETURNING value").get()!
        .value,
    )
  }

  private newId(): string {
    for (;;) {
      const id = randomBytes(3).toString("hex")
      if (this.sql("SELECT 1 FROM memories WHERE id = ?").get(id) === undefined) return id
    }
  }

  private sql(text: string): StatementSync {
    let statement = this.statements.get(text)
    if (statement === undefined) {
      statement = this.db.prepare(text)
      this.statements.set(text, statement)
    }
    return statement
  }

  private all(text: string, ...args: (string | number)[]): Memory[] {
    return this.sql(text)
      .all(...args)
      .map(toMemory)
  }

  private transaction<T>(run: () => T): T {
    if (this.db.isTransaction) return run()
    this.db.exec("BEGIN IMMEDIATE")
    try {
      const result = run()
      this.db.exec("COMMIT")
      return result
    } catch (error) {
      this.db.exec("ROLLBACK")
      throw error
    }
  }

  private migrate() {
    const version = Number(this.db.prepare("PRAGMA user_version").get()!.user_version)
    if (version > SCHEMA_VERSION)
      throw new MemoryError(`${this.file} was written by a newer mmem (schema ${version}). Update mmem.`)
    if (version === SCHEMA_VERSION) return
    if (version === 1) {
      // Schema 1 kept a full-text index. Search reads the memories themselves now, so it goes. It also
      // kept line ends as they were written: they become \n, as every memory written since has them.
      this.transaction(() =>
        this.db.exec(`
          DROP TRIGGER IF EXISTS memories_fts_insert;
          DROP TRIGGER IF EXISTS memories_fts_delete;
          DROP TABLE IF EXISTS memories_fts;
          UPDATE memories
          SET text = replace(replace(text, char(13) || char(10), char(10)), char(13), char(10))
          WHERE instr(text, char(13)) > 0;
          PRAGMA user_version = ${SCHEMA_VERSION};
        `),
      )
      return
    }
    // Persistent in the file: set once, here, outside any transaction.
    this.db.exec("PRAGMA journal_mode = WAL")
    this.transaction(() =>
      this.db.exec(`
        CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        INSERT INTO meta (key, value) VALUES ('rev', '0');
        CREATE TABLE memories (
          id TEXT PRIMARY KEY,
          path TEXT NOT NULL,
          text TEXT NOT NULL,
          created_at TEXT NOT NULL,
          rev INTEGER NOT NULL,
          source TEXT,
          ended_at TEXT,
          ended_by TEXT,
          ended_rev INTEGER,
          shown_count INTEGER NOT NULL DEFAULT 0,
          recall_count INTEGER NOT NULL DEFAULT 0,
          last_recalled_at TEXT
        );
        CREATE INDEX memories_live_path ON memories (path) WHERE ended_at IS NULL;
        CREATE INDEX memories_ended_rev ON memories (ended_rev) WHERE ended_rev IS NOT NULL;
        CREATE INDEX memories_ended_by ON memories (ended_by) WHERE ended_by IS NOT NULL;
        CREATE TABLE memory_events (
          memory_id TEXT NOT NULL,
          session TEXT NOT NULL,
          kind TEXT NOT NULL,
          at TEXT NOT NULL,
          rev INTEGER NOT NULL
        );
        CREATE INDEX memory_events_session ON memory_events (session, memory_id);
        CREATE INDEX memory_events_memory ON memory_events (memory_id, kind);
        CREATE TABLE sessions (id TEXT PRIMARY KEY, checked_rev INTEGER NOT NULL, seen_at TEXT NOT NULL);
        PRAGMA user_version = ${SCHEMA_VERSION};
      `),
    )
  }
}

/** The later of when a memory was written and when it was last recalled: `KEY`, for a memory in hand. */
function relevance(memory: Memory): string {
  const recalled = memory.lastRecalledAt ?? ""
  return memory.createdAt > recalled ? memory.createdAt : recalled
}

/** Most relevant first, then by id: the order of `KEY DESC, id`. */
function byRelevance(a: Memory, b: Memory): number {
  return compare(relevance(b), relevance(a)) || compare(a.id, b.id)
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/** The memories of each path in turn, in the order they came. */
function byPath(paths: string[], memories: Memory[]): { path: string; memories: Memory[] }[] {
  return paths.map((path) => ({ path, memories: memories.filter((memory) => memory.path === path) }))
}

/** A scope as the conditions of a WHERE clause, with their arguments. */
function conditions(scope: Scope): { where: string[]; args: string[] } {
  const where = ["1 = 1"]
  const args: string[] = []
  if (scope.paths !== undefined) {
    where.push(`m.path IN (${marks(scope.paths)})`)
    args.push(...scope.paths)
  }
  if (scope.below !== undefined) {
    where.push("(m.path = ? OR m.path LIKE ? ESCAPE '\\')")
    args.push(scope.below, `${escapeLike(scope.below)}/%`)
  }
  if (scope.ended !== true) where.push("m.ended_at IS NULL")
  if (scope.unused === true) where.push("m.recall_count = 0")
  return { where, args }
}

/** An id without the brackets it is shown in. */
function bare(id: string): string {
  return id.trim().replace(/^\[|\]$/g, "")
}

function inSpace(path: string, space: string): boolean {
  return path === space || path.startsWith(`${space}/`)
}

/** A cursor names the last memory of a page by what the list is ordered by. Opaque to the model. */
function toCursor(memory: Memory): string {
  return Buffer.from(JSON.stringify([relevance(memory), memory.id])).toString("base64url")
}

function fromCursor(cursor: string): [key: string, id: string] {
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor.trim(), "base64url").toString("utf8"))
    if (Array.isArray(value) && typeof value[0] === "string" && typeof value[1] === "string")
      return [value[0], value[1]]
  } catch {
    // Not one of ours: said below.
  }
  throw new MemoryError("That cursor is not one recall gave. Leave it out to start from the first page.")
}

function sum<T>(items: T[], of: (item: T) => number): number {
  return items.reduce((total, item) => total + of(item), 0)
}

/** A whole number of characters from the environment, or nothing when it is not one. */
function size(value: string | undefined): number | undefined {
  if (value === undefined || !/^\d+$/.test(value.trim())) return undefined
  return Number(value.trim())
}

function toMemory(row: Record<string, unknown>): Memory {
  const optional = (value: unknown) => (value === null || value === undefined ? undefined : String(value))
  const memory: Memory = {
    id: String(row.id),
    path: String(row.path),
    text: String(row.text),
    createdAt: String(row.created_at),
    shownCount: Number(row.shown_count),
    recallCount: Number(row.recall_count),
  }
  const extra = {
    source: optional(row.source),
    endedAt: optional(row.ended_at),
    endedBy: optional(row.ended_by),
    lastRecalledAt: optional(row.last_recalled_at),
  }
  for (const [key, value] of Object.entries(extra))
    if (value !== undefined) Object.assign(memory, { [key]: value })
  return memory
}

function marks(values: readonly unknown[]): string {
  return values.map(() => "?").join(", ")
}

function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, "\\$&")
}

function localDate(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}
