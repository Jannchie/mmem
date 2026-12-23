import assert from "node:assert/strict"
import { DatabaseSync } from "node:sqlite"
import { test } from "node:test"

import { locate } from "../src/location.ts"
import { renderContext } from "../src/render.ts"
import { Session } from "../src/session.ts"
import { type Briefing, Store } from "../src/store.ts"
import { useStore } from "./helpers.ts"

const t = useStore()
const { repo, session } = t

/** Changes rows behind the store's back: what another process, or time, would have done. */
function raw(sql: string, ...args: (string | number)[]) {
  const database = new DatabaseSync(t.db)
  database.prepare(sql).run(...args)
  database.close()
}

/** The map part of a briefing: from its first line to the end of the block. */
function mapOf(text: string): string {
  const start = text.indexOf("Elsewhere in this space")
  return start < 0 ? "" : text.slice(start, text.indexOf("\n</mmem>"))
}

/** A briefing's map as it is printed: each path named with what it shows, and how many paths are left out. */
function readMap(briefing: Briefing) {
  const paths: { path: string; live: number; titles: string[]; more: number }[] = []
  let morePaths = 0
  for (const line of briefing.map) {
    const header = /^- (\S+) \((\d+)\)$/.exec(line)
    const title = /^ {2}\[\w{6}\] (.*)$/.exec(line)
    const more = /^ {2}… (\d+) more: /.exec(line)
    const left = /^… (\d+) more paths?: /.exec(line)
    if (header) paths.push({ path: header[1]!, live: Number(header[2]), titles: [], more: 0 })
    else if (title) paths.at(-1)!.titles.push(title[1]!)
    else if (more) paths.at(-1)!.more = Number(more[1])
    else if (left) morePaths = Number(left[1])
    else assert.fail(`not a line of the map: ${line}`)
  }
  return { paths, morePaths }
}

test("a briefing lists every title of the session's own paths, and titles only", () => {
  const here = locate({ cwd: repo("app") })
  const rule = t.store.add({ path: "default", text: "answer in Chinese", createdAt: "2026-01-02" }).memory
  const long = t.store.add({
    path: "default/app",
    text: `deploy with make deploy\n\nRun it from the repo root.\nIt needs AWS_PROFILE=prod.`,
    createdAt: "2026-03-04",
  }).memory
  const wide = t.store.add({ path: "default/app", text: "x".repeat(260), createdAt: "2026-03-01" }).memory

  const text = session("s", here).start()
  assert.match(text, new RegExp(`## default\n- \\[${rule.id}\\] 2026-01-02 answer in Chinese\n`))
  assert.match(text, new RegExp(`- \\[${long.id}\\] 2026-03-04 deploy with make deploy \\(\\+2 lines\\)\n`))
  assert.doesNotMatch(text, /AWS_PROFILE/)
  assert.match(text, new RegExp(`- \\[${wide.id}\\] 2026-03-01 ${"x".repeat(200)}…\n`))
  // Root first, then the project; within a path the most recent first.
  assert.ok(text.indexOf(rule.id) < text.indexOf(long.id))
  assert.ok(text.indexOf(long.id) < text.indexOf(wide.id))
})

test("past the allowance, the session's own list keeps the most relevant and says how many are left out", () => {
  const here = locate({})
  for (let day = 1; day <= 20; day++)
    t.store.add({ path: "default", text: `fact number ${day} of twenty`, createdAt: `2026-01-${pad(day)}` })
  const all = t.store.briefing(here)
  assert.equal(all.here[0]!.memories.length, 20)
  assert.equal(all.moreHere, 0)

  const fixed = renderContext(here, { here: [], moreHere: 0, map: [], mapped: [] }).length
  const tight = Store.open({ db: t.db, chars: fixed + 600 })!
  const cut = tight.briefing(here)
  const kept = cut.here[0]!.memories
  assert.ok(kept.length > 0 && kept.length < 20)
  assert.equal(cut.moreHere, 20 - kept.length)
  assert.deepEqual(
    kept.map((memory) => memory.createdAt),
    Array.from({ length: kept.length }, (_, index) => `2026-01-${pad(20 - index)}`),
  )
  const text = renderContext(here, cut)
  assert.match(text, new RegExp(`… ${cut.moreHere} more here`))
  const lines = text.split("\n").filter((line) => line.startsWith("- [") || line.startsWith("… "))
  assert.ok(lines.join("\n").length < 600)
  assert.ok(text.length <= fixed + 600)

  // A memory recalled lately counts as recent, whenever it was written.
  const oldest = all.here[0]!.memories.at(-1)!
  raw("UPDATE memories SET last_recalled_at = '2026-02-01T00:00:00.000Z' WHERE id = ?", oldest.id)
  assert.equal(tight.briefing(here).here[0]!.memories[0]!.id, oldest.id)
  tight.close()
})

