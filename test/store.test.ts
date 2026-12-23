import assert from "node:assert/strict"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { execFileSync } from "node:child_process"
import { join, parse } from "node:path"
import { fileURLToPath } from "node:url"
import { DatabaseSync } from "node:sqlite"
import { test } from "node:test"

import { locate, visiblePaths, workspaceKey } from "../src/location.ts"
import { MemoryError, Store } from "../src/store.ts"
import { useStore } from "./helpers.ts"

const t = useStore()
const { repo, session } = t

test("memory is off until the database exists", () => {
  assert.equal(Store.open({ db: join(t.dir, "none.db") }), undefined)
})

test("a workspace is its git root, shared by linked worktrees", () => {
  const main = repo("Web App")
  mkdirSync(join(main, "src", "deep"), { recursive: true })
  assert.equal(workspaceKey(join(main, "src", "deep")), "web-app")

  mkdirSync(join(main, ".git", "worktrees", "wt"), { recursive: true })
  writeFileSync(join(main, ".git", "worktrees", "wt", "commondir"), "../..\n")
  const linked = join(t.dir, "web-app-feature")
  mkdirSync(linked)
  writeFileSync(join(linked, ".git"), `gitdir: ${join(main, ".git", "worktrees", "wt")}\n`)
  assert.equal(workspaceKey(linked), "web-app")
})

test("paths: space, then persona, then workspace; a session sees its ancestors", () => {
  const cwd = repo("mmem")
  assert.equal(locate({ cwd }).path, "default/mmem")
  assert.equal(locate({ space: "tavern", persona: "小雪" }).path, "tavern/小雪")
  assert.deepEqual(visiblePaths(locate({ space: "a/b", cwd })), ["a/b", "a/b/mmem"])
})

test("remember, recall and forget stay inside what the location sees", () => {
  const here = locate({ cwd: repo("one") })
  const there = locate({ cwd: repo("two") })
  const elsewhere = locate({ space: "tavern" })

  const local = t.store.remember(here, { text: "tests run with node --test" }).memory
  const global = t.store.remember(here, { text: "answer in Chinese", global: true }).memory
  assert.equal(local.path, "default/one")
  assert.equal(global.path, "default")

  assert.deepEqual(
    t.store.visible(here).map((m) => m.id),
    [global.id, local.id],
  )
  assert.deepEqual(
    t.store.visible(there).map((m) => m.id),
    [global.id],
  )
  assert.deepEqual(t.store.visible(elsewhere), [])

  assert.throws(() => t.store.forget([local.id], { location: there }), MemoryError)
  assert.throws(() => t.store.remember(elsewhere, { text: "x", replaces: global.id }), MemoryError)
  t.store.forget([local.id], { location: here })
  assert.deepEqual(
    t.store.visible(here).map((m) => m.id),
    [global.id],
  )
})

test("replacing ends the old memory and keeps the chain", () => {
  const here = locate({ cwd: repo("app") })
  const old = t.store.remember(here, { text: "tests run with jest" }).memory
  const result = t.store.remember(here, { text: "tests run with vitest", replaces: old.id })
  assert.equal(result.replaced?.id, old.id)
  const ended = t.store.get(old.id)!
  assert.equal(ended.endedBy, result.memory.id)
  assert.ok(ended.endedAt)
  assert.deepEqual(
    t.store.history(result.memory.id).replaces.map((m) => m.id),
    [old.id],
  )
  assert.throws(() => t.store.remember(here, { text: "again", replaces: old.id }), MemoryError)
})

test("a replacement stays where the memory it replaces was, unless it is global", () => {
  const here = locate({ cwd: repo("app") })
  const rule = t.store.remember(here, { text: "format with prettier", global: true }).memory
  // An id is taken as it is shown, brackets and all.
  const fixed = t.store.remember(here, { text: "format with oxfmt", replaces: ` [${rule.id}] ` }).memory
  assert.equal(fixed.path, "default")
  const local = t.store.remember(here, { text: "answer in Chinese" }).memory
  assert.equal(local.path, "default/app")
  const wider = t.store.remember(here, { text: "answer in Chinese", replaces: local.id, global: true })
  assert.equal(wider.memory.path, "default")
  session("s", here).call("forget", { id: `[${fixed.id}]` })
  assert.equal(t.store.get(fixed.id)!.endedBy, "forget")
})

