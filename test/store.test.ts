import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, test } from "node:test"

import { locate, visiblePaths, workspaceKey } from "../src/location.ts"
import { pendingUpdate, renderContext } from "../src/render.ts"
import { isEnabled, MemoryError, Store } from "../src/store.ts"

let dir: string
let store: Store

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mmem-"))
  store = Store.open({ db: join(dir, "memory.db"), create: true })!
})
afterEach(() => store.close())

function repo(name: string): string {
  const path = join(dir, name)
  mkdirSync(join(path, ".git"), { recursive: true })
  return path
}

test("memory is off until the database exists", () => {
  assert.equal(isEnabled({ db: join(dir, "none.db") }), false)
  assert.equal(Store.open({ db: join(dir, "none.db") }), undefined)
  assert.equal(isEnabled({ db: join(dir, "memory.db") }), true)
})

test("a workspace is its git root, shared by linked worktrees", () => {
  const main = repo("Web App")
  mkdirSync(join(main, "src", "deep"), { recursive: true })
  assert.equal(workspaceKey(join(main, "src", "deep")), "web-app")

  mkdirSync(join(main, ".git", "worktrees", "wt"), { recursive: true })
  writeFileSync(join(main, ".git", "worktrees", "wt", "commondir"), "../..\n")
  const linked = join(dir, "web-app-feature")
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

  const local = store.remember(here, { text: "tests run with node --test" }).memory
  const global = store.remember(here, { text: "answer in Chinese", global: true }).memory
  assert.equal(local.path, "default/one")
  assert.equal(global.path, "default")

  assert.deepEqual(
    store.visible(here).map((m) => m.id),
    [global.id, local.id],
  )
  assert.deepEqual(
    store.visible(there).map((m) => m.id),
    [global.id],
  )
  assert.deepEqual(store.visible(elsewhere), [])

  assert.throws(() => store.forget(there, local.id), MemoryError)
  assert.throws(() => store.remember(elsewhere, { text: "x", replaces: global.id }), MemoryError)
  store.forget(here, local.id)
  assert.deepEqual(
    store.visible(here).map((m) => m.id),
    [global.id],
  )
})

test("replacing ends the old memory and keeps the chain", () => {
  const here = locate({ cwd: repo("app") })
  const old = store.remember(here, { text: "tests run with jest" }).memory
  const result = store.remember(here, { text: "tests run with vitest", replaces: old.id })
  assert.equal(result.replaced?.id, old.id)
  const ended = store.get(old.id)!
  assert.equal(ended.endedBy, result.memory.id)
  assert.ok(ended.endedAt)
  assert.throws(() => store.remember(here, { text: "again", replaces: old.id }), MemoryError)
})

test("the same text twice is one memory", () => {
  const here = locate({})
  const first = store.remember(here, { text: "uses oxfmt" })
  const second = store.remember(here, { text: "  uses oxfmt " })
  assert.equal(second.duplicate, true)
  assert.equal(second.memory.id, first.memory.id)
  assert.equal(store.visible(here).length, 1)
  assert.throws(() => store.remember(here, { text: "   " }), MemoryError)
})

test("search finds Chinese, English and short words; writing returns similar memories", () => {
  const here = locate({ space: "tavern", persona: "kiri" })
  store.remember(here, { text: "用户养了一只叫麻薯的猫" })
  store.remember(here, { text: "format with oxfmt, never prettier" })
  store.remember(here, { text: "生日是五月" })

  assert.match(store.search(here, "麻薯的")[0]!.text, /麻薯/)
  assert.match(store.search(here, "oxfmt")[0]!.text, /oxfmt/)
  assert.match(store.search(here, "生日")[0]!.text, /五月/)

  const similar = store.remember(here, { text: "用户的猫叫麻薯，是橘猫" }).similar
  assert.ok(similar.some((m) => m.text.includes("麻薯")))
})

test("a session hears only about memories it saw that ended, and nothing when nothing did", () => {
  const here = locate({ cwd: repo("svc") })
  const seen = store.remember(here, { text: "deploy with deploy.sh" }).memory
  const context = renderContext(store, here, { session: "s1" })
  assert.match(context, new RegExp(seen.id))

  // Written after the session started: not seen, so no notice.
  const unseen = store.remember(here, { text: "staging is on port 8080" }).memory
  store.forget(here, unseen.id)
  assert.equal(pendingUpdate(store, "s1"), undefined)

  // Unchanged database: nothing is read beyond the revision, nothing is written.
  const rev = store.rev()
  assert.equal(pendingUpdate(store, "s1"), undefined)
  assert.equal(store.rev(), rev)

  const next = store.remember(here, { text: "deploy with make deploy", replaces: seen.id }).memory
  const update = pendingUpdate(store, "s1")!
  assert.match(update, /mmem-update/)
  assert.match(update, new RegExp(`\\[${seen.id}\\].*replaced by`))
  assert.match(update, new RegExp(next.id))
  assert.equal(pendingUpdate(store, "s1"), undefined)

  // The replacement was shown in the notice, so its own end is news too.
  store.forget(here, next.id)
  assert.match(pendingUpdate(store, "s1")!, /forgotten/)
})

test("a session is not told about changes it made itself", () => {
  const here = locate({})
  const memory = store.remember(here, { text: "a" }).memory
  renderContext(store, here, { session: "s" })
  store.remember(here, { text: "b", replaces: memory.id, session: "s" })
  assert.equal(pendingUpdate(store, "s"), undefined)
})

test("purge deletes the text, its search entry and its events", () => {
  const here = locate({})
  const memory = store.remember(here, { text: "secret thing to delete" }).memory
  renderContext(store, here, { session: "s" })
  assert.equal(store.purge(memory.id), true)
  assert.equal(store.get(memory.id), undefined)
  assert.deepEqual(store.search(here, "secret", { ended: true }), [])
  const events = store.db
    .prepare("SELECT count(*) AS n FROM memory_events WHERE memory_id = ?")
    .get(memory.id)
  assert.equal(Number(events!.n), 0)
})

test("showing and recalling are counted", () => {
  const here = locate({})
  const memory = store.remember(here, { text: "counted memory" }).memory
  renderContext(store, here, { session: "s" })
  store.record("s", [memory.id], "recalled")
  const after = store.get(memory.id)!
  assert.equal(after.shownCount, 1)
  assert.equal(after.recallCount, 1)
  assert.ok(after.lastRecalledAt)
})