test("the map shows each other path's three most recent and two most recalled, then how many more", () => {
  const here = locate({ cwd: repo("app") })
  const ids: string[] = []
  for (let day = 1; day <= 8; day++)
    ids.push(
      t.store.add({ path: "default/lib", text: `lib note ${day}`, createdAt: `2026-05-${pad(day)}` }).memory
        .id,
    )
  // Notes 1 and 2 were recalled often, long ago; note 3 once.
  raw(
    "UPDATE memories SET recall_count = 9, last_recalled_at = '2026-01-01T00:00:00.000Z' WHERE id = ?",
    ids[0]!,
  )
  raw(
    "UPDATE memories SET recall_count = 7, last_recalled_at = '2026-01-01T00:00:00.000Z' WHERE id = ?",
    ids[1]!,
  )
  raw(
    "UPDATE memories SET recall_count = 1, last_recalled_at = '2026-01-01T00:00:00.000Z' WHERE id = ?",
    ids[2]!,
  )
  t.store.add({ path: "default/solo", text: "the only note of solo", createdAt: "2026-04-01" })

  const briefing = t.store.briefing(here)
  const lib = readMap(briefing).paths.find((entry) => entry.path === "default/lib")!
  assert.deepEqual(lib.titles, ["lib note 8", "lib note 7", "lib note 6", "lib note 1", "lib note 2"])
  assert.equal(lib.live, 8)
  assert.equal(lib.more, 3)
  // The memories given as shown are the ones printed.
  assert.deepEqual(
    briefing.mapped.map((memory) => memory.text),
    [...lib.titles, "the only note of solo"],
  )

  const map = mapOf(renderContext(here, briefing))
  assert.match(
    map,
    new RegExp(
      `- default/lib \\(8\\)\n  \\[${ids[7]}\\] lib note 8\n  \\[${ids[6]}\\] lib note 7\n  \\[${ids[5]}\\] lib note 6\n` +
        `  \\[${ids[0]}\\] lib note 1\n  \\[${ids[1]}\\] lib note 2\n  … 3 more: recall\\(path: "default/lib"\\)\n`,
    ),
  )
  // No date on a map line, and nothing after a path shown whole.
  assert.match(map, /- default\/solo \(1\)\n {2}\[\w{6}\] the only note of solo$/)
  // Most recently active path first.
  assert.ok(map.indexOf("default/lib") < map.indexOf("default/solo"))
})

test("paths are ordered by their latest activity, then by name; a session's own paths are not in the map", () => {
  const here = locate({ cwd: repo("app") })
  t.store.add({ path: "default", text: "root note", createdAt: "2026-06-01" })
  t.store.add({ path: "default/app", text: "app note", createdAt: "2026-06-01" })
  t.store.add({ path: "default/b", text: "b note", createdAt: "2026-02-01" })
  t.store.add({ path: "default/a", text: "a note", createdAt: "2026-02-01" })
  t.store.add({ path: "default/c", text: "c note", createdAt: "2026-03-01" })
  const old = t.store.add({ path: "default/z", text: "z note", createdAt: "2026-01-01" }).memory
  t.store.add({ path: "tavern/kiri", text: "another space", createdAt: "2026-06-01" })
  const paths = () => readMap(t.store.briefing(here)).paths.map((entry) => entry.path)
  assert.deepEqual(paths(), ["default/c", "default/a", "default/b", "default/z"])

  session("reader", here).call("recall", { id: old.id })
  assert.deepEqual(paths(), ["default/z", "default/c", "default/a", "default/b"])
})

