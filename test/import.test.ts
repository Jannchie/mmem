import assert from "node:assert/strict"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

import { findClaude, findCodex, importFound } from "../src/import.ts"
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
  writeFileSync(join(homeMemory, "lang.md"), "---\nname: lang\ndescription: answer in Chinese\n---\nbody\n")

  const codex = join(home, ".codex", "memories")
  mkdirSync(codex, { recursive: true })
  writeFileSync(
    join(codex, "MEMORY.md"),
    "# Preferences\n\n- Use pnpm, not npm.\n- Keep commits small\n  and focused.\n\nA paragraph\nof two lines.\n",
  )
  return { home, db }
}

test("Claude memories land in their project, or the space root for home; dates are kept", () => {
  const { home } = fakeHome()
  const found = findClaude({ home })
  assert.deepEqual(
    found.map((item) => [item.path, item.text, item.createdAt]),
    [
      ["default", "answer in Chinese", found[0]!.createdAt],
      ["default/web-app", "tests run with vitest, not jest", "2026-10-02"],
    ],
  )
  assert.equal(
    findClaude({ home, full: true })[1]!.text,
    "tests run with vitest, not jest\n\nMigrated in October.",
  )
  assert.equal(findClaude({ home, space: "work" })[1]!.path, "work/web-app")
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
