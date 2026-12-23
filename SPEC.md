# mmem specification

Version 2. This describes the data and the behaviour any implementation must share, so that several
harnesses can read and write one memory.

## Principles

- The model decides what to remember and when to recall. mmem stores, finds and reports; it does not judge.
- One mechanism for coding and companionship. What differs is where a session stands, which the host says.
- History is append-only for the model: what it was shown is never rewritten, only followed by notices.
- A memory is listed by its title and read whole on request. What a session is given at its start has an
  allowance in characters; nothing else is limited: no length cap, no count cap.

## Storage

One SQLite database, default `~/.mmem/memory.db`, overridden by `MMEM_DB`. Memory is on when the file
exists. WAL mode; every write is one `BEGIN IMMEDIATE` transaction. `PRAGMA user_version` is 2.

```sql
memories (
  id TEXT PRIMARY KEY,          -- 6 random hex characters
  path TEXT NOT NULL,           -- see Paths
  text TEXT NOT NULL,           -- line 1 is the title; never changed after insert
  created_at TEXT NOT NULL,     -- YYYY-MM-DD, local
  rev INTEGER NOT NULL,         -- meta.rev when written
  source TEXT,                  -- who wrote it: claude-code, codex, ui, ...
  ended_at TEXT,                -- set when replaced or forgotten; NULL = live
  ended_by TEXT,                -- id of the replacement, or 'forget'
  ended_rev INTEGER,
  shown_count INTEGER, recall_count INTEGER, last_recalled_at TEXT
)
memory_events (memory_id, session, kind, at, rev)
sessions (id, checked_rev, seen_at)
meta (key, value)             -- 'rev' = global revision
```

A memory's text is immutable. Editing, moving and merging end the old memories and insert one new memory
whose id they point to through `ended_by`; one that only moves keeps its `created_at` and `source`. Deleting for good (`purge`) is for people only.

`meta.rev` grows by one on every write.

Version 1 also kept an FTS5 table, `memories_fts`, and two triggers, and stored line ends as they were
written. Opening a version 1 database drops the table and the triggers, rewrites `\r\n` and `\r` in every
text as `\n` (the one time a text changes), and sets `user_version` to 2; an implementation refuses a
database whose version is above its own.

## Titles

The first line of a memory's text is its **title**: one sentence that stands on its own, about 100
characters, carrying the nouns someone will search for; a rule or preference states the rule itself.
Anything from the second line on is detail, of any length. Line ends are stored as `\n`.

Wherever a memory is listed (a briefing, a search, a list, a notice) only its title is shown, cut at 200
characters with `…`, followed by ` (+N lines)` when it has N non-blank lines of detail. Opening it by id
shows all of it.

## Paths

A path is `/`-separated segments, each lowercased with whitespace and `<>:"/\|?*` and control characters
replaced by `-`.

- The first segment(s) are the **space**, set by the host (`MMEM_SPACE`, default `default`). Spaces never
  see each other.
- Below it, the host may add a **persona** segment, then a **workspace** segment: the directory name of the
  main worktree of the git repository containing the working directory (linked worktrees share it;
  submodules are their own), or the working directory's name outside git. The home directory is no
  workspace, and neither is the root of a file system: a session there stands at the persona, or the
  space. Two directories of the same name are one workspace.
- `remember` writes at the session's path, or at the space root with `global`; with `replaces` and not
  `global`, at the path of the memory it replaces. `forget` and `replaces`
  reach the session's own path and its ancestors only.
- Reading reaches the whole space: a briefing maps it, `recall` searches and opens anywhere in it. Nothing
  reads another space.

## Relevance

Where memories are ordered without a query, the most relevant comes first: by
`max(created_at, last_recalled_at)` descending, then by id. Insertion order (rowid) is not time: imported
memories arrive in file order.

`recall_count` and `last_recalled_at` change when a session opens a memory by id, and for the five best
matches of each search. Being listed, or in a briefing, counts as shown, not recalled.

## Briefing

At session start the host injects one block:

```
<mmem>
(how to use the memory)
You are at default/app; you see default and the paths down to here.

## default
- [f67e95] 2026-06-28 Answer in Chinese (claude-code)

## default/app
- [3aa103] 2026-12-12 Deploy with make deploy from the repo root (+4 lines) (codex)

Elsewhere in this space, most recently active first, a few titles each. …
- default/lib (8)
  [9d0bc5] lib builds with tsup
  [41c23d] lib tests need Postgres 16 on port 5433 (+12 lines)
  … 6 more: recall(path: "default/lib")
- default/notes (1)
  [5a574d] Meeting notes live in Notion, not in the repo
… 3 more paths: recall(path: "*") lists everything.
</mmem>
```