test("the map keeps to its allowance: names for a quarter of it, a title for every path before a second", () => {
  const here = locate({})
  for (let n = 1; n <= 30; n++)
    for (let k = 1; k <= 4; k++)
      t.store.add({
        path: `default/project-${pad(n)}`,
        text: `note ${k} of project ${n}, long enough to take some room in a list of titles`,
        createdAt: `2026-03-${pad(n)}`,
      })

  const briefing = t.store.briefing(here, { mapChars: 2000 })
  const map = mapOf(renderContext(here, briefing))
  const body = map.slice(map.indexOf("\n") + 1)
  assert.ok(body.length <= 2000, `${body.length} characters`)
  const { paths, morePaths } = readMap(briefing)
  assert.ok(morePaths > 0)
  assert.equal(paths.length + morePaths, 30)
  assert.match(map, new RegExp(`… ${morePaths} more paths`))
  const names = paths.map((entry) => `- ${entry.path} (${entry.live})\n`).join("")
  assert.ok(names.length <= 500)
  // The most recently active paths are the ones named, and none shows two titles while another shows none.
  assert.equal(paths[0]!.path, "default/project-30")
  const shown = paths.map((entry) => entry.titles.length)
  assert.ok(Math.max(...shown) - Math.min(...shown) <= 1, shown.join(" "))
  assert.ok(Math.max(...shown) >= 1)
  assert.equal(
    briefing.mapped.length,
    shown.reduce((total, count) => total + count),
  )

  // With room for everything offered, nothing is left out.
  const large = Store.open({ db: t.db, chars: 100_000 })!
  const roomy = readMap(large.briefing(here))
  large.close()
  assert.equal(roomy.morePaths, 0)
  assert.ok(roomy.paths.every((entry) => entry.titles.length === 3 && entry.more === 1))
  // A line that does not fit is not printed: with room for no name, only the count of paths; with room
  // for not even that, or none at all, there is no map.
  assert.deepEqual(t.store.briefing(here, { mapChars: 60 }).map, [
    '… 30 more paths: recall(path: "*") lists everything.',
  ])
  for (const mapChars of [40, 0]) {
    const none = t.store.briefing(here, { mapChars })
    assert.deepEqual([none.map, none.mapped], [[], []])
    assert.equal(mapOf(renderContext(here, none)), "")
  }
})

test("a whole briefing keeps to 9,500 characters: the session's own titles first, the map in what is left", () => {
  const here = locate({ cwd: repo("app") })
  const fill = (path: string, count: number) => {
    for (let n = 1; n <= count; n++)
      t.store.add({
        path,
        text: `note ${n} of ${path}, with a title about as long as titles are ${"x".repeat(40)}`,
      })
  }
  fill("default", 10)
  fill("default/app", 20)
  for (let n = 1; n <= 40; n++) fill(`default/project-${n}`, 4)
  const note = "A note from the host."
  const some = t.store.briefing(here, { note })
  assert.equal(some.moreHere, 0)
  assert.ok(some.mapped.length > 0)
  const size = renderContext(here, some, note).length
  assert.ok(size <= 9500 && size > 9000, `${size} characters`)

  // Too many of its own: they take all the room, and the block still keeps to it.
  fill("default/app", 200)
  const full = t.store.briefing(here, { note })
  assert.ok(full.moreHere > 0)
  assert.ok(renderContext(here, full, note).length <= 9500)
})

test("the same database gives the same briefing, whoever opens it", () => {
  const here = locate({ cwd: repo("app") })
  for (let n = 1; n <= 12; n++)
    for (let k = 1; k <= 3; k++)
      t.store.add({ path: `default/p${n % 5}`, text: `note ${n}-${k}`, createdAt: "2026-03-03" })
  const first = renderContext(here, t.store.briefing(here))
  const other = Store.open({ db: t.db })!
  assert.equal(renderContext(here, other.briefing(here)), first)
  other.close()
  // Being briefed is no use of a memory: what a second session gets is what the first got.
  assert.equal(session("a", here).start(), first)
  assert.equal(session("b", here).start(), first)
})

test("every memory in a briefing is recorded as shown, so its end is told", () => {
  const here = locate({ cwd: repo("app") })
  t.store.add({ path: "default", text: "root note" })
  const mapped = t.store.add({ path: "default/lib", text: "lib builds with tsup" }).memory
  const s = session("s", here)
  assert.match(s.start(), new RegExp(`\\[${mapped.id}\\] lib builds with tsup`))
  assert.deepEqual(
    t.store.sessionEvents("s").map((event) => event.kind),
    ["shown", "shown"],
  )
  t.store.supersede([mapped.id], { path: "default/lib", text: "lib builds with tsdown" })
  assert.match(
    s.update()!,
    /lib builds with tsup: replaced by\n {2}\[\w{6}\] \d{4}-\d\d-\d\d lib builds with tsdown/,
  )
})

test("the map's allowance comes from the session, the store, or MMEM_MAP_CHARS", () => {
  const here = locate({})
  t.store.add({ path: "default/lib", text: "lib builds with tsup" })
  assert.equal(t.store.briefing(here).mapped.length, 1)
  assert.doesNotMatch(new Session(t.store, { id: "s", location: here, mapChars: 0 }).start(), /tsup/)

  const none = Store.open({ db: t.db, mapChars: 0 })!
  assert.equal(none.briefing(here).mapped.length, 0)
  none.close()

  process.env.MMEM_MAP_CHARS = "0"
  try {
    const fromEnv = Store.open({ db: t.db })!
    assert.equal(fromEnv.briefing(here).mapped.length, 0)
    assert.equal(fromEnv.briefing(here, { mapChars: 500 }).mapped.length, 1)
    fromEnv.close()
  } finally {
    delete process.env.MMEM_MAP_CHARS
  }
})

function pad(n: number): string {
  return String(n).padStart(2, "0")
}
