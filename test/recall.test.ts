import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { DatabaseSync } from "node:sqlite"
import { fileURLToPath } from "node:url"
import { test } from "node:test"

import { locate } from "../src/location.ts"
import { Store } from "../src/store.ts"
import { searchTerms } from "../src/title.ts"
import { useStore } from "./helpers.ts"

const t = useStore()
const { repo, session } = t
const kinds = (id: string) => t.store.sessionEvents(id).map((event) => event.kind)

test("a search looks for words as written and for pairs of Chinese, Japanese or Korean characters", () => {
  assert.deepEqual(searchTerms("Deploy  UTF-8, node:test"), ["deploy", "utf-8", "node", "test"])
  assert.deepEqual(searchTerms("用什么图标库"), ["用什", "什么", "么图", "图标", "标库"])
  assert.deepEqual(searchTerms("猫 pnpm的坑"), ["猫", "pnpm", "的坑"])
  assert.deepEqual(searchTerms("C R"), ["c", "r"])
})

test("recall with a query searches the whole space, the best match first; path narrows it", () => {
  const here = locate({ cwd: repo("app") })
  const icons = t.store.add({
    path: "default/taoda",
    text: "图标一律用 jannchie-icons，不要换别的图标库",
  }).memory
  t.store.add({ path: "default/code", text: "界面图标最小 20px" })
  t.store.add({ path: "default/app", text: "tests run with vitest" })
  t.store.add({ path: "tavern/kiri", text: "图标库 of another space" })
  const s = session("s", here)

  // A phrase with no spaces in it still finds what shares its words, and ranks what shares more higher.
  const found = s.call("recall", { query: "用什么图标库" }).text
  assert.match(found, new RegExp(`^- default/taoda: \\[${icons.id}\\] .*\n- default/code: \\[`))
  assert.doesNotMatch(found, /another space/)

  assert.match(s.call("recall", { query: "图标", path: "code" }).text, /^- default\/code: .*20px$/)
  assert.match(s.call("recall", { query: "vitest", path: "*" }).text, /tests run with vitest/)
  assert.match(s.call("recall", { query: "vitest", path: "tavern" }).text, /No memories hold/)
})

test("a search reads the detail too, and shows titles", () => {
  const here = locate({})
  const memory = t.store.add({
    path: "default/hatago",
    text: "Vue 模板里不要写多语句内联事件处理\n\noxfmt 会去掉分号，模板编译失败。\n改成方法。",
  }).memory
  const found = session("s", here).call("recall", { query: "oxfmt formatter" }).text
  assert.equal(
    found,
    `- default/hatago: [${memory.id}] ${memory.createdAt} Vue 模板里不要写多语句内联事件处理 (+2 lines)`,
  )
})

test("a short word is found where it begins a word, one of two letters as a whole word, a longer one anywhere", () => {
  const here = locate({})
  const texts = [
    "build the suite",
    "ui用卡片",
    "OAuth login",
    "authors file",
    "useHotkey for keys",
    "uid 1000",
  ]
  for (const text of texts) t.store.add({ path: "default", text })
  const found = (query: string) => t.store.search(here, { query }).memories.map((memory) => memory.text)
  assert.deepEqual(found("ui"), ["ui用卡片"])
  assert.deepEqual(found("auth"), ["authors file"])
  assert.deepEqual(found("hotkey"), ["useHotkey for keys"])
})

test("search results keep their rank across paths, and say how many more matched", () => {
  const here = locate({})
  t.store.add({ path: "default/a", text: "redis cache timeout limit" })
  t.store.add({ path: "default/b", text: "redis cache timeout" })
  for (let n = 1; n <= 23; n++) t.store.add({ path: "default/a", text: `redis note ${n}` })
  const lines = session("s", here).call("recall", { query: "redis cache timeout limit" }).text.split("\n")
  assert.match(lines[0]!, /^- default\/a: .* timeout limit$/)
  assert.match(lines[1]!, /^- default\/b: .* redis cache timeout$/)
  assert.equal(lines.length, 21)
  assert.match(lines[20]!, /^… 5 more matched/)
})

