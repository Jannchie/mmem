import assert from "node:assert/strict"
import { mkdirSync, realpathSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

import { findClaude, findCodex, importFound, restoreDir } from "../src/import.ts"
import { safeName } from "../src/location.ts"
import { Store } from "../src/store.ts"
import { scratch } from "./helpers.ts"

function fakeHome() {
  const { dir, db, repo } = scratch()
  const home = join(dir, "home")
  const app = repo("web-app")
  const project = (name: string, cwd: string) => {
    const path = join(home, ".claude", "projects", name)
    mkdirSync(join(path, "memory"), { recursive: true })
    writeFileSync(join(path, "s1.jsonl"), `${JSON.stringify({ type: "user", cwd })}\n`)
    return join(path, "memory")
  }
  const appMemory = project("E--web-app", app)
  writeFileSync(join(appMemory, "MEMORY.md"), "- [Tests](tests.md) — tests run with vitest\n")
  writeFileSync(
    join(appMemory, "tests.md"),
    "---\nname: tests\ndescription: tests run with vitest, not jest\nmetadata:\n  type: project\n  modified: 2026-10-02T00:15:27.375Z\n---\n\nMigrated in October.\n",
  )
  const homeMemory = project("C--Users-me", home)
  writeFileSync(
    join(homeMemory, "lang.md"),
    '---\nname: lang\ndescription: "answer in \\"Chinese\\""\n---\nbody\n',
  )

  const codex = join(home, ".codex", "memories")
  mkdirSync(codex, { recursive: true })
  writeFileSync(
    join(codex, "MEMORY.md"),
    "# Preferences\n\n- Use pnpm, not npm.\n- Keep commits small\n  and focused.\n\nA paragraph\nof two lines.\n",
  )
  return { home, db }
}

test("Claude memories land in their project, or the space root for home, title then body; dates are kept", () => {
  const { home } = fakeHome()
  const found = findClaude({ home })
  assert.deepEqual(
    found.map((item) => [item.path, item.text, item.createdAt]),
    [
      ["default", 'answer in "Chinese"\n\nbody', found[0]!.createdAt],
      ["default/web-app", "tests run with vitest, not jest\n\nMigrated in October.", "2026-10-02"],
    ],
  )
  assert.equal(findClaude({ home, space: "work" })[1]!.path, "work/web-app")
})

test("a Claude project with no session log left is placed by finding its directory again", () => {
  const { dir, repo } = scratch()
  const home = join(dir, "home")
  // What Claude Code names a project: its directory, every character but letters and digits as "-".
  const coded = (path: string) => realpathSync.native(path).replace(/[^a-zA-Z0-9]/g, "-")
  const project = (name: string) => {
    const memory = join(home, ".claude", "projects", name, "memory")
    mkdirSync(memory, { recursive: true })
    writeFileSync(join(memory, "note.md"), "---\ndescription: a note\n---\n")
  }
  // A name with "-", "." and "_" in it, next to a directory that shares its beginning.
  const app = repo("my-app.v2_final")
  repo("my")
  mkdirSync(join(app, "packages", "core"), { recursive: true })
  mkdirSync(home, { recursive: true })
  assert.equal(realpathSync.native(restoreDir(coded(app))!), realpathSync.native(app))

  project(coded(app))
  project(coded(join(app, "packages", "core")))
  project(coded(home))
  project(`${coded(dir)}-gone-since`)
  assert.deepEqual(
    findClaude({ home })
      .map((item) => item.path)
      .sort(),
    [
      "default",
      // Inside the repository: its memories are the repository's.
      "default/my-app.v2_final",
      "default/my-app.v2_final",
      // Nothing on disk any more: the name as Claude Code wrote it.
      `default/${safeName(`${coded(dir)}-gone-since`)}`,
    ].sort(),
  )
  assert.equal(restoreDir("not-a-path"), undefined)

  // Two directories that are written the same way: no telling which the project was.
  mkdirSync(join(dir, "games", "コン狐"), { recursive: true })
  assert.equal(
    realpathSync.native(restoreDir(coded(join(dir, "games", "コン狐")))!),
    join(realpathSync.native(dir), "games", "コン狐"),
  )
  mkdirSync(join(dir, "games", "天使の"))
  assert.equal(restoreDir(coded(join(dir, "games", "コン狐"))), undefined)
})

test("Codex memories become one memory per list item or paragraph at the space root", () => {
  const { home } = fakeHome()
  assert.deepEqual(
    findCodex({ home }).map((item) => [item.path, item.text]),
    [
      ["default", "Use pnpm, not npm."],
      ["default", "Keep commits small and focused."],
      ["default", "A paragraph of two lines."],
    ],
  )
})

test("importing twice adds nothing the second time", () => {
  const { home, db } = fakeHome()
  const store = Store.open({ db })!
  const found = [...findClaude({ home }), ...findCodex({ home })]
  assert.equal(importFound(store, found).added.length, 5)
  const again = importFound(store, found)
  assert.equal(again.added.length, 0)
  assert.equal(again.skipped.length, 5)
  assert.equal(store.get(store.list({ below: "default/web-app" })[0]!.id)!.createdAt, "2026-10-02")
  store.close()
})
