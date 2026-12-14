# mmem specification

Version 1. This describes the data and the behaviour any implementation must share, so that several
harnesses can read and write one memory.

## Principles

- The model decides what to remember and when to recall. mmem stores, finds and reports; it does not judge.
- One mechanism for coding and companionship. What differs is where a session stands, which the host says.
- History is append-only for the model: what it was shown is never rewritten, only followed by notices.
- No limits in version 1: no injection budget, no length cap, no count cap.

## Storage

One SQLite database, default `~/.mmem/memory.db`, overridden by `MMEM_DB`. Memory is on when the file
exists. WAL mode; every write is one `BEGIN IMMEDIATE` transaction.

```sql
memories (
  id TEXT PRIMARY KEY,          -- 6 random hex characters
  path TEXT NOT NULL,           -- see Paths
  text TEXT NOT NULL,           -- never changed after insert
  created_at TEXT NOT NULL,     -- YYYY-MM-DD, local
  rev INTEGER NOT NULL,         -- meta.rev when written
  source TEXT,                  -- who wrote it: claude-code, codex, ui, ...
  ended_at TEXT,                -- set when replaced or forgotten; NULL = live
  ended_by TEXT,                -- id of the replacement, or 'forget'
  ended_rev INTEGER,
  shown_count INTEGER, recall_count INTEGER, last_recalled_at TEXT
)
memories_fts  -- FTS5 over text, tokenize = 'trigram'
memory_events (memory_id, session, kind, at, rev)
sessions (id, checked_rev, seen_at)
meta (key, value)             -- 'schema' = 1, 'rev' = global revision
```

A memory's text is immutable. Editing, moving and merging end the old memories and insert one new memory
whose id they point to through `ended_by`. Deleting for good (`purge`) is for people only.

`meta.rev` grows by one on every write.

## Paths

A path is `/`-separated segments, each lowercased with whitespace and `<>:"/\|?*` and control characters
replaced by `-`.

- The first segment(s) are the **space**, set by the host (`MMEM_SPACE`, default `default`). Spaces never
  see each other.
- Below it, the host may add a **persona** segment, then a **workspace** segment: the directory name of the
  main worktree of the git repository containing the working directory (linked worktrees share it;
  submodules are their own), or the working directory's name outside git.
- A session is given the live memories at its path and at every ancestor up to the space, and the names
  of the other paths of its space with their counts. `recall` with `path` reads any of them; nothing reads
  another space.
- `remember` writes at the session's path, or at the space root with `global`.

## Tools

| Tool | Arguments | Effect |
|---|---|---|
| `recall` | `query?`, `ended?`, `path?` | Search visible memories, or those at `path` and below in the same space (`*` for all of it; a path without the space is taken from it). FTS bm25 for words of 3+ characters, substring otherwise; without a query, list all. Read-only. |
| `remember` | `text`, `global?`, `replaces?` | Insert a memory; with `replaces`, end that visible live memory in the same transaction. Same text live at the same path returns the existing one. Returns up to 3 similar visible memories. |
| `forget` | `id` | End a visible live memory. |

Results list memories as `- [id] YYYY-MM-DD text (source)`, grouped under `## path` headings.

## Sessions and updates

A session is the host's id for one conversation. mmem records an event whenever a memory's text enters
the session's context: `shown` (start), `recalled`, `similar`, `notified`, `written`; and `replaced` /
`forgotten` when the session ends one itself. A session is known from its start or its first event,
whichever comes first, and its `checked_rev` begins at the revision of that moment.

At session start the host injects every visible memory and records them as `shown`. Afterwards, before a
turn, it asks for changes:

1. If `meta.rev` equals the session's `checked_rev`, nothing happens: no output, no write.
2. Otherwise, find memories the session has seen, did not end itself, and that ended after `checked_rev`.
3. Advance `checked_rev`. If there are any, append a notice; the replacement (followed along the chain to
   the live one) is recorded as `notified`.

```
<mmem-update>
Memories you have seen have changed since:
- [03c154] tests run with jest: replaced by
  [9d0bc5] 2026-12-14 tests run with vitest (codex)
- [5d1a90] moving to Osaka in March: forgotten.
</mmem-update>
```

After compaction or `/clear`, the host injects everything again. A resumed session gets only the notice,
unless mmem has no record of it (pruned, or older than mmem): then it gets everything, as a new one would.

A session is seen (`seen_at`) when it starts, at each of its events, and when its `checked_rev` advances.
Whenever a session starts, sessions unseen for 30 days are deleted with their events; the counters on
memories stay.