test("a moved memory keeps its date and who wrote it", () => {
  const old = t.store.add({
    path: "default/x",
    text: "alpha",
    createdAt: "2026-03-01",
    source: "codex",
  }).memory
  const [moved] = t.store.move([old.id], "default/y", "ui")
  assert.deepEqual([moved!.createdAt, moved!.source], ["2026-03-01", "codex"])
})

test("the same text twice is one memory, from a model or a person", () => {
  const here = locate({})
  const first = t.store.remember(here, { text: "uses oxfmt" })
  const second = t.store.remember(here, { text: "  uses oxfmt " })
  assert.equal(second.duplicate, true)
  assert.equal(second.memory.id, first.memory.id)
  assert.equal(t.store.supersede([], { path: "default", text: "uses oxfmt" }).id, first.memory.id)
  assert.equal(t.store.visible(here).length, 1)
  assert.throws(() => t.store.remember(here, { text: "   " }), MemoryError)
})

test("search finds Chinese, English and short words; writing returns similar memories", () => {
  const here = locate({ space: "tavern", persona: "kiri" })
  const paths = visiblePaths(here)
  t.store.remember(here, { text: "用户养了一只叫麻薯的猫" })
  t.store.remember(here, { text: "format with oxfmt, never prettier" })
  t.store.remember(here, { text: "生日是五月" })

  assert.match(t.store.list({ paths, query: "麻薯的" })[0]!.text, /麻薯/)
  assert.match(t.store.list({ paths, query: "oxfmt" })[0]!.text, /oxfmt/)
  assert.match(t.store.list({ paths, query: "生日" })[0]!.text, /五月/)
  assert.equal(t.store.list({ below: "tavern" }).length, 3)

  const similar = t.store.remember(here, { text: "用户的猫叫麻薯，是橘猫" }).similar
  assert.ok(similar.some((m) => m.text.includes("麻薯")))
})

test("moving and merging end the old memories in one go", () => {
  const a = t.store.supersede([], { path: "default/x", text: "alpha" })
  const b = t.store.supersede([], { path: "default/x", text: "beta" })
  const [moved] = t.store.move([a.id], "default/y")
  assert.equal(moved!.path, "default/y")
  const merged = t.store.supersede([moved!.id, b.id], { path: "default", text: "alpha and beta" })
  assert.deepEqual(
    t.store.list({ below: "default" }).map((m) => m.id),
    [merged.id],
  )
})

test("a session hears only about memories it saw that ended, and nothing when nothing did", () => {
  const here = locate({ cwd: repo("svc") })
  const seen = t.store.remember(here, { text: "deploy with deploy.sh" }).memory
  const s1 = session("s1", here)
  assert.match(s1.start(), new RegExp(seen.id))

  // Written after the session started: not seen, so no notice.
  const unseen = t.store.remember(here, { text: "staging is on port 8080" }).memory
  t.store.forget([unseen.id])
  assert.equal(s1.update(), undefined)

  // Unchanged database: nothing is written.
  const rev = t.store.rev()
  assert.equal(s1.update(), undefined)
  assert.equal(t.store.rev(), rev)

  const next = t.store.remember(here, { text: "deploy with make deploy", replaces: seen.id }).memory
  const update = s1.update()!
  assert.match(update, /mmem-update/)
  assert.match(update, new RegExp(`\\[${seen.id}\\].*replaced by`))
  assert.match(update, new RegExp(next.id))
  assert.equal(s1.update(), undefined)

  // The replacement was shown in the notice, so its own end is news too.
  t.store.forget([next.id])
  assert.match(s1.update()!, /forgotten/)
})