test("a word in the title counts for more than the same word in the detail", () => {
  const here = locate({})
  const mention = t.store.add({
    path: "default",
    text: "pictoria imports from danbooru\n\nUnrelated: vitest is used here too.",
    createdAt: "2026-05-05",
  }).memory
  const about = t.store.add({
    path: "default",
    text: "tests run with vitest",
    createdAt: "2026-01-01",
  }).memory
  assert.deepEqual(
    t.store.search(here, { query: "vitest" }).memories.map((memory) => memory.id),
    [about.id, mention.id],
  )
})

test("a search that finds nothing says what it looked for and where", () => {
  const here = locate({ cwd: repo("app") })
  t.store.add({ path: "default/app", text: "tests run with vitest" })
  const s = session("s", here)
  assert.equal(
    s.call("recall", { query: "格式化 formatter" }).text,
    "No memories hold any of: 格式, 式化, formatter (searched all of default). Try other words for it, in each language it may be written in.",
  )
  assert.match(
    s.call("recall", { query: "vitest", path: "lib" }).text,
    /^No memories hold any of: vitest \(searched default\/lib and below\)\..* Leave out path to search the whole space\.$/,
  )
})

test("only the five best matches of a search count as recalled; the rest are shown", () => {
  const here = locate({})
  for (let n = 1; n <= 7; n++)
    t.store.add({ path: "default", text: `kubernetes note ${n}${n <= 2 ? " about ingress" : ""}` })
  const s = session("s", here)
  const found = s.call("recall", { query: "kubernetes ingress" }).text
  assert.equal(found.split("\n").filter((line) => line.startsWith("- default: [")).length, 7)
  assert.deepEqual(kinds("s"), [...Array(5).fill("recalled"), "shown", "shown"])
  const counted = t.store.list({ below: "default" }).filter((memory) => memory.recallCount === 1)
  assert.equal(counted.length, 5)
  assert.equal(counted.filter((memory) => memory.text.includes("ingress")).length, 2)
})

test("recall with an id opens one memory whole, wherever it is in the space, and counts as a use", () => {
  const here = locate({ cwd: repo("app") })
  const memory = t.store.add({
    path: "default/lib",
    text: "lib builds with tsup\n\nRun pnpm build.\nThe output goes to dist.",
    source: "codex",
    createdAt: "2026-04-05",
  }).memory
  const other = t.store.add({ path: "tavern/kiri", text: "of another space" }).memory
  const s = session("s", here)

  assert.equal(
    s.call("recall", { id: memory.id }).text,
    `## default/lib\n[${memory.id}] 2026-04-05 (codex)\nlib builds with tsup\n\nRun pnpm build.\nThe output goes to dist.`,
  )
  assert.deepEqual(kinds("s"), ["opened"])
  const after = t.store.get(memory.id)!
  assert.equal(after.recallCount, 1)
  assert.ok(after.lastRecalledAt)
  assert.equal(t.store.sessions()[0]!.recalled, 1)

  const refused = s.call("recall", { id: other.id })
  assert.equal(refused.isError, true)
  assert.match(refused.text, /No memory \[\w{6}\] in this space/)
  assert.equal(s.call("recall", { id: "nope00" }).isError, true)
})