The whole block keeps to an allowance of 9,500 characters (`MMEM_CHARS`, or the host's option), since hosts cut
longer hook output. What is fixed in it comes off first, then **Here**, then **Elsewhere** gets what is left.

- **Here**: every live memory at the session's path and its ancestors, root path first, most relevant
  first within a path, as `- [id] date title (source)`. When they do not
  all fit, the most relevant across those paths are kept and one line says how many are left out.
- **Elsewhere**: the other paths of the space that hold live memories, ordered by their most relevant
  memory, then by path. Each offers its 3 most relevant memories, then up to 2 others with the highest
  `recall_count` above zero, as `[id] title`. Its allowance is the room left, or less when limited
  (`MMEM_MAP_CHARS`, or the host's option; 0 for no map), counted over every line below the first with its line end; a line that does not
  fit is not printed:
  1. Path lines `- path (live count)` are taken in order until they would pass a quarter of the allowance;
     the paths left out are counted in a last line, `… N more paths: …`.
  2. Titles are dealt one to each listed path in turn, each path's first before any path's second. A path
     showing some but not all of its memories ends with `… N more: recall(path: "<path>")`, so a title is
     taken only if it fits together with that line. A path whose next title does not fit gets no more.
- Every memory in the block is recorded as `shown`. The same database state gives the same block.

After compaction or `/clear`, the host injects the block again, as it then is.

## Tools

| Tool | Arguments | Effect |
|---|---|---|
| `recall` | `query?`, `id?`, `path?`, `cursor?`, `ended?` | With `id`: one memory of the space, whole. With `query`: search. With neither: list. |
| `remember` | `text`, `global?`, `replaces?` | Insert a memory; with `replaces`, end that visible live memory in the same transaction. Same text live at the same path returns the existing one. Returns up to 3 similar memories. |
| `forget` | `id` | End a visible live memory. |

**Open** (`id`): `## path`, then `[id] date (source)`, then the whole text. Any memory of the space, live or
ended. Recorded as `opened`.

**Search** (`query`): the whole space, or with `path` that path and below (`*` for the whole space; a path
without the space is taken from it). The query is turned into terms: each run of letters and digits
(keeping `_ . + # -` inside it) of two characters or more, lowercased; and each pair of neighbouring
characters in a run of Han, kana or Hangul (a lone such character is a term by itself); a query that
gives no term is looked for as written, piece by piece between spaces. A term of letters and digits is held
where it begins a word if it has three or four characters, where it is a whole word if it has fewer, and
anywhere if it has more; a term of Han, kana or Hangul anywhere. Every memory in
scope is scored: a term held in its lowercased text adds `ln(1 + N / n)`, where N is the number
of memories in scope and n how many hold the term; twice that when the title holds it. Memories scoring
above zero come best first, ties most relevant first, at most 20. The first 5 are recorded as `recalled`,
the rest as `shown`. With none, the answer names the terms and the scope.

**List** (neither): the live memories at the session's path and its ancestors, or with `path` at that path
and below, most relevant first, 50 a page. A page that is not the last ends with `next: <cursor>`; the
cursor, given back with the same `path`, continues after the last memory of that page, whatever was
written in between. Recorded as `shown`.

`ended: true` includes ended memories in a search or a list.

Search results show memories best first, as `- path: [id] date title (source)`, and end by saying how many
more matched. Lists show them as `- [id] date title (source)`, grouped under `## path` headings. An id is
taken with or without its brackets.

**Similar memories** after `remember`: the new title's terms are scored over the titles of the live
memories of the whole space; up to 3 others reaching 0.12 of the new memory's own score are shown as
`- path: [id] date title`, and recorded as `similar`.

## Sessions and updates

A session is the host's id for one conversation. mmem records an event whenever a memory enters the
session's context: `shown`, `recalled`, `opened`, `similar`, `notified`, `written`; and `replaced` /
`forgotten` when the session ends one itself. After `opened` and `written` the session holds the whole
memory; after the others, its title. A session is known from its start or its first event, whichever comes
first, and its `checked_rev` begins at the revision of that moment.

Before a turn, the host asks for changes:

1. If nothing ended after the session's `checked_rev`, nothing happens: no output, no write.
2. Otherwise, find memories the session has seen, did not end itself, and that ended after `checked_rev`.
3. Advance `checked_rev`. For each, follow the replacements to the live one, and record that one as
   `notified`. Leave out a memory whose replacement has the same first line, unless the session holds the
   whole of it. If any remain, append a notice, in titles:

```
<mmem-update>
Memories you have seen have changed since:
- [03c154] tests run with jest: replaced by
  [9d0bc5] 2026-12-14 tests run with vitest (+2 lines) (codex)
- [5d1a90] moving to Osaka in March: forgotten.
</mmem-update>
```

A resumed session gets only the notice, unless mmem has no record of it (pruned, or older than mmem): then
it gets a briefing, as a new one would.

A session is seen (`seen_at`) when it starts, at each of its events, and when its `checked_rev` advances.
Whenever a session starts, sessions unseen for 30 days are deleted with their events; the counters on
memories stay.