test("a session is not told about changes it made itself", () => {
  const here = locate({})
  const memory = t.store.remember(here, { text: "a" }).memory
  const s = session("s", here)
  s.start()
  assert.match(
    s.call("remember", { text: "b", replaces: memory.id }).text,
    new RegExp(`It replaces \\[${memory.id}\\] a`),
  )
  assert.equal(s.update(), undefined)
})

test("a session runs the model's tool calls and answers in text", () => {
  const here = locate({})
  const s = session("s", here)
  const saved = s.call("remember", { text: "tests run with vitest" })
  assert.match(saved.text, /^Saved at default: \[\w{6}\] \d{4}-\d\d-\d\d tests run with vitest$/)
  const id = /\[(\w{6})\]/.exec(saved.text)![1]!

  assert.match(s.call("recall", { query: "vitest" }).text, new RegExp(`^- default: \\[${id}\\]`))
  assert.deepEqual(s.call("forget", { id }), { text: `Forgot [${id}] tests run with vitest`, isError: false })
  assert.equal(s.call("forget", { id }).isError, true)
  assert.deepEqual(s.call("recall"), { text: "No memories found.", isError: false })
  assert.deepEqual(s.call("dance"), { text: "Unknown tool: dance", isError: true })
})

test("a session that never started is known from the first memory it is given", () => {
  const here = locate({})
  const s = session("tools-only", here)
  const id = /\[(\w{6})\]/.exec(s.call("remember", { text: "deploys on fridays" }).text)![1]!
  assert.deepEqual(
    t.store.sessions().map((row) => [row.id, row.written]),
    [["tools-only", 1]],
  )
  t.store.forget([id])
  assert.match(s.update()!, new RegExp(`\\[${id}\\] deploys on fridays: forgotten`))
})

test("a refused tool call still tells the session what changed", () => {
  const here = locate({})
  const old = t.store.remember(here, { text: "tests run with jest" }).memory
  const s = session("s", here)
  s.start()
  const next = t.store.remember(here, { text: "tests run with vitest", replaces: old.id }).memory

  // The notice is given once: lost here, the model would never learn why its id stopped working.
  const refused = s.call("forget", { id: old.id })
  assert.equal(refused.isError, true)
  assert.match(
    refused.text,
    new RegExp(`^<mmem-update>[^]*${next.id}[^]*</mmem-update>\n\nNo live memory \\[${old.id}\\]`),
  )
  assert.equal(s.update(), undefined)
})

test("purge deletes the text, its search entry and its events", () => {
  const here = locate({})
  const memory = t.store.remember(here, { text: "secret thing to delete" }).memory
  session("s", here).start()
  assert.deepEqual(t.store.purge(["nope00"]), [])
  assert.deepEqual(t.store.purge([memory.id]), [memory.id])
  assert.equal(t.store.get(memory.id), undefined)
  assert.deepEqual(t.store.list({ query: "secret", ended: true }), [])
  assert.deepEqual(t.store.sessionEvents("s"), [])
})

test("showing and recalling are counted and listed per session", () => {
  const here = locate({})
  const memory = t.store.remember(here, { text: "counted memory" }).memory
  const s = session("s", here)
  s.start()
  assert.match(s.call("recall", { query: "counted" }).text, /counted memory/)
  const after = t.store.get(memory.id)!
  assert.equal(after.shownCount, 1)
  assert.equal(after.recallCount, 1)
  assert.ok(after.lastRecalledAt)
  assert.deepEqual(
    t.store.sessionEvents("s").map((e) => e.kind),
    ["shown", "recalled"],
  )
  assert.deepEqual(
    t.store.sessions().map((s) => [s.id, s.shown, s.recalled]),
    [["s", 1, 1]],
  )
  assert.equal(t.store.stats().totals.live, 1)
})