test("recall with nothing lists the titles of the session's own paths, 50 a page", () => {
  const here = locate({ cwd: repo("app") })
  for (let n = 1; n <= 60; n++)
    t.store.add({ path: n % 2 ? "default/app" : "default", text: `note ${n}`, createdAt: day(n) })
  t.store.add({ path: "default/lib", text: "not seen from app" })
  const s = session("s", here)

  const first = s.call("recall").text
  // Each page is grouped by path; taken together it holds the 50 most recent, then the rest.
  const notes = (text: string) =>
    [...text.matchAll(/^- \[\w{6}\] \S+ note (\d+)$/gm)]
      .map((match) => Number(match[1]))
      .sort((a, b) => b - a)
  assert.match(first, /^## default\n- \[\w{6}\] 2026-03-01 note 60\n/)
  assert.deepEqual(notes(first), numbers(60, 11))
  const cursor = /\n\nnext: (\S+)$/.exec(first)![1]!

  // Written between the two pages: newer than everything, so it is on neither.
  t.store.add({ path: "default/app", text: "written in between" })
  const second = s.call("recall", { cursor }).text
  assert.deepEqual(notes(second), numbers(10, 1))
  assert.doesNotMatch(second, /next:/)

  // Listing is being shown, not a use.
  assert.deepEqual(new Set(kinds("s")), new Set(["shown"]))
  assert.equal(t.store.list({ below: "default" }).filter((memory) => memory.recallCount > 0).length, 0)
  assert.equal(s.call("recall", { cursor: "not-a-cursor" }).isError, true)
})

test("a list takes a path, and ended memories when asked", () => {
  const here = locate({ cwd: repo("app") })
  const gone = t.store.add({ path: "default/lib", text: "lib used rollup" }).memory
  t.store.supersede([gone.id], { path: "default/lib", text: "lib builds with tsup" })
  t.store.add({ path: "default/lib/docs", text: "docs are built with vitepress" })
  const s = session("s", here)
  assert.equal(s.call("recall").text, "No memories found.")
  const listed = s.call("recall", { path: "lib" }).text
  assert.match(listed, /## default\/lib\n- \[\w{6}\] \S+ lib builds with tsup/)
  assert.match(listed, /## default\/lib\/docs\n/)
  assert.doesNotMatch(listed, /rollup/)
  assert.match(
    s.call("recall", { path: "lib", ended: true }).text,
    /lib used rollup \[ended \d{4}-\d\d-\d\d\]/,
  )
  assert.match(s.call("recall", { query: "rollup", ended: true }).text, /lib used rollup/)
  assert.match(s.call("recall", { query: "rollup" }).text, /No memories hold/)
})

test("remembering shows similar memories from anywhere in the space, each with its path", () => {
  const here = locate({ cwd: repo("app") })
  const elsewhere = t.store.add({
    path: "default/pfin",
    text: "PowerShell 5.1 的 Get-Content 会把 UTF-8 非 ASCII 字符写坏成乱码",
  }).memory
  t.store.add({ path: "default/lib", text: "lib builds with tsup" })
  t.store.add({ path: "tavern/kiri", text: "PowerShell 5.1 写坏 UTF-8 的另一个空间" })
  const saved = session("s", here).call("remember", {
    text: "本机 PowerShell 5.1 处理含中文的 UTF-8 源码会损坏编码",
  }).text
  assert.match(saved, /^Saved at default\/app: /)
  assert.match(saved, new RegExp(`\n- default/pfin: \\[${elsewhere.id}\\] `))
  assert.doesNotMatch(saved, /tsup|另一个空间/)
  // Seen, so its end is told; but it is not this session's to end.
  assert.deepEqual(kinds("s"), ["written", "similar"])
  assert.equal(session("s", here).call("forget", { id: elsewhere.id }).isError, true)
})

test("a notice gives titles only, and none for a change under the same title that the session never opened", () => {
  const here = locate({})
  const a = t.store.add({ path: "default", text: "deploy with make deploy\n\nFrom the repo root." }).memory
  const b = t.store.add({ path: "default", text: "staging is on port 8080\n\nBehind the VPN." }).memory
  const reader = session("reader", here)
  const skimmer = session("skimmer", here)
  reader.start()
  skimmer.start()
  reader.call("recall", { id: a.id })

  // The detail changes, the title does not.
  const a2 = t.store.supersede([a.id], {
    path: "default",
    text: "deploy with make deploy\n\nFrom the repo root, with AWS_PROFILE=prod.",
  })
  const told = reader.update()!
  assert.match(
    told,
    new RegExp(
      `- \\[${a.id}\\] deploy with make deploy \\(\\+1 line\\): replaced by\n  \\[${a2.id}\\] \\S+ deploy with make deploy \\(\\+1 line\\)`,
    ),
  )
  assert.doesNotMatch(told, /AWS_PROFILE/)
  assert.equal(skimmer.update(), undefined)
  // Nothing was said, but the session is up to date: asking again finds nothing new.
  assert.equal(skimmer.update(), undefined)

  // The title changes: news for whoever saw the old one, also under its new id.
  const a3 = t.store.supersede([a2.id], { path: "default", text: "deploy with just deploy" })
  assert.match(
    skimmer.update()!,
    new RegExp(`- \\[${a2.id}\\] deploy with make deploy \\(\\+1 line\\): replaced by\n  \\[${a3.id}\\]`),
  )
  assert.match(reader.update()!, /deploy with just deploy/)

  t.store.forget([b.id])
  assert.match(
    skimmer.update()!,
    new RegExp(`- \\[${b.id}\\] staging is on port 8080 \\(\\+1 line\\): forgotten\\.`),
  )
})

test("a database of schema 1 is brought up: the full-text index goes, the memories stay with \\n line ends", () => {
  const file = `${t.dir}/old.db`
  const old = new DatabaseSync(file)
  old.exec(`
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO meta (key, value) VALUES ('rev', '1');
    CREATE TABLE memories (
      id TEXT PRIMARY KEY, path TEXT NOT NULL, text TEXT NOT NULL, created_at TEXT NOT NULL,
      rev INTEGER NOT NULL, source TEXT, ended_at TEXT, ended_by TEXT, ended_rev INTEGER,
      shown_count INTEGER NOT NULL DEFAULT 0, recall_count INTEGER NOT NULL DEFAULT 0, last_recalled_at TEXT
    );
    CREATE VIRTUAL TABLE memories_fts USING fts5 (text, content = 'memories', content_rowid = 'rowid', tokenize = 'trigram');
    CREATE TRIGGER memories_fts_insert AFTER INSERT ON memories BEGIN
      INSERT INTO memories_fts (rowid, text) VALUES (new.rowid, new.text);
    END;
    CREATE TRIGGER memories_fts_delete AFTER DELETE ON memories BEGIN
      INSERT INTO memories_fts (memories_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
    END;
    CREATE TABLE memory_events (memory_id TEXT NOT NULL, session TEXT NOT NULL, kind TEXT NOT NULL, at TEXT NOT NULL, rev INTEGER NOT NULL);
    CREATE TABLE sessions (id TEXT PRIMARY KEY, checked_rev INTEGER NOT NULL, seen_at TEXT NOT NULL);
    INSERT INTO memories (id, path, text, created_at, rev) VALUES ('abc123', 'default', '界面字体用鸿蒙黑体', '2026-11-11', 1);
    INSERT INTO memories (id, path, text, created_at, rev)
    VALUES ('def456', 'default', 'written on Windows' || char(13, 10, 13, 10) || 'in two' || char(13) || 'ways', '2026-11-11', 1);
    PRAGMA user_version = 1;
  `)
  old.close()

  const upgraded = Store.open({ db: file })!
  assert.equal(upgraded.search(locate({}), { query: "字体" }).memories[0]!.id, "abc123")
  // Line ends are \n in every memory, so the same text brought in again is the one already there.
  assert.equal(upgraded.get("def456")!.text, "written on Windows\n\nin two\nways")
  const again = upgraded.add({ path: "default", text: "written on Windows\r\n\r\nin two\rways" })
  assert.deepEqual([again.duplicate, again.memory.id], [true, "def456"])
  upgraded.purge(["abc123"])
  upgraded.close()

  const after = new DatabaseSync(file)
  assert.equal(after.prepare("PRAGMA user_version").get()!.user_version, 2)
  assert.deepEqual(after.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'memories_fts%'").all(), [])
  // A database from a later mmem is refused rather than misread.
  after.exec("PRAGMA user_version = 3")
  after.close()
  assert.throws(() => Store.open({ db: file }), /newer mmem/)
})

test("mmem search prints what recall would find", () => {
  t.store.add({ path: "default/app", text: "tests run with vitest\n\nNot jest.", createdAt: "2026-02-03" })
  const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
  const run = (...args: string[]) =>
    execFileSync(process.execPath, [cli, "search", ...args], {
      encoding: "utf8",
      cwd: t.dir,
      env: { ...process.env, MMEM_DB: t.db, NODE_NO_WARNINGS: "1" },
    })
  assert.match(
    run("vitest", "jest"),
    /^- default\/app: \[\w{6}\] 2026-02-03 tests run with vitest \(\+1 line\)\n$/,
  )
  assert.equal(
    run("vitest", "--path", "lib"),
    "No memories hold any of: vitest (searched default/lib and below).\n",
  )
})

function day(n: number): string {
  const date = new Date(Date.UTC(2026, 0, n))
  return date.toISOString().slice(0, 10)
}

/** `from` down to `to`. */
function numbers(from: number, to: number): number[] {
  return Array.from({ length: from - to + 1 }, (_, index) => from - index)
}
