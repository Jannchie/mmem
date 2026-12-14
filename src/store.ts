import { randomBytes } from "node:crypto"
import { existsSync, mkdirSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import type { DatabaseSync, StatementSync } from "node:sqlite"

import { type Location, normalizePath, visiblePaths } from "./location.ts"

export type Memory = {
  id: string
  path: string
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
export type EventKind = "shown" | "recalled" | "similar" | "notified" | "written" | "replaced" | "forgotten"

/** Kinds after which the model has the memory's text in its context. */
const SEEN: EventKind[] = ["shown", "recalled", "similar", "notified", "written"]

export type Change = {
  memory: Memory
  /** The memory that now stands in its place, following any chain of replacements; none when forgotten. */
  replacement?: Memory
}

export type Filter = {
  /** Only these exact paths. */
  paths?: string[]
  /** Only this path and the paths below it. */
  below?: string
  /** Words to search for: full-text for three characters or more, substring for shorter ones. */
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
}

export class MemoryError extends Error {}

const SCHEMA_VERSION = 1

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

  /** Opens the database, or returns `undefined` when memory is off (no file) and `create` is not set. */
  static open(options: StoreOptions & { create?: boolean } = {}): Store | undefined {
    const file = databasePath(options)
    if (!existsSync(file)) {
      if (options.create !== true) return undefined
      mkdirSync(dirname(file), { recursive: true })
    }
    return new Store(file)
  }

  private constructor(file: string) {
    this.file = file
    // Loaded here rather than imported, so importing mmem asks nothing of a runtime without SQLite.
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite")
    this.db = new DatabaseSync(file, { timeout: 5000 })
    try {
      this.db.exec("PRAGMA synchronous = NORMAL")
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

  get(id: string): Memory | undefined {
    const row = this.sql("SELECT * FROM memories WHERE id = ?").get(id)
    return row === undefined ? undefined : toMemory(row)
  }

  // ---- what models see -------------------------------------------------------------------------

  /** The live memories a session at `location` sees, root path first, oldest first within a path. */
  visible(location: Location): Memory[] {
    const paths = visiblePaths(location)
    return this.all(
      `SELECT * FROM memories WHERE ended_at IS NULL AND path IN (${marks(paths)}) ORDER BY length(path), rowid`,
      ...paths,
    )
  }

  /**
   * A session starts at `location`: everything it sees, recorded as shown to it, with the session marked
   * as having seen the database as it is now. Starting is the one write every session makes, so it is
   * also where the event log is kept from growing: sessions long unseen go, with their events.
   */
  startSession(session: string, location: Location): Memory[] {
    return this.transaction(() => {
      const before = new Date(Date.now() - SESSION_DAYS * 86_400_000).toISOString()
      this.sql("DELETE FROM memory_events WHERE session IN (SELECT id FROM sessions WHERE seen_at < ?)").run(
        before,
      )
      this.sql("DELETE FROM sessions WHERE seen_at < ?").run(before)

      const memories = this.visible(location)
      const rev = this.rev()
      this.record(session, memories, "shown", rev)
      this.seen(session, rev, true)
      return memories
    })
  }

  /** Searches what `location` sees, or lists all of it without a query; recorded for the session. */
  /**
   * What a session asks for: where it is, by default, or `path` (a path in its space and what is below it,
   * `*` for the whole space; relative paths are taken from the space).
   */
  recall(
    location: Location,
    input: { query?: string; ended?: boolean; path?: string; session?: string } = {},
  ): Memory[] {
    const query = input.query?.trim() || undefined
    const below = input.path === undefined ? undefined : this.within(location, input.path)
    const memories =
      below === undefined
        ? query === undefined
          ? this.visible(location)
          : this.list({ paths: visiblePaths(location), query, ended: input.ended, limit: 20 })
        : this.list({ below, query, ended: input.ended, limit: query === undefined ? undefined : 20 })
    if (input.session !== undefined)
      this.record(input.session, memories, query === undefined ? "shown" : "recalled")
    return memories
  }

  /**
   * Saves a memory at the location's path, or at its space with `global`. With `replaces`, that memory
   * ends in the same transaction. The same text live at the same path is returned instead of a copy.
   * Up to three similar memories come back, for the model to replace or forget.
   */
  remember(
    location: Location,
    input: { text: string; global?: boolean; replaces?: string; session?: string; source?: string },
  ): { memory: Memory; duplicate: boolean; replaced?: Memory; similar: Memory[] } {
    const visible = visiblePaths(location)
    const written = this.write({
      text: input.text,
      path: input.global === true ? location.space : location.path,
      ends: input.replaces === undefined ? [] : [input.replaces],
      visible,
      source: input.source,
      session: input.session,
    })
    const replaced = written.ended[0]
    if (written.duplicate) return { memory: written.memory, duplicate: true, similar: [] }

    const skip = new Set([written.memory.id, replaced?.id])
    const similar = this.list({
      paths: visible,
      query: similarTerms(written.memory.text).join(" "),
      limit: 4,
    })
      .filter((memory) => !skip.has(memory.id))
      .slice(0, 3)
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

  /** Moves memories to `path`, each as a new memory with the same text, in one transaction. */
  move(ids: string[], path: string, source?: string): Memory[] {
    return this.transaction(() =>
      ids.map((id) => this.write({ text: this.live(id).text, path, ends: [id], source }).memory),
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

  /** Deletes memories for good: text, search entry and events. */
  purge(ids: string[]) {
    this.transaction(() => {
      for (const id of ids) {
        this.sql("DELETE FROM memories WHERE id = ?").run(id)
        this.sql("DELETE FROM memory_events WHERE memory_id = ?").run(id)
      }
      this.bump()
    })
  }

  // ---- updates ---------------------------------------------------------------------------------

  /** Whether the session is on record: it has been started or given a memory, and not pruned since. */
  knows(session: string): boolean {
    return this.sql("SELECT 1 FROM sessions WHERE id = ?").get(session) !== undefined
  }

  /**
   * What ended, since the session last looked, among the memories it has seen and did not end itself.
   * `undefined` when nothing did; then nothing is written either.
   */
  changesSince(session: string): Change[] | undefined {
    const row = this.sql(
      "SELECT checked_rev AS checked, (SELECT max(ended_rev) FROM memories) AS ended FROM sessions WHERE id = ?",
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
      if (ended.length === 0) return undefined
      const changes = ended.map((memory) => ({ memory, replacement: this.latest(memory) }))
      const shown = changes.flatMap((change) =>
        change.replacement === undefined ? [] : [change.replacement],
      )
      this.record(session, shown, "notified", current)
      return changes
    })
  }

  // ---- browsing --------------------------------------------------------------------------------

  /** Memories matching a filter: by relevance with a query, newest first without. */
  list(filter: Filter): Memory[] {
    const where = ["1 = 1"]
    const args: (string | number)[] = []
    if (filter.paths !== undefined) {
      where.push(`m.path IN (${marks(filter.paths)})`)
      args.push(...filter.paths)
    }
    if (filter.below !== undefined) {
      where.push("(m.path = ? OR m.path LIKE ? ESCAPE '\\')")
      args.push(filter.below, `${escapeLike(filter.below)}/%`)
    }
    if (filter.ended !== true) where.push("m.ended_at IS NULL")
    if (filter.unused === true) where.push("m.recall_count = 0")
    const limit = filter.limit ?? 1000
    const terms = [...new Set((filter.query ?? "").split(/\s+/).filter(Boolean))]
    if (terms.length === 0)
      return this.all(
        `SELECT m.* FROM memories m WHERE ${where.join(" AND ")} ORDER BY m.rowid DESC LIMIT ?`,
        ...args,
        limit,
      )

    const long = terms.filter((term) => [...term].length >= 3)
    const short = terms.filter((term) => [...term].length < 3)
    const found = new Map<string, Memory>()
    if (long.length > 0) {
      const match = long.map((term) => `"${term.replaceAll('"', '""')}"`).join(" OR ")
      const rows = this.all(
        `SELECT m.* FROM memories_fts JOIN memories m ON m.rowid = memories_fts.rowid
         WHERE memories_fts MATCH ? AND ${where.join(" AND ")} ORDER BY bm25(memories_fts) LIMIT ?`,
        match,
        ...args,
        limit,
      )
      for (const memory of rows) found.set(memory.id, memory)
    }
    if (short.length > 0 && found.size < limit) {
      const likes = short.map(() => "m.text LIKE ? ESCAPE '\\'").join(" OR ")
      const rows = this.all(
        `SELECT m.* FROM memories m WHERE (${likes}) AND ${where.join(" AND ")} ORDER BY m.rowid DESC LIMIT ?`,
        ...short.map((term) => `%${escapeLike(term)}%`),
        ...args,
        limit,
      )
      for (const memory of rows) if (!found.has(memory.id)) found.set(memory.id, memory)
    }
    return [...found.values()].slice(0, limit)
  }

  /** Every path holding memories, with how many are live and ended. */
  /** Paths in the location's space it does not see, with how many live memories each holds. */
  elsewhere(location: Location): { path: string; live: number }[] {
    const seen = new Set(visiblePaths(location))
    return this.tree()
      .filter((row) => row.live > 0 && !seen.has(row.path))
      .filter((row) => row.path.startsWith(`${location.space}/`))
      .map(({ path, live }) => ({ path, live }))
  }

  /** A recall path resolved inside the location's space; a session never reads another space. */
  private within(location: Location, path: string): string {
    if (path.trim() === "*") return location.space
    const trimmed = normalizePath(path)
    if (trimmed === "") return location.space
    return trimmed === location.space || trimmed.startsWith(`${location.space}/`)
      ? trimmed
      : `${location.space}/${trimmed}`
  }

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
         total(e.kind = 'shown') AS shown, total(e.kind = 'recalled') AS recalled,
         total(e.kind = 'written') AS written, total(e.kind IN ('replaced', 'forgotten')) AS ended,
         total(e.kind = 'notified') AS notified
       FROM (SELECT * FROM sessions ORDER BY seen_at DESC LIMIT ?) s
       LEFT JOIN memory_events e ON e.session = s.id
       GROUP BY s.id ORDER BY s.seen_at DESC`,
    ).all(limit) as {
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
        "SELECT * FROM memories WHERE ended_at IS NULL AND recall_count > 0 ORDER BY recall_count DESC LIMIT ?",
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
    const text = input.text.trim()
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
        `No live memory [${id}] here: it may have changed. Use recall to see the current ones.`,
      )
    return memory
  }

  /** Notes that `session` now has these memories in front of it, and counts the showing. */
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
        if (kind === "recalled")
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
        CREATE VIRTUAL TABLE memories_fts USING fts5 (text, content = 'memories', content_rowid = 'rowid', tokenize = 'trigram');
        CREATE TRIGGER memories_fts_insert AFTER INSERT ON memories BEGIN
          INSERT INTO memories_fts (rowid, text) VALUES (new.rowid, new.text);
        END;
        CREATE TRIGGER memories_fts_delete AFTER DELETE ON memories BEGIN
          INSERT INTO memories_fts (memories_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
        END;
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

/** Words of three or more characters, and the trigrams of runs without spaces (Chinese, Japanese). */
function similarTerms(text: string): string[] {
  const terms = new Set<string>()
  for (const word of text.toLowerCase().split(/[\s,.;:!?()[\]{}"'`，。；：！？、（）「」]+/)) {
    const chars = [...word]
    if (chars.length < 3) continue
    if (/^[\x00-\x7f]+$/.test(word)) terms.add(word)
    else for (let i = 0; i + 3 <= chars.length; i++) terms.add(chars.slice(i, i + 3).join(""))
  }
  return [...terms].slice(0, 24)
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