test("sessions unseen for 30 days go with their events when another starts; the counters stay", () => {
  const here = locate({})
  const memory = t.store.remember(here, { text: "kept" }).memory
  session("old", here).start()
  session("recent", here).start()
  const raw = new DatabaseSync(t.db)
  raw
    .prepare("UPDATE sessions SET seen_at = ? WHERE id = 'old'")
    .run(new Date(Date.now() - 31 * 86_400_000).toISOString())
  raw.close()

  session("new", here).start()
  assert.deepEqual(
    t.store
      .sessions()
      .map((row) => row.id)
      .sort(),
    ["new", "recent"],
  )
  assert.deepEqual(t.store.sessionEvents("old"), [])
  assert.equal(t.store.sessionEvents("recent").length, 1)
  assert.equal(t.store.get(memory.id)!.shownCount, 3)
})

test("resuming a known session gives only what changed; an unknown one gets everything", () => {
  const here = locate({})
  t.store.remember(here, { text: "kept memory" })
  const known = session("known", here)
  known.start()
  assert.equal(known.resume(), undefined)
  const unknown = session("never-seen", here)
  assert.match(unknown.resume()!, /kept memory/)
  assert.equal(unknown.resume(), undefined)
})

test("locate takes the space and persona from the environment unless given", () => {
  process.env.MMEM_SPACE = "work"
  process.env.MMEM_PERSONA = "Kiri"
  try {
    assert.equal(locate({}).path, "work/kiri")
    assert.equal(locate({ space: "home", persona: "" }).path, "home")
  } finally {
    delete process.env.MMEM_SPACE
    delete process.env.MMEM_PERSONA
  }
})

test("a database that cannot be opened is not left locked", () => {
  const file = join(t.dir, "broken.db")
  writeFileSync(file, "not a database")
  assert.throws(() => Store.open({ db: file }))
  rmSync(file) // fails on Windows while a handle stays open
})

test("brief says which kind it gives, and a host can keep notices out of tool results", () => {
  const here = locate({})
  const old = t.store.remember(here, { text: "old fact" }).memory
  const briefed = session("briefed", here)
  assert.equal(briefed.brief()?.kind, "briefing")
  assert.equal(briefed.brief(), undefined)
  t.store.remember(here, { text: "new fact", replaces: old.id, session: "someone-else" })
  assert.doesNotMatch(briefed.call("recall", {}, { notices: false }).text, /mmem-update/)
  const changes = briefed.brief()
  assert.equal(changes?.kind, "changes")
  assert.match(changes!.text, /new fact/)
  assert.equal(briefed.brief({ fresh: true })?.kind, "briefing")
})

test("the home directory is no project, nor a file system's root: a session there stands at the space root", () => {
  assert.equal(locate({ cwd: t.dir, home: t.dir }).path, "default")
  assert.equal(locate({ cwd: t.dir, home: t.dir, persona: "Kiri" }).path, "default/kiri")
  assert.equal(locate({ cwd: repo("app"), home: t.dir }).path, "default/app")
  assert.equal(workspaceKey(t.dir, t.dir), undefined)
  assert.equal(locate({ cwd: parse(t.dir).root, home: t.dir }).path, "default")
})

test("mmem hook --turn tells a session what changed, and nothing when nothing did", () => {
  const here = locate({})
  const old = t.store.remember(here, { text: "tests run with jest" }).memory
  session("s", here).start()
  const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
  const turn = (...args: string[]) =>
    execFileSync(process.execPath, [cli, "hook", "--turn", ...args], {
      encoding: "utf8",
      input: JSON.stringify({ session_id: "s", cwd: t.dir }),
      env: { ...process.env, MMEM_DB: t.db, NODE_NO_WARNINGS: "1" },
    })
  assert.equal(turn(), "")
  t.store.forget([old.id])
  const told = JSON.parse(turn("--json")).hookSpecificOutput
  assert.equal(told.hookEventName, "UserPromptSubmit")
  assert.match(
    told.additionalContext,
    new RegExp(`^<mmem-update>[^]*\\[${old.id}\\] tests run with jest: forgotten\\.`),
  )
  assert.equal(turn(), "")
})
