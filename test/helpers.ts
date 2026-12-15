import { mkdirSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach } from "node:test"

import { locate } from "../src/location.ts"
import { Session } from "../src/session.ts"
import { Store } from "../src/store.ts"

/** A fresh directory with an empty memory database, and a way to make git repositories in it. */
export function scratch() {
  const dir = mkdtempSync(join(tmpdir(), "mmem-"))
  const db = join(dir, "memory.db")
  Store.open({ db, create: true })!.close()
  const repo = (name: string) => {
    const path = join(dir, name)
    mkdirSync(join(path, ".git"), { recursive: true })
    return path
  }
  return { dir, db, repo }
}

/**
 * For a test file: a scratch directory and its database open in a store, new for each test. `dir`, `db`
 * and `store` are read as they are at the time; `repo` and `session` can be taken out once.
 */
export function useStore() {
  let made: ReturnType<typeof scratch>
  let store: Store
  beforeEach(() => {
    made = scratch()
    store = Store.open({ db: made.db })!
  })
  afterEach(() => store.close())
  return {
    get dir() {
      return made.dir
    },
    get db() {
      return made.db
    },
    get store() {
      return store
    },
    repo: (name: string) => made.repo(name),
    /** A session of the store, at the root of the default space unless told where. */
    session: (id: string, location = locate({})) => new Session(store, { id, location }),
  }
}
