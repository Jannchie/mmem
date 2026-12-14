import { randomBytes } from "node:crypto"
import { existsSync, mkdirSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { DatabaseSync } from "node:sqlite"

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

export type StoreOptions = {
  /** The database file. Defaults to `MMEM_DB`, then `~/.agents/memory.db`. */
  db?: string
  /** Home directory for the default location. */
  home?: string
}

export class MemoryError extends Error {}

const SCHEMA_VERSION = 1

export function databasePath(options: StoreOptions = {}): string {
  if (options.db !== undefined) return resolve(options.db)
  if (options.home === undefined && process.env.MMEM_DB) return resolve(process.env.MMEM_DB)
  return join(options.home ?? homedir(), ".agents", "memory.db")
}

/** Memory is on when its database exists: `mmem init` creates it, deleting it turns memory off. */
export function isEnabled(options: StoreOptions = {}): boolean {
  return existsSync(databasePath(options))
}

export class Store {
  readonly file: string
  readonly db: DatabaseSync

  /** Opens the database, or returns `undefined` when memory is off and `create` is not set. */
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
    this.db = new DatabaseSync(file, { timeout: 5000 })
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;")
    this.migrate()
  }

  close() {
    this.db.close()
  }

  /** Grows by one with every write; a session that saw `rev` has nothing new to learn while it is unchanged. */
  rev(): number {
    return Number(
      (this.db.prepare("SELECT value FROM meta WHERE key = 'rev'").get() as { value: string }).value,
    )
  }

  get(id: string): Memory | undefined {
    const row = this.db.prepare("SELECT * FROM memories WHERE id = ?").get(id)
    return row === undefined ? undefined : toMemory(row)
  }

  /** The live memories a session at `location` sees, root path first, oldest first within a path. */
  visible(location: Location): Memory[] {
    const paths = visiblePaths(location)
    return this.db
      .prepare(
        `SELECT * FROM memories WHERE ended_at IS NULL AND path IN (${marks(paths)}) ORDER BY length(path), rowid`,
      )
      .all(...paths)
      .map(toMemory)
  }

  /** Full-text search over what `location` sees: trigram matches by bm25, then short words by substring. */
  search(location: Location, query: string, options: { limit?: number; ended?: boolean } = {}): Memory[] {
    const paths = visiblePaths(location)
    const terms = [...new Set(query.split(/\s+/).filter(Boolean))]
    const long = terms.filter((term) => [...term].length >= 3)
    const short = terms.filter((term) => [...term].length < 3)
    return this.find(paths, long, short, options.limit ?? 10, options.ended === true)
  }

  /**
   * Saves a memory at `path`. With `replaces`, the old memory ends in the same transaction. A memory with
   * the same text already live at `path` is returned instead of a second copy.
   */
  remember(
    location: Location,
    input: {
      text: string
      global?: boolean
      replaces?: string
      session?: string
      source?: string
      today?: string
    },
  ): { memory: Memory; duplicate: boolean; replaced?: Memory; similar: Memory[] } {
    const text = input.text.trim()
    if (text === "") throw new MemoryError("Nothing to remember: the text is empty.")
    const path = input.global === true ? location.space : location.path
    const visible = visiblePaths(location)

    return this.transaction(() => {
      let replaced: Memory | undefined
      if (input.replaces !== undefined) {
        replaced = this.get(input.replaces)
        if (replaced === undefined || replaced.endedAt !== undefined || !visible.includes(replaced.path))
          throw new MemoryError(
            `No live memory [${input.replaces}] here: it may have changed. Use recall to see the current ones.`,
          )
      }
      const same = this.db
        .prepare("SELECT * FROM memories WHERE path = ? AND text = ? AND ended_at IS NULL")
        .get(path, text)
      if (same !== undefined && replaced === undefined) {
        const memory = toMemory(same)
        return { memory, duplicate: true, similar: [] }
      }

      const rev = this.bump()
      const id = this.newId()
      const day = input.today ?? localDate()
      this.db
        .prepare("INSERT INTO memories (id, path, text, created_at, rev, source) VALUES (?, ?, ?, ?, ?, ?)")
        .run(id, path, text, day, rev, input.source ?? null)
      if (replaced !== undefined) this.endOne(replaced.id, id, day, rev)
      if (input.session !== undefined) {
        this.record(input.session, [id], "written", rev)
        if (replaced !== undefined) this.record(input.session, [replaced.id], "replaced", rev)
      }

      const similar = this.find(visible, similarTerms(text), [], 4, false).filter(
        (memory) => memory.id !== id && memory.id !== replaced?.id,
      )
      const shown = similar.slice(0, 3)
      if (input.session !== undefined && shown.length > 0)
        this.record(
          input.session,
          shown.map((memory) => memory.id),
          "similar",
          rev,
        )
      return { memory: this.get(id)!, duplicate: false, replaced, similar: shown }
    })
  }

  forget(location: Location, id: string, input: { session?: string; today?: string } = {}): Memory {
    return this.transaction(() => {
      const memory = this.get(id)
      if (
        memory === undefined ||
        memory.endedAt !== undefined ||
        !visiblePaths(location).includes(memory.path)
      )
        throw new MemoryError(
          `No live memory [${id}] here: it may have changed. Use recall to see the current ones.`,
        )
      const rev = this.bump()
      this.endOne(id, "forget", input.today ?? localDate(), rev)
      if (input.session !== undefined) this.record(input.session, [id], "forgotten", rev)
      return this.get(id)!
    })
  }

  /**
   * For people managing memory: one new memory at `path` that ends every memory in `ids`. Editing is one id
   * and new text, moving is one id and a new path, merging is several ids and the text they become.
   */
  supersede(ids: string[], input: { text: string; path: string; source?: string; today?: string }): Memory {
    const text = input.text.trim()
    if (text === "") throw new MemoryError("Nothing to remember: the text is empty.")
    const path = normalizePath(input.path)
    if (path === "") throw new MemoryError("A memory needs a path.")
    return this.transaction(() => {
      for (const id of ids) {
        const memory = this.get(id)
        if (memory === undefined || memory.endedAt !== undefined)
          throw new MemoryError(`No live memory [${id}]: it may have changed. Reload.`)
      }
      const rev = this.bump()
      const id = this.newId()
      const day = input.today ?? localDate()
      this.db
        .prepare("INSERT INTO memories (id, path, text, created_at, rev, source) VALUES (?, ?, ?, ?, ?, ?)")
        .run(id, path, text, day, rev, input.source ?? null)
      for (const old of ids) this.endOne(old, id, day, rev)
      return this.get(id)!
    })
  }

  /** Ends memories by hand, as `forget` does for a model. */
  end(ids: string[], today = localDate()) {
    this.transaction(() => {
      for (const id of ids) {
        const memory = this.get(id)
        if (memory === undefined || memory.endedAt !== undefined)
          throw new MemoryError(`No live memory [${id}].`)
      }
      const rev = this.bump()
      for (const id of ids) this.endOne(id, "forget", today, rev)
    })
  }

  /** Brings an ended memory back: it is live again, and whatever replaced it stays as it is. */
  restore(id: string) {
    this.transaction(() => {
      const memory = this.get(id)
      if (memory === undefined || memory.endedAt === undefined) throw new MemoryError(`[${id}] is not ended.`)
      this.bump()
      this.db
        .prepare("UPDATE memories SET ended_at = NULL, ended_by = NULL, ended_rev = NULL WHERE id = ?")
        .run(id)
    })
  }

  /** Deletes a memory for good: its text, its search entry and its events. For people, not models. */
  purge(id: string): boolean {
    return this.transaction(() => {
      const deleted = this.db.prepare("DELETE FROM memories WHERE id = ?").run(id).changes > 0
      this.db.prepare("DELETE FROM memory_events WHERE memory_id = ?").run(id)
      if (deleted) this.bump()
      return deleted
    })
  }

  /** Notes that `session` now has these memories in front of it, and counts the showing. */
  record(session: string, ids: string[], kind: EventKind, rev = this.rev()) {
    if (ids.length === 0) return
    const at = new Date().toISOString()
    const insert = this.db.prepare(
      "INSERT INTO memory_events (memory_id, session, kind, at, rev) VALUES (?, ?, ?, ?, ?)",
    )
    for (const id of ids) insert.run(id, session, kind, at, rev)
    if (kind === "shown")
      this.db
        .prepare(`UPDATE memories SET shown_count = shown_count + 1 WHERE id IN (${marks(ids)})`)
        .run(...ids)
    if (kind === "recalled")
      this.db
        .prepare(
          `UPDATE memories SET recall_count = recall_count + 1, last_recalled_at = ? WHERE id IN (${marks(ids)})`,
        )
        .run(at, ...ids)
  }

  /** Marks that a session has seen everything up to now: what changes after this is news to it. */
  touchSession(session: string, rev = this.rev()) {
    this.db
      .prepare(
        "INSERT INTO sessions (id, checked_rev, seen_at) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET checked_rev = excluded.checked_rev, seen_at = excluded.seen_at",
      )
      .run(session, rev, new Date().toISOString())
  }

  /**
   * What ended, since the session last looked, among the memories it has seen and did not end itself.
   * `undefined` when nothing did; when nothing was written at all, not even a row is touched.
   */
  changesSince(session: string): Change[] | undefined {
    const current = this.rev()
    const row = this.db.prepare("SELECT checked_rev FROM sessions WHERE id = ?").get(session) as
      | { checked_rev: number }
      | undefined
    if (row === undefined || row.checked_rev >= current) return undefined
    return this.transaction(() => {
      const ended = this.db
        .prepare(
          `SELECT m.* FROM memories m
           WHERE m.ended_rev > ?
             AND m.id IN (SELECT memory_id FROM memory_events WHERE session = ? AND kind IN (${marks(SEEN)}))
             AND NOT EXISTS (SELECT 1 FROM memory_events e
                             WHERE e.session = ? AND e.memory_id = m.id AND e.kind IN ('replaced', 'forgotten'))
           ORDER BY m.ended_rev`,
        )
        .all(row.checked_rev, session, ...SEEN, session)
        .map(toMemory)
      this.touchSession(session, current)
      if (ended.length === 0) return undefined
      const changes = ended.map((memory) => ({ memory, replacement: this.latest(memory) }))
      const shown = changes.flatMap((change) =>
        change.replacement === undefined ? [] : [change.replacement.id],
      )
      this.record(session, shown, "notified", current)
      return changes
    })
  }

  /** Forgets sessions not seen for `days` and their events; the counts on each memory stay. */
  pruneSessions(days = 30) {
    const before = new Date(Date.now() - days * 86_400_000).toISOString()
    this.transaction(() => {
      this.db
        .prepare("DELETE FROM memory_events WHERE session IN (SELECT id FROM sessions WHERE seen_at < ?)")
        .run(before)
      this.db.prepare("DELETE FROM sessions WHERE seen_at < ?").run(before)
    })
  }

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

  private find(paths: string[], long: string[], short: string[], limit: number, ended: boolean): Memory[] {
    const live = ended ? "" : "AND m.ended_at IS NULL"
    const found = new Map<string, Memory>()
    if (long.length > 0) {
      const match = long.map((term) => `"${term.replaceAll('"', '""')}"`).join(" OR ")
      const rows = this.db
        .prepare(
          `SELECT m.* FROM memories_fts JOIN memories m ON m.rowid = memories_fts.rowid
           WHERE memories_fts MATCH ? AND m.path IN (${marks(paths)}) ${live}
           ORDER BY bm25(memories_fts) LIMIT ?`,
        )
        .all(match, ...paths, limit)
      for (const row of rows) found.set(String(row.id), toMemory(row))
    }
    if (short.length > 0 && found.size < limit) {
      const likes = short.map(() => "m.text LIKE ? ESCAPE '\\'").join(" OR ")
      const rows = this.db
        .prepare(
          `SELECT m.* FROM memories m WHERE (${likes}) AND m.path IN (${marks(paths)}) ${live}
           ORDER BY m.rowid DESC LIMIT ?`,
        )
        .all(...short.map((term) => `%${term.replace(/[\\%_]/g, "\\$&")}%`), ...paths, limit)
      for (const row of rows) if (!found.has(String(row.id))) found.set(String(row.id), toMemory(row))
    }
    return [...found.values()].slice(0, limit)
  }

  private endOne(id: string, by: string, day: string, rev: number) {
    this.db
      .prepare("UPDATE memories SET ended_at = ?, ended_by = ?, ended_rev = ? WHERE id = ?")
      .run(day, by, rev, id)
  }

  private bump(): number {
    const row = this.db
      .prepare("UPDATE meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'rev' RETURNING value")
      .get() as { value: string | number }
    return Number(row.value)
  }

  private newId(): string {
    for (;;) {
      const id = randomBytes(3).toString("hex")
      if (this.db.prepare("SELECT 1 FROM memories WHERE id = ?").get(id) === undefined) return id
    }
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
    this.db.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
    const row = this.db.prepare("SELECT value FROM meta WHERE key = 'schema'").get() as
      | { value: string }
      | undefined
    const version = row === undefined ? 0 : Number(row.value)
    if (version > SCHEMA_VERSION)
      throw new MemoryError(`${this.file} was written by a newer mmem (schema ${version}). Update mmem.`)
    if (version === SCHEMA_VERSION) return
    this.transaction(() => {
      this.db.exec(`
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
        INSERT INTO meta (key, value) VALUES ('rev', '0');
      `)
      this.db.prepare("INSERT INTO meta (key, value) VALUES ('schema', ?)").run(String(SCHEMA_VERSION))
    })
  }
}

/** Words of three or more characters, and the trigrams of runs without spaces (Chinese, Japanese). */
export function similarTerms(text: string): string[] {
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
  const memory: Memory = {
    id: String(row.id),
    path: String(row.path),
    text: String(row.text),
    createdAt: String(row.created_at),
    shownCount: Number(row.shown_count),
    recallCount: Number(row.recall_count),
  }
  if (row.source !== null && row.source !== undefined) memory.source = String(row.source)
  if (row.ended_at !== null && row.ended_at !== undefined) memory.endedAt = String(row.ended_at)
  if (row.ended_by !== null && row.ended_by !== undefined) memory.endedBy = String(row.ended_by)
  if (row.last_recalled_at !== null && row.last_recalled_at !== undefined)
    memory.lastRecalledAt = String(row.last_recalled_at)
  return memory
}

function marks(values: readonly unknown[]): string {
  return values.map(() => "?").join(", ")
}

export function localDate(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}
